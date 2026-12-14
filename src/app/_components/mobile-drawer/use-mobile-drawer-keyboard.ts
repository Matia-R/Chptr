"use client";

import { useEffect, useState, type CSSProperties } from "react";

export type DrawerKeyboardStyle = CSSProperties & {
  "--mobile-keyboard-offset"?: string;
};

export type MobileDrawerKeyboardOptions = {
  /**
   * When the keyboard is open, stretch the sheet to the visual viewport so
   * its background reaches the keyboard. The underlay then continues that
   * color behind the keyboard and Safari's URL field. Short field sheets
   * leave this off and stay content-sized.
   */
  fillToKeyboard?: boolean;
};

/**
 * Keeps a bottom drawer pinned above the software keyboard, and caps its height
 * to the visual viewport so long content stays reachable while typing.
 */
export function useMobileDrawerKeyboardOffset(
  open: boolean,
  options: MobileDrawerKeyboardOptions = {},
) {
  const fillToKeyboard = options.fillToKeyboard === true;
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

  const filledHeight =
    fillToKeyboard && keyboardOffset > 0 && visualViewportHeight
      ? `${Math.round(visualViewportHeight) - 16}px`
      : undefined;

  const drawerStyle: DrawerKeyboardStyle = {
    bottom: `${keyboardOffset}px`,
    maxHeight: visualViewportHeight
      ? `calc(${visualViewportHeight}px - 16px)`
      : "calc(100dvh - 16px)",
    // `mt-24` on a tall sheet fights the keyboard offset on iOS and leaves a
    // gap above the keyboard. Filling drops that margin so the surface meets
    // the underlay.
    ...(filledHeight ? { height: filledHeight, marginTop: 0 } : {}),
    "--mobile-keyboard-offset": `${keyboardOffset}px`,
  };

  return { keyboardOffset, drawerStyle };
}
