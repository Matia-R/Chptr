import { lookupSynonyms } from "../engine.ts";
import { antonymEvidence, type AntonymIndex } from "../antonyms.ts";
import {
  surfaceSimilarity,
  type EmbeddingTable,
} from "../mlm/embeddings.ts";
import {
  candidateFeatures,
  contextualPercentiles,
  FEATURE_CONFIGS,
  FEATURE_NAMES,
  featureVector,
  type CandidateFeatures,
  type FeatureConfig,
} from "../mlm/features.ts";
import {
  applyStandardizer,
  fitLogisticRegression,
  fitPlatt,
  fitStandardizer,
  logLoss,
  predictLogit,
  predictProbability,
  sigmoid,
  type LogisticModel,
} from "../mlm/logistic.ts";
import {
  brierScore,
  expectedCalibrationError,
  reliabilityCurve,
} from "../mlm/calibration.ts";
import { rankCandidatePool } from "../mlm/ranking.ts";
import type { HybridCandidateTrace } from "../mlm/types.ts";
import type { WordPieceVocab } from "../mlm/wordpiece.ts";
import type { ThesaurusDictionary } from "../types.ts";
import { isSevereSemanticError, isUseful } from "./classify.ts";
import { loadDataset } from "./dataset.ts";
import { judgmentKey } from "./metrics.ts";
import { isEligibleCandidate } from "./pool.ts";
import {
  auroc,
  averagePrecision,
  judgmentsFromCache,
  spearman,
} from "./ranking-report.ts";
import type {
  CandidateJudgment,
  EvalCandidateRecord,
  EvaluationExample,
  ExampleRunResult,
} from "./schema.ts";

export type LearnedListMetrics = {
  method: string;
  limit: number | null;
  threshold: number | null;
  examples: number;
  top1Useful: number | null;
  top1UsefulAll: number | null;
  top3Success: number | null;
  precisionAt3: number | null;
  cyclingPrecision: number | null;
  usefulCoverage: number | null;
  severeSemanticErrorRate: number | null;
  antonymRate: number | null;
  wrongSenseRate: number | null;
  abstentionRate: number | null;
  appropriateAbstention: number | null;
  inappropriateAbstention: number | null;
  analysisFailureAbstention: number | null;
  unsuitablePoolAbstention: number | null;
  thresholdAbstention: number | null;
  averageSuggestionCount: number | null;
  suggestionCountDistribution: Record<"0" | "1" | "2" | "3" | "4+", number>;
  oracleUsefulCoverage: number | null;
  oracleGap: number | null;
};

type FeatureRow = {
  exampleId: string;
  groupId: string;
  surface: string;
  origin: string;
  useful: boolean;
  severe: boolean;
  semantic: number;
  naturalness: number;
  antonymError: boolean;
  wrongSense: boolean;
  features: CandidateFeatures;
  trace: HybridCandidateTrace;
};

export type PreparedExample = {
  example: EvaluationExample;
  result: ExampleRunResult | undefined;
  traces: HybridCandidateTrace[];
  poolTraces: HybridCandidateTrace[];
  rows: FeatureRow[];
  analysisFailed: boolean;
};

export function scoringTraces(pool: PreparedExample): HybridCandidateTrace[] {
  return pool.poolTraces.length ? pool.poolTraces : pool.traces;
}

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function lookupJudgment(
  judgments: Map<string, CandidateJudgment>,
  exampleId: string,
  surface: string,
) {
  return judgments.get(judgmentKey(exampleId, surface)) ?? null;
}

function traceFromRecord(candidate: EvalCandidateRecord): HybridCandidateTrace {
  const origin = candidate.origin === "baseline" ? "wordnet" : candidate.origin;
  const provenance =
    candidate.provenance && typeof candidate.provenance === "object"
      ? (candidate.provenance as {
          originalSenseId?: string;
          destinationSenseId?: string;
        })
      : null;
  return {
    lemma: candidate.lemma,
    surface: candidate.surface,
    origin,
    baselineRank: candidate.baselineRank,
    baselineScore: candidate.baselineScore,
    lexicalConfidence: candidate.lexicalConfidence,
    prior: candidate.prior,
    freq: candidate.freq,
    model:
      candidate.logProbability == null && candidate.comparableScore == null
        ? null
        : {
            surface: candidate.surface,
            tokenIds: candidate.tokenIds ?? [],
            tokens: candidate.tokens ?? [],
            method: (candidate.scoringMethod ??
              "single-token-logit") as HybridCandidateTrace["model"] extends infer T
              ? T extends { method: infer M }
                ? M
                : never
              : never,
            logit: candidate.logit,
            logProbability: candidate.logProbability,
            meanLogProbability: candidate.logProbability,
            comparableScore: candidate.comparableScore,
            exclusion: candidate.exclusion,
          },
    normalized: candidate.normalized,
    combinedScore: candidate.combinedScore,
    finalRank: candidate.finalRank,
    survived: candidate.survived,
    exclusion: candidate.exclusion,
    originalSenseId: provenance?.originalSenseId ?? null,
    destinationSenseId: provenance?.destinationSenseId ?? null,
  };
}

