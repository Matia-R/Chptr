import { performance } from "node:perf_hooks";

import { selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { loadDictionary } from "../../src/lib/thesaurus/eval/runner.ts";
import { prepareSemanticPools } from "../../src/lib/thesaurus/eval/learned-report.ts";
import { judgmentsFromCache } from "../../src/lib/thesaurus/eval/ranking-report.ts";
import { loadSemanticAssets } from "../../src/lib/thesaurus/mlm/semantic-assets.ts";
import { floatTableFromBuffer } from "../../src/lib/thesaurus/mlm/embeddings.ts";
import { readFileSync } from "node:fs";

const assets = await loadSemanticAssets();
if (!assets.vocab || !assets.embeddings || !assets.antonyms) {
  throw new Error("Missing semantic assets");
}
const dictionary = loadDictionary();
const examples = selectExamples({ partition: "validation" }).selected;
const results = readJsonl(
  ".cache/thesaurus-eval/runs/validation-combined-ranking/results.jsonl",
);
const candidatesByExample = new Map(
  results.map((row) => [
    row.exampleId,
    eligibleCandidates(row).map((candidate) => candidate.surface),
  ]),
);
const judgments = judgmentsFromCache(examples, candidatesByExample);

const started = performance.now();
const pools = prepareSemanticPools({
  examples,
  results,
  judgments,
  dictionary,
  vocab: assets.vocab,
  embeddings: assets.embeddings,
  antonyms: assets.antonyms,
});
const elapsed = performance.now() - started;
const candidates = pools.reduce((sum, pool) => sum + pool.traces.length, 0);

const fp32 = floatTableFromBuffer(
  readFileSync(".cache/thesaurus-eval/embeddings/distilbert-fp32.f32").buffer,
  "fp32",
);
console.log(
  JSON.stringify(
    {
      examples: examples.length,
      candidates,
      featurePrepMs: Math.round(elapsed * 100) / 100,
      meanFeatureMsPerLookup: Math.round((elapsed / examples.length) * 100) / 100,
      embeddingBytes: {
        fp32: fp32.values.byteLength,
        shared: assets.embeddings.values.byteLength,
      },
      note: "Quantized-backend embedding parity is omitted until embeddings extracted from the validator graph can be compared with this fp32 table.",
    },
    null,
    2,
  ),
);
