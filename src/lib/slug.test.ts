import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { spacesToHyphens } from "./slug.ts";

describe("spacesToHyphens", () => {
  test("turns a typed space into a hyphen", () => {
    assert.equal(spacesToHyphens("jane doe"), "jane-doe");
  });

  test("collapses a run of whitespace into one hyphen", () => {
    assert.equal(spacesToHyphens("jane  \tdoe"), "jane-doe");
  });

  test("leaves a handle without spaces unchanged", () => {
    assert.equal(spacesToHyphens("jane-doe"), "jane-doe");
  });
});
