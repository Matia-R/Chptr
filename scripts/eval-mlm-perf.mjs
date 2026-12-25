import { writeFileSync, mkdirSync } from "node:fs";

import { mlmModelSpec } from "../src/lib/thesaurus/mlm/catalog.ts";
import {
  disposeMlmRuntime,
  loadMlmRuntime,
  runMaskedInference,
} from "../src/lib/thesaurus/mlm/runtime.ts";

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

const MASKED =
  'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re [MASK] with the product, it\'s too late"';
const CANDIDATES = [
  "pleased",
  "satisfied",
  "content",
  "glad",
  "laughing",
  "bright",
  "contented",
  "fortunate",
];

const models = ["bert-tiny", "bert-mini", "bert-small", "distilbert"];
const report = {
  capturedAt: new Date().toISOString(),
  runtime: "node-transformers.js-onnx",
  note: "Node timings are a proxy for WASM inference cost. Browser WASM/WebGPU measurements are recorded separately when available.",
  models: {},
};

for (const modelId of models) {
  await disposeMlmRuntime();
  const spec = mlmModelSpec(modelId);
  const coldStarted = performance.now();
  const status = await loadMlmRuntime({
    modelId,
    backend: "wasm",
    dtype: "q8",
  });
  const coldInitMs = performance.now() - coldStarted;
  const cachedStarted = performance.now();
  await loadMlmRuntime({ modelId, backend: "wasm", dtype: "q8" });
  const cachedInitMs = performance.now() - cachedStarted;

  const first = await runMaskedInference({
    maskedText: MASKED,
    candidates: CANDIDATES,
  });
  const warm = [];
  const tokenize = [];
  const score = [];
  for (let i = 0; i < 20; i += 1) {
    const result = await runMaskedInference({
      maskedText: MASKED,
      candidates: CANDIDATES,
    });
    warm.push(result.timing.totalMs);
    tokenize.push(result.timing.tokenizeMs);
    score.push(result.timing.scoreMs);
  }

  report.models[modelId] = {
    assetBytes: spec.quantizedBytes + spec.tokenizerBytes,
    quantizedBytes: spec.quantizedBytes,
    coldInitMs,
    cachedInitMs,
    initMs: status.initMs,
    warmupMs: status.warmupMs,
    firstInferenceMs: first.timing.totalMs,
    warmInference: summarize(warm),
    tokenize: summarize(tokenize),
    candidateScoring: summarize(score),
    extraForwards: first.timing.extraForwards,
  };
  console.log(modelId, report.models[modelId].warmInference);
}

mkdirSync(".cache/mlm", { recursive: true });
writeFileSync(".cache/mlm/perf-report.json", JSON.stringify(report, null, 2));
console.log("wrote .cache/mlm/perf-report.json");
