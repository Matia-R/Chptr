"use client";

import { filterSuggestionItems } from "@blocknote/core";
import {
  SuggestionMenuController,
  elementOverflow,
  getDefaultReactSlashMenuItems,
  useBlockNoteEditor,
  useDictionary,
  type DefaultReactSuggestionItem,
  type SuggestionMenuProps,
} from "@blocknote/react";
import { Loader2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";

import { formatShortcut } from "~/lib/keyboard-shortcuts";
import { cn } from "~/lib/utils";

/**
 * BlockNote's slash menu with Chptr's menu styling. BlockNote still owns the
 * items, filtering, positioning, keyboard navigation and execution.
 */
export function EditorSlashMenu() {
  const editor = useBlockNoteEditor();
  const getItems = useCallback(
    async (query: string) =>
      filterSuggestionItems(getDefaultReactSlashMenuItems(editor), query),
    [editor],
  );

  return (
    <SuggestionMenuController
      triggerCharacter="/"
      getItems={getItems}
      suggestionMenuComponent={SlashMenu}
    />
  );
}

function SlashMenu({
  items,
  loadingState,
  selectedIndex,
  onItemClick,
}: SuggestionMenuProps<DefaultReactSuggestionItem>) {
  const dictionary = useDictionary();
  // BlockNote keeps the selected index internally, so hovering can't move it.
  // Hover gets a fainter tint, and only after the pointer actually moves, so a
  // resting cursor doesn't look like a second selection during keyboard use.
  const [pointerActive, setPointerActive] = useState(false);

  useEffect(() => {
    setPointerActive(false);
  }, [selectedIndex]);

  const isLoading =
    loadingState === "loading-initial" || loadingState === "loading";
  let currentGroup: string | undefined;

  return (
    <div
      id="bn-suggestion-menu"
      role="listbox"
      data-pointer-active={pointerActive || undefined}
      onPointerMove={(event) => {
        if (!pointerActive && (event.movementX || event.movementY)) {
          setPointerActive(true);
        }
      }}
      className="bn-suggestion-menu group/menu z-50 flex w-[21.5rem] max-w-[calc(100vw-1rem)] flex-col gap-0.5 overflow-y-auto scroll-py-2 rounded-lg bg-sidebar p-2 text-popover-foreground shadow-md"
    >
      {items.map((item, index) => {
        const groupLabel =
          item.group !== currentGroup ? (currentGroup = item.group) : undefined;

        return (
          <Fragment key={item.title}>
            {groupLabel && (
              <div className="px-2.5 pb-1 pt-2.5 text-xs font-medium text-muted-foreground first:pt-1">
                {groupLabel}
              </div>
            )}
            <SlashMenuItem
              item={item}
              id={`bn-suggestion-menu-item-${index}`}
              isSelected={index === selectedIndex}
              onClick={() => onItemClick?.(item)}
            />
          </Fragment>
        );
      })}

      {items.length === 0 && loadingState !== "loading-initial" && (
        <div className="px-2.5 py-2 text-sm text-muted-foreground">
          {dictionary.suggestion_menu.no_items_title}
        </div>
      )}

      {isLoading && (
        <Loader2 className="mx-auto my-1 size-4 animate-spin text-muted-foreground" />
      )}
    </div>
  );
}

function SlashMenuItem({
  item,
  id,
  isSelected,
  onClick,
}: {
  item: DefaultReactSuggestionItem;
  id: string;
  isSelected: boolean;
  onClick: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    const menu = element?.closest<HTMLElement>(".bn-suggestion-menu");
    if (!isSelected || !element || !menu) return;

    const overflow = elementOverflow(element, menu);
    if (overflow === "top") element.scrollIntoView(true);
    else if (overflow === "bottom") element.scrollIntoView(false);
  }, [isSelected]);

  return (
    <div
      ref={ref}
      id={id}
      role="option"
      aria-selected={isSelected || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        "flex cursor-pointer select-none items-center gap-3 rounded-sm px-2.5 py-2 transition-colors",
        isSelected
          ? "bg-sidebar-accent"
          : "group-data-[pointer-active]/menu:hover:bg-sidebar-accent/50",
      )}
    >
      {item.icon && (
        <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
          {item.icon}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium">{item.title}</span>
        {item.subtext && (
          <span className="truncate text-xs text-muted-foreground">
            {item.subtext}
          </span>
        )}
      </span>
      {item.badge && (
        <span className="shrink-0 whitespace-nowrap pl-2 text-[11px] text-muted-foreground">
          {formatShortcut(item.badge)}
        </span>
      )}
    </div>
  );
}
