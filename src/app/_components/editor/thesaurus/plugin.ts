import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";

import { thesaurusPluginKey } from "./plugin-key.ts";
import {
  THESAURUS_META,
  type ThesaurusNotice,
  type ThesaurusPluginState,
  type ThesaurusSession,
} from "./types.ts";

function previewWidget(text: string) {
  const span = document.createElement("span");
  span.className = "chptr-thesaurus-preview";
  span.textContent = text;
  span.setAttribute("data-thesaurus-preview", "true");
  return span;
}

function decorationsFor(
  state: ThesaurusPluginState | null | undefined,
  doc: EditorView["state"]["doc"],
) {
  const session = state?.session ?? null;
  if (session) {
    const current = session.candidates[session.index] ?? session.original;
    if (current === session.original) {
      return DecorationSet.create(doc, [
        Decoration.inline(session.from, session.to, {
          class: "chptr-thesaurus-active",
        }),
      ]);
    }
    return DecorationSet.create(doc, [
      Decoration.inline(session.from, session.to, {
        class: "chptr-thesaurus-source",
      }),
      Decoration.widget(session.from, () => previewWidget(current), {
        side: -1,
        marks: session.marks,
        key: `thesaurus-${current}`,
      }),
    ]);
  }

  const notice = state?.notice ?? null;
  if (notice?.kind === "loading" && notice.from < notice.to) {
    return DecorationSet.create(doc, [
      Decoration.inline(notice.from, notice.to, {
        class: "chptr-thesaurus-loading",
        "data-thesaurus-status": "loading",
      }),
    ]);
  }

  return DecorationSet.empty;
}

export function createThesaurusPlugin(handlers: {
  onKeyDown: (view: EditorView, event: KeyboardEvent) => boolean;
  onTextInput: (view: EditorView) => boolean;
  onBlur: (view: EditorView, event: FocusEvent) => void;
  onViewUpdate?: (view: EditorView, prevState: EditorView["state"]) => void;
}) {
  return new Plugin<ThesaurusPluginState>({
    key: thesaurusPluginKey,
    state: {
      init: () => ({ session: null, notice: null }),
      apply(tr, value, _oldState, newState) {
        const meta = tr.getMeta(THESAURUS_META) as
          | Partial<ThesaurusPluginState>
          | undefined;
        if (meta) {
          return {
            session:
              meta.session !== undefined ? meta.session : value.session,
            notice: meta.notice !== undefined ? meta.notice : value.notice,
          };
        }

        let nextSession = value.session;
        if (nextSession) {
          const from = tr.mapping.map(nextSession.from);
          const to = tr.mapping.map(nextSession.to);
          const selectionMovedAway =
            tr.selectionSet &&
            !tr.docChanged &&
            (newState.selection.from < from || newState.selection.to > to);
          if (from >= to || selectionMovedAway) {
            nextSession = null;
          } else if (
            tr.docChanged &&
            newState.doc.textBetween(from, to, "", "") !== nextSession.original
          ) {
            nextSession = null;
          } else {
            nextSession = { ...nextSession, from, to };
          }
        }

        let nextNotice = value.notice ?? null;
        if (nextNotice) {
          if (tr.docChanged) {
            nextNotice = null;
          } else {
            const from = tr.mapping.map(nextNotice.from);
            const to = tr.mapping.map(nextNotice.to);
            nextNotice = from < to ? { ...nextNotice, from, to } : null;
          }
        }

        return { session: nextSession, notice: nextNotice };
      },
    },
    props: {
      decorations(state) {
        return decorationsFor(thesaurusPluginKey.getState(state), state.doc);
      },
      handleKeyDown(view, event) {
        return handlers.onKeyDown(view, event);
      },
      handleTextInput(view) {
        return handlers.onTextInput(view);
      },
      handleDOMEvents: {
        blur(view, event) {
          handlers.onBlur(view, event);
          return false;
        },
      },
    },
    view() {
      return {
        update(view, prevState) {
          handlers.onViewUpdate?.(view, prevState);
        },
      };
    },
  });
}

export function setThesaurusSession(
  view: EditorView,
  session: ThesaurusSession | null,
) {
  view.dispatch(
    view.state.tr
      .setMeta(THESAURUS_META, { session, notice: null })
      .setMeta("addToHistory", false),
  );
}

export function setThesaurusNotice(
  view: EditorView,
  notice: ThesaurusNotice | null,
) {
  view.dispatch(
    view.state.tr
      .setMeta(THESAURUS_META, { notice })
      .setMeta("addToHistory", false),
  );
}
