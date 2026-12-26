import { writeFileSync, mkdirSync } from "node:fs";

import { maskTargetSpan } from "../../src/lib/thesaurus/mlm/mask.ts";
import {
  disposeMlmRuntime,
  loadMlmRuntime,
  runMaskedInference,
} from "../../src/lib/thesaurus/mlm/runtime.ts";

const TEXT =
  'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re happy with the product, it\'s too late"';
const FROM = TEXT.indexOf("happy");
const MODELS = ["distilbert", "bert-mini"];
const STRATEGIES = ["mask", "keep", "duplicate", "concat"];
const WARM_RUNS = 20;

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index] ?? 0;
}

function summarize(values) {
  return {
    n: values.length,
    median: percentile(values, 50),
    p95: percentile(values, 95),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

const masked = maskTargetSpan({
  text: TEXT,
  from: FROM,
  to: FROM + "happy".length,
});

const report = {
  runtime: "node",
  text: TEXT,
  target: "happy",
  warmRuns: WARM_RUNS,
  models: {},
};

for (const modelId of MODELS) {
  const coldStarted = performance.now();
  const status = await loadMlmRuntime({
    modelId,
    backend: "wasm",
    dtype: "q8",
  });
  const coldMs = performance.now() - coldStarted;
  report.models[modelId] = {
    coldInitMs: Math.round(coldMs * 100) / 100,
    initMs: status.initMs,
    warmupMs: status.warmupMs,
    strategies: {},
  };

  for (const strategy of STRATEGIES) {
    const once = async () =>
      runMaskedInference({
        maskedText: masked.maskedText,
        candidates: [],
        inputStrategy: strategy,
        sentence: masked.sentence,
        targetFrom: masked.localFrom,
        targetTo: masked.localTo,
      });
    await once();
    const infer = [];
    const total = [];
    let tokenCount = 0;
    let firstTokens = "";
    let deterministic = true;
    for (let i = 0; i < WARM_RUNS; i += 1) {
      const result = await once();
      infer.push(result.timing.inferMs);
      total.push(result.timing.totalMs);
      tokenCount = result.tokenCount;
      const tokens = result.predictions.map((item) => item.tokenId).join(",");
      if (!firstTokens) firstTokens = tokens;
      else if (tokens !== firstTokens) deterministic = false;
    }
    report.models[modelId].strategies[strategy] = {
      tokenCount,
      forwardPasses: 1,
      deterministic,
      inferMs: summarize(infer),
      totalMs: summarize(total),
    };
    console.log(modelId, strategy, report.models[modelId].strategies[strategy]);
  }
  await disposeMlmRuntime();
}

mkdirSync(".cache/thesaurus-eval/runs/validation-input-strategy", {
  recursive: true,
});
writeFileSync(
  ".cache/thesaurus-eval/runs/validation-input-strategy/node-perf.json",
  JSON.stringify(report, null, 2),
);
console.log("wrote node-perf.json");
