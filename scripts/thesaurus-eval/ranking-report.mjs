import { writeFileSync } from "node:fs";

import { parseArgs, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl, writeJson } from "../../src/lib/thesaurus/eval/io.ts";
import {
  buildRankingReport,
  fitAvailableWeights,
  judgmentsFromCache,
} from "../../src/lib/thesaurus/eval/ranking-report.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";

const { flags } = parseArgs(process.argv.slice(2));
const partition = flagString(flags, "partition", "validation");
const runDir = flagString(
  flags,
  "run",
  `.cache/thesaurus-eval/runs/${partition}-combined-ranking`,
);
const trainRun = flagString(
  flags,
  "train-run",
  ".cache/thesaurus-eval/runs/train-combined-ranking",
);
const fit = flagString(flags, "fit", partition === "validation" ? "1" : "0") !== "0";

const dataset = selectExamples({ partition });
assertTuningSelection({
  partition,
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
const judgments = judgmentsFromCache(dataset.selected, candidatesByExample);

let weights;
let trainFit = null;
if (fit) {
  const train = selectExamples({ partition: "train" });
  assertTuningSelection({
    partition: "train",
    selected: train.selected,
    assignments: train.partitions.assignments,
  });
  const trainResults = readJsonl(`${trainRun}/results.jsonl`);
  const trainCandidates = new Map();
  for (const row of trainResults) {
    trainCandidates.set(
      row.exampleId,
      eligibleCandidates(row).map((candidate) => candidate.surface),
    );
  }
  const trainJudgments = judgmentsFromCache(train.selected, trainCandidates);
  trainFit = fitAvailableWeights({
    examples: train.selected,
    results: trainResults,
    judgments: trainJudgments,
  });
  weights = trainFit.weights;
}

const report = buildRankingReport({
  examples: dataset.selected,
  results,
  judgments,
  weights,
});
const out = {
  partition,
  trainFit,
  ...report,
};
writeJson(`${runDir}/ranking-report.json`, out);
writeFileSync(
  `${runDir}/ranking-report-summary.txt`,
  [
    `partition ${partition}`,
    `judged ${report.judgedCandidates} unjudged ${report.unjudgedCandidates}`,
    `best ${report.bestMethod}`,
    ...report.methods.map(
      (method) =>
        `${method.method}: top1 ${method.top1Useful} p@cycle ${method.cyclingPrecision} coverage ${method.usefulCoverage}`,
    ),
  ].join("\n") + "\n",
);
console.log(JSON.stringify({
  partition,
  judged: report.judgedCandidates,
  unjudged: report.unjudgedCandidates,
  bestMethod: report.bestMethod,
  weights: report.weights,
  methods: report.methods.map((method) => ({
    method: method.method,
    top1Useful: method.top1Useful,
    cyclingPrecision: method.cyclingPrecision,
    usefulCoverage: method.usefulCoverage,
  })),
}, null, 2));
