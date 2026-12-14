/**
 * BlockNote freezes the formatting toolbar as HTML while it fades out. Its
 * shadcn menus are not portaled, so open dropdowns / selects / popovers are
 * part of that DOM. Cloning them with `data-state="open"` re-runs enter
 * animations and they flash back open during the close. Remove those overlays
 * from the snapshot so only the toolbar chrome fades.
 */
export function getClosingToolbarHtml(toolbarRoot: HTMLElement): string {
  const clone = toolbarRoot.cloneNode(true) as HTMLElement;
  clone
    .querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"]')
    .forEach((el) => el.remove());
  return clone.innerHTML;
}
