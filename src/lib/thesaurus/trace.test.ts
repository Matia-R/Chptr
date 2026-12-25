import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  resetDiagnosticStateForTests,
  setThesaurusTracingEnabled,
} from "./diagnostics.ts";
import { lookupSynonyms } from "./engine.ts";
import type { ThesaurusDictionary } from "./types.ts";

const dictionary = JSON.parse(
  readFileSync("public/thesaurus/oewn-2026.json", "utf8"),
) as ThesaurusDictionary;

function lookup(sentence: string, word: string, tracing = false) {
  const from = sentence.indexOf(word);
  assert.notEqual(from, -1, `missing ${word} in ${sentence}`);
  return lookupSynonyms(
    dictionary,
    { sentence, from, to: from + word.length },
    { tracing },
  );
}

describe("thesaurus diagnostic tracing", () => {
  test("does not attach a trace unless tracing is enabled", () => {
    resetDiagnosticStateForTests();
    const result = lookup("She walked to the store.", "walked");
    assert.equal(result.trace, undefined);
    assert.ok(result.synonyms.length > 0);
  });

  test("tracing does not change suggestions or ranking", () => {
    resetDiagnosticStateForTests();
    const sentence =
      'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re happy with the product, it\'s too late"';
    const plain = lookup(sentence, "happy");
    const traced = lookup(sentence, "happy", true);
    assert.deepEqual(traced.synonyms, plain.synonyms);
    assert.deepEqual(
      traced.ranked.map((candidate) => [candidate.lemma, candidate.score]),
      plain.ranked.map((candidate) => [candidate.lemma, candidate.score]),
    );
    assert.ok(traced.trace);
    assert.equal(traced.trace.input.original, "happy");
    assert.equal(traced.trace.analysis?.lemma, "happy");
    assert.ok(traced.trace.senses.length > 0);
    assert.ok(traced.trace.candidates.length >= traced.synonyms.length);
    assert.ok(traced.trace.candidates.every((candidate) => candidate.rank >= 1));
    assert.ok(
      traced.trace.candidates.some((candidate) => candidate.senseScores.length > 0),
    );
    assert.ok(traced.trace.excludedContext.length > 0);
    assert.ok(traced.trace.neighbors.length > 0);
    assert.ok(
      traced.trace.warnings.some(
        (warning) => warning.code === "zero-context-overlap",
      ),
    );
  });

  test("global tracing flag is off by default", () => {
    resetDiagnosticStateForTests();
    setThesaurusTracingEnabled(false);
    const result = lookupSynonyms(dictionary, {
      sentence: "She walked to the store.",
      from: 4,
      to: 10,
    });
    assert.equal(result.trace, undefined);
  });
});
