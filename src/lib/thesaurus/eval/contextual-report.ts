import { readFileSync } from "node:fs";

import {
  candidateFeatures,
  contextualPercentiles,
  FEATURE_NAMES,
  featureVector,
  type CandidateFeatures,
} from "../mlm/features.ts";
import type { LearnedRankerBundle } from "../mlm/learned-rankers.ts";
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
import { isSevereSemanticError, isUseful } from "./classify.ts";
import { judgmentKey } from "./metrics.ts";
import type { PreparedExample } from "./learned-report.ts";
import {
  auroc,
  averagePrecision,
  spearman,
} from "./ranking-report.ts";
import type { CandidateJudgment, EvaluationExample } from "./schema.ts";

export const CONTEXTUAL_SIGNALS = [
  "targetLast",
  "targetTop4",
  "surroundLast",
  "contextLast",
  "attentionLast",
  "attentionTop4",
] as const;

export type ContextualSignal = (typeof CONTEXTUAL_SIGNALS)[number];

export type ContextualScore = {
  exampleId: string;
  candidate: string;
  originalSentence: string;
  substitutedSentence: string;
  originalTokens: number;
  candidateTokens: number;
  originalAggregation: string;
  candidateAggregation: string;
  targetLast: number | null;
  targetTop4: number | null;
  surroundLast: number | null;
  contextLast: number | null;
  attentionLast: number | null;
  attentionTop4: number | null;
};

export type NliScore = {
  exampleId: string;
  candidate: string;
  forwardEntailment: number | null;
  backwardEntailment: number | null;
  minEntailment: number | null;
  bidirectionalEntailment: number | null;
  forwardContradiction: number | null;
  backwardContradiction: number | null;
  maxContradiction: number | null;
};

type Stage2Config =
  | "both"
  | "both-target"
  | "both-surround"
  | "both-combo"
  | "both-nli"
  | "both-target-nli";

type Stage2Features = CandidateFeatures &
  Record<ContextualSignal, number | null> & {
    contextualMissing: number;
    minEntailment: number | null;
    maxContradiction: number | null;
    bidirectionalEntailment: number | null;
    nliMissing: number;
  };

type Stage2Row = {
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
  contradiction: boolean;
  drift: boolean;
  categories: string[];
  features: Stage2Features;
  contextual: ContextualScore | null;
  firstStageScore: number | null;
  text: string;
  target: string;
  judged?: boolean;
};

const BOTH_NAMES = FEATURE_NAMES.both;
const CONFIG_FEATURES: Record<Stage2Config, string[]> = {
  both: [...BOTH_NAMES],
  "both-target": [...BOTH_NAMES, "targetLast", "targetTop4"],
  "both-surround": [...BOTH_NAMES, "surroundLast", "contextLast"],
  "both-combo": [
    ...BOTH_NAMES,
    "targetLast",
    "targetTop4",
    "surroundLast",
    "attentionTop4",
  ],
  "both-nli": [...BOTH_NAMES, "minEntailment", "maxContradiction"],
  "both-target-nli": [
    ...BOTH_NAMES,
    "targetLast",
    "targetTop4",
    "minEntailment",
    "maxContradiction",
  ],
};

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

function loadFrozenBothRanker(): LogisticModel {
  const bundle = JSON.parse(
    readFileSync("src/lib/thesaurus/mlm/rankers/learned-rankers.json", "utf8"),
  ) as LearnedRankerBundle;
  const model = bundle.models.both;
  if (!model) throw new Error("Missing frozen Experiment 3 lr-both ranker.");
  return model;
}

export function indexContextualScores(rows: ContextualScore[]) {
  const map = new Map<string, ContextualScore>();
  for (const row of rows) {
    map.set(`${row.exampleId}\t${row.candidate}`, row);
    map.set(`${row.exampleId}\t${row.candidate.toLowerCase()}`, row);
  }
  return map;
}

export function indexNliScores(rows: NliScore[]) {
  const map = new Map<string, NliScore>();
  for (const row of rows) {
    map.set(`${row.exampleId}\t${row.candidate}`, row);
    map.set(`${row.exampleId}\t${row.candidate.toLowerCase()}`, row);
  }
  return map;
}

function scoreFrozen(
  traces: HybridCandidateTrace[],
  model: LogisticModel,
): HybridCandidateTrace[] {
  const percentiles = contextualPercentiles(traces);
  const means = Object.fromEntries(
    BOTH_NAMES.map((name, index) => [name, model.standardizer.mean[index] ?? 0]),
  );
  return traces.map((trace, index) => {
    const features = candidateFeatures(trace, percentiles[index] ?? null);
    const raw = featureVector(features, "both", means);
    return {
      ...trace,
      usefulnessRaw: sigmoid(predictLogit({ ...model, platt: null }, raw)),
      usefulnessCalibrated: null,
      calibration: "uncalibrated",
    };
  });
}

function rankedEligible(traces: HybridCandidateTrace[]) {
  return rankCandidatePool(traces, {
    method: "lr-both",
    suggestionLimit: 10_000,
  }).traces.filter((trace) => trace.exclusion == null);
}

function stage2Vector(
  features: Stage2Features,
  names: string[],
  means: Record<string, number>,
) {
  return names.map((name) => {
    const value = features[name as keyof Stage2Features];
    return typeof value === "number" ? value : (means[name] ?? 0);
  });
}

