"use client";

import { useEffect } from "react";

import { isThesaurusEnabled } from "~/lib/thesaurus/feature-flag";
import type { AppBlockNoteEditor } from "../editor-types";
import { attachThesaurus, getThesaurusController } from "./controller";

export function useThesaurus(editor: AppBlockNoteEditor, editable: boolean) {
  useEffect(() => {
    if (!isThesaurusEnabled()) return;
    let frame = 0;
    let controller = getThesaurusController(editor);

    const start = () => {
      if (!editor._tiptapEditor.view) {
        frame = window.requestAnimationFrame(start);
        return;
      }
      controller = attachThesaurus(editor);
    };

    start();
    return () => {
      window.cancelAnimationFrame(frame);
      controller?.destroy();
    };
  }, [editor]);

  useEffect(() => {
    if (editable) return;
    getThesaurusController(editor)?.cancel();
  }, [editor, editable]);
}
