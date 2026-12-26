import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { isThesaurusEnabled } from "./feature-flag.ts";
import {
  THESAURUS_MODEL_ARTIFACTS,
  resolveMlmAssetUrl,
  resolveWasmBasePath,
} from "./mlm/assets.ts";
import { lookupThesaurus } from "./mlm/lookup.ts";
import type { InferenceAdapter } from "./mlm/lookup.ts";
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
});
