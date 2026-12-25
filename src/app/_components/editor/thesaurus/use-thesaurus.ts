"use client";

import { useEffect } from "react";

import type { AppBlockNoteEditor } from "../editor-types";
import { attachThesaurus, getThesaurusController } from "./controller";

export function useThesaurus(editor: AppBlockNoteEditor, editable: boolean) {
  useEffect(() => {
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
