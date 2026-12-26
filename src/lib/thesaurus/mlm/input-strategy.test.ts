import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  alignSpanTokens,
  buildModelInputTexts,
  findUniqueTokenIndex,
  truncateAroundIndex,
} from "./input-strategy.ts";
import { maskTargetSpan } from "./mask.ts";

describe("target-aware input strategies", () => {
  const sentence = "I am happy with the product.";
  const from = sentence.indexOf("happy");
  const masked = maskTargetSpan({
    text: sentence,
    from,
    to: from + "happy".length,
  });

  test("builds the four requested inputs", () => {
    assert.equal(
      buildModelInputTexts({
        strategy: "mask",
        sentence: masked.sentence,
        maskedSentence: masked.maskedText,
      }).constructedInput,
      "I am [MASK] with the product.",
    );
    assert.equal(
      buildModelInputTexts({
        strategy: "keep",
        sentence: masked.sentence,
        maskedSentence: masked.maskedText,
      }).constructedInput,
      "I am happy with the product.",
    );
    assert.deepEqual(
      buildModelInputTexts({
        strategy: "duplicate",
        sentence: masked.sentence,
        maskedSentence: masked.maskedText,
      }),
      {
        strategy: "duplicate",
        text: "I am happy with the product.",
        textPair: "I am [MASK] with the product.",
        prediction: "mask",
        constructedInput:
          "I am happy with the product. [SEP] I am [MASK] with the product.",
      },
    );
    assert.equal(
      buildModelInputTexts({
        strategy: "concat",
        sentence: masked.sentence,
        maskedSentence: masked.maskedText,
      }).constructedInput,
      "I am [MASK] with the product. [SEP] I am happy with the product.",
    );
  });

  test("aligns a repeated target by prefix tokens", () => {
    const aligned = alignSpanTokens({
      fullIds: [101, 1, 2, 3, 2, 4, 102],
      leftIds: [1, 2, 3],
      spanIds: [2],
      rightIds: [4],
    });
    assert.equal(aligned.ok, true);
    assert.equal(aligned.start, 4);
  });

  test("rejects a token alignment mismatch", () => {
    const aligned = alignSpanTokens({
      fullIds: [101, 1, 9, 102],
      leftIds: [1],
      spanIds: [2],
      rightIds: [],
    });
    assert.equal(aligned.ok, false);
    assert.equal(aligned.reason, "token-alignment-mismatch");
  });

  test("finds a unique mask and rejects duplicates", () => {
    assert.equal(findUniqueTokenIndex([101, 5, 103, 6, 102], 103), 2);
    assert.equal(findUniqueTokenIndex([101, 103, 5, 103, 102], 103), -2);
  });

  test("truncates around the prediction index", () => {
    const truncated = truncateAroundIndex(
      [101, 1, 2, 3, 4, 5, 6, 102],
      4,
      5,
    );
    assert.deepEqual(truncated, [101, 3, 4, 5, 102]);
  });
});
