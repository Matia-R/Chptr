"use client";

import { useLayoutEffect, useState, type CSSProperties } from "react";

export type DrawerKeyboardStyle = CSSProperties & {
  "--mobile-keyboard-offset"?: string;
  "--mobile-drawer-max-height"?: string;
};

export type MobileDrawerKeyboardOptions = {
  /**
   * Search always focuses an input, so size for a keyboard-open viewport from
   * the first frame. Avoids opening tall then snapping shorter when the
   * keyboard reports.
   */
  anticipateKeyboard?: boolean;
};

/**
 * Thin solid strip at the visual-viewport bottom for Safari chrome sampling.
 * Keep this small — matching padding eats list space. Document/overlay surface
 * color does the heavy lifting for the URL-field tint.
 */
export const MOBILE_DRAWER_KEYBOARD_CHROME_LIP_PX = 24;

/** Treat the software keyboard as open above this inset. */
const KEYBOARD_OPEN_PX = 120;

/**
 * Pre-keyboard stand-in for the post-keyboard visual viewport. On phones the
 * keyboard claims about half the layout viewport, so 50dvh matches the final
 * sheet height closely enough to avoid a mid-open snap.
 */
const ANTICIPATED_KEYBOARD_MAX_HEIGHT = "min(38rem, 50dvh)";

/**
 * Keeps a bottom drawer pinned above the software keyboard, and caps its height
 * to the visual viewport so long content stays reachable while typing.
 */
export function useMobileDrawerKeyboardOffset(
  open: boolean,
  options: MobileDrawerKeyboardOptions = {},
) {
  const anticipateKeyboard = options.anticipateKeyboard === true;
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const [visualViewportHeight, setVisualViewportHeight] = useState<
    number | null
  >(null);

  // Layout effect: apply the offset before paint so Safari's first chrome
  // sample already sees the lifted sheet + underlay, not a full-height sheet.
  useLayoutEffect(() => {
    if (!open) {
      setKeyboardOffset(0);
      setVisualViewportHeight(null);
      return;
    }

    const viewport = window.visualViewport;

    if (!viewport) return;

    const updateViewport = () => {
      const nextKeyboardOffset = Math.max(
        0,
        Math.round(window.innerHeight - viewport.height - viewport.offsetTop),
      );

      setKeyboardOffset(nextKeyboardOffset);
      setVisualViewportHeight(viewport.height);
    };

    updateViewport();

    viewport.addEventListener("resize", updateViewport);
    viewport.addEventListener("scroll", updateViewport);

    return () => {
      viewport.removeEventListener("resize", updateViewport);
      viewport.removeEventListener("scroll", updateViewport);
    };
  }, [open]);

  const keyboardOpen = keyboardOffset >= KEYBOARD_OPEN_PX;
  const awaitingKeyboard = anticipateKeyboard && open && !keyboardOpen;

  let maxHeight = "calc(100dvh - 16px)";
  if (keyboardOpen && visualViewportHeight) {
    // Full visual viewport — document surface color handles Safari chrome.
    maxHeight = `${Math.floor(visualViewportHeight - 16)}px`;
  } else if (awaitingKeyboard) {
    maxHeight = ANTICIPATED_KEYBOARD_MAX_HEIGHT;
  } else if (visualViewportHeight) {
    maxHeight = `calc(${visualViewportHeight}px - 16px)`;
  }

  const drawerStyle: DrawerKeyboardStyle = {
    bottom: `${keyboardOffset}px`,
    maxHeight,
    // Tall sheets: drop `mt-24` whenever we expect / have a keyboard so the
    // first frame and the settled frame share the same top edge.
    ...(anticipateKeyboard || keyboardOpen ? { marginTop: 0 } : {}),
    "--mobile-keyboard-offset": `${keyboardOffset}px`,
    "--mobile-drawer-max-height": maxHeight,
  };

  const underlayHeight = keyboardOpen
    ? keyboardOffset + MOBILE_DRAWER_KEYBOARD_CHROME_LIP_PX
    : 0;

  // Reserve lip space from the first frame when we know the keyboard is coming.
  const chromeLipHeight =
    anticipateKeyboard && open
      ? MOBILE_DRAWER_KEYBOARD_CHROME_LIP_PX
      : keyboardOpen
        ? MOBILE_DRAWER_KEYBOARD_CHROME_LIP_PX
        : 0;

  return {
    keyboardOffset,
    keyboardOpen,
    underlayHeight,
    chromeLipHeight,
    drawerStyle,
  };
}
