import type { EditorView } from "@tiptap/pm/view";

import { toast } from "~/hooks/use-toast";
import { nextSessionId } from "~/lib/thesaurus/diagnostics";
import {
  emitThesaurusLookup,
  emitThesaurusSessionEnd,
  emitThesaurusSessionEvent,
  emitThesaurusSessionStart,
  emitThesaurusSessionUpdate,
  isThesaurusTracingRequested,
} from "~/lib/thesaurus/diagnostics-hook";
import { cycleList } from "~/lib/thesaurus/engine";
import { isThesaurusEnabled } from "~/lib/thesaurus/feature-flag";
import { loadThesaurusDictionary } from "~/lib/thesaurus/load";
import { ensureMlmReady } from "~/lib/thesaurus/mlm/client";
import {
  getThesaurusConfig,
  subscribeThesaurusConfig,
} from "~/lib/thesaurus/mlm/config";
import { lookupThesaurus } from "~/lib/thesaurus/mlm/lookup";
import { strategyNeedsModel } from "~/lib/thesaurus/mlm/strategies";
import { matchThesaurusShortcut } from "~/lib/thesaurus/shortcuts";
import { resolveThesaurusTarget } from "~/lib/thesaurus/target";
import type { ThesaurusDictionary } from "~/lib/thesaurus/types";
import type { AppBlockNoteEditor } from "../editor-types";
import { commitThesaurusReplacement, resolveTargetMarks } from "./marks";
import { thesaurusPluginKey } from "./plugin-key";
import {
  createThesaurusPlugin,
  setThesaurusNotice,
  setThesaurusSession,
} from "./plugin";
import type { ThesaurusSession } from "./types";

const SKIP_BLOCKS = new Set(["codeBlock", "aiPromptInput"]);

function viewOf(editor: AppBlockNoteEditor): EditorView | null {
  return editor._tiptapEditor.view ?? null;
}

function currentSession(view: EditorView): ThesaurusSession | null {
  return thesaurusPluginKey.getState(view.state)?.session ?? null;
}

