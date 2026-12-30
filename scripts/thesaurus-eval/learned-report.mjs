import { mkdirSync, writeFileSync } from "node:fs";

import { parseArgs, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl, writeJson } from "../../src/lib/thesaurus/eval/io.ts";
import {
  judgmentsFromCache,
  trainAndEvaluate,
} from "../../src/lib/thesaurus/eval/learned-report.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { loadDictionary } from "../../src/lib/thesaurus/eval/runner.ts";
import { loadSemanticAssets } from "../../src/lib/thesaurus/mlm/semantic-assets.ts";

const { flags } = parseArgs(process.argv.slice(2));
const partition = flagString(flags, "partition", "validation");
{
  const requested = selectExamples({ partition });
  assertTuningSelection({
    partition,
    selected: requested.selected,
    assignments: requested.partitions.assignments,
  });
}

const assets = await loadSemanticAssets();
if (!assets.vocab || !assets.embeddings || !assets.antonyms) {
  throw new Error("Missing embedding, vocab, or antonym assets.");
}

function judgmentsFor(partitionName, runDir) {
  const dataset = selectExamples({ partition: partitionName });
  assertTuningSelection({
    partition: partitionName,
    selected: dataset.selected,
    assignments: dataset.partitions.assignments,
  });
  const results = readJsonl(`${runDir}/results.jsonl`);
  const candidatesByExample = new Map();
  for (const row of results) {
    candidatesByExample.set(
      row.exampleId,
      eligibleCandidates(row).map((candidate) => candidate.surface),
    );
  }
  return {
    examples: dataset.selected,
    results,
    judgments: judgmentsFromCache(dataset.selected, candidatesByExample),
  };
}

const train = judgmentsFor(
  "train",
  flagString(flags, "train-run", ".cache/thesaurus-eval/runs/train-combined-ranking"),
);
const validation = judgmentsFor(
  "validation",
  flagString(
    flags,
    "run",
    ".cache/thesaurus-eval/runs/validation-combined-ranking",
  ),
);

const report = trainAndEvaluate({
  trainExamples: train.examples,
  trainResults: train.results,
  trainJudgments: train.judgments,
  validationExamples: validation.examples,
  validationResults: validation.results,
  validationJudgments: validation.judgments,
  dictionary: loadDictionary(),
  vocab: assets.vocab,
  embeddings: assets.embeddings,
  antonyms: assets.antonyms,
});

const bundle = {
  version: 1,
  trainedOn: "train",
  models: report.models,
};
mkdirSync("src/lib/thesaurus/mlm/rankers", { recursive: true });
writeJson("src/lib/thesaurus/mlm/rankers/learned-rankers.json", bundle);
writeJson("public/thesaurus/learned-rankers.json", bundle);

const outDir = ".cache/thesaurus-eval/runs/validation-combined-ranking";
writeJson(`${outDir}/learned-report.json`, {
  partition: "validation",
  embeddingSource: assets.embeddings.source,
  ...report,
  models: undefined,
});
writeFileSync(
  `${outDir}/learned-report-summary.txt`,
  [
    `best ${report.bestConfig}`,
    `wordnet top1all ${report.wordnetBaseline.top1UsefulAll}`,
    ...report.ranking
      .filter((row) => row.limit === 3)
      .map(
        (row) =>
          `${row.method} limit3: top1all ${row.top1UsefulAll} p@cycle ${row.cyclingPrecision} coverage ${row.usefulCoverage} severe ${row.severeSemanticErrorRate}`,
      ),
  ].join("\n") + "\n",
);
console.log(
  JSON.stringify(
    {
      bestConfig: report.bestConfig,
      validation: report.validation,
      limit3: report.ranking.filter((row) => row.limit === 3),
      antonyms: report.antonyms,
      signals: report.signals.map((signal) => ({
        signal: signal.signal,
        auroc: signal.auroc,
        averagePrecision: signal.averagePrecision,
        spearmanSemantic: signal.spearmanSemantic,
      })),
    },
    null,
    2,
  ),
);
