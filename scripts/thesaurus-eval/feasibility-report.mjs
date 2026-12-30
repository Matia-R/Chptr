import { parseArgs, flagString, flagNumber } from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl, writeJson } from "../../src/lib/thesaurus/eval/io.ts";
import {
  judgmentsFromCache,
  prepareSemanticPools,
} from "../../src/lib/thesaurus/eval/learned-report.ts";
import {
  evaluateFeasibilityExperiment,
  evaluateSelectiveAndAdaptive,
} from "../../src/lib/thesaurus/eval/feasibility-report.ts";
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
  return { judgments, pools };
}

const train = loadPartition(
  "train",
  flagString(flags, "train-run", ".cache/thesaurus-eval/runs/train-combined-ranking"),
);
const validation = loadPartition(
  "validation",
  flagString(flags, "run", ".cache/thesaurus-eval/runs/validation-combined-ranking"),
);
const trainScores = readJsonl(
  flagString(flags, "train-scores", ".cache/thesaurus-eval/contextual/train.jsonl"),
);
const validationScores = readJsonl(
  flagString(
    flags,
    "validation-scores",
    ".cache/thesaurus-eval/contextual/validation.jsonl",
  ),
);

const feasibility = evaluateFeasibilityExperiment({
  trainPools: train.pools,
  validationPools: validation.pools,
  trainJudgments: train.judgments,
  validationJudgments: validation.judgments,
  trainScores,
  validationScores,
});

const firstStage = flagString(flags, "first-stage", "antonym");
const shortlist = flagNumber(flags, "shortlist", 10);
const selective = evaluateSelectiveAndAdaptive({
  trainPools: train.pools,
  validationPools: validation.pools,
  trainJudgments: train.judgments,
  validationJudgments: validation.judgments,
  trainScores,
  validationScores,
  firstStage,
  shortlist,
});

const report = { feasibility, selective };
const outPath = flagString(
  flags,
  "out",
  ".cache/thesaurus-eval/runs/validation-combined-ranking/feasibility-report.json",
);
writeJson(outPath, report);

const pct = (value) => (value == null ? null : Math.round(value * 1000) / 10);
console.log(
  JSON.stringify(
    {
      shortlistQuality: feasibility.shortlistQuality.map((row) => ({
        shortlist: row.shortlist,
        sequences: row.sequences,
        first: {
          top1: pct(row.firstStage.top1UsefulAll),
          top3: pct(row.firstStage.top3Success),
          cycle: pct(row.firstStage.cyclingPrecision),
          severe: pct(row.firstStage.severeSemanticErrorRate),
        },
        reranked: {
          top1: pct(row.reranked.top1UsefulAll),
          top3: pct(row.reranked.top3Success),
          cycle: pct(row.reranked.cyclingPrecision),
          coverage: pct(row.reranked.usefulCoverage),
          severe: pct(row.reranked.severeSemanticErrorRate),
          oracleGap: pct(row.reranked.shortlistOracleGap),
        },
      })),
      featureAblation: feasibility.featureAblation.map((row) => ({
        config: row.config,
        shortlist: row.shortlist,
        firstOracle: pct(row.firstStage.shortlistOracleUsefulCoverage),
        firstTop1: pct(row.firstStage.top1UsefulAll),
        rerankTop1: pct(row.reranked.top1UsefulAll),
        rerankTop3: pct(row.reranked.top3Success),
        cycle: pct(row.reranked.cyclingPrecision),
        severe: pct(row.reranked.severeSemanticErrorRate),
      })),
      selective: {
        firstStage,
        shortlist,
        always: {
          top1: pct(selective.validation.always.top1UsefulAll),
          sequences: selective.validation.always.averageSequences,
          validatedShare: pct(selective.validation.always.validatedShare),
        },
        never: {
          top1: pct(selective.validation.never.top1UsefulAll),
          sequences: selective.validation.never.averageSequences,
        },
        uncertain: selective.validation.uncertain
          ? {
              method: selective.validation.uncertain.method,
              top1: pct(selective.validation.uncertain.top1UsefulAll),
              sequences: selective.validation.uncertain.averageSequences,
              validatedShare: pct(selective.validation.uncertain.validatedShare),
              severe: pct(selective.validation.uncertain.severeSemanticErrorRate),
            }
          : null,
        variable: selective.validation.variable
          ? {
              method: selective.validation.variable.method,
              top1: pct(selective.validation.variable.top1UsefulAll),
              sequences: selective.validation.variable.averageSequences,
              validatedShare: pct(selective.validation.variable.validatedShare),
              severe: pct(selective.validation.variable.severeSemanticErrorRate),
            }
          : null,
      },
    },
    null,
    2,
  ),
);
