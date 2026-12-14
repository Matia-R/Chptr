"use client";

import { useEffect, useState, type CSSProperties } from "react";

export type DrawerKeyboardStyle = CSSProperties & {
  "--mobile-keyboard-offset"?: string;
  "--mobile-drawer-max-height"?: string;
};

/**
 * iOS 26 Safari tints the strip behind its URL field from the fixed element at
 * the bottom edge, but only when that element is under 90% of the visible
 * height (WebKit `LocalFrameView::fixedContainerEdges`). Taller, it counts as
 * viewport-sized and Safari keeps an older tint, which shows as a white band
 * between the sheet and the keyboard. The keyboard shrinks the visible height,
 * so a sheet that fits with the keyboard closed can cross the line once it
 * opens. Stay well under it.
 */
export const MOBILE_DRAWER_KEYBOARD_MAX_HEIGHT_RATIO = 0.8;

/**
 * Keeps a bottom drawer pinned above the software keyboard, and caps its height
 * to the visual viewport so long content stays reachable while typing.
 */
export function useMobileDrawerKeyboardOffset(open: boolean) {
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const [visualViewportHeight, setVisualViewportHeight] = useState<
    number | null
  >(null);

  useEffect(() => {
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
        window.innerHeight - viewport.height - viewport.offsetTop,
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

  let maxHeight = "calc(100dvh - 16px)";
  if (visualViewportHeight) {
    maxHeight =
      keyboardOffset > 0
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
    "--mobile-keyboard-offset": `${keyboardOffset}px`,
    "--mobile-drawer-max-height": maxHeight,
  };

  return { keyboardOffset, drawerStyle };
}
