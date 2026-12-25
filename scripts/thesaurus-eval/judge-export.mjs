import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  collectJudgeItems,
  defaultAgentEvaluator,
  loadJudgmentCache,
  pendingJudgeItems,
  writeAgentExport,
} from "../../src/lib/thesaurus/eval/agent-judge.ts";
import {
  parseArgs,
  flagBool,
  flagNumber,
  flagString,
} from "../../src/lib/thesaurus/eval/cli.ts";
import {
  parseExampleIds,
  selectExamples,
} from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl } from "../../src/lib/thesaurus/eval/io.ts";

const { flags } = parseArgs(process.argv.slice(2));
const runDir = flagString(flags, "run");
if (!runDir) throw new Error("--run is required");
const datasetDir = flagString(flags, "dataset", "data/thesaurus-eval/v1");
const partition = flagString(flags, "partition", "validation");
const exampleIds = parseExampleIds(flagString(flags, "example-ids"));
const maxExamples = flagNumber(flags, "max-examples");
const batchSize = flagNumber(flags, "batch-size", 8) ?? 8;
const seed = flagNumber(flags, "seed", 20261223) ?? 20261223;
const exhaustive = flagBool(flags, "exhaustive");
const eligiblePool = flagBool(flags, "eligible-pool");
const resume = !flagBool(flags, "rebuild");
const outDir = flagString(flags, "out", join(runDir, "agent-judge"));
const evaluator = defaultAgentEvaluator({
  provider: flagString(flags, "provider"),
  model: flagString(flags, "model"),
});

const dataset = selectExamples({
  dir: datasetDir,
  partition,
  exampleIds,
  maxExamples,
});
const results = existsSync(`${runDir}/results.jsonl`)
  ? readJsonl(`${runDir}/results.jsonl`)
  : [];
if (!results.length) {
  throw new Error(`No results found in ${runDir}/results.jsonl`);
}

const items = collectJudgeItems({
  examples: dataset.selected,
  results,
  evaluator,
  exhaustive,
  eligiblePool,
  seed,
});
const cache = loadJudgmentCache();
const pending = pendingJudgeItems({ items, evaluator, cache });
const manifest = writeAgentExport({
  outDir,
  runDir,
  datasetVersion: dataset.manifest.version,
  partition,
  examples: dataset.selected,
  items,
  pending,
  evaluator,
  batchSize,
  seed,
  exhaustive: exhaustive || eligiblePool,
  resume,
});

console.log({
  outDir,
  examples: dataset.selected.length,
  items: items.length,
  pending: pending.length,
  skippedCached: items.length - pending.length,
  batches: manifest.batches.length,
  evaluator,
  resume,
});
console.log(`Write judgments to ${outDir}/batches/<batch-id>.judgments.jsonl`);
