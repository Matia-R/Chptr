"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Temporary on-device readout for the iOS Safari toolbar tint bug.
 * Enable with `?dx=1` (or `?dx=nounderlay`, `?dx=short`); `?dx=off` clears it.
 */
export function readDrawerDiagnosticsMode(): string | null {
  if (typeof window === "undefined") return null;
  const param = new URLSearchParams(window.location.search).get("dx");
  if (param === "off") {
    window.sessionStorage.removeItem("dx");
    return null;
  }
  if (param) window.sessionStorage.setItem("dx", param);
  return window.sessionStorage.getItem("dx");
}

function describe(el: Element) {
  const style = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const attrs = ["data-vaul-drawer", "data-command-menu", "data-dx-underlay"]
    .filter((a) => el.hasAttribute(a))
    .map((a) => a.replace("data-", ""));
  const cls =
    typeof el.className === "string"
      ? el.className.split(" ").slice(0, 2).join(".")
      : "";
  return `${el.tagName.toLowerCase()}${attrs.length ? `[${attrs.join(",")}]` : ""}${cls ? `.${cls}` : ""} ${style.position} bg=${style.backgroundColor} ${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.top)}`;
}

export function DrawerDiagnostics({ mode }: { mode: string }) {
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    const vv = window.visualViewport;
    const update = () => {
      const drawer = document.querySelector("[data-vaul-drawer]");
      const underlay = document.querySelector("[data-dx-underlay]");
      const dr = drawer?.getBoundingClientRect();
      const ur = underlay?.getBoundingClientRect();
      const vvH = vv?.height ?? 0;
      const vvTop = vv?.offsetTop ?? 0;
      const x = window.innerWidth / 2;
      const probe = (y: number) =>
        document
          .elementsFromPoint(x, y)
          .slice(0, 3)
          .map((el) => `  ${describe(el)}`);
      setLines([
        `mode=${mode} innerH=${window.innerHeight} clientH=${document.documentElement.clientHeight} scrollY=${Math.round(window.scrollY)}`,
        `vv h=${Math.round(vvH)} top=${Math.round(vvTop)} kb=${Math.round(window.innerHeight - vvH - vvTop)}`,
        `drawer top=${Math.round(dr?.top ?? -1)} bottom=${Math.round(dr?.bottom ?? -1)} h=${Math.round(dr?.height ?? -1)} ratio=${dr && vvH ? (dr.height / vvH).toFixed(2) : "-"}`,
        `underlay ${ur ? `top=${Math.round(ur.top)} h=${Math.round(ur.height)}` : "none"}`,
        `at vv bottom-6 (${Math.round(vvTop + vvH - 6)}):`,
        ...probe(vvTop + vvH - 6),
        `at innerH-6 (${window.innerHeight - 6}):`,
        ...probe(window.innerHeight - 6),
      ]);
    };
    update();
    const timer = window.setInterval(update, 500);
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    return () => {
      window.clearInterval(timer);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
    };
  }, [mode]);

  return createPortal(
    <pre
      aria-hidden="true"
      style={{
        position: "fixed",
        top: "env(safe-area-inset-top)",
        left: 4,
        width: "62vw",
        zIndex: 9999,
        margin: 0,
        padding: 4,
        font: "9px/1.25 ui-monospace, monospace",
        whiteSpace: "pre-wrap",
        wordBreak: "break-all",
        color: "#0f0",
        background: "rgba(0,0,0,0.85)",
        pointerEvents: "none",
      }}
    >
      {lines.join("\n")}
    </pre>,
    document.body,
  );
}
