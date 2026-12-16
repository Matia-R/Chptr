import assert from "node:assert/strict";
import { register } from "node:module";
import { describe, test, type TestContext } from "node:test";
import { createElement, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

// Node's test runner strips TypeScript but doesn't resolve Next's aliases or
// transform JSX. Bridge those two features for the drawer modules under test.
const loader = `
  import { readFileSync, existsSync } from "node:fs";
  import ts from ${JSON.stringify(import.meta.resolve("typescript"))};

  const src = ${JSON.stringify(new URL("../", import.meta.url).href)};

  export function resolve(specifier, context, next) {
    const url = specifier.startsWith("~/") ? new URL(specifier.slice(2), src)
      : context.parentURL?.startsWith(src) && specifier.startsWith(".")
        ? new URL(specifier, context.parentURL) : null;

    if (url) {
      for (const extension of [".ts", ".tsx"]) {
        const candidate = new URL(url.href + extension);
        if (existsSync(candidate)) return next(candidate.href, context);
      }
    }
    return next(specifier, context);
  }

  export function load(url, context, next) {
    if (url.startsWith(src) && url.endsWith(".tsx")) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
          compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
        }).outputText,
      };
    }
    return next(url, context);
  }
`;
register(`data:text/javascript,${encodeURIComponent(loader)}`);

const { setOverlayOpen, setSurfaceChrome, refreshOverlayChrome } = await import(
  "../app/_components/overlay-backdrop.ts"
);
const { Drawer } = await import("../app/_components/drawer.tsx");
const { MobileDrawerScreenHeader } = await import(
  "../app/_components/mobile-drawer/mobile-drawer-screen-header.tsx"
);
const { useMobileDrawerKeyboardOffset } = await import(
  "../app/_components/mobile-drawer/use-mobile-drawer-keyboard.ts"
);
const {
  lockMobileDrawerPageScroll,
  suppressSafariInputScroll,
} = await import("../app/_components/mobile-drawer/prevent-page-scroll.ts");

function installGlobal(
  key: "window" | "document" | "HTMLElement",
  value: object,
) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  return () => {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  };
}

function chromeFixture(
  t: TestContext,
  { dark = false, conditioned = true } = {},
) {
  const dataset: Record<string, string> = {};
  const metas = conditioned
    ? [
        {
          name: "theme-color",
          media: "(prefers-color-scheme: light)",
          content: "",
        },
        {
          name: "theme-color",
          media: "(prefers-color-scheme: dark)",
          content: "",
        },
      ]
    : [];
  let scrollLocked = false;

  const document = Object.assign(new EventTarget(), {
    nodeType: 9,
    activeElement: null,
    documentElement: {
      dataset,
      hasAttribute: (name: string) => {
        assert.equal(name, "data-drawer-overlay");
        return "drawerOverlay" in dataset;
      },
      classList: { contains: (name: string) => name === "dark" && dark },
    },
    body: {
      hasAttribute: (name: string) => {
        assert.equal(name, "data-scroll-locked");
        return scrollLocked;
      },
    },
    head: { appendChild: (meta: (typeof metas)[number]) => metas.push(meta) },
    createElement: (name: string) => {
      assert.equal(name, "meta");
      return { name: "", media: "", content: "" };
    },
    querySelectorAll: () => metas.filter((meta) => meta.name === "theme-color"),
    querySelector: (selector: string) =>
      selector.startsWith("meta")
        ? metas.find((meta) => meta.name === "theme-color" && !meta.media)
        : null,
  });

  const restoreDocument = installGlobal("document", document);

  // Model the controlled drawers' paired acquire/release calls.
  const releases = new Set<() => void>();
  t.after(() => {
    try {
      for (const release of releases) release();
    } finally {
      restoreDocument();
    }
  });
  return {
    document,
    dataset,
    colors: () => metas.map((meta) => meta.content),
    lockScroll: (locked: boolean) => {
      scrollLocked = locked;
    },
    openDrawer(chromeSampler?: boolean) {
      const options = { chromeSampler };
      setOverlayOpen(true, options);
      const release = () => {
        if (releases.delete(release)) setOverlayOpen(false, options);
      };
      releases.add(release);
      return release;
    },
  };
}

