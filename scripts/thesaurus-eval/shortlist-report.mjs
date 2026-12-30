import { parseArgs, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl, writeJson } from "../../src/lib/thesaurus/eval/io.ts";
import {
  judgmentsFromCache,
  prepareSemanticPools,
} from "../../src/lib/thesaurus/eval/learned-report.ts";
import {
  analyzeShortlists,
  recommendShortlist,
} from "../../src/lib/thesaurus/eval/shortlist-report.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { loadDictionary } from "../../src/lib/thesaurus/eval/runner.ts";
import { loadSemanticAssets } from "../../src/lib/thesaurus/mlm/semantic-assets.ts";

const { flags } = parseArgs(process.argv.slice(2));
const partition = flagString(flags, "partition", "validation");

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
const analysis = analyzeShortlists({ pools, judgments });
const recommendation = recommendShortlist(analysis);
const outPath = `${runDir}/shortlist-report.json`;
writeJson(outPath, { partition, analysis, recommendation });
console.log(JSON.stringify({ partition, recommendation, analysis }, null, 2));
