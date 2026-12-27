import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import * as Y from "yjs";
import {
  prosemirrorToYXmlFragment,
  redoCommand,
  undoCommand,
  ySyncPlugin,
  yUndoPlugin,
} from "y-prosemirror";

import { commitThesaurusReplacement, resolveTargetMarks } from "./marks.ts";
import { createThesaurusPlugin, setThesaurusSession } from "./plugin.ts";
import { thesaurusPluginKey } from "./plugin-key.ts";
import { THESAURUS_META } from "./types.ts";

const testSchema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*" },
    text: {},
  },
  marks: {
    strong: {},
    em: {},
  },
});

function createHarness(paragraphContent: ReturnType<typeof testSchema.text>[]) {
  const doc = testSchema.node("doc", null, [
    testSchema.node("paragraph", null, paragraphContent),
  ]);
  const ydoc = new Y.Doc();
  const fragment = ydoc.getXmlFragment("document-store");
  prosemirrorToYXmlFragment(doc, fragment);

  let state = EditorState.create({
    schema: testSchema,
    doc,
    plugins: [ySyncPlugin(fragment), yUndoPlugin()],
  });

  const pluginViews: Array<{
    update?: (view: EditorView, prevState: EditorState) => void;
    destroy?: () => void;
  }> = [];

  const view = {
    get state() {
      return state;
    },
    composing: false,
    hasFocus: () => false,
    updateState(nextState: EditorState) {
      const prevState = state;
      state = nextState;
      for (const pv of pluginViews) {
        pv.update?.(view, prevState);
      }
    },
    dispatch(tr: Parameters<EditorView["dispatch"]>[0]) {
      const prevState = state;
      state = state.apply(tr);
      for (const pv of pluginViews) {
        pv.update?.(view, prevState);
      }
    },
  } as unknown as EditorView;

  for (const plugin of state.plugins) {
    const pv = plugin.spec.view?.(view);
    if (pv) pluginViews.push(pv);
  }

  return { view, ydoc, fragment };
}

describe("thesaurus formatting-mark preservation", () => {
  test("preserves bold mark on a styled word immediately following unstyled text", () => {
    const strong = testSchema.marks.strong!.create();
    const { view } = createHarness([
      testSchema.text("The "),
      testSchema.text("bright", [strong]),
      testSchema.text(" day"),
    ]);

    // Paragraph starts at pos 1; "The " is [1..5], "bright" is [5..11].
    assert.equal(view.state.doc.textBetween(5, 11), "bright");
    const marks = resolveTargetMarks(view.state.doc, 5, 11);
    assert.deepEqual(
      marks.map((mark) => mark.type.name),
      ["strong"],
    );
  });

  test("preserves nested bold + italic marks following unstyled text", () => {
    const strong = testSchema.marks.strong!.create();
    const em = testSchema.marks.em!.create();
    const { view } = createHarness([
      testSchema.text("The "),
      testSchema.text("bright", [strong, em]),
      testSchema.text(" day"),
    ]);

    const marks = resolveTargetMarks(view.state.doc, 5, 11);
    assert.deepEqual(
      marks.map((mark) => mark.type.name).sort(),
      ["em", "strong"],
    );
  });

  test("does not bleed preceding bold mark onto an unstyled target word", () => {
    const strong = testSchema.marks.strong!.create();
    const { view } = createHarness([
      testSchema.text("The", [strong]),
      testSchema.text(" bright day"),
    ]);

    // "The" is [1..4], " " is [4..5], "bright" is [5..11].
    assert.equal(view.state.doc.textBetween(5, 11), "bright");
    const marks = resolveTargetMarks(view.state.doc, 5, 11);
    assert.deepEqual(marks, []);
  });

  test("preserves marks on a single-character styled word", () => {
    const strong = testSchema.marks.strong!.create();
    const { view } = createHarness([
      testSchema.text("Then "),
      testSchema.text("I", [strong]),
      testSchema.text(" left"),
    ]);

    // "Then " is [1..6], "I" is [6..7].
    assert.equal(view.state.doc.textBetween(6, 7), "I");
    const marks = resolveTargetMarks(view.state.doc, 6, 7);
    assert.deepEqual(
      marks.map((mark) => mark.type.name),
      ["strong"],
    );
  });
});

describe("thesaurus collaborative undo integration", () => {
  test("captures committed replacement as an isolated single-step Yjs undo entry with marks preserved", () => {
    const strong = testSchema.marks.strong!.create();
    const { view } = createHarness([
      testSchema.text("The "),
      testSchema.text("bright", [strong]),
      testSchema.text(" room"),
    ]);

    // Simulate prior collaborative typing before invoking thesaurus.
    view.dispatch(
      view.state.tr.insertText("!", view.state.doc.content.size - 1),
    );
    assert.equal(view.state.doc.textContent, "The bright room!");

    // Commit thesaurus substitution "bright" -> "luminous" with resolved marks.
    const marks = resolveTargetMarks(view.state.doc, 5, 11);
    commitThesaurusReplacement(view, { from: 5, to: 11, marks }, "luminous");

    assert.equal(view.state.doc.textContent, "The luminous room!");
    assert.deepEqual(
      resolveTargetMarks(view.state.doc, 5, 13).map((m) => m.type.name),
      ["strong"],
    );
    assert.equal(view.state.selection.from, 13);

    // First Cmd+Z must undo ONLY the thesaurus swap, keeping the prior "!" edit.
    assert.equal(undoCommand(view.state, view.dispatch), true);
    assert.equal(view.state.doc.textContent, "The bright room!");
    assert.deepEqual(
      resolveTargetMarks(view.state.doc, 5, 11).map((m) => m.type.name),
      ["strong"],
    );

    // Redo restores "luminous" with bold still intact.
    assert.equal(redoCommand(view.state, view.dispatch), true);
    assert.equal(view.state.doc.textContent, "The luminous room!");
    assert.deepEqual(
      resolveTargetMarks(view.state.doc, 5, 13).map((m) => m.type.name),
      ["strong"],
    );
  });

  test("preview/cancel metadata transactions do not pollute Yjs undo history", () => {
    const { view } = createHarness([testSchema.text("The bright room")]);

    // Simulate session preview start and Escape cancellation (addToHistory: false).
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, 5))
        .setMeta(THESAURUS_META, { session: null, notice: null })
        .setMeta("addToHistory", false),
    );

    assert.equal(undoCommand(view.state, view.dispatch), false);
    assert.equal(view.state.doc.textContent, "The bright room");
  });

  test("clears active preview session when selection moves away from target range", () => {
    const plugin = createThesaurusPlugin({
      onKeyDown: () => false,
      onTextInput: () => false,
      onBlur: () => {},
    });
    const doc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [testSchema.text("The bright room")]),
    ]);
    let state = EditorState.create({
      schema: testSchema,
      doc,
      plugins: [plugin],
    });
    const view = {
      get state() {
        return state;
      },
      dispatch(tr: Parameters<EditorView["dispatch"]>[0]) {
        state = state.apply(tr);
      },
    } as unknown as EditorView;

    setThesaurusSession(view, {
      from: 5,
      to: 11,
      original: "bright",
      candidates: ["luminous", "bright"],
      index: 0,
      marks: [],
      id: "sess-1",
    });
    assert.ok(thesaurusPluginKey.getState(view.state)?.session);

    // Clicking elsewhere in the paragraph moves selection outside [5, 11]
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 15)),
    );
    assert.equal(thesaurusPluginKey.getState(view.state)?.session, null);
  });
});
