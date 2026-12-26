import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  combineHybridScore,
  minMaxNormalize,
  softmaxProbability,
} from "./score.ts";
import {
  PRODUCTION_THESAURUS_CONFIG,
  getThesaurusConfig,
  resetThesaurusConfigForTests,
  resolveShortlistSizeForBackend,
  setThesaurusConfigOverride,
} from "./config.ts";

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

describe("production thesaurus config", () => {
  test("defaults to the Experiment 6 production configuration", () => {
    resetThesaurusConfigForTests();
    const config = getThesaurusConfig();
    assert.equal(config.strategy, "combined");
    assert.equal(config.modelId, "distilbert");
    assert.equal(config.inputStrategy, "concat");
    assert.equal(config.rankingMethod, "lr-target");
    assert.equal(config.contextWindowTokens, 32);
    assert.equal(config.suggestionLimit, 3);
    assert.equal(config.suggestionThreshold, 0.286);
    assert.equal(resolveShortlistSizeForBackend(config, "webgpu"), 8);
    assert.equal(resolveShortlistSizeForBackend(config, "wasm"), 5);
    assert.deepEqual(config, PRODUCTION_THESAURUS_CONFIG);

    setThesaurusConfigOverride({ suggestionLimit: 2 });
    assert.equal(getThesaurusConfig().suggestionLimit, 2);
    resetThesaurusConfigForTests();
    assert.equal(getThesaurusConfig().suggestionLimit, 3);
  });
});
