"use client";

import { useLayoutEffect, useState, type CSSProperties } from "react";

export type DrawerKeyboardStyle = CSSProperties & {
  "--mobile-keyboard-offset"?: string;
  "--mobile-drawer-max-height"?: string;
};

/**
 * iOS 26 Safari colors the strip behind its URL field from the fixed element at
 * the bottom of the visual viewport (WebKit `fixedContainerEdges`). A sheet at
 * ≥90% of that height is treated as viewport-sized and keeps the previous page
 * tint. Short field drawers stay under that line and update the tint; the tall
 * search sheet does not unless we cap it.
 */
export const MOBILE_DRAWER_KEYBOARD_MAX_HEIGHT_RATIO = 0.85;

/**
 * Extra underlay into the visual viewport so a solid `bg-sidebar` layer sits
 * under Safari's URL field. Without this, hit-testing at the vv bottom lands on
 * list rows inside a tall sheet and Safari keeps the page color.
 */
export const MOBILE_DRAWER_KEYBOARD_CHROME_LIP_PX = 72;

/**
 * Keeps a bottom drawer pinned above the software keyboard, and caps its height
 * to the visual viewport so long content stays reachable while typing.
 */
export function useMobileDrawerKeyboardOffset(open: boolean) {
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

  const keyboardOpen = keyboardOffset > 0;

  let maxHeight = "calc(100dvh - 16px)";
  if (visualViewportHeight) {
    maxHeight = keyboardOpen
      ? `${Math.floor(
          Math.min(
            visualViewportHeight - 16,
            visualViewportHeight * MOBILE_DRAWER_KEYBOARD_MAX_HEIGHT_RATIO,
          ),
        )}px`
      : `calc(${visualViewportHeight}px - 16px)`;
  }

  const drawerStyle: DrawerKeyboardStyle = {
    bottom: `${keyboardOffset}px`,
    maxHeight,
    // Tall sheets: `mt-24` can leave a gap above the keyboard on iOS once the
    // sheet is capped to the visual viewport. Field editors stay short enough.
    ...(keyboardOpen ? { marginTop: 0 } : {}),
    "--mobile-keyboard-offset": `${keyboardOffset}px`,
    "--mobile-drawer-max-height": maxHeight,
  };

  const underlayHeight = keyboardOpen
    ? keyboardOffset + MOBILE_DRAWER_KEYBOARD_CHROME_LIP_PX
    : 0;

  return { keyboardOffset, underlayHeight, drawerStyle };
}
