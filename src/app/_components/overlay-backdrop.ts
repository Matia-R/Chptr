import { cn } from "~/lib/utils";
import { lockMobileDrawerPageScroll } from "~/app/_components/mobile-drawer/prevent-page-scroll";

/** Solid scrim — no enter opacity animation (Vaul overlay stays invisible with fade-in-0). */
export const drawerOverlayClass = cn(
  "drawer-scrim fixed inset-0 z-40 bg-black/80",
);

/** Dialog/sheet scrim — frosted glass. Radix drives data-state reliably for fade. */
export const dialogOverlayClass = cn(
  "overlay-backdrop fixed inset-0 z-50",
  "bg-black/30 backdrop-blur-sm",
  "data-[state=open]:animate-in data-[state=closed]:animate-out",
  "data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
  "duration-200",
);

type ThemeColorScheme = "light" | "dark" | "default";

const DEFAULT_THEME_COLORS: Record<ThemeColorScheme, string> = {
  light: "#ffffff",
  dark: "#1a1a1a",
  default: "#ffffff",
};

/** Matches `bg-sidebar` / --sidebar-background (30 14% 97% / 0 0% 14%). */
const SIDEBAR_THEME_COLORS: Record<ThemeColorScheme, string> = {
  light: "#f8f7f6",
  dark: "#242424",
  default: "#f8f7f6",
};

/** Match sidebar while a drawer is open so iOS 26 bottom URL chrome can too. */
const OVERLAY_THEME_COLORS: Record<ThemeColorScheme, string> = {
  light: "#f8f7f6",
  dark: "#242424",
  default: "#f8f7f6",
};

function getThemeColorScheme(meta: HTMLMetaElement): ThemeColorScheme {
  const media = meta.media;
  if (media.includes("dark")) return "dark";
  if (media.includes("light")) return "light";
  return "default";
}

function forEachThemeColorMeta(
  apply: (meta: HTMLMetaElement, scheme: ThemeColorScheme) => void,
) {
  const metas = document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );

  if (metas.length === 0) {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
    apply(
      meta,
      document.documentElement.classList.contains("dark") ? "dark" : "light",
    );
    return;
  }

  metas.forEach((meta) => {
    apply(meta, getThemeColorScheme(meta));
  });
}

function activeThemeScheme(): Exclude<ThemeColorScheme, "default"> {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * Safari often ignores content updates on media-conditioned theme-color metas.
 * Keep those in sync, and also stamp a media-less meta Safari reliably repaints.
 */
function setThemeColors(colors: Record<ThemeColorScheme, string>) {
  forEachThemeColorMeta((meta, scheme) => {
    meta.content =
      scheme === "default" ? colors[activeThemeScheme()] : colors[scheme];
  });

  let active = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]:not([media])',
  );

  if (!active) {
    active = document.createElement("meta");
    active.name = "theme-color";
    document.head.appendChild(active);
  }

  active.content = colors[activeThemeScheme()];
}

function restingThemeColors(): Record<ThemeColorScheme, string> {
  return document.documentElement.dataset.surfaceChrome === "sidebar"
    ? SIDEBAR_THEME_COLORS
    : DEFAULT_THEME_COLORS;
}

function setDefaultThemeColors() {
  setThemeColors(restingThemeColors());
}

function setOverlayThemeColors() {
  setThemeColors(OVERLAY_THEME_COLORS);
}

function isOverlayDimmed() {
  return (
    document.documentElement.hasAttribute("data-drawer-overlay") ||
    document.body.hasAttribute("data-scroll-locked")
  );
}

function clearOverlayChrome() {
  if (isOverlayDimmed()) return;

  delete document.documentElement.dataset.overlayOpen;
  delete document.documentElement.dataset.drawerChromeSampler;
  setDefaultThemeColors();
}

/**
 * Resting safe-area chrome for surfaces that aren't `bg-background`.
 * Landing pages use "sidebar" so iOS Safari matches `bg-sidebar`.
 */
