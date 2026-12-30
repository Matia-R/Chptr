import { existsSync, writeFileSync } from "node:fs";

import {
  parseArgs,
  flagInteger,
  flagString,
} from "../../src/lib/thesaurus/eval/cli.ts";
import {
  assertTuningSelection,
  parseExampleIds,
  selectExamples,
} from "../../src/lib/thesaurus/eval/dataset.ts";
import {
  buildDiagnosticReport,
  renderDiagnosticMarkdown,
} from "../../src/lib/thesaurus/eval/diagnose.ts";
import { judgmentsForExamples } from "../../src/lib/thesaurus/eval/report.ts";
import {
  readJson,
  readJsonl,
  writeJson,
  writeJsonl,
} from "../../src/lib/thesaurus/eval/io.ts";

const { flags } = parseArgs(process.argv.slice(2));
const runDir = flagString(flags, "run");
if (!runDir) throw new Error("--run is required");
const datasetDir = flagString(flags, "dataset", "data/thesaurus-eval/v1");
const partition = flagString(flags, "partition", "validation");
const exampleIds = parseExampleIds(flagString(flags, "example-ids"));
const dataset = selectExamples({ dir: datasetDir, partition, exampleIds });
assertTuningSelection({
  partition,
  selected: dataset.selected,
  assignments: dataset.partitions.assignments,
});
const results = readJsonl(`${runDir}/results.jsonl`);
const cachePath = flagString(
  flags,
  "judgments",
  ".cache/thesaurus-eval/judgments/cache.jsonl",
);
const usingCache = existsSync(cachePath);
const judgmentRows = usingCache
  ? readJsonl(cachePath)
  : existsSync(`${runDir}/judgments.jsonl`)
    ? readJsonl(`${runDir}/judgments.jsonl`)
    : [];
const judgments = judgmentsForExamples(dataset.selected, judgmentRows, {
  requireKey: true,
});
const manifest = existsSync(`${runDir}/manifest.json`)
  ? readJson(`${runDir}/manifest.json`)
  : null;
const suggestionLimit =
  flagInteger(flags, "suggestion-limit") ??
  (typeof manifest?.config?.suggestionLimit === "number"
    ? manifest.config.suggestionLimit
    : 8);

const report = buildDiagnosticReport({
  examples: dataset.selected,
  results,
  judgments,
  suggestionLimit,
});
const inferencePath = `${runDir}/inference-cache.jsonl`;
const inferenceRows = existsSync(inferencePath) ? readJsonl(inferencePath) : [];
const inferenceKeys = new Set(inferenceRows.map((row) => row.key));
report.completeness.inferenceCache = {
  rows: inferenceRows.length,
  uniqueKeys: inferenceKeys.size,
  duplicateKeys: inferenceRows.length - inferenceKeys.size,
  modelStrategyResults: results.filter(
    (row) =>
      row.strategy !== "baseline" &&
      dataset.selected.some((example) => example.id === row.exampleId),
  ).length,
  note: "Inference cache rows are reusable masked-model scores. Duplicate keys can appear when a lookup was recomputed and appended.",
};
const { examples, ...summary } = report;
writeJson(`${runDir}/diagnostic.json`, {
  ...summary,
  examples: examples.map((example) => ({
    exampleId: example.exampleId,
    text: example.text,
    target: example.target,
    categories: example.categories,
    expectedBehavior: example.expectedBehavior,
    references: example.references,
    unionOracle: example.unionOracle,
    strategies: Object.fromEntries(
      Object.entries(example.strategies).map(([strategy, row]) => [
        strategy,
        {
          suggestions: row.suggestions,
          oracles: row.oracles,
          failure: row.failure,
        },
      ]),
    ),
  })),
});
writeJsonl(`${runDir}/diagnostic-examples.jsonl`, examples);
writeFileSync(`${runDir}/diagnostic.md`, renderDiagnosticMarkdown(report));
console.log("wrote", `${runDir}/diagnostic.md`);
console.log({
  uniqueEligible: report.completeness.uniqueEligible,
  recommendation: report.recommendation.priorities,
});
