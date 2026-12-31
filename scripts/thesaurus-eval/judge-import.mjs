import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  defaultAgentEvaluator,
  importAgentJudgments,
  renderJudgmentReview,
} from "../../src/lib/thesaurus/eval/agent-judge.ts";
import { parseArgs, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import {
  parseExampleIds,
  selectExamples,
} from "../../src/lib/thesaurus/eval/dataset.ts";
import { ensureDir, readJson } from "../../src/lib/thesaurus/eval/io.ts";

const { flags } = parseArgs(process.argv.slice(2));
const runDir = flagString(flags, "run");
if (!runDir) throw new Error("--run is required");
const exportDir = flagString(flags, "export", join(runDir, "agent-judge"));
const datasetDir = flagString(flags, "dataset", "data/thesaurus-eval/v1");
const manifest = readJson(join(exportDir, "manifest.json"));
const partition =
  flagString(flags, "partition") ?? manifest.partition ?? "validation";
const outPath = flagString(flags, "out", `${runDir}/judgments.jsonl`);
const reviewPath = flagString(flags, "review", `${runDir}/judgments-review.md`);

if (!existsSync(join(exportDir, "item-index.jsonl"))) {
  throw new Error(`No agent export found in ${exportDir}`);
}

const evaluator = defaultAgentEvaluator(manifest.evaluator);
const result = importAgentJudgments({
  exportDir,
  outPath,
  evaluator,
});

const exampleIds =
  parseExampleIds(flagString(flags, "example-ids")) ?? manifest.exampleIds;
const dataset = selectExamples({
  dir: datasetDir,
  partition,
  exampleIds,
});
ensureDir(dirname(reviewPath));
writeFileSync(
  reviewPath,
  renderJudgmentReview({
    examples: dataset.selected,
    judgments: result.imported,
    evaluator,
  }),
);

console.log({
  imported: result.imported.length,
  skipped: result.skipped,
  pending: result.pending,
  errors: result.errors,
  outPath,
  reviewPath,
  evaluator,
});
if (result.errors.length) process.exitCode = 1;
if (result.pending) {
  console.log("Import is partial. Judge the remaining pending items and re-run import.");
}