function observedMeans(rows: Stage2Row[], names: string[]) {
  const means: Record<string, number> = {};
  for (const name of names) {
    const values = rows
      .map((row) => row.features[name as keyof Stage2Features])
      .filter((value): value is number => typeof value === "number");
    means[name] = values.length
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : 0;
  }
  return means;
}

function shuffle<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let state = seed >>> 0;
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function splitGroups(rows: Stage2Row[], seed: number, calibrationShare = 0.2) {
  const groups = [...new Set(rows.map((row) => row.groupId))];
  const shuffled = shuffle(groups, seed);
  const calibrationCount = Math.max(1, Math.round(shuffled.length * calibrationShare));
  const calibration = new Set(shuffled.slice(0, calibrationCount));
  return {
    fit: rows.filter((row) => !calibration.has(row.groupId)),
    calibration: rows.filter((row) => calibration.has(row.groupId)),
  };
}

function fitStage2(rows: Stage2Row[], config: Stage2Config, seed: number) {
  const names = CONFIG_FEATURES[config];
  const split = splitGroups(rows, seed);
  if (!rows.length || !split.fit.length) {
    throw new Error(
      "Refusing to fit a contextual ranker without usable training rows and a non-empty fit split.",
    );
  }
  const means = observedMeans(split.fit, names);
  const lambdas = [100, 10, 1, 0.1, 0.01];
  const groups = [...new Set(split.fit.map((row) => row.groupId))];
  const shuffled = shuffle(groups, seed + 17);
  const folds = 5;
  const cv = lambdas.map((regularization) => {
    const losses: number[] = [];
    for (let fold = 0; fold < folds; fold += 1) {
      const held = new Set(shuffled.filter((_, index) => index % folds === fold));
      const trainRows = split.fit.filter((row) => !held.has(row.groupId));
      const validRows = split.fit.filter((row) => held.has(row.groupId));
      if (!trainRows.length || !validRows.length) continue;
      const foldMeans = observedMeans(trainRows, names);
      const trainX = trainRows.map((row) =>
        stage2Vector(row.features, names, foldMeans),
      );
      const standardizer = fitStandardizer(trainX);
      const fitted = fitLogisticRegression({
        rows: trainX.map((row) => applyStandardizer(row, standardizer)),
        labels: trainRows.map((row) => (row.useful ? 1 : 0)),
        regularization,
      });
      const model: LogisticModel = {
        config,
        featureNames: names,
        weights: fitted.weights,
        bias: fitted.bias,
        standardizer,
        regularization,
        platt: null,
      };
      const probs = validRows.map((row) =>
        predictProbability(model, stage2Vector(row.features, names, foldMeans)),
      );
      losses.push(logLoss(probs, validRows.map((row) => (row.useful ? 1 : 0))));
    }
    return { regularization, logLoss: mean(losses) };
  });
  const best = [...cv].sort(
    (a, b) => (a.logLoss ?? Infinity) - (b.logLoss ?? Infinity),
  )[0]!;
  const trainX = split.fit.map((row) => stage2Vector(row.features, names, means));
  const standardizer = fitStandardizer(trainX);
  const fitted = fitLogisticRegression({
    rows: trainX.map((row) => applyStandardizer(row, standardizer)),
    labels: split.fit.map((row) => (row.useful ? 1 : 0)),
    regularization: best.regularization,
  });
  const uncalibrated: LogisticModel = {
    config,
    featureNames: names,
    weights: fitted.weights,
    bias: fitted.bias,
    standardizer,
    regularization: best.regularization,
    platt: null,
  };
  const calibrationLogits = split.calibration.map((row) =>
    predictLogit(uncalibrated, stage2Vector(row.features, names, means)),
  );
  const platt = fitPlatt(
    calibrationLogits,
    split.calibration.map((row) => (row.useful ? 1 : 0)),
  );
  return {
    model: { ...uncalibrated, platt },
    means,
    names,
    cv,
    fitRows: split.fit.length,
    calibrationRows: split.calibration.length,
    usefulRate: rows.length
      ? rows.filter((row) => row.useful).length / rows.length
      : null,
  };
}

function predictStage2(
  model: LogisticModel,
  features: Stage2Features,
  names: string[],
  means: Record<string, number>,
) {
  const vector = stage2Vector(features, names, means);
  return {
    raw: sigmoid(predictLogit({ ...model, platt: null }, vector)),
    calibrated: predictProbability(model, vector),
  };
}

function contextualFeatures(
  base: CandidateFeatures,
  score: ContextualScore | null,
  nli: NliScore | null,
): Stage2Features {
  return {
    ...base,
    targetLast: score?.targetLast ?? null,
    targetTop4: score?.targetTop4 ?? null,
    surroundLast: score?.surroundLast ?? null,
    contextLast: score?.contextLast ?? null,
    attentionLast: score?.attentionLast ?? null,
    attentionTop4: score?.attentionTop4 ?? null,
    contextualMissing: score ? 0 : 1,
    minEntailment: nli?.minEntailment ?? null,
    maxContradiction: nli?.maxContradiction ?? null,
    bidirectionalEntailment: nli?.bidirectionalEntailment ?? null,
    nliMissing: nli ? 0 : 1,
  };
}

