import type { EditorView } from "@tiptap/pm/view";
import { TextSelection } from "@tiptap/pm/state";

import { nextSessionId } from "~/lib/thesaurus/diagnostics";
import { cycleList } from "~/lib/thesaurus/engine";
import { loadThesaurusDictionary } from "~/lib/thesaurus/load";
import { ensureMlmReady } from "~/lib/thesaurus/mlm/client";
import {
  experimentalThesaurusEnabled,
  getActiveStrategy,
  getExperimentConfig,
  subscribeExperimentConfig,
} from "~/lib/thesaurus/mlm/experiment";
import { lookupThesaurus } from "~/lib/thesaurus/mlm/lookup";
import { strategyNeedsModel } from "~/lib/thesaurus/mlm/strategies";
import { matchThesaurusShortcut } from "~/lib/thesaurus/shortcuts";
import { resolveThesaurusTarget } from "~/lib/thesaurus/target";
import type { ThesaurusDictionary } from "~/lib/thesaurus/types";
import type { AppBlockNoteEditor } from "../editor-types";
import { useThesaurusInspectorStore } from "./inspector-store";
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
  private expectedEnd: string | null = null;
  private lookupInFlight = false;
  private lookupGeneration = 0;
  private unsubscribeExperiment: (() => void) | null = null;

  constructor(private readonly editor: AppBlockNoteEditor) {}

  attach() {
    const view = viewOf(this.editor);
    if (!view) return;
    const plugin = createThesaurusPlugin({
      onKeyDown: (pluginView, event) => this.handleKeyDown(pluginView, event),
      onTextInput: (pluginView) => this.handleTextInput(pluginView),
      onBlur: (pluginView) => this.accept(pluginView, "blur"),
      onViewUpdate: (pluginView, prevState) =>
        this.handleViewUpdate(pluginView, prevState),
    });
    this.editor._tiptapEditor.registerPlugin(plugin);
    void this.ensureReady();
    this.unsubscribeExperiment = subscribeExperimentConfig(() => {
      this.maybeInitModel();
    });
    this.scheduleModelInit();
  }

  destroy() {
    this.destroyed = true;
    this.lookupGeneration += 1;
    this.unsubscribeExperiment?.();
    this.unsubscribeExperiment = null;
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
      this.cancel(view, "escape");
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
      this.accept(view, "caret-move");
      return false;
    }

    if (
      event.key.length === 1 ||
      event.key === "Enter" ||
      event.key === "Backspace"
    ) {
      this.accept(view, "edit");
      return false;
    }

    return false;
  }

  private handleTextInput(view: EditorView) {
    if (currentSession(view)) this.accept(view, "text-input");
    return false;
  }

  private scheduleModelInit() {
    if (!experimentalThesaurusEnabled()) return;
    const start = () => this.maybeInitModel();
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(start, { timeout: 1500 });
    } else {
      window.setTimeout(start, 400);
    }
  }

  private maybeInitModel() {
    if (this.destroyed || !experimentalThesaurusEnabled()) return;
    if (!strategyNeedsModel(getActiveStrategy())) return;
    void ensureMlmReady().catch(() => {
      // Initialization failures fall back to the baseline strategy at lookup time.
    });
  }

  private async cycleView(view: EditorView, direction: 1 | -1) {
    if (!this.canEdit()) return false;

    const existing = currentSession(view);
    if (existing) {
      const started =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      const nextIndex =
        (existing.index + direction + existing.candidates.length) %
        existing.candidates.length;
      setThesaurusSession(view, { ...existing, index: nextIndex });
      const preview = existing.candidates[nextIndex] ?? existing.original;
      const lastCycleMs =
        Math.round(
          ((typeof performance !== "undefined" ? performance.now() : Date.now()) -
            started) *
            100,
        ) / 100;
      useThesaurusInspectorStore.getState().recordSessionUpdate(
        { index: nextIndex, preview, lastCycleMs },
        {
          at: new Date().toISOString(),
          type: "cycle",
          detail: `Index ${nextIndex}: ${preview} · ${lastCycleMs.toFixed(2)} ms`,
        },
      );
      return true;
    }

    const block = this.editor.getTextCursorPosition().block as {
      type?: string;
    };
    if (block.type && SKIP_BLOCKS.has(block.type)) return false;

    if (this.lookupInFlight) return false;

    const slice = blockText(view);
    if (!slice) return false;
    const target = resolveThesaurusTarget(slice.text, slice.from, slice.to);
    if (!target) return false;

    this.lookupInFlight = true;
    const generation = ++this.lookupGeneration;

    try {
      let dictionary: ThesaurusDictionary;
      try {
        dictionary = await this.ensureReady();
      } catch {
        return false;
      }
      if (
        this.destroyed ||
        !this.canEdit() ||
        generation !== this.lookupGeneration
      ) {
        return false;
      }

      const latest = viewOf(this.editor);
      if (!latest) {
        return false;
      }
      const latestSlice = blockText(latest);
      if (!latestSlice) {
        return false;
      }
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

      const sessionId = nextSessionId();
      const inspector = useThesaurusInspectorStore.getState();
      if (inspector.session && !inspector.session.ended) {
        inspector.recordSessionEvent(
          {
            at: new Date().toISOString(),
            type: "restart",
            detail: "A new lookup started while a session was still active.",
          },
          {
            code: "unexpected-session-restart",
            message: "A session was restarted unexpectedly.",
          },
        );
      }

      const lookup = await lookupThesaurus(
        dictionary,
        {
          sentence: latestSlice.text,
          from: latestTarget.from,
          to: latestTarget.to,
        },
        {
          sessionId,
          tracing: experimentalThesaurusEnabled(),
          config: getExperimentConfig(),
        },
      );
      if (
        this.destroyed ||
        generation !== this.lookupGeneration ||
        !this.canEdit()
      ) {
        return false;
      }
      const after = viewOf(this.editor);
      const afterSlice = after ? blockText(after) : null;
      const afterTarget = afterSlice
        ? resolveThesaurusTarget(
            afterSlice.text,
            afterSlice.from,
            afterSlice.to,
          )
        : null;
      if (
        !after ||
        !afterSlice ||
        !afterTarget ||
        afterTarget.word !== latestTarget.word ||
        afterSlice.text !== latestSlice.text
      ) {
        return false;
      }
      const candidates = cycleList(latestTarget.word, lookup.synonyms);
      if (candidates.length === 0) {
        if (lookup.trace) inspector.recordLookup(lookup.trace);
        inspector.recordSessionEvent({
          at: new Date().toISOString(),
          type: "lookup-empty",
          detail: `No cycling list for “${latestTarget.word}”`,
        });
        return false;
      }

      const from = afterSlice.start + afterTarget.from;
      const to = afterSlice.start + afterTarget.to;
      const marks = after.state.doc.resolve(from).marks();
      const preview = candidates[0] ?? latestTarget.word;
      inspector.recordSessionStart({
        sessionId,
        original: latestTarget.word,
        preview,
        index: 0,
        cycle: candidates,
        engineInvocations: 0,
        lastCycleMs: null,
      });
      if (lookup.trace) inspector.recordLookup(lookup.trace);
      inspector.recordSessionEvent({
        at: new Date().toISOString(),
        type: "strategy",
        detail: `${getExperimentConfig().strategy} · ${getExperimentConfig().modelId}`,
      });
      setThesaurusSession(after, {
        from,
        to,
        original: latestTarget.word,
        candidates,
        index: 0,
        marks,
        id: sessionId,
      });
      return true;
    } finally {
      if (generation === this.lookupGeneration) this.lookupInFlight = false;
    }
  }

  private handleViewUpdate(view: EditorView, prevState: EditorView["state"]) {
    const previous = thesaurusPluginKey.getState(prevState)?.session ?? null;
    const next = currentSession(view);
    if (!previous || next) return;
    const expected = this.expectedEnd;
    this.expectedEnd = null;
    if (expected) {
      useThesaurusInspectorStore.getState().endSession(expected);
      return;
    }
    useThesaurusInspectorStore
      .getState()
      .endSession("Session disappeared without an accept or cancel.", true);
  }

  accept(view = viewOf(this.editor), reason = "accept") {
    this.lookupGeneration += 1;
    this.lookupInFlight = false;
    if (!view) return;
    const session = currentSession(view);
    if (!session) return;
    const current = session.candidates[session.index] ?? session.original;
    if (current === session.original) {
      this.expectedEnd = `${reason}: restored original`;
      setThesaurusSession(view, null);
      return;
    }
    if (!this.canEdit()) {
      this.expectedEnd = `${reason}: editor not editable`;
      setThesaurusSession(view, null);
      return;
    }
    const text = view.state.doc.textBetween(session.from, session.to, "", "");
    if (text !== session.original) {
      this.expectedEnd = `${reason}: target text changed`;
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
    this.expectedEnd = `${reason}: accepted “${current}”`;
    view.dispatch(tr);
  }

  cancel(view = viewOf(this.editor), reason = "cancel") {
    this.lookupGeneration += 1;
    this.lookupInFlight = false;
    if (!view) return;
    if (!currentSession(view)) return;
    this.expectedEnd = reason;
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
