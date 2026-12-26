import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  cosineSimilarity,
  meanRows,
  substituteSentence,
  tokenSpan,
} from "./contextual.ts";

describe("contextual target-span helpers", () => {
  test("selects the complete overlapping WordPiece span", () => {
    const offsets = [
      { start: 0, end: 0 },
      { start: 0, end: 2 },
      { start: 3, end: 8 },
      { start: 8, end: 11 },
      { start: 12, end: 16 },
      { start: 0, end: 0 },
    ];
    assert.deepEqual(tokenSpan(offsets, 3, 11), [2, 3]);
  });

  test("mean-aggregates a multi-token span", () => {
    const hidden = [
      0, 0, 1, 3, 3, 5, 9, 9,
    ];
    const mean = meanRows(hidden, [1, 4, 2], 0, [1, 2]);
    assert.ok(mean);
    assert.equal(mean[0], 2);
    assert.equal(mean[1], 4);
  });

  test("rebuilds the substituted sentence around the original offsets", () => {
    const sentence = "He gave her a cold response.";
    const from = sentence.indexOf("cold");
    const replaced = substituteSentence(
      sentence,
      from,
      from + "cold".length,
      "distant",
    );
    assert.equal(replaced.sentence, "He gave her a distant response.");
    assert.equal(replaced.sentence.slice(replaced.from, replaced.to), "distant");
  });

  test("returns cosine similarity for matching representations", () => {
    assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
    assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  });
});
