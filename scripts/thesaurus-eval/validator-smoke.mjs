import { loadMlmRuntime, runContextualValidation, runMaskedInference } from "../../src/lib/thesaurus/mlm/runtime.ts";

const status = await loadMlmRuntime({
  modelId: "distilbert",
  backend: "wasm",
  dtype: "q8",
  contextualValidation: true,
});
const sentence = "He gave her a cold response.";
const from = sentence.indexOf("cold");
const inference = await runMaskedInference({
  maskedText: "He gave her a [MASK] response.",
  candidates: ["distant", "warm", "icy", "chilly"],
  inputStrategy: "concat",
  sentence,
  targetFrom: from,
  targetTo: from + 4,
});
const validation = await runContextualValidation({
  sentence,
  targetFrom: from,
  targetTo: from + 4,
  candidates: ["distant", "warm", "icy", "chilly"],
});
console.log(
  JSON.stringify(
    {
      available: status.available,
      validatorLoaded: status.validatorLoaded,
      initMs: status.initMs,
      warmupMs: status.warmupMs,
      assetBytes: status.assetBytes,
      concatTop: inference.predictions.slice(0, 5).map((row) => row.token),
      concatMs: inference.timing.totalMs,
      validation: validation.scores,
      validationTiming: validation.timing,
    },
    null,
    2,
  ),
);
