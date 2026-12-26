"use client";

import { useComponentsContext, useBlockNoteEditor } from "@blocknote/react";
import { BookA } from "lucide-react";

import { formatShortcut } from "~/lib/keyboard-shortcuts";
import { isThesaurusEnabled } from "~/lib/thesaurus/feature-flag";
import { thesaurusShortcutLabels } from "~/lib/thesaurus/shortcuts";
import { getThesaurusController } from "./controller";

export function ThesaurusToolbarButton() {
  const Components = useComponentsContext();
  const editor = useBlockNoteEditor();
  if (!isThesaurusEnabled() || !Components) return null;

  const labels = thesaurusShortcutLabels();

  return (
    <Components.FormattingToolbar.Button
      className="chptr-thesaurus-toolbar-button"
      mainTooltip="Synonyms"
      secondaryTooltip={formatShortcut(labels.next)}
      icon={<BookA />}
      label="Synonyms"
      onClick={() => {
        void getThesaurusController(editor)?.cycle(1);
      }}
    />
  );
}
