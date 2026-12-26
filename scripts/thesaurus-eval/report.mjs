import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { parseArgs, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import {
  parseExampleIds,
  selectExamples,
} from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJson, readJsonl, writeJson } from "../../src/lib/thesaurus/eval/io.ts";
import {
  agreementReport,
  buildExampleComparisons,
  buildStrategyReport,
  failureAnalysis,
  pairedStrategyComparisons,
  renderMarkdownReport,
} from "../../src/lib/thesaurus/eval/report.ts";

const { flags } = parseArgs(process.argv.slice(2));
const runDir = flagString(flags, "run");
if (!runDir) throw new Error("--run is required");
const datasetDir = flagString(flags, "dataset", "data/thesaurus-eval/v1");
const partition = flagString(flags, "partition", "validation");
const exampleIds = parseExampleIds(flagString(flags, "example-ids"));
const dataset = selectExamples({ dir: datasetDir, partition, exampleIds });
const results = readJsonl(`${runDir}/results.jsonl`);
const judgmentsPath = flagString(flags, "judgments", `${runDir}/judgments.jsonl`);
const judgments = existsSync(judgmentsPath)
  ? readJsonl(judgmentsPath)
  : existsSync(".cache/thesaurus-eval/judgments/cache.jsonl")
    ? readJsonl(".cache/thesaurus-eval/judgments/cache.jsonl").map((row) => row.judgment)
    : [];
const manifest = existsSync(`${runDir}/manifest.json`)
  ? readJson(`${runDir}/manifest.json`)
  : null;
const dictionary = existsSync("public/thesaurus/oewn-2026.json")
  ? JSON.parse(readFileSync("public/thesaurus/oewn-2026.json", "utf8"))
  : { freq: {} };

const strategies = [...new Set(results.map((row) => row.strategy))];
const reports = strategies.map((strategy) =>
  buildStrategyReport({
    strategy,
    modelId: results.find((row) => row.strategy === strategy)?.modelId ?? null,
    examples: dataset.selected,
    results: results.filter((row) => row.strategy === strategy),
    judgments,
    targetFreq: dictionary.freq ?? {},
  }),
);

const baseline = results.filter((row) => row.strategy === "baseline");
const hybrid = results.filter((row) => row.strategy === "distilbert-hybrid");
const failures =
  baseline.length && hybrid.length
    ? failureAnalysis({
        examples: dataset.selected,
        baseline,
        hybrid,
        judgments,
      })
    : undefined;

const humanPath = flagString(flags, "human");
const agreement =
  humanPath && existsSync(humanPath)
    ? agreementReport(judgments, readJsonl(humanPath))
    : null;
const paired = pairedStrategyComparisons({
  examples: dataset.selected,
  results,
  strategies,
});
const examples = buildExampleComparisons({
  examples: dataset.selected,
  results,
});
const cost = existsSync(`${runDir}/judge-cost.json`)
  ? readJson(`${runDir}/judge-cost.json`)
  : existsSync(`${runDir}/judge-estimate.json`)
    ? readJson(`${runDir}/judge-estimate.json`)
    : null;

const lookupMs = {};
for (const strategy of strategies) {
  const values = results
    .filter((row) => row.strategy === strategy)
    .map((row) => row.lookupMs);
  lookupMs[strategy] = values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;
}

const report = {
  schema: "chptr.thesaurus.eval.report.v1",
  datasetVersion: dataset.manifest.version,
  partition,
  manifest,
  strategies: reports,
  failures,
  agreement,
  paired,
  examples,
  cost,
  performance: {
    runtime: "node",
    note: "Node timings are not browser latency.",
    averageLookupMs: lookupMs,
  },
  notes: [
    "Human reference replacements are non-exhaustive.",
    "LLM judgments are provisional and should be read with calibration results.",
    "Node timings are not browser latency.",
    judgments.length
      ? "Quality metrics that depend on usefulness require judged candidates."
      : "No LLM judgments were loaded; usefulness metrics will be empty and reference recall remains available.",
  ],
};
writeJson(`${runDir}/report.json`, report);
writeFileSync(
  `${runDir}/report.md`,
  renderMarkdownReport({
    datasetVersion: dataset.manifest.version,
    partition,
    strategies: reports,
    failures,
    paired,
    cost,
    notes: report.notes,
  }),
);
console.log("wrote", `${runDir}/report.md`);
