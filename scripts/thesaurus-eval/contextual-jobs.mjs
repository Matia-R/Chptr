import { parseArgs, flagInteger, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import {
  judgmentsFromCache,
  prepareSemanticPools,
} from "../../src/lib/thesaurus/eval/learned-report.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { loadDictionary } from "../../src/lib/thesaurus/eval/runner.ts";
import { loadSemanticAssets } from "../../src/lib/thesaurus/mlm/semantic-assets.ts";
import {
  candidateFeatures,
  contextualPercentiles,
  FEATURE_NAMES,
  featureVector,
} from "../../src/lib/thesaurus/mlm/features.ts";
import { predictLogit, sigmoid } from "../../src/lib/thesaurus/mlm/logistic.ts";
import { rankCandidatePool } from "../../src/lib/thesaurus/mlm/ranking.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const { flags } = parseArgs(process.argv.slice(2));
const partition = flagString(flags, "partition", "validation");
const shortlist = flagInteger(flags, "shortlist", 0) ?? 0;
const outPath = flagString(
  flags,
  "out",
  `.cache/thesaurus-eval/contextual/${partition}-jobs.jsonl`,
);

const assets = await loadSemanticAssets();
if (!assets.vocab || !assets.embeddings || !assets.antonyms) {
  throw new Error("Missing embedding, vocab, or antonym assets.");
}

const runDir = flagString(
  flags,
  "run",
  partition === "train"
    ? ".cache/thesaurus-eval/runs/train-combined-ranking"
    : ".cache/thesaurus-eval/runs/validation-combined-ranking",
);
const dataset = selectExamples({ partition });
assertTuningSelection({
  partition,
  selected: dataset.selected,
  assignments: dataset.partitions.assignments,
});
const results = readJsonl(`${runDir}/results.jsonl`);
const candidatesByExample = new Map(
  results.map((row) => [
    row.exampleId,
    eligibleCandidates(row).map((candidate) => candidate.surface),
  ]),
);
const judgments = judgmentsFromCache(dataset.selected, candidatesByExample);
const pools = prepareSemanticPools({
  examples: dataset.selected,
  results,
  judgments,
  dictionary: loadDictionary(),
  vocab: assets.vocab,
  embeddings: assets.embeddings,
  antonyms: assets.antonyms,
});

const bundle = JSON.parse(
  readFileSync("src/lib/thesaurus/mlm/rankers/learned-rankers.json", "utf8"),
);
const model = bundle.models.both;
if (!model) throw new Error("Missing frozen Experiment 3 lr-both ranker.");

function scoreLearned(traces) {
  const percentiles = contextualPercentiles(traces);
  const means = Object.fromEntries(
    FEATURE_NAMES.both.map((name, index) => [
      name,
      model.standardizer.mean[index] ?? 0,
    ]),
  );
  return traces.map((trace, index) => {
    const features = candidateFeatures(trace, percentiles[index] ?? null);
    const raw = featureVector(features, "both", means);
    return {
      ...trace,
      usefulnessRaw: sigmoid(predictLogit({ ...model, platt: null }, raw)),
    };
  });
}

const lines = [];
let examples = 0;
for (const pool of pools) {
  const example = pool.example;
  if (example.text.slice(example.target.from, example.target.to) !== example.target.text) {
    throw new Error(`Offset mismatch for ${example.id}`);
  }
  const scored = scoreLearned(pool.traces);
  const ranked = rankCandidatePool(scored, {
    method: "lr-both",
    suggestionLimit: 10_000,
  }).traces.filter((trace) => trace.exclusion == null);
  const chosen = shortlist > 0 ? ranked.slice(0, shortlist) : ranked;
  if (!chosen.length) continue;
  examples += 1;
  for (const trace of chosen) {
    lines.push(
      JSON.stringify({
        exampleId: example.id,
        candidate: trace.surface,
        text: example.text,
        from: example.target.from,
        to: example.target.to,
        target: example.target.text,
      }),
    );
  }
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, lines.join("\n") + (lines.length ? "\n" : ""));
console.log(
  JSON.stringify({
    partition,
    shortlist: shortlist || "full",
    examples,
    jobs: lines.length,
    outPath,
  }),
);