function groupIndex(examples: EvaluationExample[]) {
  const dataset = loadDataset();
  const byExample = new Map<string, string>();
  for (const [groupId, ids] of Object.entries(dataset.partitions.groups)) {
    for (const id of ids) byExample.set(id, groupId);
  }
  return new Map(
    examples.map((example) => [
      example.id,
      byExample.get(example.id) ?? example.contrastGroupId ?? example.id,
    ]),
  );
}

function senseForExample(
  dictionary: ThesaurusDictionary,
  example: EvaluationExample,
) {
  const lookup = lookupSynonyms(dictionary, {
    sentence: example.text,
    from: example.target.from,
    to: example.target.to,
  });
  return {
    lemma: lookup.analysis?.lemma ?? example.target.lemma ?? example.target.text,
    pos: lookup.analysis?.pos ?? example.target.pos ?? null,
    senseId: lookup.ranked[0]?.senseId ?? null,
    suggestions: lookup.synonyms,
  };
}

export function prepareSemanticPools(options: {
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  judgments: Map<string, CandidateJudgment>;
  dictionary: ThesaurusDictionary;
  vocab: WordPieceVocab;
  embeddings: EmbeddingTable;
  antonyms: AntonymIndex;
}): PreparedExample[] {
  const byId = new Map(options.results.map((row) => [row.exampleId, row]));
  const groups = groupIndex(options.examples);
  return options.examples.map((example) => {
    const result = byId.get(example.id);
    const sense = senseForExample(options.dictionary, example);
    const allTraces = (result?.candidates ?? []).map((candidate, candidateIndex) => {
      const trace = traceFromRecord(candidate);
      const similarity = surfaceSimilarity(
        example.target.text,
        candidate.surface,
        options.vocab,
        options.embeddings,
      );
      const antonym = antonymEvidence({
        index: options.antonyms,
        originalLemma: sense.lemma,
        originalPos: sense.pos,
        originalSenseId: trace.originalSenseId ?? sense.senseId,
        candidateLemma: candidate.lemma,
        destinationSenseId: trace.destinationSenseId ?? null,
      });
      return {
        ...trace,
        candidateIndex,
        originalSenseId: trace.originalSenseId ?? sense.senseId,
        embeddingCosine: similarity.cosine,
        embeddingTargetTokens: similarity.target.tokenCount,
        embeddingCandidateTokens: similarity.candidate.tokenCount,
        embeddingAggregation: similarity.candidate.aggregation,
        antonymSense: antonym.sense,
        antonymLemma: antonym.lemma,
      };
    });
    const percentiles = contextualPercentiles(allTraces);
    const percentileByIndex = new Map(
      allTraces.map((trace, index) => [
        trace.candidateIndex ?? index,
        percentiles[index] ?? null,
      ]),
    );
    const traces = allTraces.filter((trace) => {
      const candidate = result?.candidates[trace.candidateIndex ?? -1];
      return Boolean(result && candidate && isEligibleCandidate(result, candidate));
    });
    const rows = traces.flatMap((trace) => {
      const judgment = lookupJudgment(
        options.judgments,
        example.id,
        trace.surface,
      );
      if (!judgment) return [];
      return [
        {
          exampleId: example.id,
          groupId: groups.get(example.id) ?? example.id,
          surface: trace.surface,
          origin: trace.origin,
          useful: isUseful(judgment.derivedClassification),
          severe: isSevereSemanticError(judgment.scores),
          semantic: judgment.scores.semanticEquivalence,
          naturalness: judgment.scores.contextualNaturalness,
          antonymError: judgment.errorCategories.includes(
            "antonym-or-contradiction",
          ),
          wrongSense: judgment.errorCategories.includes("wrong-word-sense"),
          features: candidateFeatures(
            trace,
            percentileByIndex.get(trace.candidateIndex ?? -1) ?? null,
          ),
          trace,
        } satisfies FeatureRow,
      ];
    });
    return {
      example,
      result,
      traces,
      poolTraces: allTraces,
      rows,
      analysisFailed: !result || traces.length === 0,
    };
  });
}

function observedMeans(rows: FeatureRow[], config: FeatureConfig) {
  const means: Partial<Record<keyof CandidateFeatures, number>> = {};
  for (const name of FEATURE_NAMES[config]) {
    const values = rows
      .map((row) => row.features[name])
      .filter((value): value is number => typeof value === "number");
    means[name] = values.length
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : 0;
  }
  return means;
}

