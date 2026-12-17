import { useSyncExternalStore } from "react";

const MOBILE_BREAKPOINT = 768;
const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

/**
 * Viewport below the `md` breakpoint. Reads `matchMedia` during render
 * (and again in a layout sync if SSR hydrated as desktop) so mobile header
 * chrome does not paint the desktop Popover/Dropdown tree first.
 */
export function useIsMobile() {
  return useSyncExternalStore(
    subscribeToMobileBreakpoint,
    getMobileBreakpointSnapshot,
    getServerMobileBreakpointSnapshot,
  );
}

function subscribeToMobileBreakpoint(onStoreChange: () => void) {
  const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
  mql.addEventListener("change", onStoreChange);
  return () => mql.removeEventListener("change", onStoreChange);
}

function getMobileBreakpointSnapshot() {
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

/** SSR / hydration default: desktop. Client corrects before paint via layout sync. */
function getServerMobileBreakpointSnapshot() {
  return false;
}
