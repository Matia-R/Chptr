import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { lookupSynonyms, cycleList, getSynonyms } from "./engine.ts";
import { unorderedSynonyms } from "./rank.ts";
import type { ThesaurusDictionary } from "./types.ts";

const dictionary = JSON.parse(
  readFileSync("public/thesaurus/oewn-2026.json", "utf8"),
) as ThesaurusDictionary;

function lookup(sentence: string, word: string) {
  const from = sentence.indexOf(word);
  assert.notEqual(from, -1, `missing ${word} in ${sentence}`);
  return lookupSynonyms(dictionary, {
    sentence,
    from,
    to: from + word.length,
  });
}

describe("thesaurus engine", () => {
  test("preserves past tense", () => {
    const result = lookup("She walked to the store.", "walked");
    assert.equal(result.analysis?.lemma, "walk");
    assert.equal(result.analysis?.form, "past");
    assert.ok(result.synonyms.length > 0);
    assert.ok(
      result.synonyms.every(
        (word) =>
          /ed$|t$/.test(word.toLowerCase()) || word.toLowerCase() !== word,
      ),
    );
    assert.ok(
      result.synonyms.some(
        (word) =>
          word.toLowerCase() === "strolled" || word.toLowerCase() === "marched",
      ),
    );
  });

  test("preserves third-person form", () => {
    const result = lookup("He walks home after dinner.", "walks");
    assert.equal(result.analysis?.form, "third-person");
    assert.ok(result.synonyms.some((word) => word.endsWith("s")));
  });

  test("treats have walked as a past participle", () => {
    const result = lookup("They have walked for hours.", "walked");
    assert.equal(result.analysis?.form, "past-participle");
    assert.ok(result.synonyms.length > 0);
  });

  test("preserves noun plurals and capitalization", () => {
    const plural = lookup("The ideas were useful.", "ideas");
    assert.equal(plural.analysis?.lemma, "idea");
    assert.ok(
      plural.synonyms.includes("thoughts") ||
        plural.synonyms.includes("concepts"),
    );

    const titled = lookup("Beautiful morning light.", "Beautiful");
    assert.ok(
      titled.synonyms.some((word) => word[0] === word[0]?.toUpperCase()),
    );
  });

  test("maps irregular verbs and nouns", () => {
    const said = lookup("She said nothing.", "said");
    assert.equal(said.analysis?.lemma, "say");
    assert.ok(said.synonyms.some((word) => word.toLowerCase() === "told"));

    const children = lookup("The children laughed.", "children");
    assert.equal(children.analysis?.lemma, "child");
    assert.ok(children.synonyms.length > 0);
  });

  test("returns no candidates for unknown words", () => {
    assert.deepEqual(
      getSynonyms(dictionary, { sentence: "xyzzy", from: 0, to: 5 }),
      [],
    );
  });

  test("resolves repeated tokens by offset", () => {
    const sentence = "A bright student sat in a bright room.";
    const first = sentence.indexOf("bright");
    const second = sentence.indexOf("bright", first + 1);
    const a = lookupSynonyms(dictionary, {
      sentence,
      from: first,
      to: first + 6,
    });
    const b = lookupSynonyms(dictionary, {
      sentence,
      from: second,
      to: second + 6,
    });
    assert.equal(a.analysis?.pos, "adjective");
    assert.equal(b.analysis?.pos, "adjective");
    assert.ok(a.synonyms.length > 0 && b.synonyms.length > 0);
  });

  test("ranks with context rather than raw synset order", () => {
    const result = lookup("A bright student asked a question.", "bright");
    const senses = dictionary.lemmas.bright?.adjective ?? [];
    const unordered = unorderedSynonyms(senses, "bright");
    assert.notDeepEqual(result.synonyms.slice(0, 3), unordered.slice(0, 3));
    assert.ok(
      result.synonyms.includes("smart") ||
        result.synonyms.includes("brilliant"),
    );
  });

  test("builds a cycle list that ends with the original", () => {
    assert.deepEqual(cycleList("walked", ["strolled", "hiked"]), [
      "strolled",
      "hiked",
      "walked",
    ]);
  });

  test("warm lookup stays within a small time budget", () => {
    lookup("She walked to the store.", "walked");
    const start = performance.now();
    for (let i = 0; i < 20; i += 1) {
      lookup("She walked to the store.", "walked");
    }
    const average = (performance.now() - start) / 20;
    assert.ok(average < 25, `average lookup ${average.toFixed(2)}ms`);
  });
});
