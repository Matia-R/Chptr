import { parseArgs, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl, writeJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import { judgmentsFromCache } from "../../src/lib/thesaurus/eval/learned-report.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { isSevereSemanticError, isUseful } from "../../src/lib/thesaurus/eval/classify.ts";
import { judgmentKey } from "../../src/lib/thesaurus/eval/metrics.ts";

const { flags } = parseArgs(process.argv.slice(2));
const partition = flagString(flags, "partition", "validation");
const runDir = flagString(
  flags,
  "run",
  partition === "train"
    ? ".cache/thesaurus-eval/runs/train-combined-ranking"
    : ".cache/thesaurus-eval/runs/validation-combined-ranking",
);
const outPath = flagString(
  flags,
  "out",
  `.cache/thesaurus-eval/contextual/${partition}-labels.jsonl`,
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
const rows = [];
for (const example of dataset.selected) {
  for (const surface of candidatesByExample.get(example.id) ?? []) {
    const judgment =
      judgments.get(judgmentKey(example.id, surface)) ??
      judgments.get(judgmentKey(example.id, surface.toLowerCase()));
    if (!judgment) continue;
    rows.push({
      exampleId: example.id,
      candidate: surface,
      useful: isUseful(judgment.derivedClassification),
      severe: isSevereSemanticError(judgment.scores),
      semantic: judgment.scores.semanticEquivalence,
      naturalness: judgment.scores.contextualNaturalness,
      antonymError: judgment.errorCategories.includes("antonym-or-contradiction"),
      wrongSense: judgment.errorCategories.includes("wrong-word-sense"),
      drift: judgment.errorCategories.includes("semantic-drift"),
      categories: example.categories,
      text: example.text,
      target: example.target.text,
    });
  }
}
writeJsonl(outPath, rows);
console.log(JSON.stringify({ partition, rows: rows.length, outPath }));
