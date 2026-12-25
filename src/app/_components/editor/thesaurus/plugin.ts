import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";

import { thesaurusPluginKey } from "./plugin-key";
import {
  THESAURUS_META,
  type ThesaurusPluginState,
  type ThesaurusSession,
} from "./types";

function previewWidget(text: string) {
  const span = document.createElement("span");
  span.className = "chptr-thesaurus-preview";
  span.textContent = text;
  span.setAttribute("data-thesaurus-preview", "true");
  return span;
}

function decorationsFor(
  session: ThesaurusSession | null,
  doc: EditorView["state"]["doc"],
) {
  if (!session) return DecorationSet.empty;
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
      key: `thesaurus-${current}`,
    }),
  ]);
}

export function createThesaurusPlugin(handlers: {
  onKeyDown: (view: EditorView, event: KeyboardEvent) => boolean;
  onTextInput: (view: EditorView) => boolean;
  onBlur: (view: EditorView) => void;
  onViewUpdate?: (view: EditorView, prevState: EditorView["state"]) => void;
}) {
  return new Plugin<ThesaurusPluginState>({
    key: thesaurusPluginKey,
    state: {
      init: () => ({ session: null }),
      apply(tr, value, _oldState, newState) {
        const meta = tr.getMeta(THESAURUS_META) as
          | ThesaurusPluginState
          | undefined;
        if (meta) return meta;

        const session = value.session;
        if (!session) return value;

        const from = tr.mapping.map(session.from);
        const to = tr.mapping.map(session.to);
        if (from >= to) return { session: null };

        if (tr.docChanged) {
          const current = newState.doc.textBetween(from, to, "", "");
          if (current !== session.original) return { session: null };
        }

        return {
          session: {
            ...session,
            from,
            to,
          },
        };
      },
    },
    props: {
      decorations(state) {
        return decorationsFor(
          thesaurusPluginKey.getState(state)?.session ?? null,
          state.doc,
        );
      },
      handleKeyDown(view, event) {
        return handlers.onKeyDown(view, event);
      },
      handleTextInput(view) {
        return handlers.onTextInput(view);
      },
      handleDOMEvents: {
        blur(view) {
          handlers.onBlur(view);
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
      .setMeta(THESAURUS_META, { session })
      .setMeta("addToHistory", false),
  );
}
