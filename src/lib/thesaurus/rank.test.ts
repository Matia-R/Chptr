import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { rankCandidates } from "./rank.ts";
import type { ContextWord, PackedSense, ThesaurusDictionary } from "./types.ts";

const dictionary: ThesaurusDictionary = {
  version: 2,
  source: "test",
  lemmas: {},
  freq: {
    bright: 4.2,
    smart: 4.1,
    shiny: 3.6,
    light: 5.4,
    room: 5.0,
    student: 4.4,
  },
};

const senses: PackedSense[] = [
  [
    "light-sense",
    [
      ["shiny", "similar"],
      ["light", "similar"],
    ],
    ["room", "lamp"],
    1,
  ],
  ["mind-sense", [["smart", "synonym"]], ["student", "learn"], 0.4],
];

function context(words: Array<[string, number]>): ContextWord[] {
  return words.map(([lemma, distance]) => ({
    text: lemma,
    lemma,
    pos: "noun",
    distance,
    weight: 1 / (1 + 0.55 * distance),
  }));
}

describe("rankCandidates", () => {
  test("falls back to non-contextual ranking without keyword matches", () => {
    const ranked = rankCandidates(
      dictionary,
      senses,
      context([["garden", 1]]),
      "bright",
    );
    const again = rankCandidates(dictionary, senses, [], "bright");
    assert.deepEqual(
      ranked.map((candidate) => candidate.lemma),
      again.map((candidate) => candidate.lemma),
    );
    assert.ok(ranked.every((candidate) => candidate.signals.overlap === 0));
  });

  test("lets nearer contextual words outweigh distant ones", () => {
    const studentFirst = rankCandidates(
      dictionary,
      senses,
      context([
        ["student", 1],
        ["room", 8],
      ]),
      "bright",
    );
    const roomFirst = rankCandidates(
      dictionary,
      senses,
      context([
        ["room", 1],
        ["student", 8],
      ]),
      "bright",
    );
    assert.equal(studentFirst[0]?.lemma, "smart");
    assert.equal(
      roomFirst[0]?.lemma === "light" || roomFirst[0]?.lemma === "shiny",
      true,
    );
  });

  test("is deterministic", () => {
    const ctx = context([["student", 1]]);
    const a = rankCandidates(dictionary, senses, ctx, "bright");
    const b = rankCandidates(dictionary, senses, ctx, "bright");
    assert.deepEqual(a, b);
  });
});