describe("shared mobile drawer chrome", () => {
  test("keeps search chrome active after the navigation drawer closes", (t) => {
    const { dataset, colors, openDrawer } = chromeFixture(t, { dark: true });
    const closeNav = openDrawer(false);
    assert.equal(dataset.drawerOverlay, "");
    assert.equal(dataset.drawerChromeSampler, undefined);
    const closeSearch = openDrawer();

    closeNav();
    assert.equal(dataset.drawerOverlay, "");
    assert.equal(dataset.drawerChromeSampler, "");
    assert.equal(dataset.overlayOpen, "");
    assert.deepEqual(colors(), ["#f8f7f6", "#242424", "#242424"]);

    closeSearch();
    assert.deepEqual(dataset, {});
    assert.deepEqual(colors(), ["#ffffff", "#1a1a1a", "#1a1a1a"]);
  });

  test("keeps the scrim when only the drawer without a sampler remains", (t) => {
    const { dataset, colors, openDrawer } = chromeFixture(t, {
      conditioned: false,
    });
    const closeSearch = openDrawer();
    const closeOther = openDrawer(false);
    assert.equal(dataset.drawerChromeSampler, "");

    closeSearch();
    assert.equal(dataset.drawerOverlay, "");
    assert.equal(dataset.drawerChromeSampler, undefined);
    assert.equal(dataset.overlayOpen, "");
    assert.deepEqual(colors(), ["#f8f7f6"]);

    closeOther();
    assert.deepEqual(dataset, {});
    assert.deepEqual(colors(), ["#ffffff"]);
  });

  test("keeps the sampler until the final drawer claiming it closes", (t) => {
    const { dataset, openDrawer } = chromeFixture(t);
    const closeFirst = openDrawer();
    const closeSecond = openDrawer();

    closeFirst();
    assert.equal(dataset.drawerChromeSampler, "");
    closeSecond();
    assert.equal(dataset.drawerChromeSampler, undefined);
  });

  test("an extra close with no open drawer does not consume the next claim", (t) => {
    const { dataset, openDrawer } = chromeFixture(t);
    setOverlayOpen(false);
    const close = openDrawer();

    assert.equal(dataset.drawerOverlay, "");
    assert.equal(dataset.drawerChromeSampler, "");
    close();
    assert.deepEqual(dataset, {});
  });

  test("keeps overlay chrome while a scroll lock remains and restores sidebar chrome afterward", (t) => {
    const { dataset, colors, lockScroll, openDrawer } = chromeFixture(t);
    setSurfaceChrome("sidebar");
    const close = openDrawer();
    lockScroll(true);

    close();
    assert.equal(dataset.drawerOverlay, undefined);
    assert.equal(dataset.drawerChromeSampler, undefined);
    assert.equal(dataset.overlayOpen, "");

    lockScroll(false);
    refreshOverlayChrome();
    assert.deepEqual(dataset, { surfaceChrome: "sidebar" });
    assert.deepEqual(colors(), ["#f8f7f6", "#242424", "#f8f7f6"]);
  });

  test("freezes the app scroll root while a drawer overlay is open", (t) => {
    const listeners = new Map<string, Set<EventListener>>();
    const root = {
      scrollTop: 240,
      addEventListener(type: string, listener: EventListener) {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener(type: string, listener: EventListener) {
        listeners.get(type)?.delete(listener);
      },
    };

    const { openDrawer, document } = chromeFixture(t);
    const originalQuery = document.querySelector.bind(document);
    document.querySelector = ((selector: string) => {
      if (selector === "[data-app-scroll-root]") return root;
      return originalQuery(selector);
    }) as typeof document.querySelector;

    const close = openDrawer();
    assert.equal(listeners.get("scroll")?.size, 1);

    root.scrollTop = 12;
    for (const listener of listeners.get("scroll") ?? []) {
      listener(new Event("scroll"));
    }
    assert.equal(root.scrollTop, 240);

    close();
    assert.equal(listeners.get("scroll")?.size ?? 0, 0);
    assert.equal(root.scrollTop, 240);
  });
});

function renderHeader(props: Parameters<typeof MobileDrawerScreenHeader>[0]) {
  return renderToStaticMarkup(
    createElement(Drawer, null, createElement(MobileDrawerScreenHeader, props)),
  );
}

describe("mobile drawer screen header", () => {
  test("labels a headerless search drawer without adding a visible heading", () => {
    const markup = renderHeader({
      label: "Search",
      description: "Search documents or run a command",
    });
    assert.match(
      markup,
      /^<h2\b[^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>Search<\/h2>/,
    );
    assert.match(
      markup,
      /<p\b[^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>Search documents or run a command<\/p>/,
    );
  });

  test("uses a description as the fallback name without announcing it twice", () => {
    const markup = renderHeader({ description: "Quick actions" });
    assert.match(markup, /^<h2\b[^>]*>Quick actions<\/h2>$/);
  });

  test("keeps the visible title and subtitle when a title is supplied", () => {
    const markup = renderHeader({
      title: "Settings",
      label: "Fallback",
      subtitle: "Manage your account",
    });
    assert.match(markup, /<h2\b[^>]*>Settings<\/h2>/);
    assert.doesNotMatch(markup, /sr-only|Fallback/);
    assert.match(markup, /Manage your account/);
  });

  test("omits the heading entirely when no naming props are provided", () => {
    assert.equal(renderHeader({}), "");
  });
});

// These roots render no host elements, so only the event targets and owner
// document are needed to exercise React's real effect lifecycle.
function createEmptyRoot(document: EventTarget) {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    ownerDocument: document,
    tagName: "DIV",
  });
  return createRoot(container as unknown as HTMLElement);
}

test("controlled drawers release only their own chrome claims when closed or unmounted", (t) => {
  const { document, dataset } = chromeFixture(t);
  const restoreWindow = installGlobal(
    "window",
    Object.assign(new EventTarget(), {
      HTMLIFrameElement: class {},
      requestAnimationFrame: () => 0,
      location: { href: "https://example.test/documents" },
    }),
  );
  const restoreElement = installGlobal("HTMLElement", class {});
  const root = createEmptyRoot(document);

  function render(navOpen: boolean, searchOpen: boolean) {
    flushSync(() =>
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(Drawer, { open: navOpen, chromeSampler: false }),
          createElement(Drawer, { open: searchOpen }),
        ),
      ),
    );
  }

  try {
    render(true, false);
    assert.equal(dataset.drawerOverlay, "");
    assert.equal(dataset.drawerChromeSampler, undefined);
    render(true, true);
    render(false, true);
    assert.equal(dataset.drawerOverlay, "");
    assert.equal(dataset.drawerChromeSampler, "");
  } finally {
    try {
      flushSync(() => root.unmount());
    } finally {
      restoreElement();
      restoreWindow();
    }
  }
  assert.deepEqual(dataset, {});
});

class TestViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
}

function mountKeyboardProbe(t: TestContext, viewport?: TestViewport) {
  const document = Object.assign(new EventTarget(), {
    nodeType: 9,
    activeElement: null,
  });
  const restoreDocument = installGlobal("document", document);
  const restoreWindow = installGlobal("window", {
    innerHeight: 800,
    visualViewport: viewport,
    HTMLIFrameElement: class {},
  });
  const root = createEmptyRoot(document);
  let result: ReturnType<typeof useMobileDrawerKeyboardOffset>;
  let commits = 0;

  function Probe({
    open,
    anticipateKeyboard,
  }: {
    open: boolean;
    anticipateKeyboard: boolean;
  }) {
    result = useMobileDrawerKeyboardOffset(open, { anticipateKeyboard });
    commits++;
    return null;
  }

  t.after(() => {
    try {
      flushSync(() => root.unmount());
    } finally {
      restoreWindow();
      restoreDocument();
    }
  });

  return {
    render(open: boolean, anticipateKeyboard = false) {
      flushSync(() =>
        root.render(createElement(Probe, { open, anticipateKeyboard })),
      );
      return result;
    },
    viewportEvent(type: "resize" | "scroll") {
      flushSync(() => viewport?.dispatchEvent(new Event(type)));
      return result;
    },
    commits: () => commits,
  };
}

