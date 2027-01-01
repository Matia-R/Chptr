"use client";

import {
  FormattingToolbar,
  getFormattingToolbarItems,
  type FormattingToolbarProps,
} from "@blocknote/react";
import { EditorFormattingToolbarController } from "./formatting-toolbar-controller";
import { ThesaurusToolbarButton } from "./thesaurus/toolbar-button";

/** Keys of BlockNote's default items that open a new functional group. */
const GROUP_STARTS = new Set([
  "boldStyleButton",
  "textAlignLeftButton",
  "colorStyleButton",
  "nestBlockButton",
]);

function ToolbarSeparator() {
  return (
    <span
      aria-hidden
      data-toolbar-separator
      // Items that don't apply to the selection render nothing, so hide separators left at an edge or doubled up.
      className="mx-1 h-4 w-px shrink-0 self-center bg-border first:hidden last:hidden [&+&]:hidden"
    />
  );
}

function GroupedFormattingToolbar(props: FormattingToolbarProps) {
  const items = getFormattingToolbarItems(props.blockTypeSelectItems).flatMap(
    (item) =>
      GROUP_STARTS.has(String(item.key))
        ? [<ToolbarSeparator key={`${item.key}-separator`} />, item]
        : [item],
  );

  return (
    <FormattingToolbar {...props}>
      {items}
      <ToolbarSeparator key="thesaurus-separator" />
      <ThesaurusToolbarButton key="thesaurusButton" />
    </FormattingToolbar>
  );
}

export function EditorFormattingToolbar() {
  return (
    <EditorFormattingToolbarController
      formattingToolbar={GroupedFormattingToolbar}
    />
  );
}
