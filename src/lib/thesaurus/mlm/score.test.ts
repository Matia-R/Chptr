import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  combineHybridScore,
  minMaxNormalize,
  softmaxProbability,
} from "./score.ts";
import {
  getActiveStrategy,
  resetExperimentConfigForTests,
  setExperimentConfig,
} from "./experiment.ts";

describe("mlm scoring", () => {
  test("normalizes incompatible score scales independently", () => {
    assert.deepEqual(minMaxNormalize([-4, -2, 0]), [0, 0.5, 1]);
    assert.deepEqual(minMaxNormalize([0.2, 0.2]), [1, 1]);
  });

  test("lets contextual suitability dominate the hybrid score", () => {
    const contextualWinner = combineHybridScore({
      contextual: 1,
      lexical: 0.1,
      prior: 0,
      freq: 0.2,
    });
    const lexicalWinner = combineHybridScore({
      contextual: 0.1,
      lexical: 1,
      prior: 1,
      freq: 1,
    });
    assert.ok(contextualWinner > lexicalWinner);
  });

  test("softmax probabilities sum conceptually for a peaked distribution", () => {
    const probability = softmaxProbability([0, 5, 1], 1);
    assert.ok(probability > 0.9);
  });
});

describe("experiment config", () => {
  test("defaults to the baseline strategy", () => {
    resetExperimentConfigForTests();
    assert.equal(getActiveStrategy(), "baseline");
    setExperimentConfig({ strategy: "hybrid" });
    assert.equal(getActiveStrategy(), "hybrid");
    resetExperimentConfigForTests();
  });
});
