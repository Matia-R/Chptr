import { performance } from "node:perf_hooks";

import { selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { loadDictionary } from "../../src/lib/thesaurus/eval/runner.ts";
import { prepareSemanticPools } from "../../src/lib/thesaurus/eval/learned-report.ts";
import { judgmentsFromCache } from "../../src/lib/thesaurus/eval/ranking-report.ts";
import { loadSemanticAssets } from "../../src/lib/thesaurus/mlm/semantic-assets.ts";
import {
  floatTableFromBuffer,
  q8TableFromBuffer,
} from "../../src/lib/thesaurus/mlm/embeddings.ts";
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
const q8meta = JSON.parse(
  readFileSync("public/mlm/distilbert/embeddings.q8.json", "utf8"),
);
const q8 = q8TableFromBuffer(
  readFileSync("public/mlm/distilbert/embeddings.q8.bin").buffer,
  q8meta.scale,
  q8meta.zeroPoint,
  "q8",
);
const q8Pools = prepareSemanticPools({
  examples,
  results,
  judgments,
  dictionary,
  vocab: assets.vocab,
  embeddings: q8,
  antonyms: assets.antonyms,
});
let abs = 0;
let n = 0;
let max = 0;
for (let i = 0; i < pools.length; i += 1) {
  const left = pools[i].traces;
  const right = q8Pools[i].traces;
  for (let j = 0; j < left.length; j += 1) {
    const a = left[j].embeddingCosine;
    const b = right[j].embeddingCosine;
    if (a == null || b == null) continue;
    const diff = Math.abs(a - b);
    abs += diff;
    max = Math.max(max, diff);
    n += 1;
  }
}

console.log(
  JSON.stringify(
    {
      examples: examples.length,
      candidates,
      featurePrepMs: Math.round(elapsed * 100) / 100,
      meanFeatureMsPerLookup: Math.round((elapsed / examples.length) * 100) / 100,
      q8VsFp32: {
        compared: n,
        meanAbsCosineDiff: n ? abs / n : null,
        maxAbsCosineDiff: max,
      },
      embeddingBytes: {
        fp32: fp32.values.byteLength,
        q8: q8.values.byteLength,
      },
    },
    null,
    2,
  ),
);
