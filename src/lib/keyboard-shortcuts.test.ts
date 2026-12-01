import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { formatShortcut } from "./keyboard-shortcuts.ts";

describe("formatShortcut", () => {
  test("uses Apple modifier symbols in Control, Option, Shift, Command order", () => {
    assert.equal(formatShortcut("Mod-Alt-1", true), "⌥⌘1");
    assert.equal(formatShortcut("Mod-Shift-6", true), "⇧⌘6");
    assert.equal(formatShortcut("Shift-Mod-7", true), "⇧⌘7");
    assert.equal(formatShortcut("Ctrl-Alt-Shift-Mod-k", true), "⌃⌥⇧⌘K");
  });

  test("uses Ctrl+ notation elsewhere", () => {
    assert.equal(formatShortcut("Mod-Alt-1", false), "Ctrl+Alt+1");
    assert.equal(formatShortcut("Mod-Shift-6", false), "Ctrl+Shift+6");
    assert.equal(formatShortcut("Mod-Alt-c", false), "Ctrl+Alt+C");
  });

  test("accepts shortcuts BlockNote has already formatted", () => {
    assert.equal(formatShortcut("⌘-Alt-1", true), "⌥⌘1");
    assert.equal(formatShortcut("Ctrl-Shift-7", false), "Ctrl+Shift+7");
  });

  test("keeps named keys as written", () => {
    assert.equal(formatShortcut("Mod-Enter", true), "⌘Enter");
    assert.equal(formatShortcut("Mod-Enter", false), "Ctrl+Enter");
  });
});