function matrix(
  rows: FeatureRow[],
  config: FeatureConfig,
  means: Partial<Record<keyof CandidateFeatures, number>>,
) {
  return rows.map((row) => featureVector(row.features, config, means));
}

function shuffle<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let state = seed >>> 0;
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function splitGroups(rows: FeatureRow[], seed: number, calibrationShare = 0.2) {
  const groups = [...new Set(rows.map((row) => row.groupId))];
  const shuffled = shuffle(groups, seed);
  const calibrationCount = Math.max(1, Math.round(shuffled.length * calibrationShare));
  const calibration = new Set(shuffled.slice(0, calibrationCount));
  return {
    fit: rows.filter((row) => !calibration.has(row.groupId)),
    calibration: rows.filter((row) => calibration.has(row.groupId)),
    fitGroups: shuffled.length - calibration.size,
    calibrationGroups: calibration.size,
  };
}

function fitConfig(options: {
  rows: FeatureRow[];
  config: FeatureConfig;
  seed: number;
}): {
  model: LogisticModel;
  cv: Array<{ regularization: number; logLoss: number | null }>;
  fitRows: number;
  calibrationRows: number;
} {
  const split = splitGroups(options.rows, options.seed);
  if (!options.rows.length || !split.fit.length) {
    throw new Error(
      "Refusing to fit a ranker without usable training rows and a non-empty fit split.",
    );
  }
  const means = observedMeans(split.fit, options.config);
  const lambdas = [100, 10, 1, 0.1, 0.01];
  const groups = [...new Set(split.fit.map((row) => row.groupId))];
  const shuffled = shuffle(groups, options.seed + 17);
  const folds = 5;
  const cv = lambdas.map((regularization) => {
    const losses: number[] = [];
    for (let fold = 0; fold < folds; fold += 1) {
      const held = new Set(
        shuffled.filter((_, index) => index % folds === fold),
      );
      const trainRows = split.fit.filter((row) => !held.has(row.groupId));
      const validRows = split.fit.filter((row) => held.has(row.groupId));
      if (!trainRows.length || !validRows.length) continue;
      const foldMeans = observedMeans(trainRows, options.config);
      const trainX = matrix(trainRows, options.config, foldMeans);
      const standardizer = fitStandardizer(trainX);
      const fitted = fitLogisticRegression({
        rows: trainX.map((row) => applyStandardizer(row, standardizer)),
        labels: trainRows.map((row) => (row.useful ? 1 : 0)),
        regularization,
      });
      const model: LogisticModel = {
        config: options.config,
        featureNames: FEATURE_NAMES[options.config],
        weights: fitted.weights,
        bias: fitted.bias,
        standardizer,
        regularization,
        platt: null,
      };
      const probs = matrix(validRows, options.config, foldMeans).map((row) =>
        predictProbability(model, row),
      );
      losses.push(logLoss(probs, validRows.map((row) => (row.useful ? 1 : 0))));
    }
    return { regularization, logLoss: mean(losses) };
  });
  const best = [...cv].sort(
    (a, b) => (a.logLoss ?? Infinity) - (b.logLoss ?? Infinity),
  )[0]!;
  const trainX = matrix(split.fit, options.config, means);
  const standardizer = fitStandardizer(trainX);
  const fitted = fitLogisticRegression({
    rows: trainX.map((row) => applyStandardizer(row, standardizer)),
    labels: split.fit.map((row) => (row.useful ? 1 : 0)),
    regularization: best.regularization,
  });
  const uncalibrated: LogisticModel = {
    config: options.config,
    featureNames: FEATURE_NAMES[options.config],
    weights: fitted.weights,
    bias: fitted.bias,
    standardizer,
    regularization: best.regularization,
    platt: null,
  };
  const calibrationMeans = means;
  const calibrationLogits = matrix(
    split.calibration,
    options.config,
    calibrationMeans,
  ).map((row) => predictLogit(uncalibrated, row));
  const platt = fitPlatt(
    calibrationLogits,
    split.calibration.map((row) => (row.useful ? 1 : 0)),
  );
  return {
    model: { ...uncalibrated, platt },
    cv,
    fitRows: split.fit.length,
    calibrationRows: split.calibration.length,
  };
}

