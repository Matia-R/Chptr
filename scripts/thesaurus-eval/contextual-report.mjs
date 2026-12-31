import { parseArgs, flagString, flagNumber } from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl, readOptionalJsonl, writeJson } from "../../src/lib/thesaurus/eval/io.ts";
import {
  judgmentsFromCache,
  prepareSemanticPools,
} from "../../src/lib/thesaurus/eval/learned-report.ts";
import { evaluateContextualExperiment } from "../../src/lib/thesaurus/eval/contextual-report.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { loadDictionary } from "../../src/lib/thesaurus/eval/runner.ts";
import { loadSemanticAssets } from "../../src/lib/thesaurus/mlm/semantic-assets.ts";

const { flags } = parseArgs(process.argv.slice(2));
{
  const partition = flagString(flags, "partition", "validation");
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

function loadPartition(partition, runDir) {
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
  return { examples: dataset.selected, results, judgments, pools };
}

const train = loadPartition(
  "train",
  flagString(flags, "train-run", ".cache/thesaurus-eval/runs/train-combined-ranking"),
);
const validation = loadPartition(
  "validation",
  flagString(flags, "run", ".cache/thesaurus-eval/runs/validation-combined-ranking"),
);
const report = evaluateContextualExperiment({
  trainPools: train.pools,
  validationPools: validation.pools,
  trainJudgments: train.judgments,
  validationJudgments: validation.judgments,
  trainScores: readJsonl(
    flagString(flags, "train-scores", ".cache/thesaurus-eval/contextual/train.jsonl"),
  ),
  validationScores: readJsonl(
    flagString(
      flags,
      "validation-scores",
      ".cache/thesaurus-eval/contextual/validation.jsonl",
    ),
  ),
  trainNli: readOptionalJsonl(
    flagString(
      flags,
      "train-nli",
      ".cache/thesaurus-eval/contextual/train-top20-nli.jsonl",
    ),
  ),
  validationNli: readOptionalJsonl(
    flagString(
      flags,
      "validation-nli",
      ".cache/thesaurus-eval/contextual/validation-nli.jsonl",
    ),
  ),
  shortlist: flagNumber(flags, "shortlist", 20),
});

const outPath = flagString(
  flags,
  "out",
  ".cache/thesaurus-eval/runs/validation-combined-ranking/contextual-report.json",
);
writeJson(outPath, report);
console.log(
  JSON.stringify(
    {
      shortlist: report.shortlist,
      train: report.train,
      validation: report.validation,
      signals: report.signals,
      rankingLimit3: report.ranking.filter((row) => row.limit === 3),
      nliSignals: report.signals.filter((row) =>
        ["minEntailment", "bidirectionalEntailment", "maxContradictionInverted"].includes(
          row.signal,
        ),
      ),
      paired: Object.fromEntries(
        Object.entries(report.paired).map(([key, value]) => [
          key,
          {
            improved: value.improved,
            regressed: value.regressed,
            unchanged: value.unchanged,
          },
        ]),
      ),
      bestAdaptiveMethod: report.bestAdaptiveMethod,
    },
    null,
    2,
  ),
);
