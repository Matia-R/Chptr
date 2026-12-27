import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { isThesaurusEnabled } from "./feature-flag.ts";
import {
  loadThesaurusDictionary,
  resetThesaurusDictionaryCache,
} from "./load.ts";
import {
  THESAURUS_MODEL_ARTIFACTS,
  resolveMlmAssetUrl,
  resolveWasmBasePath,
} from "./mlm/assets.ts";
import { getThesaurusConfig } from "./mlm/config.ts";
import {
  clearLookupCacheForTests,
  lookupThesaurus,
} from "./mlm/lookup.ts";
import type { InferenceAdapter } from "./mlm/lookup.ts";
import { collectModelCandidates } from "./mlm/strategies.ts";
import type { MlmInferenceResult, MlmStatus } from "./mlm/types.ts";
import { predictionRejectionReason } from "./mlm/validate.ts";
import type { ThesaurusDictionary } from "./types.ts";

const sampleDictionary = JSON.parse(
  readFileSync("public/thesaurus/oewn-2026.json", "utf8"),
) as ThesaurusDictionary;

describe("production thesaurus safeguards", () => {
  test("disables thesaurus by default in production and respects explicit overrides", () => {
    assert.equal(isThesaurusEnabled({ NODE_ENV: "production" }), false);
    assert.equal(
      isThesaurusEnabled({
        NODE_ENV: "production",
        NEXT_PUBLIC_THESAURUS_ENABLED: "true",
      }),
      true,
    );
    assert.equal(
      isThesaurusEnabled({
        NODE_ENV: "production",
        NEXT_PUBLIC_THESAURUS_ENABLED: "false",
      }),
      false,
    );
    assert.equal(isThesaurusEnabled({ NODE_ENV: "development" }), true);
    assert.equal(
      isThesaurusEnabled({
        NODE_ENV: "development",
        NEXT_PUBLIC_THESAURUS_ENABLED: "false",
      }),
      false,
    );
  });

  test("resolves external CDN/Storage asset URLs when configured and falls back to /mlm locally", () => {
    const rel = THESAURUS_MODEL_ARTIFACTS.q4fp16.relativePath;
    assert.equal(
      resolveMlmAssetUrl(rel, {
        assetBaseUrl:
          "https://cdn.example.com/storage/v1/object/public/thesaurus-assets/validator-v2/",
      }),
      "https://cdn.example.com/storage/v1/object/public/thesaurus-assets/validator-v2/distilbert-validator-v2/onnx/model_q4_fp16.onnx",
    );
    assert.equal(
      resolveMlmAssetUrl(rel, {
        assetBaseUrl: "",
        origin: "http://localhost:3000",
      }),
      "http://localhost:3000/mlm/distilbert-validator-v2/onnx/model_q4_fp16.onnx",
    );
    assert.equal(
      resolveWasmBasePath({
        assetBaseUrl: "https://cdn.example.com/validator-v2",
      }),
      "https://cdn.example.com/validator-v2/wasm/",
    );
  });

  test("returns explicit unavailable state instead of silently presenting baseline when model fails", async () => {
    const failingAdapter: InferenceAdapter = {
      status: () => null,
      currentGeneration: () => 1,
      nextGeneration: () => 1,
      ensureReady: async () => {
        throw new Error("Model binary missing");
      },
      infer: async () => {
        throw new Error("Model binary missing");
      },
    };

    const result = await lookupThesaurus(
      sampleDictionary,
      { sentence: "The bright room glowed.", from: 4, to: 10 },
      { adapter: failingAdapter, tracing: true },
    );

    assert.equal(result.unavailable, true);
    assert.deepEqual(result.synonyms, []);
    assert.match(result.unavailableReason ?? "", /Model binary missing/);
  });

  test("clears cached dictionary promise after network or parse failures so later calls recover", async () => {
    resetThesaurusDictionaryCache();
    let attempts = 0;
    const flakyFetch = (async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
      if (attempts === 2) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ version: 999 }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => sampleDictionary,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await assert.rejects(() => loadThesaurusDictionary(flakyFetch), /offline/);
    await assert.rejects(
      () => loadThesaurusDictionary(flakyFetch),
      /Unsupported thesaurus asset version/,
    );
    const loaded = await loadThesaurusDictionary(flakyFetch);
    assert.equal(loaded.version, sampleDictionary.version);
    assert.equal(attempts, 3);
    resetThesaurusDictionaryCache();
  });

  test("rejects continuation subword tokens before stripping ## prefix", () => {
    assert.equal(
      predictionRejectionReason("##less", "bright", null),
      "subword-fragment",
    );
    const traces = collectModelCandidates({
      original: "bright",
      analysis: null,
      inference: {
        predictions: [
          { token: "##less", tokenId: 2000, logit: 4, probability: 0.4 },
          { token: "vivid", tokenId: 2001, logit: 3, probability: 0.2 },
        ],
      } as MlmInferenceResult,
    });
    assert.equal(
      traces.find((item) => item.model?.tokens[0] === "##less")?.exclusion,
      "subword-fragment",
    );
    assert.equal(
      traces.find((item) => item.surface === "vivid")?.exclusion,
      null,
    );
  });

  test("preserves per-call tracing metadata on lookup cache hits and skips caching degraded validation", async () => {
    clearLookupCacheForTests();
    const readyStatus: MlmStatus = {
      selectedModel: "distilbert",
      modelLabel: "DistilBERT",
      version: "distilbert-base-uncased",
      quantization: "q8",
      requestedBackend: "webgpu",
      activeBackend: "wasm",
      downloadStatus: "cached",
      initState: "ready",
      assetBytes: 1000,
      initMs: 10,
      warmupMs: 5,
      available: true,
      fallback: false,
      fallbackReason: null,
      webgpuSupported: false,
      error: null,
      validatorLoaded: true,
      cacheStatus: "hit",
    };
    let validateCalls = 0;
    let failValidation = true;
    const mockAdapter: InferenceAdapter = {
      status: () => readyStatus,
      currentGeneration: () => 1,
      nextGeneration: () => 1,
      ensureReady: async () => readyStatus,
      infer: async ({ maskedText, candidates }) => ({
        workerRoundTripMs: 1,
        result: {
          maskedText,
          constructedInput: maskedText,
          inputStrategy: "concat",
          inputIds: [101, 103, 102],
          tokenTypeIds: null,
          tokens: ["[CLS]", "[MASK]", "[SEP]"],
          tokenCount: 3,
          maskIndex: 1,
          predictionIndex: 1,
          contextWindowTokens: 32,
          truncated: false,
          targetTokenCount: 1,
          limitations: [],
          originalTarget: null,
          predictions: [
            { token: "vivid", tokenId: 10, logit: 5, probability: 0.4 },
            { token: "radiant", tokenId: 11, logit: 4.5, probability: 0.3 },
          ],
          candidateScores: candidates.map((surface, i) => ({
            surface,
            tokenIds: [100 + i],
            tokens: [surface.toLowerCase()],
            method: "single-token-logit",
            logit: 4 - i * 0.1,
            logProbability: -1 - i * 0.1,
            meanLogProbability: -1 - i * 0.1,
            comparableScore: -1 - i * 0.1,
            exclusion: null,
          })),
          timing: {
            tokenizeMs: 1,
            inferMs: 2,
            scoreMs: 1,
            extraForwards: 0,
            totalMs: 4,
          },
        },
      }),
      validate: async ({ candidates }) => {
        validateCalls += 1;
        if (failValidation) {
          throw new Error("transient validator failure");
        }
        return {
          workerRoundTripMs: 2,
          result: {
            scores: candidates.map((surface) => ({
              surface,
              substitutedSentence: `The ${surface} room glowed.`,
              targetLast: 0.85,
              targetTop4: 0.88,
              originalTokens: 1,
              candidateTokens: 1,
              originalAggregation: "single",
              candidateAggregation: "single",
            })),
            timing: {
              tokenizeMs: 1,
              inferMs: 3,
              scoreMs: 1,
              totalMs: 5,
              sequences: candidates.length + 1,
              batches: 1,
              batchSize: 12,
              inputTokens: 40,
            },
          },
        };
      },
    };

    const input = { sentence: "The bright room glowed.", from: 4, to: 10 };
    const config = getThesaurusConfig();

    // 1. Failed validation returns degraded=true and must NOT populate cache.
    const degraded = await lookupThesaurus(sampleDictionary, input, {
      adapter: mockAdapter,
      config,
      tracing: false,
    });
    assert.equal(degraded.degraded, true);
    assert.match(degraded.degradedReason ?? "", /transient validator failure/);
    assert.equal(validateCalls, 1);

    // 2. Once validation recovers, retry runs validation and caches the validated lookup.
    failValidation = false;
    const untraced = await lookupThesaurus(sampleDictionary, input, {
      adapter: mockAdapter,
      config,
      tracing: false,
    });
    assert.equal(untraced.degraded, undefined);
    assert.equal(untraced.trace, undefined);
    assert.equal(validateCalls, 2);

    // 3. Subsequent traced call hits cache but still receives fresh trace with its own sessionId.
    const tracedA = await lookupThesaurus(sampleDictionary, input, {
      adapter: mockAdapter,
      config,
      tracing: true,
      sessionId: "sess-A",
    });
    const tracedB = await lookupThesaurus(sampleDictionary, input, {
      adapter: mockAdapter,
      config,
      tracing: true,
      sessionId: "sess-B",
    });
    assert.equal(validateCalls, 2);
    assert.equal(tracedA.trace?.sessionId, "sess-A");
    assert.equal(tracedB.trace?.sessionId, "sess-B");
    assert.notEqual(tracedA.trace?.lookupId, tracedB.trace?.lookupId);
    clearLookupCacheForTests();
  });

  test("applies configured suggestionLimit when injected adapter omits validate", async () => {
    clearLookupCacheForTests();
    const readyStatus: MlmStatus = {
      selectedModel: "distilbert",
      modelLabel: "DistilBERT",
      version: "distilbert-base-uncased",
      quantization: "q8",
      requestedBackend: "webgpu",
      activeBackend: "wasm",
      downloadStatus: "cached",
      initState: "ready",
      assetBytes: 1000,
      initMs: 10,
      warmupMs: 5,
      available: true,
      fallback: false,
      fallbackReason: null,
      webgpuSupported: false,
      error: null,
      validatorLoaded: false,
      cacheStatus: "hit",
    };
    const adapterWithoutValidate: InferenceAdapter = {
      status: () => readyStatus,
      currentGeneration: () => 1,
      nextGeneration: () => 1,
      ensureReady: async () => readyStatus,
      infer: async ({ maskedText, candidates }) => ({
        workerRoundTripMs: 1,
        result: {
          maskedText,
          constructedInput: maskedText,
          inputStrategy: "concat",
          inputIds: [101, 103, 102],
          tokenTypeIds: null,
          tokens: ["[CLS]", "[MASK]", "[SEP]"],
          tokenCount: 3,
          maskIndex: 1,
          predictionIndex: 1,
          contextWindowTokens: 32,
          truncated: false,
          targetTokenCount: 1,
          limitations: [],
          originalTarget: null,
          predictions: [
            { token: "vivid", tokenId: 10, logit: 5, probability: 0.4 },
            { token: "radiant", tokenId: 11, logit: 4.5, probability: 0.3 },
            { token: "luminous", tokenId: 12, logit: 4.2, probability: 0.2 },
            { token: "brilliant", tokenId: 13, logit: 4.0, probability: 0.1 },
          ],
          candidateScores: candidates.map((surface, i) => ({
            surface,
            tokenIds: [100 + i],
            tokens: [surface.toLowerCase()],
            method: "single-token-logit",
            logit: 4 - i * 0.1,
            logProbability: -1 - i * 0.1,
            meanLogProbability: -1 - i * 0.1,
            comparableScore: -1 - i * 0.1,
            exclusion: null,
          })),
          timing: {
            tokenizeMs: 1,
            inferMs: 2,
            scoreMs: 1,
            extraForwards: 0,
            totalMs: 4,
          },
        },
      }),
    };

    const result = await lookupThesaurus(
      sampleDictionary,
      { sentence: "The bright room glowed softly.", from: 4, to: 10 },
      {
        adapter: adapterWithoutValidate,
        config: { ...getThesaurusConfig(), suggestionLimit: 2 },
      },
    );
    assert.ok(result.synonyms.length <= 2);
    clearLookupCacheForTests();
  });
});