function scoreTraces(
  traces: HybridCandidateTrace[],
  model: LogisticModel,
  config: FeatureConfig,
) {
  const percentiles = contextualPercentiles(traces);
  const means = Object.fromEntries(
    FEATURE_NAMES[config].map((name, index) => [
      name,
      model.standardizer.mean[index] ?? 0,
    ]),
  ) as Partial<Record<keyof CandidateFeatures, number>>;
  return traces.map((trace, index) => {
    const features = candidateFeatures(trace, percentiles[index] ?? null);
    const raw = featureVector(features, config, means);
    return {
      ...trace,
      usefulnessRaw: sigmoid(predictLogit({ ...model, platt: null }, raw)),
      usefulnessCalibrated: predictProbability(model, raw),
      calibration: model.platt ? ("platt" as const) : ("uncalibrated" as const),
    };
  });
}

function evaluateSuggestions(options: {
  method: string;
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
  rank: (pool: PreparedExample) => string[];
  limit: number | null;
  threshold: number | null;
}): LearnedListMetrics {
  const distribution = { "0": 0, "1": 0, "2": 0, "3": 0, "4+": 0 };
  let top1 = 0;
  let top1Denom = 0;
  let top3 = 0;
  let usefulCoverage = 0;
  let abstained = 0;
  let appropriate = 0;
  let inappropriate = 0;
  let analysisFailure = 0;
  let unsuitablePool = 0;
  let thresholdAbstention = 0;
  let suggestionTotal = 0;
  let usefulSuggestions = 0;
  let judgedSuggestions = 0;
  let severeSuggestions = 0;
  let antonymSuggestions = 0;
  let wrongSenseSuggestions = 0;
  let precision3Sum = 0;
  let precision3Denom = 0;
  let oracle = 0;

  for (const pool of options.pools) {
    const suggestions = options.rank(pool);
    const count = suggestions.length;
    suggestionTotal += count;
    if (count === 0) distribution["0"] += 1;
    else if (count === 1) distribution["1"] += 1;
    else if (count === 2) distribution["2"] += 1;
    else if (count === 3) distribution["3"] += 1;
    else distribution["4+"] += 1;

    const poolUseful = pool.rows.some((row) => row.useful);
    if (poolUseful) oracle += 1;
    const judgedSuggestionsForLookup = suggestions.flatMap((surface) => {
      const judgment = lookupJudgment(options.judgments, pool.example.id, surface);
      return judgment ? [judgment] : [];
    });
    judgedSuggestions += judgedSuggestionsForLookup.length;
    usefulSuggestions += judgedSuggestionsForLookup.filter((item) =>
      isUseful(item.derivedClassification),
    ).length;
    severeSuggestions += judgedSuggestionsForLookup.filter((item) =>
      isSevereSemanticError(item.scores),
    ).length;
    antonymSuggestions += judgedSuggestionsForLookup.filter((item) =>
      item.errorCategories.includes("antonym-or-contradiction"),
    ).length;
    wrongSenseSuggestions += judgedSuggestionsForLookup.filter((item) =>
      item.errorCategories.includes("wrong-word-sense"),
    ).length;

    const usefulFlags = suggestions.map((surface) => {
      const judgment = lookupJudgment(options.judgments, pool.example.id, surface);
      return judgment ? isUseful(judgment.derivedClassification) : false;
    });
    if (usefulFlags.some(Boolean)) usefulCoverage += 1;
    if (count === 0) {
      abstained += 1;
      if (pool.analysisFailed) analysisFailure += 1;
      else if (!poolUseful) unsuitablePool += 1;
      else thresholdAbstention += 1;
      if (poolUseful) inappropriate += 1;
      else appropriate += 1;
    } else {
      top1Denom += 1;
      if (usefulFlags[0]) top1 += 1;
      if (usefulFlags.slice(0, 3).some(Boolean)) top3 += 1;
      const top3Judged = suggestions.slice(0, 3);
      if (top3Judged.length) {
        precision3Sum +=
          top3Judged.filter((surface) => {
            const judgment = lookupJudgment(
              options.judgments,
              pool.example.id,
              surface,
            );
            return judgment ? isUseful(judgment.derivedClassification) : false;
          }).length / top3Judged.length;
        precision3Denom += 1;
      }
    }
  }

  const examples = options.pools.length;
  return {
    method: options.method,
    limit: options.limit,
    threshold: options.threshold,
    examples,
    top1Useful: top1Denom ? top1 / top1Denom : null,
    top1UsefulAll: examples ? top1 / examples : null,
    top3Success: examples ? top3 / examples : null,
    precisionAt3: precision3Denom ? precision3Sum / precision3Denom : null,
    cyclingPrecision: judgedSuggestions
      ? usefulSuggestions / judgedSuggestions
      : null,
    usefulCoverage: examples ? usefulCoverage / examples : null,
    severeSemanticErrorRate: judgedSuggestions
      ? severeSuggestions / judgedSuggestions
      : null,
    antonymRate: judgedSuggestions ? antonymSuggestions / judgedSuggestions : null,
    wrongSenseRate: judgedSuggestions
      ? wrongSenseSuggestions / judgedSuggestions
      : null,
    abstentionRate: examples ? abstained / examples : null,
    appropriateAbstention: abstained ? appropriate / abstained : null,
    inappropriateAbstention: abstained ? inappropriate / abstained : null,
    analysisFailureAbstention: examples ? analysisFailure / examples : null,
    unsuitablePoolAbstention: examples ? unsuitablePool / examples : null,
    thresholdAbstention: examples ? thresholdAbstention / examples : null,
    averageSuggestionCount: examples ? suggestionTotal / examples : null,
    suggestionCountDistribution: distribution,
    oracleUsefulCoverage: examples ? oracle / examples : null,
    oracleGap: examples ? oracle / examples - usefulCoverage / examples : null,
  };
}

