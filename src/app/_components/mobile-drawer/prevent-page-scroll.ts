/**
 * Stop iOS Safari from panning the page when a drawer input is focused.
 *
 * MobileMenuDrawer sets Vaul `repositionInputs={false}` so we own keyboard
 * sizing via `bottom` / `maxHeight`. That also disables Vaul's bundled
 * React Aria `preventScrollMobileSafari`, which is what normally stops the
 * visual-viewport pan that slides the document under the sheet.
 *
 * Adapted from @react-aria/overlays (also vendored by vaul). We keep their
 * touch + focus tricks, but never scroll the window / document into view —
 * the sheet lifts itself above the keyboard.
 */

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "range",
  "color",
  "file",
  "image",
  "button",
  "submit",
  "reset",
]);

function isScrollable(node: Element) {
  const style = window.getComputedStyle(node);
  return /(auto|scroll)/.test(style.overflow + style.overflowX + style.overflowY);
}

function getScrollParent(node: Element | null): Element {
  let current: Element | null = node;
  if (current && isScrollable(current)) {
    current = current.parentElement;
  }
  while (current && !isScrollable(current)) {
    current = current.parentElement;
  }
  return current ?? document.scrollingElement ?? document.documentElement;
}

function isTextInput(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target.isContentEditable) return true;
  return (
    target instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(target.type)
  );
}

function addEvent<K extends keyof DocumentEventMap>(
  target: Document,
  event: K,
  handler: (event: DocumentEventMap[K]) => void,
  options?: AddEventListenerOptions | boolean,
) {
  target.addEventListener(event, handler as EventListener, options);
  return () =>
    target.removeEventListener(event, handler as EventListener, options);
}

function addWindowEvent<K extends keyof WindowEventMap>(
  event: K,
  handler: (event: WindowEventMap[K]) => void,
  options?: AddEventListenerOptions | boolean,
) {
  window.addEventListener(event, handler as EventListener, options);
  return () =>
    window.removeEventListener(event, handler as EventListener, options);
}

/**
 * Briefly park the focused field off-screen so Safari does not pan the visual
 * viewport to center it. Clear on the next frame after focus.
 */
export function suppressSafariInputScroll(input: HTMLElement) {
  input.style.transform = "translateY(-2000px)";
  const schedule =
    typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : (cb: () => void) => setTimeout(cb, 0);
  schedule(() => {
    input.style.transform = "";
  });
}

/**
 * Lock page panning for the lifetime of an open drawer overlay.
 * Nested scroll inside `[data-vaul-drawer]` (and other overflow containers)
 * still works; window / document scrolling does not.
 */
export function lockMobileDrawerPageScroll() {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof window.scrollTo !== "function" ||
    typeof window.addEventListener !== "function" ||
    typeof document.addEventListener !== "function"
  ) {
    return () => undefined;
  }

  let scrollable: Element | null = null;
  let lastY = 0;

  const onTouchStart = (event: TouchEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    scrollable = getScrollParent(target);
    if (
      scrollable === document.documentElement ||
      scrollable === document.body
    ) {
      scrollable = null;
      return;
    }
    lastY = event.changedTouches[0]?.pageY ?? 0;
  };

  const onTouchMove = (event: TouchEvent) => {
    if (
      !scrollable ||
      scrollable === document.documentElement ||
      scrollable === document.body
    ) {
      event.preventDefault();
      return;
    }

    const y = event.changedTouches[0]?.pageY ?? lastY;
    const scrollTop = (scrollable as HTMLElement).scrollTop;
    const bottom =
      (scrollable as HTMLElement).scrollHeight -
      (scrollable as HTMLElement).clientHeight;

    if (bottom > 0) {
      if ((scrollTop <= 0 && y > lastY) || (scrollTop >= bottom && y < lastY)) {
        event.preventDefault();
      }
    }
    lastY = y;
  };

  const onTouchEnd = (event: TouchEvent) => {
    const target = event.target;
    if (!isTextInput(target) || target === document.activeElement) return;

    event.preventDefault();
    suppressSafariInputScroll(target);
    target.focus({ preventScroll: true });
  };

  const onFocus = (event: FocusEvent) => {
    const target = event.target;
    if (!isTextInput(target)) return;
    // Covers programmatic focus (search autofocus) and keyboard next/prev.
    suppressSafariInputScroll(target);
  };

  const onWindowScroll = () => {
    window.scrollTo(0, 0);
  };

  const onVisualViewportScroll = () => {
    // Last resort if Safari still pans the visual viewport.
    window.scrollTo(0, 0);
  };

  window.scrollTo(0, 0);

  const viewport = window.visualViewport;
  const removeEvents = [
    addEvent(document, "touchstart", onTouchStart, {
      passive: false,
      capture: true,
    }),
    addEvent(document, "touchmove", onTouchMove, {
      passive: false,
      capture: true,
    }),
    addEvent(document, "touchend", onTouchEnd, {
      passive: false,
      capture: true,
    }),
    addEvent(document, "focus", onFocus, true),
    addWindowEvent("scroll", onWindowScroll),
  ];

  if (viewport) {
    viewport.addEventListener("scroll", onVisualViewportScroll);
    removeEvents.push(() =>
      viewport.removeEventListener("scroll", onVisualViewportScroll),
    );
  }

  return () => {
    for (const remove of removeEvents) remove();
  };
}
