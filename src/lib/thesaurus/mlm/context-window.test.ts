import assert from "node:assert/strict";
import test from "node:test";

import { buildBoundedContext } from "./context-window.ts";

const approxTokens = (text: string) =>
  text.trim() ? text.trim().split(/\s+/).length : 0;

test("full mode returns original sentence unchanged", () => {
  const sentence = "He gave her a cold response after the long meeting.";
  const from = sentence.indexOf("cold");
  const to = from + 4;
  const out = buildBoundedContext({
    sentence,
    from,
    to,
    maxTokens: null,
    countTokens: approxTokens,
  });
  assert.equal(out.sentence, sentence);
  assert.equal(out.sentence.slice(out.from, out.to), "cold");
  assert.equal(out.truncated, false);
});

test("centered window enforces budget and preserves full target span", () => {
  const sentence =
    'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re happy with the product, it\'s too late"';
  const from = sentence.indexOf("happy");
  const to = from + "happy".length;
  const out = buildBoundedContext({
    sentence,
    from,
    to,
    maxTokens: 10,
    mode: "centered",
    countTokens: approxTokens,
  });
  assert.equal(out.truncated, true);
  assert.ok(out.tokenCount <= 10, `expected <=10, got ${out.tokenCount}`);
  assert.equal(out.sentence.slice(out.from, out.to), "happy");
});

test("clause-aware window isolates containing clause when within budget", () => {
  const sentence =
    "Although the early prototypes were slow and hard to debug, the bright student walked into the classroom and turned on the lights; everyone smiled immediately.";
  const from = sentence.indexOf("bright");
  const to = from + "bright".length;
  const out = buildBoundedContext({
    sentence,
    from,
    to,
    maxTokens: 16,
    mode: "clause",
    countTokens: approxTokens,
  });
  assert.equal(out.truncated, true);
  assert.ok(out.tokenCount <= 16);
  assert.equal(out.sentence.slice(out.from, out.to), "bright");
  assert.ok(out.sentence.includes("classroom"));
  assert.ok(!out.sentence.includes("prototypes"));
});