function signalBlock(
  rows: FeatureRow[],
  name: string,
  getter: (row: FeatureRow) => number | null,
) {
  const available = rows.filter((row) => getter(row) != null);
  const scores = available.map((row) => getter(row)!);
  const useful = available.map((row) => row.useful);
  const severe = available.filter((row) => row.useful || row.severe);
  const antonyms = available.filter((row) => row.useful || row.antonymError);
  const byProvenance: Record<string, { n: number; auroc: number | null }> = {};
  for (const origin of ["wordnet", "model", "both"]) {
    const subset = available.filter((row) => row.origin === origin);
    byProvenance[origin] = {
      n: subset.length,
      auroc: auroc(
        subset.map((row) => getter(row)!),
        subset.map((row) => row.useful),
      ),
    };
  }
  return {
    signal: name,
    available: available.length,
    availability: rows.length ? available.length / rows.length : null,
    averagePrecision: averagePrecision(scores, useful),
    auroc: auroc(scores, useful),
    spearmanUsefulness: spearman(
      scores,
      useful.map((flag) => (flag ? 1 : 0)),
    ),
    spearmanSemantic: spearman(
      scores,
      available.map((row) => row.semantic),
    ),
    spearmanNaturalness: spearman(
      scores,
      available.map((row) => row.naturalness),
    ),
    usefulVsSevereAuroc: auroc(
      severe.map((row) => getter(row)!),
      severe.map((row) => row.useful),
    ),
    usefulVsAntonymAuroc: auroc(
      antonyms.map((row) => getter(row)!),
      antonyms.map((row) => row.useful),
    ),
    useful: {
      n: available.filter((row) => row.useful).length,
      mean: mean(available.filter((row) => row.useful).map((row) => getter(row)!)),
    },
    unsuitable: {
      n: available.filter((row) => !row.useful).length,
      mean: mean(
        available.filter((row) => !row.useful).map((row) => getter(row)!),
      ),
    },
    byProvenance,
  };
}

function antonymDetection(rows: FeatureRow[]) {
  const flagged = rows.filter((row) => row.features.antonymSense === 1);
  const lemmaFlagged = rows.filter(
    (row) => row.features.antonymLemma === 1 || row.features.antonymSense === 1,
  );
  const antonymErrors = rows.filter((row) => row.antonymError);
  const useful = rows.filter((row) => row.useful);
  return {
    senseFlagged: flagged.length,
    senseFlaggedUseful: flagged.filter((row) => row.useful).length,
    senseFlaggedAntonymError: flagged.filter((row) => row.antonymError).length,
    sensePrecisionAntonymError: flagged.length
      ? flagged.filter((row) => row.antonymError).length / flagged.length
      : null,
    senseRecallAntonymError: antonymErrors.length
      ? antonymErrors.filter((row) => row.features.antonymSense === 1).length /
        antonymErrors.length
      : null,
    usefulPenalized: useful.length
      ? useful.filter((row) => row.features.antonymSense === 1).length /
        useful.length
      : null,
    lemmaOrSenseFlagged: lemmaFlagged.length,
    lemmaOrSenseUseful: lemmaFlagged.filter((row) => row.useful).length,
  };
}

