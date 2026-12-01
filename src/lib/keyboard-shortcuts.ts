type Modifier = "Ctrl" | "Alt" | "Shift" | "Mod";

const MODIFIER_ALIASES: Record<string, Modifier> = {
  mod: "Mod",
  cmd: "Mod",
  command: "Mod",
  meta: "Mod",
  "⌘": "Mod",
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
};

/** Apple's order: Control, Option, Shift, Command. */
const APPLE_ORDER: Modifier[] = ["Ctrl", "Alt", "Shift", "Mod"];
const APPLE_SYMBOLS: Record<Modifier, string> = {
  Ctrl: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Mod: "⌘",
};

const OTHER_ORDER: Exclude<Modifier, "Mod">[] = ["Ctrl", "Alt", "Shift"];

export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /Mac|iPhone|iPad|iPod/.test(navigator.platform) ||
    (navigator.userAgent.includes("AppleWebKit") &&
      /Mobile\/\w+/.test(navigator.userAgent))
  );
}

/**
 * Formats a shortcut written as `Mod-Shift-7` (ProseMirror / BlockNote style)
 * for display: `⇧⌘7` on Apple platforms, `Ctrl+Shift+7` elsewhere. `Mod` is
 * ⌘ on Apple platforms and Ctrl everywhere else; `⌘` is accepted as `Mod` so
 * shortcuts BlockNote has already formatted can be passed straight through.
 */
export function formatShortcut(
  shortcut: string,
  apple: boolean = isApplePlatform(),
): string {
  const parts = shortcut.split("-").filter(Boolean);
  const rawKey = parts.pop() ?? "";
  const key = rawKey.length === 1 ? rawKey.toUpperCase() : rawKey;

  const modifiers = new Set<Modifier>();
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()];
    if (modifier) modifiers.add(modifier);
  }

  if (apple) {
    const symbols = APPLE_ORDER.filter((m) => modifiers.has(m))
      .map((m) => APPLE_SYMBOLS[m])
      .join("");
    return symbols + key;
  }

  if (modifiers.delete("Mod")) modifiers.add("Ctrl");
  return [...OTHER_ORDER.filter((m) => modifiers.has(m)), key].join("+");
}