function isSelectionWithinSession(
  view: EditorView,
  session: ThesaurusSession,
): boolean {
  const { from, to } = view.state.selection;
  return from >= session.from && to <= session.to;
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
  private attached = false;
  private expectedEnd: string | null = null;
  private lookupInFlight = false;
  private lookupGeneration = 0;
  private unsubscribeConfig: (() => void) | null = null;

  constructor(private readonly editor: AppBlockNoteEditor) {}

  attach() {
    if (!isThesaurusEnabled()) return;
    const view = viewOf(this.editor);
    if (!view) return;
    const plugin = createThesaurusPlugin({
      onKeyDown: (pluginView, event) => this.handleKeyDown(pluginView, event),
      onTextInput: (pluginView) => this.handleTextInput(pluginView),
      onBlur: (pluginView, event) => {
        const next = event.relatedTarget;
        if (
          next instanceof Element &&
          next.closest("[data-thesaurus-inspector]")
        ) {
          return;
        }
        const active = pluginView.dom.ownerDocument.activeElement;
        if (active?.closest("[data-thesaurus-inspector]")) return;
        this.accept(pluginView, "blur");
      },
      onViewUpdate: (pluginView, prevState) =>
        this.handleViewUpdate(pluginView, prevState),
    });
    this.editor._tiptapEditor.registerPlugin(plugin);
    this.attached = true;
    void this.ensureReady();
    this.unsubscribeConfig = subscribeThesaurusConfig(() => {
      this.maybeInitModel();
    });
    this.scheduleModelInit();
  }

  destroy() {
    this.destroyed = true;
    this.lookupGeneration += 1;
    this.unsubscribeConfig?.();
    this.unsubscribeConfig = null;
    if (!this.attached) return;
    this.attached = false;
    const view = viewOf(this.editor);
    if (view) this.cancel(view);
    this.editor._tiptapEditor.unregisterPlugin(thesaurusPluginKey);
  }

  async cycle(direction: 1 | -1 = 1) {
    if (!isThesaurusEnabled()) return false;
    const view = viewOf(this.editor);
    if (!view) return false;
    return this.cycleView(view, direction);
  }

  private async ensureReady() {
    if (this.dictionary) return this.dictionary;
    if (!this.loading) {
      const request = loadThesaurusDictionary()
        .then((dictionary) => {
          this.dictionary = dictionary;
          return dictionary;
        })
        .catch((error) => {
          if (this.loading === request) this.loading = null;
          throw error;
        });
      this.loading = request;
    }
    return this.loading;
  }

  private canEdit() {
    return this.editor.isEditable && !this.destroyed && isThesaurusEnabled();
  }

  private handleKeyDown(view: EditorView, event: KeyboardEvent) {
    if (!this.canEdit()) return false;
    if (view.composing) return false;

    const pluginState = thesaurusPluginKey.getState(view.state);
    const session = pluginState?.session ?? null;
    const hasPendingLookup =
      this.lookupInFlight || pluginState?.notice?.kind === "loading";
    if ((session || hasPendingLookup) && event.key === "Escape") {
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

    const hasCommandModifier = event.metaKey || event.ctrlKey || event.altKey;
    const isEditingKey =
      (!hasCommandModifier && event.key.length === 1) ||
      (!event.metaKey &&
        !event.ctrlKey &&
        (event.key === "Enter" || event.key === "Backspace"));
    if (isEditingKey) {
      if (!isSelectionWithinSession(view, session)) {
        this.cancel(view, "selection-moved");
        return false;
      }
      this.accept(view, "edit");
      return false;
    }

    return false;
  }

  private handleTextInput(view: EditorView) {
    const session = currentSession(view);
    if (!session) return false;
    if (!isSelectionWithinSession(view, session)) {
      this.cancel(view, "selection-moved");
      return false;
    }
    this.accept(view, "text-input");
    return false;
  }

  private scheduleModelInit() {
    if (!isThesaurusEnabled()) return;
    const start = () => this.maybeInitModel();
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(start, { timeout: 1500 });
    } else {
      window.setTimeout(start, 400);
    }
  }

  private maybeInitModel() {
    if (this.destroyed || !isThesaurusEnabled()) return;
    if (!strategyNeedsModel(getThesaurusConfig().strategy)) return;
    void ensureMlmReady().catch(() => {
      // Unavailability is reported explicitly at lookup time.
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
      emitThesaurusSessionUpdate(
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
    const initialFrom = slice.start + target.from;
    const initialTo = slice.start + target.to;

    setThesaurusNotice(view, {
      kind: "loading",
      from: initialFrom,
      to: initialTo,
      word: target.word,
    });

    try {
      let dictionary: ThesaurusDictionary;
      try {
        dictionary = await this.ensureReady();
      } catch {
        toast({
          title: "Thesaurus unavailable",
          description: "Could not load the thesaurus dictionary.",
        });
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
        latestSlice.text !== slice.text ||
        latestSlice.start + latestTarget.from !== initialFrom ||
        latestSlice.start + latestTarget.to !== initialTo
      ) {
        return false;
      }

      const sessionId = nextSessionId();
      const config = getThesaurusConfig();
      const lookup = await lookupThesaurus(
        dictionary,
        {
          sentence: latestSlice.text,
          from: latestTarget.from,
          to: latestTarget.to,
        },
        {
          sessionId,
          tracing: isThesaurusTracingRequested(),
          config,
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
        afterSlice.text !== latestSlice.text ||
        afterSlice.start + afterTarget.from !== initialFrom ||
        afterSlice.start + afterTarget.to !== initialTo
      ) {
        return false;
      }

      if (lookup.unavailable) {
        if (lookup.trace) emitThesaurusLookup(lookup.trace);
        const detail =
          lookup.unavailableReason ??
          "Contextual thesaurus model is unavailable.";
        console.warn("[thesaurus] unavailable:", detail);
        emitThesaurusSessionEvent({
          at: new Date().toISOString(),
          type: "unavailable",
          detail,
        });
        setThesaurusNotice(after, null);
        toast({
          title: "Thesaurus unavailable",
          description:
            "The local contextual thesaurus model could not be initialized.",
        });
        return false;
      }

      const candidates = cycleList(latestTarget.word, lookup.synonyms);
      if (candidates.length === 0) {
        if (lookup.trace) emitThesaurusLookup(lookup.trace);
        emitThesaurusSessionEvent({
          at: new Date().toISOString(),
          type: "lookup-empty",
          detail: `No contextual suggestions for “${latestTarget.word}”`,
        });
        setThesaurusNotice(after, null);
        toast({
          title: "No suggestions",
          description: `No strong contextual synonyms for “${latestTarget.word}”.`,
        });
        return false;
      }

      const from = afterSlice.start + afterTarget.from;
      const to = afterSlice.start + afterTarget.to;
      const marks = resolveTargetMarks(after.state.doc, from, to);
      const preview = candidates[0] ?? latestTarget.word;

      emitThesaurusSessionStart({
        sessionId,
        original: latestTarget.word,
        preview,
        index: 0,
        cycle: candidates,
        engineInvocations: 0,
        lastCycleMs: null,
      });
      if (lookup.trace) emitThesaurusLookup(lookup.trace);
      emitThesaurusSessionEvent({
        at: new Date().toISOString(),
        type: "strategy",
        detail: `${config.strategy} · ${config.modelId}`,
      });

      if (lookup.degraded) {
        emitThesaurusSessionEvent({
          at: new Date().toISOString(),
          type: "validation-degraded",
          detail:
            lookup.degradedReason ??
            "Contextual validation failed; showing first-stage suggestions.",
        });
      }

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
      if (generation === this.lookupGeneration) {
        this.lookupInFlight = false;
        const currentView = viewOf(this.editor);
        if (
          currentView &&
          thesaurusPluginKey.getState(currentView.state)?.notice?.kind ===
            "loading"
        ) {
          setThesaurusNotice(currentView, null);
        }
      }
    }
  }

  private handleViewUpdate(view: EditorView, prevState: EditorView["state"]) {
    const previous = thesaurusPluginKey.getState(prevState)?.session ?? null;
    const next = currentSession(view);
    if (!previous || next) return;
    const expected = this.expectedEnd;
    this.expectedEnd = null;
    if (expected) {
      emitThesaurusSessionEnd(expected);
      return;
    }
    if (
      view.state.doc.eq(prevState.doc) &&
      !view.state.selection.eq(prevState.selection)
    ) {
      emitThesaurusSessionEnd("selection-moved");
      return;
    }
    emitThesaurusSessionEnd(
      "Session disappeared without an accept or cancel.",
      true,
    );
  }

  accept(view = viewOf(this.editor), reason = "accept") {
    this.lookupGeneration += 1;
    this.lookupInFlight = false;
    if (!view) return;
    const pluginState = thesaurusPluginKey.getState(view.state);
    const session = pluginState?.session ?? null;
    if (!session) {
      if (pluginState?.notice?.kind === "loading") {
        setThesaurusNotice(view, null);
      }
      return;
    }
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

    this.expectedEnd = `${reason}: accepted “${current}”`;
    commitThesaurusReplacement(view, session, current);
  }

  cancel(view = viewOf(this.editor), reason = "cancel") {
    this.lookupGeneration += 1;
    this.lookupInFlight = false;
    if (!view) return;
    const pluginState = thesaurusPluginKey.getState(view.state);
    if (!pluginState?.session && !pluginState?.notice) return;
    if (pluginState.session) {
      this.expectedEnd = reason;
    }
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