function buildRows(options: {
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
  scores: Map<string, ContextualScore>;
  nli: Map<string, NliScore>;
  frozen: LogisticModel;
  shortlist: number | null;
}): { rows: Stage2Row[]; ranked: Map<string, HybridCandidateTrace[]> } {
  const rows: Stage2Row[] = [];
  const ranked = new Map<string, HybridCandidateTrace[]>();
  for (const pool of options.pools) {
    const scored = scoreFrozen(
      pool.poolTraces.length ? pool.poolTraces : pool.traces,
      options.frozen,
    );
    const ordered = rankedEligible(scored);
    const chosen =
      options.shortlist == null ? ordered : ordered.slice(0, options.shortlist);
    ranked.set(pool.example.id, chosen);
    const percentilePopulation =
      options.shortlist == null ? pool.traces : chosen;
    const percentiles = contextualPercentiles(percentilePopulation);
    const percentileBySurface = new Map(
      percentilePopulation.map((trace, index) => [
        trace.surface,
        percentiles[index] ?? null,
      ]),
    );
    const groupId = pool.rows[0]?.groupId ?? pool.example.id;
    for (const trace of chosen) {
      const judgment = lookupJudgment(
        options.judgments,
        pool.example.id,
        trace.surface,
      );
      const contextual =
        options.scores.get(`${pool.example.id}\t${trace.surface}`) ??
        options.scores.get(`${pool.example.id}\t${trace.surface.toLowerCase()}`) ??
        null;
      const nli =
        options.nli.get(`${pool.example.id}\t${trace.surface}`) ??
        options.nli.get(`${pool.example.id}\t${trace.surface.toLowerCase()}`) ??
        null;
      rows.push({
        exampleId: pool.example.id,
        groupId,
        surface: trace.surface,
        origin: trace.origin,
        useful: judgment ? isUseful(judgment.derivedClassification) : false,
        severe: judgment ? isSevereSemanticError(judgment.scores) : false,
        semantic: judgment?.scores.semanticEquivalence ?? 0,
        naturalness: judgment?.scores.contextualNaturalness ?? 0,
        antonymError: judgment?.errorCategories.includes("antonym-or-contradiction") ?? false,
        wrongSense: judgment?.errorCategories.includes("wrong-word-sense") ?? false,
        contradiction: judgment?.errorCategories.includes("antonym-or-contradiction") ?? false,
        drift: judgment?.errorCategories.includes("semantic-drift") ?? false,
        judged: Boolean(judgment),
        categories: pool.example.categories,
        features: contextualFeatures(
          candidateFeatures(trace, percentileBySurface.get(trace.surface) ?? null),
          contextual,
          nli,
        ),
        contextual,
        firstStageScore: trace.usefulnessRaw ?? null,
        text: pool.example.text,
        target: pool.example.target.text,
      });
    }
  }
  return { rows, ranked };
}

function signalMetrics(
  rows: Stage2Row[],
  name: string,
  getter: (row: Stage2Row) => number | null,
) {
  const available = rows.filter(
    (row) => row.judged !== false && getter(row) != null,
  );
  const scores = available.map((row) => getter(row)!);
  const useful = available.map((row) => row.useful);
  const byLookup = new Map<string, Stage2Row[]>();
  for (const row of available) {
    const list = byLookup.get(row.exampleId) ?? [];
    list.push(row);
    byLookup.set(row.exampleId, list);
  }
  const lookupAps = [...byLookup.values()]
    .map((group) =>
      averagePrecision(
        group.map((row) => getter(row)!),
        group.map((row) => row.useful),
      ),
    )
    .filter((value): value is number => value != null);
  const severe = available.filter((row) => row.useful || row.severe);
  const antonyms = available.filter((row) => row.useful || row.antonymError);
  const fluentContradictions = available.filter(
    (row) =>
      row.useful || (row.antonymError && row.naturalness >= 3),
  );
  return {
    signal: name,
    available: available.length,
    availability: rows.length ? available.length / rows.length : null,
    averagePrecision: averagePrecision(scores, useful),
    meanLookupAveragePrecision: mean(lookupAps),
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
    usefulVsFluentContradictionAuroc: auroc(
      fluentContradictions.map((row) => getter(row)!),
      fluentContradictions.map((row) => row.useful),
    ),
    usefulMean: mean(available.filter((row) => row.useful).map((row) => getter(row)!)),
    unsuitableMean: mean(
      available.filter((row) => !row.useful).map((row) => getter(row)!),
    ),
    antonymMean: mean(
      available.filter((row) => row.antonymError).map((row) => getter(row)!),
    ),
  };
}

function featureCorrelation(rows: Stage2Row[], left: string, right: string) {
  const paired = rows.filter((row) => {
    const a = getterFor(left)(row);
    const b = getterFor(right)(row);
    return a != null && b != null;
  });
  return spearman(
    paired.map((row) => getterFor(left)(row)!),
    paired.map((row) => getterFor(right)(row)!),
  );
}

function getterFor(name: string): (row: Stage2Row) => number | null {
  if (name === "embeddingCosine") return (row) => row.features.embeddingCosine;
  if (name === "concatLogprob") return (row) => row.features.concatLogprob;
  if (name === "firstStageScore") return (row) => row.firstStageScore;
  if (name === "maxContradictionInverted") {
    return (row) =>
      row.features.maxContradiction == null
        ? null
        : 1 - row.features.maxContradiction;
  }
  return (row) => {
    const value = row.features[name as keyof Stage2Features];
    return typeof value === "number" ? value : null;
  };
}

