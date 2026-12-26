import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { THESAURUS_META, type ThesaurusSession } from "./types.ts";

type UndoManagerLike = {
  stopCapturing?: () => void;
};

/**
 * Resolves the active inline marks for the target word `[from, to]`.
 *
 * ProseMirror's `doc.resolve(from).marks()` inspects marks *before* `from`,
 * which drops formatting when a styled word immediately follows unstyled text
 * (e.g. `"The **bright** day"`) and leaks formatting in the reverse direction
 * (e.g. `"**The** bright day"`). Inspecting inside `[from, to]` returns the
 * actual marks of the target word itself.
 */
export function resolveTargetMarks(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): readonly Mark[] {
  if (to > from && to <= doc.content.size) {
    const insidePos = Math.min(from + 1, to);
    const $inside = doc.resolve(insidePos);
    if ($inside.nodeBefore?.isText) {
      return $inside.nodeBefore.marks;
    }
    const $start = doc.resolve(from);
    if ($start.nodeAfter?.isText) {
      return $start.nodeAfter.marks;
    }
  }
  return doc.resolve(from).marks();
}

function getCollaborativeUndoManager(
  state: EditorView["state"],
): UndoManagerLike | null {
  for (const plugin of state.plugins) {
    const key = (plugin as { key?: string }).key;
    if (key === "y-undo$") {
      const pluginState = plugin.getState(state) as
        | { undoManager?: UndoManagerLike }
        | undefined;
      return pluginState?.undoManager ?? null;
    }
  }
  return null;
}

/**
 * Commits a previewed thesaurus substitution as a single atomic, undoable step.
 *
 * In collaborative mode (`y-prosemirror`'s `yUndoPlugin`), `stopCapturing()`
 * isolates the replacement from surrounding typing so Cmd+Z reverts only the
 * thesaurus substitution without undoing prior edits.
 */
export function commitThesaurusReplacement(
  view: EditorView,
  session: Pick<ThesaurusSession, "from" | "to" | "marks">,
  replacement: string,
): void {
  const undoBefore = getCollaborativeUndoManager(view.state);
  undoBefore?.stopCapturing?.();

  const tr = view.state.tr.replaceWith(
    session.from,
    session.to,
    view.state.schema.text(replacement, session.marks),
  );
  const caret = session.from + replacement.length;
  tr.setSelection(TextSelection.create(tr.doc, caret));
  tr.setMeta(THESAURUS_META, { session: null, notice: null });
  tr.setMeta("addToHistory", true);
  tr.setMeta("closeHistory", true);
  view.dispatch(tr);

  const undoAfter = getCollaborativeUndoManager(view.state);
  undoAfter?.stopCapturing?.();
}
