import { existsSync } from "node:fs";

import {
  parseArgs,
  flagBool,
  flagNumber,
  flagString,
} from "../../src/lib/thesaurus/eval/cli.ts";
import {
  assertTuningSelection,
  selectExamples,
} from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJson, readJsonl, writeJsonl } from "../../src/lib/thesaurus/eval/io.ts";

import { rerankHybridCandidates } from "../../src/lib/thesaurus/eval/rerank.ts";

const { flags } = parseArgs(process.argv.slice(2));
const runDir = flagString(flags, "run");
if (!runDir) throw new Error("--run is required");
const manifestPath = `${runDir}/manifest.json`;
if (!existsSync(manifestPath)) {
  throw new Error(`Missing run manifest: ${manifestPath}`);
}
const manifest = readJson(manifestPath);
const dataset = selectExamples({ partition: manifest.partition ?? "validation" });
assertTuningSelection({
  partition: manifest.partition,
  selected: dataset.selected,
  assignments: dataset.partitions.assignments,
  allowHeldOut: flagBool(flags, "allow-held-out"),
});
const strategy = flagString(flags, "strategy", "distilbert-hybrid");
const weights = flagString(flags, "weights");
const parsedWeights = weights
  ? Object.fromEntries(
      weights.split(",").map((part) => {
        const [key, value] = part.split("=");
        return [key, Number(value)];
      }),
    )
  : undefined;
const rows = readJsonl(`${runDir}/results.jsonl`).filter(
  (row) => row.strategy === strategy,
);
const reranked = rows.map((row) => {
  const next = rerankHybridCandidates(row.candidates, {
    weights: parsedWeights,
    suggestionLimit: flagNumber(flags, "suggestion-limit", 8),
    minLexicalConfidence: flagNumber(flags, "min-lexical-confidence"),
    minComparableScore: flagNumber(flags, "min-contextual-score"),
  });
  return {
    ...row,
    strategy: `${strategy}-rerank`,
    suggestions: next.suggestions,
    cycleList: next.suggestions.length
      ? [...next.suggestions, row.cycleList?.at(-1)].filter(Boolean)
      : [],
    candidates: next.candidates,
  };
});
const out = flagString(flags, "out", `${runDir}/reranked.jsonl`);
writeJsonl(out, reranked);
console.log("wrote", out, reranked.length);
