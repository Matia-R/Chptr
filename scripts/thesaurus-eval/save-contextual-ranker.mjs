import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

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
  if (!results.length) throw new Error(`No run results in ${runDir}`);
  const candidatesByExample = new Map(
    results.map((row) => [
      row.exampleId,
      eligibleCandidates(row).map((candidate) => candidate.surface),
    ]),
  );
  const judgments = judgmentsFromCache(dataset.selected, candidatesByExample);
  if (!judgments.size) throw new Error(`No training judgments for ${partition}`);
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
  if (!existsSync(trainScoresPath) || !existsSync(valScoresPath)) {
    throw new Error(`Missing contextual score files: ${trainScoresPath}, ${valScoresPath}`);
  }
  const trainScores = readJsonl(trainScoresPath);
  const validationScores = readJsonl(valScoresPath);
  if (!trainScores.length || !validationScores.length) {
    throw new Error("Contextual score files are empty.");
  }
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

const q8Train = existsSync(q8TrainPath)
  ? q8TrainPath
  : ".cache/thesaurus-eval/contextual/train.jsonl";
const q8Val = existsSync(q8ValPath)
  ? q8ValPath
  : ".cache/thesaurus-eval/contextual/validation.jsonl";
const q8Entries = trainSet(q8Train, q8Val);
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
const sourcePath = "src/lib/thesaurus/mlm/rankers/contextual-ranker.json";
const publicPath = "public/thesaurus/contextual-ranker.json";
mkdirSync(dirname(sourcePath), { recursive: true });
mkdirSync(dirname(publicPath), { recursive: true });
writeFileSync(`${sourcePath}.tmp`, json);
writeFileSync(`${publicPath}.tmp`, json);
renameSync(`${sourcePath}.tmp`, sourcePath);
renameSync(`${publicPath}.tmp`, publicPath);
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
