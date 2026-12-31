import { writeFileSync } from "node:fs";

import {
  parseArgs,
  flagString,
} from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import {
  summarizeStrategyPool,
  summarizeUnionPool,
} from "../../src/lib/thesaurus/eval/input-strategy-report.ts";
import { readJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import {
  indexJudgments,
  judgmentKey,
  pairedBinaryDifference,
} from "../../src/lib/thesaurus/eval/metrics.ts";
import { judgmentsForExamples } from "../../src/lib/thesaurus/eval/report.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { isUseful } from "../../src/lib/thesaurus/eval/classify.ts";

const { flags } = parseArgs(process.argv.slice(2));
const runDir = flagString(
  flags,
  "run",
  ".cache/thesaurus-eval/runs/validation-input-strategy",
);
const partition = flagString(flags, "partition", "validation");

const dataset = selectExamples({ partition });
assertTuningSelection({
  partition,
  selected: dataset.selected,
  assignments: dataset.partitions.assignments,
});
const results = readJsonl(`${runDir}/results.jsonl`);
const judgmentRows = readJsonl(
  flagString(flags, "judgments", `${runDir}/judgments.jsonl`),
);
const judgments = indexJudgments(
  judgmentsForExamples(dataset.selected, judgmentRows, { requireKey: true }),
);
const baseline = results.filter((row) => row.strategy === "baseline");
const strategies = [...new Set(results.map((row) => row.strategy))].filter(
  (strategy) => strategy !== "baseline",
);

function coverageSet(strategy) {
  const byExample = new Map(
    results
      .filter((row) => row.strategy === strategy)
      .map((row) => [row.exampleId, row]),
  );
  const covered = new Map();
  for (const example of dataset.selected) {
    const result = byExample.get(example.id);
    if (!result) continue;
    const eligible = eligibleCandidates(result);
    let missing = false;
    let useful = false;
    for (const candidate of eligible) {
      const judgment = judgments.get(judgmentKey(example.id, candidate.surface));
      if (!judgment) {
        missing = true;
        break;
      }
      if (isUseful(judgment.derivedClassification)) useful = true;
    }
    if (!missing) covered.set(example.id, useful);
  }
  return covered;
}

const pools = strategies.map((strategy) =>
  summarizeStrategyPool({
    strategy,
    examples: dataset.selected,
    results,
    baseline,
    judgments,
  }),
);
const unions = strategies.map((strategy) =>
  summarizeUnionPool({
    strategy,
    examples: dataset.selected,
    results,
    baseline,
    judgments,
  }),
);
const baselinePool = summarizeStrategyPool({
  strategy: "baseline",
  examples: dataset.selected,
  results,
  baseline,
  judgments,
});
const baselineUnion = summarizeUnionPool({
  strategy: "baseline",
  examples: dataset.selected,
  results: baseline,
  baseline,
  judgments,
});

const paired = [];
for (const model of ["distilbert", "bert-mini"]) {
  const control = coverageSet(`${model}-mask-model-only`);
  for (const strategy of ["keep", "duplicate", "concat"]) {
    const variant = coverageSet(`${model}-${strategy}-model-only`);
    const ids = [...control.keys()].filter((id) => variant.has(id));
    const difference = pairedBinaryDifference(
      ids.map((id) => control.get(id)),
      ids.map((id) => variant.get(id)),
    );
    paired.push({
      model,
      strategy,
      n: difference.n,
      delta: difference.delta,
      maskOnly: difference.leftOnly,
      strategyOnly: difference.rightOnly,
    });
  }
}

const report = {
  partition,
  examples: dataset.selected.length,
  baselinePool,
  baselineUnion,
  pools,
  unions,
  paired,
};
const out = flagString(flags, "out", `${runDir}/input-strategy-report.json`);
writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ out, pools: pools.map((pool) => ({
  strategy: pool.strategy,
  judgedExamples: pool.judgedExamples,
  usefulCoverage: pool.usefulCoverage,
  unjudgedEligible: pool.unjudgedEligible,
})) }, null, 2));
