import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { resolveThesaurusTarget } from "./target.ts";

describe("resolveThesaurusTarget", () => {
  test("targets a selected word", () => {
    assert.deepEqual(resolveThesaurusTarget("one two", 4, 7), {
      from: 4,
      to: 7,
      word: "two",
    });
  });

  test("rejects a multi-word selection", () => {
    assert.equal(resolveThesaurusTarget("one two", 0, 7), null);
  });

  test("targets the word containing a collapsed caret", () => {
    assert.deepEqual(resolveThesaurusTarget("hello world", 8, 8), {
      from: 6,
      to: 11,
      word: "world",
    });
  });

  test("targets the last word before trailing punctuation and space", () => {
    const text = "Hello world. ";
    assert.deepEqual(resolveThesaurusTarget(text, text.length, text.length), {
      from: 6,
      to: 11,
      word: "world",
    });
  });

  test("targets the first word when the caret is at the start", () => {
    assert.deepEqual(resolveThesaurusTarget("Hello", 0, 0), {
      from: 0,
      to: 5,
      word: "Hello",
    });
  });

  test("keeps double-hyphen punctuation outside the caret target while preserving single-hyphen compounds", () => {
    assert.deepEqual(resolveThesaurusTarget("happy--sad", 2, 2), {
      from: 0,
      to: 5,
      word: "happy",
    });
    assert.deepEqual(resolveThesaurusTarget("happy--sad", 8, 8), {
      from: 7,
      to: 10,
      word: "sad",
    });
    assert.deepEqual(resolveThesaurusTarget("well-known", 4, 4), {
      from: 0,
      to: 10,
      word: "well-known",
    });
  });
});
