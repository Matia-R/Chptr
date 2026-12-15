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

/** Treat the software keyboard as open above this inset. */
const KEYBOARD_OPEN_PX = 120;

/**
 * Pre-keyboard stand-in for the post-keyboard visual viewport. On phones the
 * keyboard claims about half the layout viewport, so 50dvh matches the final
 * sheet height closely enough to avoid a mid-open snap.
 */
const ANTICIPATED_KEYBOARD_MAX_HEIGHT = "min(38rem, 50dvh)";

/**
 * Written while a keyboard drawer is open. CSS counter-translates the app
 * shell by this amount so iOS Safari's visual-viewport pan does not drag the
 * document underneath the portaled drawer (see globals.css).
 */
export const VISUAL_VIEWPORT_OFFSET_TOP_VAR = "--visual-viewport-offset-top";

function syncVisualViewportOffsetTop(offsetTop: number) {
  document.documentElement.style.setProperty(
    VISUAL_VIEWPORT_OFFSET_TOP_VAR,
    `${Math.max(0, Math.round(offsetTop))}px`,
  );
}

function clearVisualViewportOffsetTop() {
  document.documentElement.style.removeProperty(VISUAL_VIEWPORT_OFFSET_TOP_VAR);
}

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
      clearVisualViewportOffsetTop();
      return;
    }

    const viewport = window.visualViewport;

    if (!viewport) {
      clearVisualViewportOffsetTop();
      return;
    }

    const updateViewport = () => {
      const nextKeyboardOffset = Math.max(
        0,
        Math.round(window.innerHeight - viewport.height - viewport.offsetTop),
      );

      setKeyboardOffset(nextKeyboardOffset);
      setVisualViewportHeight(viewport.height);
      // Cancel Safari's keyboard pan on the app shell (drawer is portaled out).
      syncVisualViewportOffsetTop(viewport.offsetTop);
    };

    updateViewport();

    viewport.addEventListener("resize", updateViewport);
    viewport.addEventListener("scroll", updateViewport);

    return () => {
      viewport.removeEventListener("resize", updateViewport);
      viewport.removeEventListener("scroll", updateViewport);
      clearVisualViewportOffsetTop();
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

  // Fill only the region behind the keyboard — no extra lip into the sheet.
  const underlayHeight = keyboardOpen ? keyboardOffset : 0;

  return {
    keyboardOffset,
    keyboardOpen,
    underlayHeight,
    drawerStyle,
  };
}
