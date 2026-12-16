import { flushSync } from "react-dom";

import { MOBILE_DRAWER_KEYBOARD_SHELL_EXTRA_PX } from "./constants";
import { suppressSafariInputScroll } from "./prevent-page-scroll";

/**
 * Run state updates that mount a keyboard field inside the current user
 * gesture. Required for iOS Safari to open the software keyboard — deferred
 * focus (useEffect / rAF / animation complete) will not.
 */
export function runWithMobileDrawerOpenSync(update: () => void) {
  flushSync(update);
}

/** Clear Vaul inline styles applied while the keyboard was open. */
export function resetMobileDrawerKeyboardStyles() {
  const drawer = document.querySelector("[data-vaul-drawer]");
  if (!(drawer instanceof HTMLElement)) return;
  drawer.style.removeProperty("bottom");
  drawer.style.removeProperty("height");
  drawer.style.removeProperty("top");
}

/** Run after the software keyboard has dismissed (iOS visual viewport). */
export function waitForMobileDrawerKeyboardDismiss(callback: () => void) {
  const viewport = window.visualViewport;
  const fallbackMs = 400;

  const finish = () => {
    callback();
  };

  if (!viewport) {
    window.setTimeout(finish, fallbackMs);
    return;
  }

  const keyboardLikelyOpen = () => viewport.height < window.innerHeight * 0.85;

  if (!keyboardLikelyOpen()) {
    finish();
    return;
  }

  let done = false;
  const complete = () => {
    if (done) return;
    done = true;
    viewport.removeEventListener("resize", onResize);
    finish();
  };

  const onResize = () => {
    if (!keyboardLikelyOpen()) {
      complete();
    }
  };

  viewport.addEventListener("resize", onResize);
  window.setTimeout(complete, fallbackMs);
}

/** Nudge the Vaul drawer taller when the keyboard is open. */
export function applyMobileDrawerKeyboardInset(
  extraPx = MOBILE_DRAWER_KEYBOARD_SHELL_EXTRA_PX,
) {
  const drawer = document.querySelector("[data-vaul-drawer]");
  const viewport = window.visualViewport;
  if (!(drawer instanceof HTMLElement) || !viewport) return;

  const keyboardOpen = viewport.height < window.innerHeight * 0.85;
  if (!keyboardOpen) return;

  const targetHeight = viewport.height + extraPx;
  if (drawer.getBoundingClientRect().height < targetHeight - 1) {
    drawer.style.height = `${targetHeight}px`;
  }
}

export function focusMobileDrawerInput(
  input: HTMLInputElement | HTMLTextAreaElement | null,
) {
  if (!input) return;
  // Park the field off-screen before focus so Safari does not pan the page
  // (preventScroll alone is not enough on iOS).
  suppressSafariInputScroll(input);
  try {
    input.focus({ preventScroll: true });
    if (input instanceof HTMLInputElement) {
      const end = input.value.length;
      input.setSelectionRange(end, end);
    }
  } catch {
    input.focus({ preventScroll: true });
  }
}
