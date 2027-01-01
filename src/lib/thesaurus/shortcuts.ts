import { isApplePlatform } from "../keyboard-shortcuts.ts";

export type ThesaurusCycleDirection = 1 | -1;

export function thesaurusShortcutLabels(apple = isApplePlatform()): {
  next: string;
  previous: string;
} {
  return apple
    ? { next: "Alt-Tab", previous: "Alt-Shift-Tab" }
    : { next: "Mod-Shift-.", previous: "Mod-Shift-," };
}

export function matchThesaurusShortcut(
  event: KeyboardEvent,
  apple = isApplePlatform(),
): ThesaurusCycleDirection | 0 {
  if (event.isComposing || event.key === "Process") return 0;

  if (apple) {
    if (!event.altKey || event.metaKey || event.ctrlKey) return 0;
    if (event.key !== "Tab") return 0;
    return event.shiftKey ? -1 : 1;
  }

  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) {
    return 0;
  }
  if (event.code === "Period" || event.key === "." || event.key === ">") {
    return 1;
  }
  if (event.code === "Comma" || event.key === "," || event.key === "<") {
    return -1;
  }
  return 0;
}
