import { readFileSync } from "node:fs";

import {
  candidateFeatures,
  contextualPercentiles,
  FEATURE_NAMES,
  featureVector,
  type CandidateFeatures,
  type FeatureConfig,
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
import { rankCandidatePool } from "../mlm/ranking.ts";
import type { HybridCandidateTrace } from "../mlm/types.ts";
import { isSevereSemanticError, isUseful } from "./classify.ts";
import {
  indexContextualScores,
  type ContextualScore,
} from "./contextual-report.ts";
import type { PreparedExample } from "./learned-report.ts";
import { judgmentKey } from "./metrics.ts";
import type { CandidateJudgment, EvaluationExample } from "./schema.ts";

const FIRST_STAGE: FeatureConfig[] = ["existing", "embed", "antonym", "both"];
const SHORTLISTS = [3, 5, 8, 10, 20];
const TARGET_FEATURES = ["targetLast", "targetTop4"] as const;

type Stage2Features = CandidateFeatures & {
  targetLast: number | null;
  targetTop4: number | null;
};

type Stage2Row = {
  exampleId: string;
  groupId: string;
  surface: string;
  useful: boolean;
  severe: boolean;
  features: Stage2Features;
  firstStageScore: number | null;
  judged?: boolean;
};

type RankedLookup = {
  example: EvaluationExample;
  analysisFailed: boolean;
  fullUseful: boolean;
  shortlistUseful: boolean;
  suggestions: string[];
  scores: Array<{ surface: string; score: number | null }>;
  firstStageTop1: string | null;
  firstStageMargin: number | null;
  firstStageTop1Score: number | null;
  antonymInShortlist: boolean;
  validated: boolean;
  validatedCount: number;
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

function loadFrozenRankers(): LearnedRankerBundle {
  return JSON.parse(
    readFileSync("src/lib/thesaurus/mlm/rankers/learned-rankers.json", "utf8"),
  ) as LearnedRankerBundle;
}

function stage2Names(config: FeatureConfig, contextual: boolean) {
  return contextual
    ? [...FEATURE_NAMES[config], ...TARGET_FEATURES]
    : [...FEATURE_NAMES[config]];
}

function vectorize(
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

function fitStage2(
  rows: Stage2Row[],
  names: string[],
  seed: number,
): { model: LogisticModel; means: Record<string, number>; names: string[] } {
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
      const trainX = trainRows.map((row) => vectorize(row.features, names, foldMeans));
      const standardizer = fitStandardizer(trainX);
      const fitted = fitLogisticRegression({
        rows: trainX.map((row) => applyStandardizer(row, standardizer)),
        labels: trainRows.map((row) => (row.useful ? 1 : 0)),
        regularization,
      });
      const model: LogisticModel = {
        config: names.join("+"),
        featureNames: names,
        weights: fitted.weights,
        bias: fitted.bias,
        standardizer,
        regularization,
        platt: null,
      };
      const probs = validRows.map((row) =>
        predictProbability(model, vectorize(row.features, names, foldMeans)),
      );
      losses.push(logLoss(probs, validRows.map((row) => (row.useful ? 1 : 0))));
    }
    return { regularization, logLoss: mean(losses) };
  });
  const best = [...cv].sort(
    (a, b) => (a.logLoss ?? Infinity) - (b.logLoss ?? Infinity),
  )[0]!;
  const trainX = split.fit.map((row) => vectorize(row.features, names, means));
  const standardizer = fitStandardizer(trainX);
  const fitted = fitLogisticRegression({
    rows: trainX.map((row) => applyStandardizer(row, standardizer)),
    labels: split.fit.map((row) => (row.useful ? 1 : 0)),
    regularization: best.regularization,
  });
  const uncalibrated: LogisticModel = {
    config: names.join("+"),
    featureNames: names,
    weights: fitted.weights,
    bias: fitted.bias,
    standardizer,
    regularization: best.regularization,
    platt: null,
  };
  const calibrationLogits = split.calibration.map((row) =>
    predictLogit(uncalibrated, vectorize(row.features, names, means)),
  );
  return {
    model: {
      ...uncalibrated,
      platt: fitPlatt(
        calibrationLogits,
        split.calibration.map((row) => (row.useful ? 1 : 0)),
      ),
    },
    means,
    names,
  };
}

