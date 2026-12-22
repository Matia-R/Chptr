import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { matchThesaurusShortcut } from "./shortcuts.ts";

function key(
  init: Partial<KeyboardEvent> & { key: string; code?: string },
): KeyboardEvent {
  return {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    code: init.code ?? "",
    ...init,
  } as KeyboardEvent;
}

describe("matchThesaurusShortcut", () => {
  test("uses Option+Tab on Apple platforms", () => {
    assert.equal(
      matchThesaurusShortcut(key({ key: "Tab", altKey: true }), true),
      1,
    );
    assert.equal(
      matchThesaurusShortcut(
        key({ key: "Tab", altKey: true, shiftKey: true }),
        true,
      ),
      -1,
    );
  });

  test("uses Ctrl+Shift+period/comma elsewhere", () => {
    assert.equal(
      matchThesaurusShortcut(
        key({ key: ".", code: "Period", ctrlKey: true, shiftKey: true }),
        false,
      ),
      1,
    );
    assert.equal(
      matchThesaurusShortcut(
        key({ key: ",", code: "Comma", ctrlKey: true, shiftKey: true }),
        false,
      ),
      -1,
    );
  });

  test("ignores composing input", () => {
    assert.equal(
      matchThesaurusShortcut(
        key({ key: "Tab", altKey: true, isComposing: true }),
        true,
      ),
      0,
    );
  });
});