function sliceMetrics(
  rows: Stage2Row[],
  predicate: (row: Stage2Row) => boolean,
  getter: (row: Stage2Row) => number | null,
) {
  const subset = rows.filter((row) => row.judged !== false && predicate(row));
  const available = subset.filter((row) => getter(row) != null);
  return {
    n: subset.length,
    useful: subset.filter((row) => row.useful).length,
    auroc: auroc(
      available.map((row) => getter(row)!),
      available.map((row) => row.useful),
    ),
    averagePrecision: averagePrecision(
      available.map((row) => getter(row)!),
      available.map((row) => row.useful),
    ),
  };
}

function representative(rows: Stage2Row[]) {
  const withScore = rows.filter((row) => row.features.targetLast != null);
  const summarize = (row: Stage2Row) => ({
    exampleId: row.exampleId,
    text: row.text,
    target: row.target,
    candidate: row.surface,
    useful: row.useful,
    antonymError: row.antonymError,
    wrongSense: row.wrongSense,
    drift: row.drift,
    semantic: row.semantic,
    naturalness: row.naturalness,
    targetLast: row.features.targetLast,
    targetTop4: row.features.targetTop4,
    surroundLast: row.features.surroundLast,
    attentionTop4: row.features.attentionTop4,
    embeddingCosine: row.features.embeddingCosine,
    concatLogprob: row.features.concatLogprob,
    substitutedSentence: row.contextual?.substitutedSentence ?? null,
  });
  return {
    highTargetUseful: [...withScore]
      .filter((row) => row.useful)
      .sort((a, b) => (b.features.targetLast ?? 0) - (a.features.targetLast ?? 0))
      .slice(0, 6)
      .map(summarize),
    highTargetAntonym: [...withScore]
      .filter((row) => row.antonymError)
      .sort((a, b) => (b.features.targetLast ?? 0) - (a.features.targetLast ?? 0))
      .slice(0, 6)
      .map(summarize),
    lowTargetUseful: [...withScore]
      .filter((row) => row.useful)
      .sort((a, b) => (a.features.targetLast ?? 0) - (b.features.targetLast ?? 0))
      .slice(0, 6)
      .map(summarize),
    contextualBeatsEmbedding: [...withScore]
      .filter(
        (row) =>
          row.useful &&
          (row.features.targetLast ?? 0) >= 0.85 &&
          (row.features.embeddingCosine ?? 1) <= 0.45,
      )
      .slice(0, 6)
      .map(summarize),
    antonymMissedByContext: [...withScore]
      .filter(
        (row) =>
          row.antonymError &&
          (row.features.targetLast ?? 0) >= 0.85 &&
          row.naturalness >= 3,
      )
      .slice(0, 8)
      .map(summarize),
    polysemyWrongSenseHighContext: [...withScore]
      .filter(
        (row) =>
          row.categories.includes("polysemy") &&
          row.wrongSense &&
          (row.features.targetLast ?? 0) >= 0.82,
      )
      .slice(0, 6)
      .map(summarize),
  };
}

type RankedLookup = {
  example: EvaluationExample;
  analysisFailed: boolean;
  fullUseful: boolean;
  shortlistUseful: boolean;
  suggestions: string[];
  scores: Array<{ surface: string; score: number | null }>;
};