function predictStage2(
  fitted: { model: LogisticModel; means: Record<string, number>; names: string[] },
  features: Stage2Features,
) {
  return sigmoid(
    predictLogit(
      { ...fitted.model, platt: null },
      vectorize(features, fitted.names, fitted.means),
    ),
  );
}

function scoreFirstStage(
  traces: HybridCandidateTrace[],
  model: LogisticModel,
  config: FeatureConfig,
): HybridCandidateTrace[] {
  const percentiles = contextualPercentiles(traces);
  const means = Object.fromEntries(
    FEATURE_NAMES[config].map((name, index) => [
      name,
      model.standardizer.mean[index] ?? 0,
    ]),
  );
  return traces.map((trace, index) => {
    const features = candidateFeatures(trace, percentiles[index] ?? null);
    return {
      ...trace,
      usefulnessRaw: sigmoid(
        predictLogit(
          { ...model, platt: null },
          featureVector(features, config, means),
        ),
      ),
      usefulnessCalibrated: null,
      calibration: "uncalibrated" as const,
    };
  });
}

function rankedEligible(traces: HybridCandidateTrace[], method: FeatureConfig) {
  const rankingMethod =
    method === "existing"
      ? "lr-existing"
      : method === "embed"
        ? "lr-embed"
        : method === "antonym"
          ? "lr-antonym"
          : "lr-both";
  return rankCandidatePool(traces, {
    method: rankingMethod,
    suggestionLimit: 10_000,
  }).traces.filter((trace) => trace.exclusion == null);
}

function contextualFor(
  scores: Map<string, ContextualScore>,
  exampleId: string,
  surface: string,
) {
  return (
    scores.get(`${exampleId}\t${surface}`) ??
    scores.get(`${exampleId}\t${surface.toLowerCase()}`) ??
    null
  );
}

function buildShortlist(options: {
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
  scores: Map<string, ContextualScore>;
  model: LogisticModel;
  config: FeatureConfig;
  shortlist: number;
}) {
  const rows: Stage2Row[] = [];
  const ranked = new Map<string, HybridCandidateTrace[]>();
  const firstStage = new Map<string, HybridCandidateTrace[]>();
  for (const pool of options.pools) {
    const scored = scoreFirstStage(
      pool.poolTraces.length ? pool.poolTraces : pool.traces,
      options.model,
      options.config,
    );
    const ordered = rankedEligible(scored, options.config);
    firstStage.set(pool.example.id, ordered);
    const chosen = ordered.slice(0, options.shortlist);
    ranked.set(pool.example.id, chosen);
    const percentiles = contextualPercentiles(chosen);
    const percentileBySurface = new Map(
      chosen.map((trace, index) => [trace.surface, percentiles[index] ?? null]),
    );
    const groupId = pool.rows[0]?.groupId ?? pool.example.id;
    for (const trace of chosen) {
      const judgment = lookupJudgment(
        options.judgments,
        pool.example.id,
        trace.surface,
      );
      const contextual = contextualFor(options.scores, pool.example.id, trace.surface);
      rows.push({
        exampleId: pool.example.id,
        groupId,
        surface: trace.surface,
        useful: judgment ? isUseful(judgment.derivedClassification) : false,
        severe: judgment ? isSevereSemanticError(judgment.scores) : false,
        judged: Boolean(judgment),
        features: {
          ...candidateFeatures(trace, percentileBySurface.get(trace.surface) ?? null),
          targetLast: contextual?.targetLast ?? null,
          targetTop4: contextual?.targetTop4 ?? null,
        },
        firstStageScore: trace.usefulnessRaw ?? null,
      });
    }
  }
  return { rows, ranked, firstStage };
}

