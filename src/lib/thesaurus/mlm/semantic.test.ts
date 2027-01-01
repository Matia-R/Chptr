import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { antonymEvidence, type AntonymIndex } from "../antonyms.ts";
import {
  cosineSimilarity,
  embedSurface,
  q8TableFromBuffer,
} from "./embeddings.ts";
import { candidateFeatures } from "./features.ts";
import {
  applyStandardizer,
  fitLogisticRegression,
  fitStandardizer,
  predictProbability,
} from "./logistic.ts";
import { rankCandidatePool } from "./ranking.ts";
import type { HybridCandidateTrace } from "./types.ts";
import { parseVocab, wordPieceSurface } from "./wordpiece.ts";

const vocab = parseVocab(["[UNK]", "happy", "glad", "un", "##happy", "table"].join("\n"));

function trace(
  partial: Partial<HybridCandidateTrace> &
    Pick<HybridCandidateTrace, "surface" | "origin">,
): HybridCandidateTrace {
  return {
    lemma: partial.lemma ?? partial.surface.toLowerCase(),
    baselineRank: null,
    baselineScore: partial.baselineScore ?? null,
    lexicalConfidence: null,
    prior: partial.prior ?? null,
    freq: partial.freq ?? null,
    model: {
      surface: partial.surface,
      tokenIds: [1],
      tokens: [partial.surface],
      method: "single-token-logit",
      logit: -2,
      logProbability: partial.combinedScore ?? -2,
      meanLogProbability: -2,
      comparableScore: -2,
      exclusion: null,
    },
    normalized: null,
    combinedScore: partial.combinedScore ?? -2,
    finalRank: null,
    survived: false,
    exclusion: null,
    ...partial,
  };
}

describe("semantic ranking features", () => {
  test("tokenizes multi-token surfaces with WordPiece averaging metadata", () => {
    const encoded = wordPieceSurface("unhappy", vocab);
    assert.deepEqual(encoded.tokens, ["un", "##happy"]);
    assert.equal(encoded.unknown, false);
  });

  test("computes cosine similarity from a quantized table", () => {
    const hidden = 768;
    const values = new Uint8Array(6 * hidden);
    values.fill(127);
    for (let i = 0; i < hidden; i += 1) {
      values[1 * hidden + i] = 160;
      values[2 * hidden + i] = 158;
      values[5 * hidden + i] = 90;
    }
    const table = q8TableFromBuffer(values.buffer, 0.01, 127, "test");
    const happy = embedSurface("happy", vocab, table);
    const glad = embedSurface("glad", vocab, table);
    const tableWord = embedSurface("table", vocab, table);
    const near = cosineSimilarity(happy.vector, glad.vector);
    const far = cosineSimilarity(happy.vector, tableWord.vector);
    assert.ok(near != null && far != null);
    assert.ok(near > far);
  });

  test("keeps sense antonyms separate from lemma-level fallbacks", () => {
    const index: AntonymIndex = {
      version: 1,
      source: "test",
      antonymSenses: { "01234567-a": ["07654321-a"] },
      antonymLemmasBySense: { "01234567-a": ["unhappy"] },
      antonymLemmasByLemmaPos: { "happy|adjective": ["unhappy"] },
    };
    const senseHit = antonymEvidence({
      index,
      originalLemma: "happy",
      originalPos: "adjective",
      originalSenseId: "01234567-a",
      candidateLemma: "unhappy",
    });
    const otherSense = antonymEvidence({
      index,
      originalLemma: "happy",
      originalPos: "adjective",
      originalSenseId: "02345678-a",
      candidateLemma: "unhappy",
    });
    assert.equal(senseHit.kind, "sense");
    assert.equal(otherSense.sense, false);
    assert.equal(otherSense.lemma, true);
    assert.equal(otherSense.kind, "lemma");
  });

  test("does not treat missing lexical evidence as a genuine zero", () => {
    const features = candidateFeatures(
      trace({ surface: "content", origin: "model" }),
      0.4,
    );
    assert.equal(features.lexical, null);
    assert.equal(features.lexicalMissing, 1);
    assert.equal(features.priorMissing, 1);
  });

  test("fits a separable logistic model and ranks by usefulness", () => {
    const rows = [
      [2, 1],
      [1.5, 1],
      [-2, 0],
      [-1.2, 0],
    ];
    const labels = [1, 1, 0, 0];
    const standardizer = fitStandardizer(rows);
    const fitted = fitLogisticRegression({
      rows: rows.map((row) => applyStandardizer(row, standardizer)),
      labels,
      regularization: 0.1,
    });
    const model = {
      config: "existing",
      featureNames: ["x", "y"],
      weights: fitted.weights,
      bias: fitted.bias,
      standardizer,
      regularization: 0.1,
      platt: null,
    };
    assert.ok(predictProbability(model, [2, 1]) > predictProbability(model, [-2, 0]));

    const ranked = rankCandidatePool(
      [
        trace({
          surface: "good",
          origin: "model",
          usefulnessCalibrated: 0.2,
        }),
        trace({
          surface: "glad",
          origin: "both",
          usefulnessCalibrated: 0.8,
        }),
      ],
      { method: "lr-both", suggestionLimit: 2 },
    );
    assert.deepEqual(ranked.suggestions, ["glad", "good"]);
  });
});