function evaluateLists(options: {
  method: string;
  lookups: RankedLookup[];
  judgments: Map<string, CandidateJudgment>;
  limit: number | null;
  threshold: number | null;
}) {
  const distribution = { "0": 0, "1": 0, "2": 0, "3": 0, "4+": 0 };
  let top1 = 0;
  let top1Denom = 0;
  let top3 = 0;
  let usefulCoverage = 0;
  let abstained = 0;
  let appropriate = 0;
  let inappropriate = 0;
  let analysisFailure = 0;
  let retrievalFailure = 0;
  let shortlistFailure = 0;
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
  let shortlistOracle = 0;

  for (const lookup of options.lookups) {
    let suggestions = lookup.suggestions;
    if (options.threshold != null) {
      suggestions = lookup.scores
        .filter((row) => (row.score ?? -Infinity) >= options.threshold!)
        .map((row) => row.surface);
    }
    if (options.limit != null) suggestions = suggestions.slice(0, options.limit);
    const count = suggestions.length;
    suggestionTotal += count;
    if (count === 0) distribution["0"] += 1;
    else if (count === 1) distribution["1"] += 1;
    else if (count === 2) distribution["2"] += 1;
    else if (count === 3) distribution["3"] += 1;
    else distribution["4+"] += 1;

    if (lookup.fullUseful) oracle += 1;
    if (lookup.shortlistUseful) shortlistOracle += 1;
    const judged = suggestions.flatMap((surface) => {
      const judgment = lookupJudgment(options.judgments, lookup.example.id, surface);
      return judgment ? [judgment] : [];
    });
    judgedSuggestions += judged.length;
    usefulSuggestions += judged.filter((item) =>
      isUseful(item.derivedClassification),
    ).length;
    severeSuggestions += judged.filter((item) =>
      isSevereSemanticError(item.scores),
    ).length;
    antonymSuggestions += judged.filter((item) =>
      item.errorCategories.includes("antonym-or-contradiction"),
    ).length;
    wrongSenseSuggestions += judged.filter((item) =>
      item.errorCategories.includes("wrong-word-sense"),
    ).length;
    const usefulFlags = suggestions.map((surface) => {
      const judgment = lookupJudgment(options.judgments, lookup.example.id, surface);
      return judgment ? isUseful(judgment.derivedClassification) : false;
    });
    if (usefulFlags.some(Boolean)) usefulCoverage += 1;
    if (count === 0) {
      abstained += 1;
      if (lookup.analysisFailed) analysisFailure += 1;
      else if (!lookup.fullUseful) retrievalFailure += 1;
      else if (!lookup.shortlistUseful) shortlistFailure += 1;
      else thresholdAbstention += 1;
      if (lookup.fullUseful) inappropriate += 1;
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
              lookup.example.id,
              surface,
            );
            return judgment ? isUseful(judgment.derivedClassification) : false;
          }).length / top3Judged.length;
        precision3Denom += 1;
      }
    }
  }

  const examples = options.lookups.length;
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
    retrievalFailureAbstention: examples ? retrievalFailure / examples : null,
    shortlistFailureAbstention: examples ? shortlistFailure / examples : null,
    thresholdAbstention: examples ? thresholdAbstention / examples : null,
    averageSuggestionCount: examples ? suggestionTotal / examples : null,
    suggestionCountDistribution: distribution,
    fullOracleUsefulCoverage: examples ? oracle / examples : null,
    shortlistOracleUsefulCoverage: examples ? shortlistOracle / examples : null,
    shortlistOracleGap: examples
      ? shortlistOracle / examples - usefulCoverage / examples
      : null,
    fullOracleGap: examples ? oracle / examples - usefulCoverage / examples : null,
  };
}

function rankedLookups(options: {
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
  shortlists: Map<string, HybridCandidateTrace[]>;
  scoreOf: (exampleId: string, surface: string, trace: HybridCandidateTrace) => number | null;
}): RankedLookup[] {
  return options.pools.map((pool) => {
    const shortlist = options.shortlists.get(pool.example.id) ?? [];
    const scores = shortlist
      .map((trace) => ({
        surface: trace.surface,
        score: options.scoreOf(pool.example.id, trace.surface, trace),
        trace,
      }))
      .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || a.surface.localeCompare(b.surface));
    const fullUseful = pool.rows.some((row) => row.useful);
    const shortlistUseful = shortlist.some((trace) => {
      const judgment = lookupJudgment(options.judgments, pool.example.id, trace.surface);
      return judgment ? isUseful(judgment.derivedClassification) : false;
    });
    return {
      example: pool.example,
      analysisFailed: pool.analysisFailed,
      fullUseful,
      shortlistUseful,
      suggestions: scores.map((row) => row.surface),
      scores: scores.map((row) => ({ surface: row.surface, score: row.score })),
    };
  });
}

