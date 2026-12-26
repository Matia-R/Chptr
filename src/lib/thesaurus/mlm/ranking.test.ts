import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  rankCandidatePool,
  scoreRankingPool,
} from "./ranking.ts";
import { buildCombinedPool, inflectedWordNetPool } from "./strategies.ts";
import type { HybridCandidateTrace, MlmInferenceResult } from "./types.ts";
import type { RankedCandidate, ThesaurusLookup } from "../types.ts";

function trace(
  partial: Partial<HybridCandidateTrace> &
    Pick<HybridCandidateTrace, "surface" | "origin">,
): HybridCandidateTrace {
  return {
    lemma: partial.lemma ?? partial.surface.toLowerCase(),
    baselineRank: partial.baselineRank ?? null,
    baselineScore: partial.baselineScore ?? null,
    lexicalConfidence: partial.lexicalConfidence ?? null,
    prior: partial.prior ?? null,
    freq: partial.freq ?? null,
    model: partial.model ?? {
      surface: partial.surface,
      tokenIds: [1],
      tokens: [partial.surface],
      method: "single-token-logit",
      logit: partial.combinedScore ?? -2,
      logProbability: partial.combinedScore ?? -2,
      meanLogProbability: partial.combinedScore ?? -2,
      comparableScore: partial.combinedScore ?? -2,
      exclusion: null,
    },
    normalized: null,
    combinedScore: partial.combinedScore ?? -2,
    finalRank: null,
    survived: false,
    exclusion: partial.exclusion ?? null,
    ...partial,
  };
}

describe("combined ranking", () => {
  test("does not zero-fill missing lexical evidence for model candidates", () => {
    const pool = [
      trace({
        surface: "pleased",
        origin: "wordnet",
        baselineScore: 0.4,
        prior: 0.5,
        freq: 0.6,
        combinedScore: -2,
      }),
      trace({
        surface: "satisfied",
        origin: "model",
        combinedScore: -1.2,
      }),
    ];
    const current = scoreRankingPool(pool, "current-hybrid");
    const available = scoreRankingPool(pool, "available-hybrid");
    assert.ok((current[1]?.score ?? 0) < (available[1]?.score ?? 0));
    assert.equal(available[1]?.normalized?.lexical, 0);
    assert.ok((available[1]?.score ?? 0) > 0.5);
  });

  test("keeps a shared candidate's WordNet signals and model score", () => {
    const lookup = {
      analysis: {
        original: "happy",
        lemma: "happy",
        pos: "adjective",
        form: "base",
      },
      ranked: [
        {
          lemma: "pleased",
          score: 0.8,
          source: "synonym",
          senseId: "s1",
          signals: { freq: 0.7, overlap: 0, prior: 0.4, closeness: 0, genericPenalty: 0, sourcePenalty: 0 },
        } satisfies RankedCandidate,
      ],
    } as ThesaurusLookup;
    const inference = {
      predictions: [
        { token: "pleased", tokenId: 11, logit: 2, probability: 0.2 },
        { token: "content", tokenId: 12, logit: 1, probability: 0.1 },
      ],
      candidateScores: [
        {
          surface: "Pleased",
          tokenIds: [11],
          tokens: ["pleased"],
          method: "single-token-logit",
          logit: 2,
          logProbability: -1.6,
          meanLogProbability: -1.6,
          comparableScore: -1.6,
          exclusion: null,
        },
      ],
    } as MlmInferenceResult;
    const pool = buildCombinedPool({
      pool: inflectedWordNetPool(lookup),
      inference,
      original: "happy",
      analysis: lookup.analysis,
    });
    const shared = pool.find((item) => item.surface.toLowerCase() === "pleased");
    const modelOnly = pool.find((item) => item.surface.toLowerCase() === "content");
    assert.equal(shared?.origin, "both");
    assert.equal(shared?.baselineScore, 0.8);
    assert.equal(shared?.prior, 0.4);
    assert.equal(shared?.model?.logProbability, -1.6);
    assert.equal(modelOnly?.origin, "model");
    assert.equal(modelOnly?.baselineScore, null);
    assert.equal(modelOnly?.prior, null);
  });

  test("ranks dual-source candidates ahead of higher concat scores", () => {
    const pool = [
      trace({ surface: "strange", origin: "both", combinedScore: -4.8 }),
      trace({ surface: "suspicious", origin: "model", combinedScore: -3.5 }),
    ];
    const ranked = rankCandidatePool(pool, {
      method: "dual-source",
      suggestionLimit: 8,
    });
    assert.deepEqual(ranked.suggestions, ["strange", "suspicious"]);
  });

  test("applies a threshold without changing the frozen candidate pool", () => {
    const pool = [
      trace({ surface: "pleased", origin: "model", combinedScore: -1 }),
      trace({ surface: "content", origin: "model", combinedScore: -3 }),
      trace({
        surface: "glad",
        origin: "wordnet",
        baselineScore: 0.2,
        combinedScore: -2,
      }),
    ];
    const ranked = rankCandidatePool(pool, {
      method: "concat-logprob",
      suggestionThreshold: -1.5,
    });
    assert.deepEqual(
      ranked.traces.map((item) => item.surface).sort(),
      ["content", "glad", "pleased"],
    );
    assert.deepEqual(ranked.suggestions, ["pleased"]);
    assert.equal(
      ranked.traces.find((item) => item.surface === "glad")?.exclusion,
      "below-threshold",
    );
  });
});