function evaluateLists(options: {
  method: string;
  lookups: RankedLookup[];
  judgments: Map<string, CandidateJudgment>;
  limit: number | null;
  threshold: number | null;
  maxSize?: number | null;
}) {
  const distribution = { "0": 0, "1": 0, "2": 0, "3": 0, "4+": 0 };
  let top1 = 0;
  let top3 = 0;
  let usefulCoverage = 0;
  let abstained = 0;
  let suggestionTotal = 0;
  let usefulSuggestions = 0;
  let judgedSuggestions = 0;
  let severeSuggestions = 0;
  let shortlistOracle = 0;
  let fullOracle = 0;

  for (const lookup of options.lookups) {
    let suggestions = lookup.suggestions;
    if (options.threshold != null) {
      suggestions = lookup.scores
        .filter((row) => (row.score ?? -Infinity) >= options.threshold!)
        .map((row) => row.surface);
    }
    if (options.maxSize != null) suggestions = suggestions.slice(0, options.maxSize);
    if (options.limit != null) suggestions = suggestions.slice(0, options.limit);
    const count = suggestions.length;
    suggestionTotal += count;
    if (count === 0) distribution["0"] += 1;
    else if (count === 1) distribution["1"] += 1;
    else if (count === 2) distribution["2"] += 1;
    else if (count === 3) distribution["3"] += 1;
    else distribution["4+"] += 1;
    if (lookup.fullUseful) fullOracle += 1;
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
    const usefulFlags = suggestions.map((surface) => {
      const judgment = lookupJudgment(options.judgments, lookup.example.id, surface);
      return judgment ? isUseful(judgment.derivedClassification) : false;
    });
    if (usefulFlags.some(Boolean)) usefulCoverage += 1;
    if (count === 0) abstained += 1;
    else {
      if (usefulFlags[0]) top1 += 1;
      if (usefulFlags.slice(0, 3).some(Boolean)) top3 += 1;
    }
  }

  const examples = options.lookups.length;
  return {
    method: options.method,
    limit: options.limit,
    threshold: options.threshold,
    maxSize: options.maxSize ?? null,
    examples,
    top1UsefulAll: examples ? top1 / examples : null,
    top3Success: examples ? top3 / examples : null,
    cyclingPrecision: judgedSuggestions ? usefulSuggestions / judgedSuggestions : null,
    usefulCoverage: examples ? usefulCoverage / examples : null,
    severeSemanticErrorRate: judgedSuggestions
      ? severeSuggestions / judgedSuggestions
      : null,
    abstentionRate: examples ? abstained / examples : null,
    averageSuggestionCount: examples ? suggestionTotal / examples : null,
    suggestionCountDistribution: distribution,
    fullOracleUsefulCoverage: examples ? fullOracle / examples : null,
    shortlistOracleUsefulCoverage: examples ? shortlistOracle / examples : null,
    shortlistOracleGap: examples
      ? shortlistOracle / examples - usefulCoverage / examples
      : null,
    validatedLookups: options.lookups.filter((lookup) => lookup.validated).length,
    validatedShare: examples
      ? options.lookups.filter((lookup) => lookup.validated).length / examples
      : null,
    averageValidatedCandidates: examples
      ? mean(options.lookups.map((lookup) => lookup.validatedCount))
      : null,
    averageSequences: examples
      ? mean(
          options.lookups.map((lookup) =>
            lookup.validatedCount > 0 ? lookup.validatedCount + 1 : 0,
          ),
        )
      : null,
  };
}

function rankedLookups(options: {
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
  shortlists: Map<string, HybridCandidateTrace[]>;
  firstStage: Map<string, HybridCandidateTrace[]>;
  scoreOf: (
    exampleId: string,
    surface: string,
    trace: HybridCandidateTrace,
  ) => number | null;
  validated: boolean | ((exampleId: string) => { validated: boolean; count: number });
}): RankedLookup[] {
  return options.pools.map((pool) => {
    const shortlist = options.shortlists.get(pool.example.id) ?? [];
    const first = options.firstStage.get(pool.example.id) ?? [];
    const scores = shortlist
      .map((trace) => ({
        surface: trace.surface,
        score: options.scoreOf(pool.example.id, trace.surface, trace),
        trace,
      }))
      .sort(
        (a, b) =>
          (b.score ?? -Infinity) - (a.score ?? -Infinity) ||
          a.surface.localeCompare(b.surface),
      );
    const firstScores = first
      .slice(0, Math.max(shortlist.length, 2))
      .map((trace) => trace.usefulnessRaw ?? null);
    const validation =
      typeof options.validated === "function"
        ? options.validated(pool.example.id)
        : { validated: options.validated, count: options.validated ? shortlist.length : 0 };
    return {
      example: pool.example,
      analysisFailed: pool.analysisFailed,
      fullUseful: pool.rows.some((row) => row.useful),
      shortlistUseful: shortlist.some((trace) => {
        const judgment = lookupJudgment(
          options.judgments,
          pool.example.id,
          trace.surface,
        );
        return judgment ? isUseful(judgment.derivedClassification) : false;
      }),
      suggestions: scores.map((row) => row.surface),
      scores: scores.map((row) => ({ surface: row.surface, score: row.score })),
      firstStageTop1: first[0]?.surface ?? null,
      firstStageMargin:
        firstScores[0] != null && firstScores[1] != null
          ? firstScores[0] - firstScores[1]
          : firstScores[0] ?? null,
      firstStageTop1Score: first[0]?.usefulnessRaw ?? null,
      antonymInShortlist: shortlist.some((trace) =>
        Boolean(trace.antonymSense ?? trace.antonymLemma),
      ),
      validated: validation.validated,
      validatedCount: validation.count,
    };
  });
}