function representativeExamples(rows: FeatureRow[]) {
  const highSimUseful = [...rows]
    .filter((row) => row.useful && row.features.embeddingCosine != null)
    .sort(
      (a, b) =>
        (b.features.embeddingCosine ?? 0) - (a.features.embeddingCosine ?? 0),
    )
    .slice(0, 5);
  const highSimAntonym = [...rows]
    .filter((row) => row.antonymError && row.features.embeddingCosine != null)
    .sort(
      (a, b) =>
        (b.features.embeddingCosine ?? 0) - (a.features.embeddingCosine ?? 0),
    )
    .slice(0, 5);
  const senseAntonymHits = rows
    .filter((row) => row.features.antonymSense === 1)
    .slice(0, 8);
  const usefulPenalized = rows
    .filter((row) => row.useful && row.features.antonymSense === 1)
    .slice(0, 5);
  const lowSimUseful = [...rows]
    .filter((row) => row.useful && row.features.embeddingCosine != null)
    .sort(
      (a, b) =>
        (a.features.embeddingCosine ?? 0) - (b.features.embeddingCosine ?? 0),
    )
    .slice(0, 5);
  const summarize = (row: FeatureRow) => ({
    exampleId: row.exampleId,
    candidate: row.surface,
    origin: row.origin,
    useful: row.useful,
    cosine: row.features.embeddingCosine,
    antonymSense: row.features.antonymSense === 1,
    concatLogprob: row.features.concatLogprob,
  });
  return {
    highSimilarityUseful: highSimUseful.map(summarize),
    highSimilarityAntonyms: highSimAntonym.map(summarize),
    lowSimilarityUseful: lowSimUseful.map(summarize),
    senseAntonymHits: senseAntonymHits.map(summarize),
    usefulPenalizedByAntonym: usefulPenalized.map(summarize),
  };
}

function pairedComparison(options: {
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
  left: (pool: PreparedExample) => string[];
  right: (pool: PreparedExample) => string[];
}) {
  let improved = 0;
  let regressed = 0;
  let unchanged = 0;
  const byCategory: Record<string, { improved: number; regressed: number; n: number }> =
    {};
  for (const pool of options.pools) {
    const left = options.left(pool)[0];
    const right = options.right(pool)[0];
    const leftUseful = left
      ? isUseful(
          lookupJudgment(options.judgments, pool.example.id, left)
            ?.derivedClassification ?? "incorrect",
        )
      : false;
    const rightUseful = right
      ? isUseful(
          lookupJudgment(options.judgments, pool.example.id, right)
            ?.derivedClassification ?? "incorrect",
        )
      : false;
    const delta = Number(rightUseful) - Number(leftUseful);
    if (delta > 0) improved += 1;
    else if (delta < 0) regressed += 1;
    else unchanged += 1;
    for (const category of pool.example.categories) {
      const row = (byCategory[category] ??= { improved: 0, regressed: 0, n: 0 });
      row.n += 1;
      if (delta > 0) row.improved += 1;
      if (delta < 0) row.regressed += 1;
    }
  }
  return { improved, regressed, unchanged, byCategory };
}

function thresholdsFor(scores: number[], steps = 21) {
  if (!scores.length) return [];
  const sorted = [...scores].sort((a, b) => a - b);
  const values = [];
  for (let i = 0; i < steps; i += 1) {
    const index = Math.round((i / (steps - 1)) * (sorted.length - 1));
    values.push(Number(sorted[index]!.toFixed(4)));
  }
  return [...new Set(values)];
}