export function setSurfaceChrome(surface: "sidebar" | null) {
  const html = document.documentElement;
  if (surface) {
    html.dataset.surfaceChrome = surface;
  } else {
    delete html.dataset.surfaceChrome;
  }
  refreshOverlayChrome();
}

/** Drive iOS safe-area chrome — instant snap, separate from scrim opacity. */
export function refreshOverlayChrome() {
  const html = document.documentElement;

  if (isOverlayDimmed()) {
    html.dataset.overlayOpen = "";
    setOverlayThemeColors();
    return;
  }

  clearOverlayChrome();
}

export type SetOverlayOpenOptions = {
  /**
   * iOS 26 status-bar chrome sampler (fixed top strip + transparent header).
   * Defaults to true for drawers; set false to skip.
   */
  chromeSampler?: boolean;
};

/**
 * How many open drawers currently claim the scrim / Safari chrome. Closing the
 * mobile nav while opening search must not clear these — a single boolean was
 * wiping the command sheet's chrome and left Safari sampling the page behind
 * the keyboard until the next layout settle.
 */
let overlayLocks = 0;
let chromeSamplerLocks = 0;
let releaseAppScrollFreeze: (() => void) | null = null;
let releasePageScrollLock: (() => void) | null = null;

/**
 * Keep the document scroll position frozen while a drawer is open. Overflow
 * hidden alone does not stop iOS from mutating scrollTop when focusing an
 * input in a portaled sheet.
 */
function freezeAppScrollRoot() {
  const root = document.querySelector("[data-app-scroll-root]");
  // Duck-type so Node test fixtures (no DOM globals) can still exercise chrome.
  if (
    !root ||
    typeof root !== "object" ||
    !("scrollTop" in root) ||
    typeof (root as HTMLElement).addEventListener !== "function" ||
    typeof (root as HTMLElement).removeEventListener !== "function"
  ) {
    return () => undefined;
  }

  const scrollRoot = root as HTMLElement;
  const scrollTop = scrollRoot.scrollTop;
  const onScroll = () => {
    if (scrollRoot.scrollTop !== scrollTop) {
      scrollRoot.scrollTop = scrollTop;
    }
  };

  scrollRoot.addEventListener("scroll", onScroll);
  return () => {
    scrollRoot.removeEventListener("scroll", onScroll);
    scrollRoot.scrollTop = scrollTop;
  };
}

function syncDocumentScrollLocks() {
  if (overlayLocks > 0) {
    if (!releaseAppScrollFreeze) {
      releaseAppScrollFreeze = freezeAppScrollRoot();
    }
    if (!releasePageScrollLock) {
      releasePageScrollLock = lockMobileDrawerPageScroll();
    }
    return;
  }

  releaseAppScrollFreeze?.();
  releaseAppScrollFreeze = null;
  releasePageScrollLock?.();
  releasePageScrollLock = null;
}

function syncOverlayDom() {
  const html = document.documentElement;

  if (overlayLocks > 0) {
    html.dataset.drawerOverlay = "";
  } else {
    delete html.dataset.drawerOverlay;
  }

  if (chromeSamplerLocks > 0) {
    html.dataset.drawerChromeSampler = "";
  } else {
    delete html.dataset.drawerChromeSampler;
  }

  syncDocumentScrollLocks();
  refreshOverlayChrome();
}

export function setOverlayOpen(
  open: boolean,
  options: SetOverlayOpenOptions = {},
) {
  const chromeSampler = options.chromeSampler !== false;

  if (open) {
    overlayLocks += 1;
    if (chromeSampler) chromeSamplerLocks += 1;
  } else {
    overlayLocks = Math.max(0, overlayLocks - 1);
    if (chromeSampler) {
      chromeSamplerLocks = Math.max(0, chromeSamplerLocks - 1);
    }
  }

  syncOverlayDom();
}
