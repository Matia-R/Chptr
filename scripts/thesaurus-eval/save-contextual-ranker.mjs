import { existsSync, writeFileSync } from "node:fs";

import { selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { readJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import {
  judgmentsFromCache,
  prepareSemanticPools,
} from "../../src/lib/thesaurus/eval/learned-report.ts";
import { evaluateSelectiveAndAdaptive } from "../../src/lib/thesaurus/eval/feasibility-report.ts";
import { eligibleCandidates } from "../../src/lib/thesaurus/eval/pool.ts";
import { loadDictionary } from "../../src/lib/thesaurus/eval/runner.ts";
import { loadSemanticAssets } from "../../src/lib/thesaurus/mlm/semantic-assets.ts";

const assets = await loadSemanticAssets();
if (!assets.vocab || !assets.embeddings || !assets.antonyms) {
  throw new Error("Missing embedding, vocab, or antonym assets.");
}

function loadPartition(partition, runDir) {
  const dataset = selectExamples({ partition });
  const results = readJsonl(`${runDir}/results.jsonl`);
  const candidatesByExample = new Map(
    results.map((row) => [
      row.exampleId,
      eligibleCandidates(row).map((candidate) => candidate.surface),
    ]),
  );
  const judgments = judgmentsFromCache(dataset.selected, candidatesByExample);
  return {
    judgments,
    pools: prepareSemanticPools({
      examples: dataset.selected,
      results,
      judgments,
      dictionary: loadDictionary(),
      vocab: assets.vocab,
      embeddings: assets.embeddings,
      antonyms: assets.antonyms,
    }),
  };
}

const train = loadPartition(
  "train",
  ".cache/thesaurus-eval/runs/train-combined-ranking",
);
const validation = loadPartition(
  "validation",
  ".cache/thesaurus-eval/runs/validation-combined-ranking",
);

const SHORTLISTS = [3, 5, 8, 10];
const q8TrainPath = ".cache/thesaurus-eval/contextual/train-v2pc-mixed.jsonl";
const q8ValPath = ".cache/thesaurus-eval/contextual/validation-v2pc-mixed.jsonl";
const q4TrainPath = ".cache/thesaurus-eval/contextual/train-q4fp16-mixed.jsonl";
const q4ValPath = ".cache/thesaurus-eval/contextual/validation-q4fp16-mixed.jsonl";

function trainSet(trainScoresPath, valScoresPath) {
  const trainScores = readJsonl(trainScoresPath);
  const validationScores = readJsonl(valScoresPath);
  const entries = {};
  for (const shortlist of SHORTLISTS) {
    const trained = evaluateSelectiveAndAdaptive({
      trainPools: train.pools,
      validationPools: validation.pools,
      trainJudgments: train.judgments,
      validationJudgments: validation.judgments,
      trainScores,
      validationScores,
      firstStage: "both",
      shortlist,
    });
    entries[String(shortlist)] = {
      shortlist,
      firstStage: "both",
      model: trained.fitted.model,
      means: trained.fitted.means,
      names: trained.fitted.names,
    };
  }
  return entries;
}

const q8Entries = trainSet(
  existsSync(q8TrainPath) ? q8TrainPath : ".cache/thesaurus-eval/contextual/train.jsonl",
  existsSync(q8ValPath) ? q8ValPath : ".cache/thesaurus-eval/contextual/validation.jsonl",
);
const byBackend = { q8: q8Entries };
if (existsSync(q4TrainPath) && existsSync(q4ValPath)) {
  byBackend.q4fp16 = trainSet(q4TrainPath, q4ValPath);
}

const primary = q8Entries["10"];
const bundle = {
  version: 2,
  trainedOn: "train",
  quantizedSource: existsSync(q8TrainPath)
    ? "distilbert-validator-v2-per-channel-q8-mixed"
    : "python-fp32",
  shortlist: 10,
  firstStage: "both",
  model: primary.model,
  means: primary.means,
  names: primary.names,
  byShortlist: q8Entries,
  byBackend,
};
const json = `${JSON.stringify(bundle, null, 2)}\n`;
writeFileSync("src/lib/thesaurus/mlm/rankers/contextual-ranker.json", json);
writeFileSync("public/thesaurus/contextual-ranker.json", json);
console.log(
  JSON.stringify(
    {
      version: bundle.version,
      quantizedSource: bundle.quantizedSource,
      shortlists: Object.keys(bundle.byShortlist),
      backends: Object.keys(bundle.byBackend),
      bytes: json.length,
    },
    null,
    2,
  ),
);