function firstStageLookups(options: {
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
  firstStage: Map<string, HybridCandidateTrace[]>;
  shortlist: number;
}) {
  return rankedLookups({
    pools: options.pools,
    judgments: options.judgments,
    shortlists: new Map(
      [...options.firstStage.entries()].map(([id, traces]) => [
        id,
        traces.slice(0, options.shortlist),
      ]),
    ),
    firstStage: options.firstStage,
    scoreOf: (_exampleId, _surface, trace) => trace.usefulnessRaw ?? null,
    validated: false,
  });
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

function top1Useful(
  lookup: RankedLookup,
  judgments: Map<string, CandidateJudgment>,
) {
  const surface = lookup.suggestions[0];
  if (!surface) return false;
  const judgment = lookupJudgment(judgments, lookup.example.id, surface);
  return judgment ? isUseful(judgment.derivedClassification) : false;
}

function sequenceCounts(pools: PreparedExample[], shortlist: number) {
  const analyzed = pools.filter((pool) => !pool.analysisFailed);
  const withCandidates = analyzed.filter((pool) => pool.traces.length > 0);
  const shortlistSizes = withCandidates.map((pool) =>
    Math.min(shortlist, pool.traces.length),
  );
  return {
    examples: pools.length,
    analyzed: analyzed.length,
    lookupsWithCandidates: withCandidates.length,
    shortlistCandidates: shortlistSizes.reduce((sum, value) => sum + value, 0),
    sequencesIfAlwaysValidate:
      withCandidates.length +
      shortlistSizes.reduce((sum, value) => sum + value, 0),
    averageShortlist: mean(shortlistSizes),
  };
}

export function evaluateFeasibilityExperiment(options: {
  trainPools: PreparedExample[];
  validationPools: PreparedExample[];
  trainJudgments: Map<string, CandidateJudgment>;
  validationJudgments: Map<string, CandidateJudgment>;
  trainScores: ContextualScore[];
  validationScores: ContextualScore[];
  seed?: number;
}) {
  const seed = options.seed ?? 20261225;
  const frozen = loadFrozenRankers();
  const trainScores = indexContextualScores(options.trainScores);
  const validationScores = indexContextualScores(options.validationScores);

  const shortlistQuality = SHORTLISTS.map((shortlist) => {
    const train = buildShortlist({
      pools: options.trainPools,
      judgments: options.trainJudgments,
      scores: trainScores,
      model: frozen.models.both!,
      config: "both",
      shortlist,
    });
    const validation = buildShortlist({
      pools: options.validationPools,
      judgments: options.validationJudgments,
      scores: validationScores,
      model: frozen.models.both!,
      config: "both",
      shortlist,
    });
    const fitted = fitStage2(
      train.rows.filter((row) => row.judged !== false),
      stage2Names("both", true),
      seed,
    );
    const featureIndex = new Map(
      validation.rows.map((row) => [`${row.exampleId}\t${row.surface}`, row]),
    );
    const first = firstStageLookups({
      pools: options.validationPools,
      judgments: options.validationJudgments,
      firstStage: validation.firstStage,
      shortlist,
    });
    const second = rankedLookups({
      pools: options.validationPools,
      judgments: options.validationJudgments,
      shortlists: validation.ranked,
      firstStage: validation.firstStage,
      scoreOf: (exampleId, surface, trace) => {
        const row = featureIndex.get(`${exampleId}\t${surface}`);
        return row ? predictStage2(fitted, row.features) : (trace.usefulnessRaw ?? null);
      },
      validated: true,
    });
    return {
      shortlist,
      trainRows: train.rows.length,
      sequences: sequenceCounts(options.validationPools, shortlist),
      firstStage: evaluateLists({
        method: `A-lr-both-top${shortlist}`,
        lookups: first,
        judgments: options.validationJudgments,
        limit: 3,
        threshold: null,
      }),
      reranked: evaluateLists({
        method: `B-target-top${shortlist}`,
        lookups: second,
        judgments: options.validationJudgments,
        limit: 3,
        threshold: null,
      }),
    };
  });

  const featureAblation = FIRST_STAGE.flatMap((config) =>
    [5, 8, 10, 20].map((shortlist) => {
      const model = frozen.models[config];
      if (!model) throw new Error(`Missing frozen ${config} ranker.`);
      const train = buildShortlist({
        pools: options.trainPools,
        judgments: options.trainJudgments,
        scores: trainScores,
        model,
        config,
        shortlist,
      });
      const validation = buildShortlist({
        pools: options.validationPools,
        judgments: options.validationJudgments,
        scores: validationScores,
        model,
        config,
        shortlist,
      });
      const fitted = fitStage2(
        train.rows.filter((row) => row.judged !== false),
        stage2Names(config, true),
        seed,
      );
      const featureIndex = new Map(
        validation.rows.map((row) => [`${row.exampleId}\t${row.surface}`, row]),
      );
      const first = firstStageLookups({
        pools: options.validationPools,
        judgments: options.validationJudgments,
        firstStage: validation.firstStage,
        shortlist,
      });
      const second = rankedLookups({
        pools: options.validationPools,
        judgments: options.validationJudgments,
        shortlists: validation.ranked,
        firstStage: validation.firstStage,
        scoreOf: (exampleId, surface, trace) => {
          const row = featureIndex.get(`${exampleId}\t${surface}`);
          return row
            ? predictStage2(fitted, row.features)
            : (trace.usefulnessRaw ?? null);
        },
        validated: true,
      });
      return {
        config,
        shortlist,
        usesEmbeddings: config === "embed" || config === "both",
        usesAntonyms: config === "antonym" || config === "both",
        firstStage: evaluateLists({
          method: `first-${config}-top${shortlist}`,
          lookups: first,
          judgments: options.validationJudgments,
          limit: 3,
          threshold: null,
        }),
        reranked: evaluateLists({
          method: `second-${config}-target-top${shortlist}`,
          lookups: second,
          judgments: options.validationJudgments,
          limit: 3,
          threshold: null,
        }),
        coefficients: Object.fromEntries(
          fitted.names.map((name, index) => [name, fitted.model.weights[index] ?? 0]),
        ),
      };
    }),
  );

  return {
    shortlistQuality,
    featureAblation,
    seed,
    fittedNote:
      "First-stage rankers are the frozen Experiment 3 models trained without unused feature groups. Second-stage rankers are retrained on the training partition only.",
  };
}

export function evaluateSelectiveAndAdaptive(options: {
  trainPools: PreparedExample[];
  validationPools: PreparedExample[];
  trainJudgments: Map<string, CandidateJudgment>;
  validationJudgments: Map<string, CandidateJudgment>;
  trainScores: ContextualScore[];
  validationScores: ContextualScore[];
  firstStage: FeatureConfig;
  shortlist: number;
  seed?: number;
}) {
  const seed = options.seed ?? 20261225;
  const frozen = loadFrozenRankers();
  const model = frozen.models[options.firstStage];
  if (!model) throw new Error(`Missing frozen ${options.firstStage} ranker.`);
  const trainScores = indexContextualScores(options.trainScores);
  const validationScores = indexContextualScores(options.validationScores);
  const train = buildShortlist({
    pools: options.trainPools,
    judgments: options.trainJudgments,
    scores: trainScores,
    model,
    config: options.firstStage,
    shortlist: options.shortlist,
  });
  const validation = buildShortlist({
    pools: options.validationPools,
    judgments: options.validationJudgments,
    scores: validationScores,
    model,
    config: options.firstStage,
    shortlist: options.shortlist,
  });
  const fitted = fitStage2(
    train.rows.filter((row) => row.judged !== false),
    stage2Names(options.firstStage, true),
    seed,
  );
  const trainIndex = new Map(
    train.rows.map((row) => [`${row.exampleId}\t${row.surface}`, row]),
  );
  const validationIndex = new Map(
    validation.rows.map((row) => [`${row.exampleId}\t${row.surface}`, row]),
  );

  const makeLookups = (
    pools: PreparedExample[],
    judgments: Map<string, CandidateJudgment>,
    built: ReturnType<typeof buildShortlist>,
    index: Map<string, Stage2Row>,
    policy: (lookup: {
      margin: number | null;
      top1Score: number | null;
      antonym: boolean;
    }) => { validate: boolean; count: number },
  ) => {
    const first = firstStageLookups({
      pools,
      judgments,
      firstStage: built.firstStage,
      shortlist: options.shortlist,
    });
    const decisions = new Map(
      first.map((lookup) => [
        lookup.example.id,
        policy({
          margin: lookup.firstStageMargin,
          top1Score: lookup.firstStageTop1Score,
          antonym: lookup.antonymInShortlist,
        }),
      ]),
    );
    return rankedLookups({
      pools,
      judgments,
      shortlists: new Map(
        [...built.ranked.entries()].map(([id, traces]) => {
          const decision = decisions.get(id) ?? { validate: true, count: traces.length };
          return [id, traces.slice(0, decision.validate ? decision.count : traces.length)];
        }),
      ),
      firstStage: built.firstStage,
      scoreOf: (exampleId, surface, trace) => {
        const decision = decisions.get(exampleId);
        if (!decision?.validate) return trace.usefulnessRaw ?? null;
        const row = index.get(`${exampleId}\t${surface}`);
        return row ? predictStage2(fitted, row.features) : (trace.usefulnessRaw ?? null);
      },
      validated: (exampleId) => {
        const decision = decisions.get(exampleId) ?? { validate: true, count: 0 };
        const available = built.ranked.get(exampleId)?.length ?? 0;
        return {
          validated: decision.validate,
          count: decision.validate ? Math.min(decision.count, available) : 0,
        };
      },
    });
  };

  const always = { validate: true, count: options.shortlist };
  const trainAlways = makeLookups(
    options.trainPools,
    options.trainJudgments,
    train,
    trainIndex,
    () => always,
  );
  const trainFirst = makeLookups(
    options.trainPools,
    options.trainJudgments,
    train,
    trainIndex,
    () => ({ validate: false, count: 0 }),
  );

  const margins = trainFirst
    .map((lookup) => lookup.firstStageMargin)
    .filter((value): value is number => value != null);
  const scores = trainFirst
    .map((lookup) => lookup.firstStageTop1Score)
    .filter((value): value is number => value != null);
  const marginCuts = thresholdsFor(margins, 11);
  const scoreCuts = thresholdsFor(scores, 11);

  const uncertainPolicies = marginCuts.flatMap((marginCut) =>
    scoreCuts.map((scoreCut) => ({
      id: `uncertain-m${marginCut}-s${scoreCut}`,
      policy: (lookup: {
        margin: number | null;
        top1Score: number | null;
        antonym: boolean;
      }) => {
        const confident =
          (lookup.margin ?? 0) >= marginCut &&
          (lookup.top1Score ?? 0) >= scoreCut &&
          !lookup.antonym;
        return confident
          ? { validate: false, count: 0 }
          : { validate: true, count: options.shortlist };
      },
    })),
  );

  const variablePolicies = marginCuts.map((marginCut) => ({
    id: `variable-m${marginCut}`,
    policy: (lookup: {
      margin: number | null;
      top1Score: number | null;
      antonym: boolean;
    }) => {
      if ((lookup.margin ?? 0) >= marginCut && !lookup.antonym) {
        return { validate: true, count: Math.min(5, options.shortlist) };
      }
      return { validate: true, count: options.shortlist };
    },
  }));

  const trainPolicies = [
    {
      id: "always",
      policy: () => always,
    },
    ...uncertainPolicies,
    ...variablePolicies,
  ].map((item) => {
    const lookups = makeLookups(
      options.trainPools,
      options.trainJudgments,
      train,
      trainIndex,
      item.policy,
    );
    const metrics = evaluateLists({
      method: item.id,
      lookups,
      judgments: options.trainJudgments,
      limit: 3,
      threshold: null,
    });
    const alwaysMetrics = evaluateLists({
      method: "always",
      lookups: trainAlways,
      judgments: options.trainJudgments,
      limit: 3,
      threshold: null,
    });
    const qualityLoss =
      (alwaysMetrics.top1UsefulAll ?? 0) - (metrics.top1UsefulAll ?? 0);
    return { id: item.id, metrics, qualityLoss, policy: item.policy };
  });

  const alwaysTrain = trainPolicies.find((row) => row.id === "always")!;
  const eligible = trainPolicies.filter(
    (row) =>
      row.id === "always" ||
      (row.qualityLoss <= 0.01 &&
        (row.metrics.severeSemanticErrorRate ?? 1) <=
          (alwaysTrain.metrics.severeSemanticErrorRate ?? 0) + 0.01),
  );
  const selectedUncertain = [...eligible]
    .filter((row) => row.id.startsWith("uncertain"))
    .sort(
      (a, b) =>
        (a.metrics.averageSequences ?? 99) - (b.metrics.averageSequences ?? 99) ||
        (b.metrics.top1UsefulAll ?? 0) - (a.metrics.top1UsefulAll ?? 0),
    )[0];
  const selectedVariable = [...eligible]
    .filter((row) => row.id.startsWith("variable"))
    .sort(
      (a, b) =>
        (a.metrics.averageSequences ?? 99) - (b.metrics.averageSequences ?? 99) ||
        (b.metrics.top1UsefulAll ?? 0) - (a.metrics.top1UsefulAll ?? 0),
    )[0];

  const evaluatePolicy = (
    id: string,
    policy: (lookup: {
      margin: number | null;
      top1Score: number | null;
      antonym: boolean;
    }) => { validate: boolean; count: number },
  ) =>
    evaluateLists({
      method: id,
      lookups: makeLookups(
        options.validationPools,
        options.validationJudgments,
        validation,
        validationIndex,
        policy,
      ),
      judgments: options.validationJudgments,
      limit: 3,
      threshold: null,
    });

  const validationAlwaysLookups = makeLookups(
    options.validationPools,
    options.validationJudgments,
    validation,
    validationIndex,
    () => always,
  );
  const adaptiveLookups = validationAlwaysLookups;
  const scoreValues = adaptiveLookups.flatMap((lookup) =>
    lookup.scores
      .map((row) => row.score)
      .filter((value): value is number => value != null),
  );
  const adaptiveThresholds = thresholdsFor(scoreValues, 21);

  const helpSignals = trainFirst.map((firstLookup, index) => {
    const validated = trainAlways[index]!;
    return {
      margin: firstLookup.firstStageMargin,
      top1Score: firstLookup.firstStageTop1Score,
      antonym: firstLookup.antonymInShortlist,
      helped:
        Number(top1Useful(validated, options.trainJudgments)) -
        Number(top1Useful(firstLookup, options.trainJudgments)),
    };
  });

  return {
    firstStage: options.firstStage,
    shortlist: options.shortlist,
    trainSelection: {
      always: alwaysTrain.metrics,
      selectedUncertain: selectedUncertain
        ? { id: selectedUncertain.id, metrics: selectedUncertain.metrics }
        : null,
      selectedVariable: selectedVariable
        ? { id: selectedVariable.id, metrics: selectedVariable.metrics }
        : null,
      helpRate: mean(helpSignals.map((row) => Math.max(0, row.helped))),
      hurtRate: mean(helpSignals.map((row) => Math.max(0, -row.helped))),
    },
    validation: {
      always: evaluatePolicy("always", () => always),
      never: evaluatePolicy("never", () => ({ validate: false, count: 0 })),
      uncertain: selectedUncertain
        ? evaluatePolicy(selectedUncertain.id, selectedUncertain.policy)
        : null,
      variable: selectedVariable
        ? evaluatePolicy(selectedVariable.id, selectedVariable.policy)
        : null,
    },
    adaptive: {
      fixed: [1, 3, 5].map((limit) =>
        evaluateLists({
          method: `fixed-${limit}`,
          lookups: adaptiveLookups,
          judgments: options.validationJudgments,
          limit,
          threshold: null,
        }),
      ),
      uncapped: adaptiveThresholds.map((threshold) =>
        evaluateLists({
          method: "uncapped-threshold",
          lookups: adaptiveLookups,
          judgments: options.validationJudgments,
          limit: null,
          threshold,
        }),
      ),
      capped: [3, 5].flatMap((maxSize) =>
        adaptiveThresholds.map((threshold) =>
          evaluateLists({
            method: `threshold-max-${maxSize}`,
            lookups: adaptiveLookups,
            judgments: options.validationJudgments,
            limit: null,
            threshold,
            maxSize,
          }),
        ),
      ),
    },
    fitted,
  };
}
