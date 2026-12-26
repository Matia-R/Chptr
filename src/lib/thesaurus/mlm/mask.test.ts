import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { containingSentence, maskTargetSpan } from "./mask.ts";

describe("mlm masking", () => {
  test("masks the exact target occurrence", () => {
    const sentence = "The bright student turned on the bright lights.";
    const first = sentence.indexOf("bright");
    const second = sentence.indexOf("bright", first + 1);
    const maskedFirst = maskTargetSpan({
      text: sentence,
      from: first,
      to: first + "bright".length,
    });
    const maskedSecond = maskTargetSpan({
      text: sentence,
      from: second,
      to: second + "bright".length,
    });
    assert.equal(
      maskedFirst.maskedText,
      "The [MASK] student turned on the bright lights.",
    );
    assert.equal(
      maskedSecond.maskedText,
      "The bright student turned on the [MASK] lights.",
    );
  });

  test("keeps original punctuation and quotes", () => {
    const text =
      'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re happy with the product, it\'s too late"';
    const from = text.indexOf("happy");
    const masked = maskTargetSpan({
      text,
      from,
      to: from + "happy".length,
    });
    assert.match(masked.maskedText, /you're \[MASK\] with the product/);
    assert.match(masked.sentence, /ship before you're ready/);
  });

  test("limits masking to the containing sentence", () => {
    const text = "Hello there. I'm happy with the product. Goodbye.";
    const from = text.indexOf("happy");
    const span = containingSentence(text, from, from + 5);
    assert.equal(span.text.includes("Hello"), false);
    const masked = maskTargetSpan({
      text,
      from,
      to: from + 5,
    });
    assert.equal(masked.maskedText.includes("[MASK]"), true);
    assert.equal(masked.maskedText.includes("Hello"), false);
  });
});