function pairedTop1(
  left: RankedLookup[],
  right: RankedLookup[],
  judgments: Map<string, CandidateJudgment>,
) {
  let improved = 0;
  let regressed = 0;
  let unchanged = 0;
  const byCategory: Record<string, { improved: number; regressed: number; n: number }> =
    {};
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    const leftUseful = a.suggestions[0]
      ? isUseful(
          lookupJudgment(judgments, a.example.id, a.suggestions[0])
            ?.derivedClassification ?? "incorrect",
        )
      : false;
    const rightUseful = b.suggestions[0]
      ? isUseful(
          lookupJudgment(judgments, b.example.id, b.suggestions[0])
            ?.derivedClassification ?? "incorrect",
        )
      : false;
    const delta = Number(rightUseful) - Number(leftUseful);
    if (delta > 0) improved += 1;
    else if (delta < 0) regressed += 1;
    else unchanged += 1;
    for (const category of a.example.categories) {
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

function pairedExamples(
  left: RankedLookup[],
  right: RankedLookup[],
  judgments: Map<string, CandidateJudgment>,
) {
  const improved = [];
  const regressed = [];
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    const leftSurface = a.suggestions[0] ?? null;
    const rightSurface = b.suggestions[0] ?? null;
    const leftUseful = leftSurface
      ? isUseful(
          lookupJudgment(judgments, a.example.id, leftSurface)
            ?.derivedClassification ?? "incorrect",
        )
      : false;
    const rightUseful = rightSurface
      ? isUseful(
          lookupJudgment(judgments, b.example.id, rightSurface)
            ?.derivedClassification ?? "incorrect",
        )
      : false;
    const row = {
      exampleId: a.example.id,
      text: a.example.text,
      target: a.example.target.text,
      baseline: leftSurface,
      candidate: rightSurface,
      categories: a.example.categories,
    };
    if (!leftUseful && rightUseful) improved.push(row);
    if (leftUseful && !rightUseful) regressed.push(row);
  }
  return {
    improved: improved.slice(0, 8),
    regressed: regressed.slice(0, 8),
  };
}

function categoryPerformance(
  lookups: RankedLookup[],
  judgments: Map<string, CandidateJudgment>,
) {
  const byCategory: Record<
    string,
    { n: number; top1: number; usefulCoverage: number }
  > = {};
  for (const lookup of lookups) {
    const top = lookup.suggestions[0];
    const useful = top
      ? isUseful(
          lookupJudgment(judgments, lookup.example.id, top)?.derivedClassification ??
            "incorrect",
        )
      : false;
    const covered = lookup.suggestions.slice(0, 3).some((surface) => {
      const judgment = lookupJudgment(judgments, lookup.example.id, surface);
      return judgment ? isUseful(judgment.derivedClassification) : false;
    });
    for (const category of lookup.example.categories) {
      const row = (byCategory[category] ??= { n: 0, top1: 0, usefulCoverage: 0 });
      row.n += 1;
      if (useful) row.top1 += 1;
      if (covered) row.usefulCoverage += 1;
    }
  }
  return Object.fromEntries(
    Object.entries(byCategory).map(([category, row]) => [
      category,
      {
        n: row.n,
        top1UsefulAll: row.n ? row.top1 / row.n : null,
        top3Success: row.n ? row.usefulCoverage / row.n : null,
      },
    ]),
  );
}

export function evaluateContextualExperiment(options: {
  trainPools: PreparedExample[];
  validationPools: PreparedExample[];
  trainJudgments: Map<string, CandidateJudgment>;
  validationJudgments: Map<string, CandidateJudgment>;
  trainScores: ContextualScore[];
  validationScores: ContextualScore[];
  trainNli?: NliScore[];
  validationNli?: NliScore[];
  shortlist?: number;
  seed?: number;
}) {
  const shortlist = options.shortlist ?? 20;
  const seed = options.seed ?? 20261225;
  const frozen = loadFrozenBothRanker();
  const trainScoreMap = indexContextualScores(options.trainScores);
  const validationScoreMap = indexContextualScores(options.validationScores);
  const trainNliMap = indexNliScores(options.trainNli ?? []);
  const validationNliMap = indexNliScores(options.validationNli ?? []);

  const validationFull = buildRows({
    pools: options.validationPools,
    judgments: options.validationJudgments,
    scores: validationScoreMap,
    nli: validationNliMap,
    frozen,
    shortlist: null,
  });
  const trainShort = buildRows({
    pools: options.trainPools,
    judgments: options.trainJudgments,
    scores: trainScoreMap,
    nli: trainNliMap,
    frozen,
    shortlist,
  });
  const validationShort = buildRows({
    pools: options.validationPools,
    judgments: options.validationJudgments,
    scores: validationScoreMap,
    nli: validationNliMap,
    frozen,
    shortlist,
  });

  const signalGetters: Array<[string, (row: Stage2Row) => number | null]> = [
    ["embedding-cosine", (row) => row.features.embeddingCosine],
    ["concat-logprob", (row) => row.features.concatLogprob],
    ["lr-both", (row) => row.firstStageScore],
    ...CONTEXTUAL_SIGNALS.map(
      (name) =>
        [name, (row: Stage2Row) => row.features[name]] as [
          string,
          (row: Stage2Row) => number | null,
        ],
    ),
    ["minEntailment", (row) => row.features.minEntailment],
    ["bidirectionalEntailment", (row) => row.features.bidirectionalEntailment],
    [
      "maxContradictionInverted",
      (row) =>
        row.features.maxContradiction == null
          ? null
          : 1 - row.features.maxContradiction,
    ],
  ];
  const signals = signalGetters.map(([name, getter]) =>
    signalMetrics(validationFull.rows, name, getter),
  );
  const correlations = CONTEXTUAL_SIGNALS.flatMap((signal) =>
    ["embeddingCosine", "concatLogprob", "firstStageScore"].map((other) => ({
      signal,
      other,
      spearman: featureCorrelation(validationFull.rows, signal, other),
    })),
  );

  const slices = {
    polysemy: signalGetters.map(([name, getter]) => ({
      signal: name,
      ...sliceMetrics(
        validationFull.rows,
        (row) => row.categories.includes("polysemy"),
        getter,
      ),
    })),
    collocation: signalGetters.map(([name, getter]) => ({
      signal: name,
      ...sliceMetrics(
        validationFull.rows,
        (row) => row.categories.includes("collocation"),
        getter,
      ),
    })),
    multiToken: signalGetters.map(([name, getter]) => ({
      signal: name,
      ...sliceMetrics(
        validationFull.rows,
        (row) =>
          (row.contextual?.originalTokens ?? 1) > 1 ||
          (row.contextual?.candidateTokens ?? 1) > 1 ||
          row.categories.includes("multi-token-candidate"),
        getter,
      ),
    })),
    antonymOrContradiction: signalGetters.map(([name, getter]) => ({
      signal: name,
      ...sliceMetrics(
        validationFull.rows,
        (row) => row.useful || row.antonymError,
        getter,
      ),
    })),
    semanticDrift: signalGetters.map(([name, getter]) => ({
      signal: name,
      ...sliceMetrics(
        validationFull.rows,
        (row) => row.useful || row.drift,
        getter,
      ),
    })),
    fluentContradiction: signalGetters.map(([name, getter]) => ({
      signal: name,
      ...sliceMetrics(
        validationFull.rows,
        (row) => row.useful || (row.antonymError && row.naturalness >= 3),
        getter,
      ),
    })),
  };

  const trainSignalAuroc = Object.fromEntries(
    CONTEXTUAL_SIGNALS.map((name) => [
      name,
      auroc(
        trainShort.rows
          .filter((row) => row.judged !== false && row.features[name] != null)
          .map((row) => row.features[name]!),
        trainShort.rows
          .filter((row) => row.judged !== false && row.features[name] != null)
          .map((row) => row.useful),
      ),
    ]),
  );

  const trained = {
    both: fitStage2(trainShort.rows.filter((row) => row.judged !== false), "both", seed),
    "both-target": fitStage2(trainShort.rows.filter((row) => row.judged !== false), "both-target", seed),
    "both-surround": fitStage2(trainShort.rows.filter((row) => row.judged !== false), "both-surround", seed),
    "both-combo": fitStage2(trainShort.rows.filter((row) => row.judged !== false), "both-combo", seed),
    "both-nli": fitStage2(trainShort.rows.filter((row) => row.judged !== false), "both-nli", seed),
    "both-target-nli": fitStage2(trainShort.rows.filter((row) => row.judged !== false), "both-target-nli", seed),
  };

  const featureIndex = new Map(
    validationShort.rows.map((row) => [`${row.exampleId}\t${row.surface}`, row]),
  );

  const lookupsA = rankedLookups({
    pools: options.validationPools,
    judgments: options.validationJudgments,
    shortlists: validationShort.ranked,
    scoreOf: (_exampleId, _surface, trace) => trace.usefulnessRaw ?? null,
  });
  const stageLookups = (config: Stage2Config) =>
    rankedLookups({
      pools: options.validationPools,
      judgments: options.validationJudgments,
      shortlists: validationShort.ranked,
      scoreOf: (exampleId, surface) => {
        const row = featureIndex.get(`${exampleId}\t${surface}`);
        if (!row) return null;
        return predictStage2(
          trained[config].model,
          row.features,
          trained[config].names,
          trained[config].means,
        ).raw;
      },
    });

  const lookupsRetrained = stageLookups("both");
  const lookupsB = stageLookups("both-target");
  const lookupsC = stageLookups("both-surround");
  const lookupsD = stageLookups("both-combo");
  const lookupsE = stageLookups("both-nli");
  const lookupsEN = stageLookups("both-target-nli");

  const limits = [1, 3, 5];
  const ranking = [
    ...limits.flatMap((limit) => [
      evaluateLists({
        method: "A-lr-both",
        lookups: lookupsA,
        judgments: options.validationJudgments,
        limit,
        threshold: null,
      }),
      evaluateLists({
        method: "A-retrained-shortlist",
        lookups: lookupsRetrained,
        judgments: options.validationJudgments,
        limit,
        threshold: null,
      }),
      evaluateLists({
        method: "B-target",
        lookups: lookupsB,
        judgments: options.validationJudgments,
        limit,
        threshold: null,
      }),
      evaluateLists({
        method: "C-surround",
        lookups: lookupsC,
        judgments: options.validationJudgments,
        limit,
        threshold: null,
      }),
      evaluateLists({
        method: "D-combo",
        lookups: lookupsD,
        judgments: options.validationJudgments,
        limit,
        threshold: null,
      }),
      evaluateLists({
        method: "E-nli",
        lookups: lookupsE,
        judgments: options.validationJudgments,
        limit,
        threshold: null,
      }),
      evaluateLists({
        method: "E-target-nli",
        lookups: lookupsEN,
        judgments: options.validationJudgments,
        limit,
        threshold: null,
      }),
    ]),
  ];

  const fullPoolA = rankedLookups({
    pools: options.validationPools,
    judgments: options.validationJudgments,
    shortlists: validationFull.ranked,
    scoreOf: (_exampleId, _surface, trace) => trace.usefulnessRaw ?? null,
  });
  const rankingFullA = evaluateLists({
    method: "A-lr-both-full-pool",
    lookups: fullPoolA,
    judgments: options.validationJudgments,
    limit: 3,
    threshold: null,
  });

  const bestAdaptive = [...ranking]
    .filter((row) => row.limit === 3)
    .sort((a, b) => (b.top1UsefulAll ?? -1) - (a.top1UsefulAll ?? -1))[0]!;
  const adaptiveLookups =
    bestAdaptive.method === "A-lr-both"
      ? lookupsA
      : bestAdaptive.method === "A-retrained-shortlist"
        ? lookupsRetrained
        : bestAdaptive.method === "B-target"
          ? lookupsB
        : bestAdaptive.method === "C-surround"
          ? lookupsC
          : bestAdaptive.method === "D-combo"
            ? lookupsD
            : bestAdaptive.method === "E-nli"
              ? lookupsE
              : bestAdaptive.method === "E-target-nli"
                ? lookupsEN
                : lookupsB;
  const adaptiveFor = (method: string, lookups: RankedLookup[]) =>
    thresholdsFor(
      lookups.flatMap((lookup) =>
        lookup.scores
          .map((row) => row.score)
          .filter((value): value is number => value != null),
      ),
    ).map((threshold) =>
      evaluateLists({
        method: `${method}-adaptive`,
        lookups,
        judgments: options.validationJudgments,
        limit: null,
        threshold,
      }),
    );
  const adaptive = adaptiveFor(bestAdaptive.method, adaptiveLookups);
  const adaptiveTarget = adaptiveFor("B-target", lookupsB);
  const adaptiveTargetNli = adaptiveFor("E-target-nli", lookupsEN);
  const baselineAdaptive = thresholdsFor(
    lookupsA.flatMap((lookup) =>
      lookup.scores
        .map((row) => row.score)
        .filter((value): value is number => value != null),
    ),
  ).map((threshold) =>
    evaluateLists({
      method: "A-lr-both-adaptive",
      lookups: lookupsA,
      judgments: options.validationJudgments,
      limit: null,
      threshold,
    }),
  );

  const calibrationRows = validationShort.rows;
  const calibrationFor = (
    method: string,
    scoreOf: (row: Stage2Row) => number | null,
  ) => {
    const scored = calibrationRows
      .filter((row) => row.judged !== false)
      .map((row) => ({ score: scoreOf(row), useful: row.useful ? 1 : 0 }))
      .filter((row) => row.score != null) as Array<{ score: number; useful: number }>;
    return {
      method,
      brier: brierScore(
        scored.map((row) => row.score),
        scored.map((row) => row.useful),
      ),
      ece: expectedCalibrationError(
        scored.map((row) => row.score),
        scored.map((row) => row.useful),
      ),
      reliability: reliabilityCurve(
        scored.map((row) => row.score),
        scored.map((row) => row.useful),
      ),
    };
  };

  return {
    shortlist,
    train: {
      shortlistRows: trainShort.rows.length,
      usefulRate: trainShort.rows.some((row) => row.judged !== false)
        ? trainShort.rows.filter((row) => row.judged !== false && row.useful)
            .length /
          trainShort.rows.filter((row) => row.judged !== false).length
        : null,
      signalAuroc: trainSignalAuroc,
    },
    validation: {
      fullRows: validationFull.rows.length,
      shortlistRows: validationShort.rows.length,
      usefulRateFull: validationFull.rows.some((row) => row.judged !== false)
        ? validationFull.rows.filter((row) => row.judged !== false && row.useful)
            .length /
          validationFull.rows.filter((row) => row.judged !== false).length
        : null,
      usefulRateShortlist: validationShort.rows.some(
        (row) => row.judged !== false,
      )
        ? validationShort.rows.filter(
            (row) => row.judged !== false && row.useful,
          ).length /
          validationShort.rows.filter((row) => row.judged !== false).length
        : null,
      contextualAvailability: validationFull.rows.length
        ? validationFull.rows.filter((row) => row.contextual).length /
          validationFull.rows.length
        : null,
    },
    signals,
    correlations,
    slices,
    examples: representative(validationFull.rows),
    training: Object.fromEntries(
      Object.entries(trained).map(([config, fit]) => [
        config,
        {
          regularization: fit.model.regularization,
          cv: fit.cv,
          fitRows: fit.fitRows,
          calibrationRows: fit.calibrationRows,
          usefulRate: fit.usefulRate,
          coefficients: Object.fromEntries(
            fit.names.map((name, index) => [name, fit.model.weights[index] ?? 0]),
          ),
          bias: fit.model.bias,
          platt: fit.model.platt,
        },
      ]),
    ),
    ranking,
    rankingFullA,
    paired: {
      aVsB: pairedTop1(lookupsA, lookupsB, options.validationJudgments),
      aVsC: pairedTop1(lookupsA, lookupsC, options.validationJudgments),
      aVsD: pairedTop1(lookupsA, lookupsD, options.validationJudgments),
      aVsE: pairedTop1(lookupsA, lookupsE, options.validationJudgments),
      aVsTargetNli: pairedTop1(lookupsA, lookupsEN, options.validationJudgments),
      bVsTargetNli: pairedTop1(lookupsB, lookupsEN, options.validationJudgments),
    },
    categories: {
      a: categoryPerformance(lookupsA, options.validationJudgments),
      b: categoryPerformance(lookupsB, options.validationJudgments),
      d: categoryPerformance(lookupsD, options.validationJudgments),
      targetNli: categoryPerformance(lookupsEN, options.validationJudgments),
    },
    pairedExamples: {
      aVsB: pairedExamples(lookupsA, lookupsB, options.validationJudgments),
      aVsTargetNli: pairedExamples(lookupsA, lookupsEN, options.validationJudgments),
    },
    calibration: [
      calibrationFor("A-lr-both", (row) => row.firstStageScore),
      calibrationFor("B-target", (row) => {
        return predictStage2(
          trained["both-target"].model,
          row.features,
          trained["both-target"].names,
          trained["both-target"].means,
        ).raw;
      }),
      calibrationFor("D-combo", (row) => {
        return predictStage2(
          trained["both-combo"].model,
          row.features,
          trained["both-combo"].names,
          trained["both-combo"].means,
        ).raw;
      }),
      calibrationFor("E-target-nli", (row) => {
        return predictStage2(
          trained["both-target-nli"].model,
          row.features,
          trained["both-target-nli"].names,
          trained["both-target-nli"].means,
        ).raw;
      }),
    ],
    adaptive,
    adaptiveTarget,
    adaptiveTargetNli,
    baselineAdaptive,
    bestAdaptiveMethod: bestAdaptive.method,
  };
}
