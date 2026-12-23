import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { analyzeTarget, extractContext, findTermAt } from "./analyze.ts";
import { proximityWeight } from "./context.ts";
import type { ThesaurusDictionary } from "./types.ts";

const dictionary = {
  version: 2,
  source: "test",
  lemmas: {
    bright: { adjective: [["x", [["smart", "synonym"]], ["learn"], 1]] },
    student: { noun: [["x", [["pupil", "synonym"]], ["learn"], 1]] },
    walk: { verb: [["x", [["stroll", "synonym"]], ["foot"], 1]] },
    idea: { noun: [["x", [["thought", "synonym"]], ["mind"], 1]] },
    learn: { verb: [["x", [["study", "synonym"]], ["school"], 1]] },
  },
  freq: {},
} as ThesaurusDictionary;

describe("extractContext", () => {
  test("lemmatizes surrounding content words from the existing parse", () => {
    const sentence = "The students learned while walking with ideas.";
    const from = sentence.indexOf("learned");
    const analyzed = analyzeTarget(
      sentence,
      from,
      from + "learned".length,
      dictionary,
    );
    const lemmas = analyzed?.context.map((word) => word.lemma) ?? [];
    assert.ok(lemmas.includes("student"));
    assert.ok(lemmas.includes("walk"));
    assert.ok(lemmas.includes("idea"));
  });

  test("uses original token distance and proximity decay", () => {
    const sentence =
      "The bright student walked into the classroom and turned on the lights.";
    const found = findTermAt(sentence, 4, 10);
    assert.ok(found);
    const context = extractContext(found.sentenceTerms, found.sentenceIndex);
    const student = context.find((word) => word.lemma === "student");
    const lights = context.find((word) => word.lemma === "light");
    assert.ok(student && lights);
    assert.equal(student.distance, 1);
    assert.ok(lights.distance > student.distance);
    assert.ok(student.weight > lights.weight);
    assert.equal(student.weight, proximityWeight(student.distance));
    assert.equal(lights.weight, proximityWeight(lights.distance));
  });

  test("restricts context to the sentence containing the target", () => {
    const sentence = "Hello there. She walked to the store. Then she sat.";
    const from = sentence.indexOf("walked");
    const analyzed = analyzeTarget(
      sentence,
      from,
      from + "walked".length,
      dictionary,
    );
    const lemmas = analyzed?.context.map((word) => word.lemma) ?? [];
    assert.deepEqual(lemmas, ["store"]);
  });

  test("weights repeated words by their own positions", () => {
    const sentence = "A bright student sat in a bright room.";
    const first = sentence.indexOf("bright");
    const second = sentence.indexOf("bright", first + 1);
    const a = analyzeTarget(sentence, first, first + 6, dictionary);
    const b = analyzeTarget(sentence, second, second + 6, dictionary);
    const aStudent = a?.context.find((word) => word.lemma === "student");
    const aRoom = a?.context.find((word) => word.lemma === "room");
    const bStudent = b?.context.find((word) => word.lemma === "student");
    const bRoom = b?.context.find((word) => word.lemma === "room");
    assert.ok(aStudent && aRoom && bStudent && bRoom);
    assert.ok(aStudent.weight > aRoom.weight);
    assert.ok(bRoom.weight > bStudent.weight);
  });
});
