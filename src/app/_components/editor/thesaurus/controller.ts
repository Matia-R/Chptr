import type { EditorView } from "@tiptap/pm/view";
import { TextSelection } from "@tiptap/pm/state";

import { cycleList, lookupSynonyms } from "~/lib/thesaurus/engine";
import { loadThesaurusDictionary } from "~/lib/thesaurus/load";
import { matchThesaurusShortcut } from "~/lib/thesaurus/shortcuts";
import { resolveThesaurusTarget } from "~/lib/thesaurus/target";
import type { ThesaurusDictionary } from "~/lib/thesaurus/types";
import type { AppBlockNoteEditor } from "../editor-types";
import { thesaurusPluginKey } from "./plugin-key";
import { createThesaurusPlugin, setThesaurusSession } from "./plugin";
import { THESAURUS_META, type ThesaurusSession } from "./types";

const SKIP_BLOCKS = new Set(["codeBlock", "aiPromptInput"]);

function viewOf(editor: AppBlockNoteEditor): EditorView | null {
  return editor._tiptapEditor.view ?? null;
}

function currentSession(view: EditorView): ThesaurusSession | null {
  return thesaurusPluginKey.getState(view.state)?.session ?? null;
}

function blockText(view: EditorView): {
  text: string;
  start: number;
  from: number;
  to: number;
} | null {
  const { selection } = view.state;
  const $from = selection.$from;
  if (!$from.parent.isTextblock) return null;
  if (selection.$from.parent !== selection.$to.parent) return null;
  const start = $from.start();
  return {
    text: $from.parent.textBetween(0, $from.parent.content.size, "\n", "\0"),
    start,
    from: selection.from - start,
    to: selection.to - start,
  };
}

export class ThesaurusController {
  private dictionary: ThesaurusDictionary | null = null;
  private loading: Promise<ThesaurusDictionary> | null = null;
  private destroyed = false;

  constructor(private readonly editor: AppBlockNoteEditor) {}

  attach() {
    const view = viewOf(this.editor);
    if (!view) return;
    const plugin = createThesaurusPlugin({
      onKeyDown: (pluginView, event) => this.handleKeyDown(pluginView, event),
      onTextInput: (pluginView) => this.handleTextInput(pluginView),
      onBlur: (pluginView) => this.accept(pluginView),
    });
    this.editor._tiptapEditor.registerPlugin(plugin);
    void this.ensureReady();
  }

  destroy() {
    this.destroyed = true;
    const view = viewOf(this.editor);
    if (view) this.cancel(view);
    this.editor._tiptapEditor.unregisterPlugin(thesaurusPluginKey);
  }

  async cycle(direction: 1 | -1 = 1) {
    const view = viewOf(this.editor);
    if (!view) return false;
    return this.cycleView(view, direction);
  }

  private async ensureReady() {
    if (this.dictionary) return this.dictionary;
    this.loading ??= loadThesaurusDictionary().then((dictionary) => {
      this.dictionary = dictionary;
      return dictionary;
    });
    return this.loading;
  }

  private canEdit() {
    return this.editor.isEditable && !this.destroyed;
  }

  private handleKeyDown(view: EditorView, event: KeyboardEvent) {
    if (!this.canEdit()) return false;
    if (view.composing) return false;

    const session = currentSession(view);
    if (session && event.key === "Escape") {
      event.preventDefault();
      this.cancel(view);
      return true;
    }

    const direction = matchThesaurusShortcut(event);
    if (direction) {
      event.preventDefault();
      void this.cycleView(view, direction);
      return true;
    }

    if (!session) return false;

    if (
      event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "ArrowUp" ||
      event.key === "ArrowDown" ||
      event.key === "Home" ||
      event.key === "End" ||
      event.key === "PageUp" ||
      event.key === "PageDown"
    ) {
      this.accept(view);
      return false;
    }

    if (
      event.key.length === 1 ||
      event.key === "Enter" ||
      event.key === "Backspace"
    ) {
      this.accept(view);
      return false;
    }

    return false;
  }

  private handleTextInput(view: EditorView) {
    if (currentSession(view)) this.accept(view);
    return false;
  }

  private async cycleView(view: EditorView, direction: 1 | -1) {
    if (!this.canEdit()) return false;

    const existing = currentSession(view);
    if (existing) {
      const nextIndex =
        (existing.index + direction + existing.candidates.length) %
        existing.candidates.length;
      setThesaurusSession(view, { ...existing, index: nextIndex });
      return true;
    }

    const block = this.editor.getTextCursorPosition().block as {
      type?: string;
    };
    if (block.type && SKIP_BLOCKS.has(block.type)) return false;

    const slice = blockText(view);
    if (!slice) return false;
    const target = resolveThesaurusTarget(slice.text, slice.from, slice.to);
    if (!target) return false;

    let dictionary: ThesaurusDictionary;
    try {
      dictionary = await this.ensureReady();
    } catch {
      return false;
    }
    if (this.destroyed || !this.canEdit()) return false;

    const latest = viewOf(this.editor);
    if (!latest) return false;
    const latestSlice = blockText(latest);
    if (!latestSlice) return false;
    const latestTarget = resolveThesaurusTarget(
      latestSlice.text,
      latestSlice.from,
      latestSlice.to,
    );
    if (
      !latestTarget ||
      latestTarget.word !== target.word ||
      latestSlice.text !== slice.text
    ) {
      return false;
    }

    const lookup = lookupSynonyms(dictionary, {
      sentence: latestSlice.text,
      from: latestTarget.from,
      to: latestTarget.to,
    });
    const candidates = cycleList(latestTarget.word, lookup.synonyms);
    if (candidates.length === 0) return false;

    const from = latestSlice.start + latestTarget.from;
    const to = latestSlice.start + latestTarget.to;
    const marks = latest.state.doc.resolve(from).marks();
    setThesaurusSession(latest, {
      from,
      to,
      original: latestTarget.word,
      candidates,
      index: 0,
      marks,
    });
    return true;
  }

  accept(view = viewOf(this.editor)) {
    if (!view) return;
    const session = currentSession(view);
    if (!session) return;
    const current = session.candidates[session.index] ?? session.original;
    if (current === session.original) {
      setThesaurusSession(view, null);
      return;
    }
    if (!this.canEdit()) {
      setThesaurusSession(view, null);
      return;
    }
    const text = view.state.doc.textBetween(session.from, session.to, "", "");
    if (text !== session.original) {
      setThesaurusSession(view, null);
      return;
    }

    const tr = view.state.tr.replaceWith(
      session.from,
      session.to,
      view.state.schema.text(current, session.marks),
    );
    const caret = session.from + current.length;
    tr.setSelection(TextSelection.create(tr.doc, caret));
    tr.setMeta(THESAURUS_META, { session: null });
    view.dispatch(tr);
  }

  cancel(view = viewOf(this.editor)) {
    if (!view) return;
    if (!currentSession(view)) return;
    setThesaurusSession(view, null);
  }
}

const controllers = new WeakMap<AppBlockNoteEditor, ThesaurusController>();

export function attachThesaurus(editor: AppBlockNoteEditor) {
  const controller = new ThesaurusController(editor);
  controllers.set(editor, controller);
  controller.attach();
  return controller;
}

export function getThesaurusController(editor: AppBlockNoteEditor) {
  return controllers.get(editor) ?? null;
}