describe("mobile drawer page scroll lock", () => {
  test("parks a focused input off-screen before Safari can pan", (t) => {
    const frames: Array<() => void> = [];
    const restoreWindow = installGlobal("window", {
      requestAnimationFrame(cb: () => void) {
        frames.push(cb);
        return frames.length;
      },
    });
    t.after(restoreWindow);

    const input = { style: { transform: "" } };
    suppressSafariInputScroll(input as HTMLElement);
    assert.equal(input.style.transform, "translateY(-2000px)");
    assert.equal(frames.length, 1);
    frames[0]!();
    assert.equal(input.style.transform, "");
  });

  test("attaches page pan guards while a drawer overlay is open", (t) => {
    let scrollToCalls = 0;
    const document = Object.assign(new EventTarget(), {
      documentElement: {},
      body: {},
      scrollingElement: null,
    });
    const viewport = new TestViewport();
    const restoreDocument = installGlobal("document", document);
    const restoreWindow = installGlobal(
      "window",
      Object.assign(new EventTarget(), {
        scrollTo() {
          scrollToCalls += 1;
        },
        visualViewport: viewport,
        HTMLIFrameElement: class {},
      }),
    );
    t.after(() => {
      restoreWindow();
      restoreDocument();
    });

    const unlock = lockMobileDrawerPageScroll();
    assert.ok(scrollToCalls >= 1);
    unlock();
  });
});

describe("mobile drawer keyboard sizing", () => {
  test("anticipates the keyboard and switches to viewport sizing at the open threshold", (t) => {
    const viewport = new TestViewport();
    const { render, viewportEvent } = mountKeyboardProbe(t, viewport);
    const initial = render(true, true);
    assert.equal(initial.drawerStyle.maxHeight, "min(38rem, 50dvh)");
    assert.equal(initial.drawerStyle.marginTop, 0);
    assert.equal(initial.underlayHeight, 0);

    viewport.height = 670.4;
    viewport.offsetTop = 10.2;
    const partial = viewportEvent("resize");
    assert.equal(partial.keyboardOffset, 119);
    assert.equal(partial.keyboardOpen, false);
    assert.equal(partial.underlayHeight, 0);
    assert.equal(partial.drawerStyle.maxHeight, initial.drawerStyle.maxHeight);

    viewport.offsetTop = 9.3;
    const settled = viewportEvent("scroll");
    assert.equal(settled.keyboardOpen, true);
    assert.equal(settled.underlayHeight, 120);
    assert.equal(settled.drawerStyle.bottom, "120px");
    assert.equal(settled.drawerStyle.maxHeight, "654px");
    assert.equal(settled.drawerStyle["--mobile-drawer-max-height"], "654px");
  });

  test("ordinary drawers preserve the top margin without a keyboard and reset on close", (t) => {
    const viewport = new TestViewport();
    viewport.height = 820;
    const { render, viewportEvent, commits } = mountKeyboardProbe(t, viewport);
    const initial = render(true);
    assert.equal(initial.keyboardOffset, 0);
    assert.equal(initial.drawerStyle.marginTop, undefined);
    assert.equal(initial.drawerStyle.maxHeight, "calc(820px - 16px)");

    viewport.height = 460;
    const active = viewportEvent("resize");
    assert.equal(active.underlayHeight, 340);
    assert.equal(active.drawerStyle.marginTop, 0);

    const closed = render(false);
    assert.equal(closed.underlayHeight, 0);
    assert.equal(closed.drawerStyle.bottom, "0px");
    assert.equal(closed.drawerStyle.maxHeight, "calc(100dvh - 16px)");
    const afterClose = commits();
    viewport.height = 700;
    viewportEvent("scroll");
    viewportEvent("resize");
    assert.equal(commits(), afterClose);
    assert.equal(render(true).drawerStyle.maxHeight, "calc(700px - 16px)");
  });

  test("handles an unavailable visual viewport", (t) => {
    const { render } = mountKeyboardProbe(t);
    const ordinary = render(true);
    assert.equal(ordinary.drawerStyle.maxHeight, "calc(100dvh - 16px)");
    const anticipating = render(true, true);
    assert.equal(anticipating.underlayHeight, 0);
    assert.equal(anticipating.drawerStyle.maxHeight, "min(38rem, 50dvh)");
  });
});