export function trainAndEvaluate(options: {
  trainExamples: EvaluationExample[];
  trainResults: ExampleRunResult[];
  trainJudgments: Map<string, CandidateJudgment>;
  validationExamples: EvaluationExample[];
  validationResults: ExampleRunResult[];
  validationJudgments: Map<string, CandidateJudgment>;
  dictionary: ThesaurusDictionary;
  vocab: WordPieceVocab;
  embeddings: EmbeddingTable;
  antonyms: AntonymIndex;
  seed?: number;
}) {
  const seed = options.seed ?? 20261225;
  const trainPools = prepareSemanticPools({
    examples: options.trainExamples,
    results: options.trainResults,
    judgments: options.trainJudgments,
    dictionary: options.dictionary,
    vocab: options.vocab,
    embeddings: options.embeddings,
    antonyms: options.antonyms,
  });
  const validationPools = prepareSemanticPools({
    examples: options.validationExamples,
    results: options.validationResults,
    judgments: options.validationJudgments,
    dictionary: options.dictionary,
    vocab: options.vocab,
    embeddings: options.embeddings,
    antonyms: options.antonyms,
  });
  const trainRows = trainPools.flatMap((pool) => pool.rows);
  const validationRows = validationPools.flatMap((pool) => pool.rows);

  const trained = Object.fromEntries(
    FEATURE_CONFIGS.map((config) => [
      config,
      fitConfig({ rows: trainRows, config, seed }),
    ]),
  ) as Record<FeatureConfig, ReturnType<typeof fitConfig>>;

  const models = Object.fromEntries(
    FEATURE_CONFIGS.map((config) => [config, trained[config].model]),
  ) as Record<FeatureConfig, LogisticModel>;

  const scoredValidation = Object.fromEntries(
    FEATURE_CONFIGS.map((config) => [
      config,
      validationPools.map((pool) => ({
        ...pool,
        traces: scoreTraces(scoringTraces(pool), models[config], config).filter(
          (trace) =>
            pool.traces.some(
              (eligible) => eligible.candidateIndex === trace.candidateIndex,
            ),
        ),
      })),
    ]),
  ) as Record<FeatureConfig, PreparedExample[]>;

  const rankLearned =
    (config: FeatureConfig, limit: number | null, threshold: number | null) =>
    (pool: PreparedExample) => {
      const scored =
        scoredValidation[config].find((row) => row.example.id === pool.example.id)
          ?.traces ?? pool.traces;
      return rankCandidatePool(scored, {
        method:
          config === "existing"
            ? "lr-existing"
            : config === "embed"
              ? "lr-embed"
              : config === "antonym"
                ? "lr-antonym"
                : config === "both-freq"
                  ? "lr-both-freq"
                  : "lr-both",
        suggestionLimit: limit,
        suggestionThreshold: threshold,
      }).suggestions;
    };

  const rankBaseline =
    (method: "dual-source" | "current-hybrid" | "concat-logprob", limit: number) =>
    (pool: PreparedExample) =>
      rankCandidatePool(pool.traces, { method, suggestionLimit: limit }).suggestions;

  const limits = [1, 3, 5, 8];
  const ranking = [
    ...(["dual-source", "current-hybrid", "concat-logprob"] as const).flatMap(
      (method) =>
        limits.map((limit) =>
          evaluateSuggestions({
            method,
            pools: validationPools,
            judgments: options.validationJudgments,
            rank: rankBaseline(method, limit),
            limit,
            threshold: null,
          }),
        ),
    ),
    ...FEATURE_CONFIGS.flatMap((config) =>
      limits.map((limit) =>
        evaluateSuggestions({
          method: `lr-${config}`,
          pools: validationPools,
          judgments: options.validationJudgments,
          rank: rankLearned(config, limit, null),
          limit,
          threshold: null,
        }),
      ),
    ),
  ];

  const wordnetBaseline = evaluateSuggestions({
    method: "wordnet-baseline",
    pools: validationPools,
    judgments: options.validationJudgments,
    rank: (pool) =>
      senseForExample(options.dictionary, pool.example).suggestions.slice(0, 8),
    limit: 8,
    threshold: null,
  });

  const signals = [
    signalBlock(validationRows, "concat-logprob", (row) => row.features.concatLogprob),
    signalBlock(validationRows, "lexical", (row) => row.features.lexical),
    signalBlock(validationRows, "prior", (row) => row.features.prior),
    signalBlock(validationRows, "frequency", (row) => row.features.freq),
    signalBlock(
      validationRows,
      "embedding-cosine",
      (row) => row.features.embeddingCosine,
    ),
    signalBlock(validationRows, "antonym-sense-inverted", (row) =>
      row.features.antonymSense === 1 ? 0 : 1,
    ),
    signalBlock(validationRows, "antonym-lemma-inverted", (row) =>
      row.features.antonymLemma === 1 || row.features.antonymSense === 1 ? 0 : 1,
    ),
    signalBlock(validationRows, "dual-source", (row) =>
      row.origin === "both" ? 1 : 0,
    ),
  ];

  const calibration = Object.fromEntries(
    FEATURE_CONFIGS.map((config) => {
      const scoredRows = validationRows.map((row) => {
        const pool = scoredValidation[config].find(
          (item) => item.example.id === row.exampleId,
        );
        const trace = pool?.traces.find((item) => item.surface === row.surface);
        return {
          raw: trace?.usefulnessRaw ?? 0,
          calibrated: trace?.usefulnessCalibrated ?? 0,
          useful: row.useful ? 1 : 0,
        };
      });
      return [
        config,
        {
          uncalibrated: {
            brier: brierScore(
              scoredRows.map((row) => row.raw),
              scoredRows.map((row) => row.useful),
            ),
            ece: expectedCalibrationError(
              scoredRows.map((row) => row.raw),
              scoredRows.map((row) => row.useful),
            ),
            reliability: reliabilityCurve(
              scoredRows.map((row) => row.raw),
              scoredRows.map((row) => row.useful),
            ),
          },
          platt: {
            brier: brierScore(
              scoredRows.map((row) => row.calibrated),
              scoredRows.map((row) => row.useful),
            ),
            ece: expectedCalibrationError(
              scoredRows.map((row) => row.calibrated),
              scoredRows.map((row) => row.useful),
            ),
            reliability: reliabilityCurve(
              scoredRows.map((row) => row.calibrated),
              scoredRows.map((row) => row.useful),
            ),
          },
        },
      ];
    }),
  );

  const bestConfig = [...FEATURE_CONFIGS].sort((a, b) => {
    const left = ranking.find((row) => row.method === `lr-${a}` && row.limit === 3);
    const right = ranking.find((row) => row.method === `lr-${b}` && row.limit === 3);
    return (right?.top1UsefulAll ?? -1) - (left?.top1UsefulAll ?? -1);
  })[0]!;

  const adaptiveScores = scoredValidation[bestConfig].flatMap((pool) =>
    pool.traces
      .map((trace) => trace.usefulnessRaw)
      .filter((value): value is number => value != null),
  );
  const adaptivePlatt = thresholdsFor(
    scoredValidation[bestConfig].flatMap((pool) =>
      pool.traces
        .map((trace) => trace.usefulnessCalibrated)
        .filter((value): value is number => value != null),
    ),
  ).map((threshold) =>
    evaluateSuggestions({
      method: `lr-${bestConfig}-platt`,
      pools: validationPools.map((pool) => ({
        ...pool,
        traces: (
          scoredValidation[bestConfig].find(
            (row) => row.example.id === pool.example.id,
          )?.traces ?? pool.traces
        ).map((trace) => ({
          ...trace,
          usefulnessRaw: trace.usefulnessCalibrated,
        })),
      })),
      judgments: options.validationJudgments,
      rank: (pool) =>
        rankCandidatePool(pool.traces, {
          method: "lr-both",
          suggestionLimit: null,
          suggestionThreshold: threshold,
        }).suggestions,
      limit: null,
      threshold,
    }),
  );
  const adaptive = thresholdsFor(adaptiveScores).map((threshold) =>
    evaluateSuggestions({
      method: `lr-${bestConfig}`,
      pools: validationPools,
      judgments: options.validationJudgments,
      rank: rankLearned(bestConfig, null, threshold),
      limit: null,
      threshold,
    }),
  );
  const fixed = limits.map((limit) =>
    evaluateSuggestions({
      method: `lr-${bestConfig}`,
      pools: validationPools,
      judgments: options.validationJudgments,
      rank: rankLearned(bestConfig, limit, null),
      limit,
      threshold: null,
    }),
  );

  const paired = {
    dualSourceVsBoth: pairedComparison({
      pools: validationPools,
      judgments: options.validationJudgments,
      left: rankBaseline("dual-source", 8),
      right: rankLearned("both", 8, null),
    }),
    existingVsBoth: pairedComparison({
      pools: validationPools,
      judgments: options.validationJudgments,
      left: rankLearned("existing", 8, null),
      right: rankLearned("both", 8, null),
    }),
    existingVsEmbed: pairedComparison({
      pools: validationPools,
      judgments: options.validationJudgments,
      left: rankLearned("existing", 8, null),
      right: rankLearned("embed", 8, null),
    }),
    existingVsAntonym: pairedComparison({
      pools: validationPools,
      judgments: options.validationJudgments,
      left: rankLearned("existing", 8, null),
      right: rankLearned("antonym", 8, null),
    }),
  };

  return {
    train: {
      examples: trainPools.length,
      judgedCandidates: trainRows.length,
      useful: trainRows.filter((row) => row.useful).length,
    },
    validation: {
      examples: validationPools.length,
      judgedCandidates: validationRows.length,
      useful: validationRows.filter((row) => row.useful).length,
      analysisFailures: validationPools.filter((pool) => pool.analysisFailed).length,
    },
    models,
    training: Object.fromEntries(
      FEATURE_CONFIGS.map((config) => [
        config,
        {
          regularization: trained[config].model.regularization,
          cv: trained[config].cv,
          fitRows: trained[config].fitRows,
          calibrationRows: trained[config].calibrationRows,
          coefficients: Object.fromEntries(
            trained[config].model.featureNames.map((name, index) => [
              name,
              trained[config].model.weights[index] ?? 0,
            ]),
          ),
          bias: trained[config].model.bias,
          platt: trained[config].model.platt,
        },
      ]),
    ),
    signals,
    antonyms: antonymDetection(validationRows),
    examples: representativeExamples(validationRows),
    ranking,
    wordnetBaseline,
    calibration,
    bestConfig,
    adaptive,
    adaptivePlatt,
    fixed,
    paired,
    failures: remainingFailures({
      pools: scoredValidation[bestConfig],
      judgments: options.validationJudgments,
      rank: rankLearned(bestConfig, 8, null),
    }),
  };
}

function remainingFailures(options: {
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
  rank: (pool: PreparedExample) => string[];
}) {
  const failures: Record<string, number> = {};
  for (const pool of options.pools) {
    for (const surface of options.rank(pool)) {
      const judgment = lookupJudgment(options.judgments, pool.example.id, surface);
      if (!judgment || isUseful(judgment.derivedClassification)) continue;
      for (const category of judgment.errorCategories.length
        ? judgment.errorCategories
        : ["unspecified"]) {
        failures[category] = (failures[category] ?? 0) + 1;
      }
    }
  }
  return failures;
}

export { judgmentsFromCache };
