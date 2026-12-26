import {
  defaultAgentEvaluator,
  loadJudgmentCache,
} from "./agent-judge.ts";
import { judgmentCacheKey } from "./cache-key.ts";
import { isSevereSemanticError, isUseful } from "./classify.ts";
import { judgmentKey } from "./metrics.ts";
import { eligibleCandidates } from "./pool.ts";
import type {
  CandidateJudgment,
  EvalCandidateRecord,
  EvaluationExample,
  ExampleRunResult,
  RankWeights,
} from "./schema.ts";
import { HYBRID_WEIGHTS } from "../mlm/score.ts";
import {
  FITTED_AVAILABLE_WEIGHTS,
  presentMinMax,
  BASE_RANKING_METHODS,
  rankCandidatePool,
  rankPercentile,
  scoreRankingPool,
} from "../mlm/ranking.ts";
import type {
  CandidateScoreMethod,
  HybridCandidateTrace,
  RankingMethod,
} from "../mlm/types.ts";

export type RankingListMetrics = {
  method: string;
  examples: number;
  judgedCoverage: number | null;
  top1Useful: number | null;
  top1UsefulAll: number | null;
  top3Success: number | null;
  top1Origin: Record<string, number>;
  cyclingPrecision: number | null;
  severeSemanticErrorRate: number | null;
  usefulCoverage: number | null;
  abstentionRate: number | null;
  appropriateAbstention: number | null;
  inappropriateAbstention: number | null;
  averageSuggestionCount: number | null;
  suggestionCountDistribution: Record<"0" | "1" | "2" | "3" | "4+", number>;
  oracleUsefulCoverage: number | null;
  oracleGap: number | null;
};

export type SignalQuality = {
  signal: string;
  available: number;
  availability: number | null;
  averagePrecision: number | null;
  meanLookupAveragePrecision: number | null;
  auroc: number | null;
  spearmanUsefulness: number | null;
  spearmanSemantic: number | null;
  spearmanNaturalness: number | null;
  usefulVsSevereAuroc: number | null;
  useful: ScoreDistribution;
  unsuitable: ScoreDistribution;
  byProvenance: Record<string, { n: number; auroc: number | null; averagePrecision: number | null }>;
};

export type ScoreDistribution = {
  n: number;
  mean: number | null;
  median: number | null;
  p25: number | null;
  p75: number | null;
};

export type ThresholdPoint = RankingListMetrics & {
  threshold: number | null;
  limit: number | null;
};

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function quantile(values: number[], q: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * q;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  if (low === high) return sorted[low]!;
  return sorted[low]! * (high - index) + sorted[high]! * (index - low);
}

function distribution(values: number[]): ScoreDistribution {
  return {
    n: values.length,
    mean: mean(values),
    median: quantile(values, 0.5),
    p25: quantile(values, 0.25),
    p75: quantile(values, 0.75),
  };
}

function rankValues(values: number[]): number[] {
  const indexed = values.map((value, index) => ({ value, index }));
  indexed.sort((a, b) => a.value - b.value || a.index - b.index);
  const ranks = values.map(() => 0);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1]!.value === indexed[i]!.value) {
      j += 1;
    }
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) ranks[indexed[k]!.index] = rank;
    i = j + 1;
  }
  return ranks;
}

export function spearman(xs: number[], ys: number[]): number | null {
  if (xs.length < 3 || xs.length !== ys.length) return null;
  const rx = rankValues(xs);
  const ry = rankValues(ys);
  const mx = mean(rx)!;
  const my = mean(ry)!;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < rx.length; i += 1) {
    const a = rx[i]! - mx;
    const b = ry[i]! - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

export function auroc(scores: number[], labels: boolean[]): number | null {
  const positive = scores.filter((_, index) => labels[index]);
  const negative = scores.filter((_, index) => !labels[index]);
  if (!positive.length || !negative.length) return null;
  let wins = 0;
  for (const pos of positive) {
    for (const neg of negative) {
      if (pos > neg) wins += 1;
      else if (pos === neg) wins += 0.5;
    }
  }
  return wins / (positive.length * negative.length);
}

export function averagePrecision(scores: number[], labels: boolean[]): number | null {
  const positives = labels.filter(Boolean).length;
  if (!positives) return null;
  const order = scores
    .map((score, index) => ({ score, label: labels[index]! }))
    .sort((a, b) => b.score - a.score);
  let hit = 0;
  let sum = 0;
  order.forEach((item, index) => {
    if (!item.label) return;
    hit += 1;
    sum += hit / (index + 1);
  });
  return sum / positives;
}

export function judgmentsFromCache(
  examples: EvaluationExample[],
  candidatesByExample: Map<string, string[]>,
): Map<string, CandidateJudgment> {
  const cache = loadJudgmentCache();
  const evaluator = defaultAgentEvaluator();
  const map = new Map<string, CandidateJudgment>();
  for (const example of examples) {
    for (const candidate of candidatesByExample.get(example.id) ?? []) {
      const key = judgmentCacheKey({
        text: example.text,
        from: example.target.from,
        to: example.target.to,
        candidate,
        ...evaluator,
      });
      const judgment = cache.get(key);
      if (judgment) map.set(judgmentKey(example.id, candidate), judgment);
    }
  }
  return map;
}

function traceFromRecord(candidate: EvalCandidateRecord): HybridCandidateTrace {
  const origin =
    candidate.origin === "baseline" ? "wordnet" : candidate.origin;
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
              "single-token-logit") as CandidateScoreMethod,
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
  };
}

function lookupJudgment(
  judgments: Map<string, CandidateJudgment>,
  exampleId: string,
  surface: string,
) {
  return (
    judgments.get(judgmentKey(exampleId, surface)) ??
    judgments.get(judgmentKey(exampleId, surface.toLowerCase()))
  );
}

type JudgedCandidate = {
  exampleId: string;
  surface: string;
  origin: string;
  useful: boolean;
  severe: boolean;
  semantic: number;
  naturalness: number;
  signals: Record<string, number | null>;
};

function weightsForMethod(
  method: string,
  fitted: RankWeights,
): RankWeights {
  return method === "fitted-available" ? fitted : HYBRID_WEIGHTS;
}

function frozenPools(
  examples: EvaluationExample[],
  results: ExampleRunResult[],
  judgments: Map<string, CandidateJudgment>,
) {
  const byId = new Map(results.map((row) => [row.exampleId, row]));
  return examples.map((example) => {
    const result = byId.get(example.id);
    const pool = result ? eligibleCandidates(result).map(traceFromRecord) : [];
    return { example, result, pool };
  }).map((row) => ({
    ...row,
    judged: row.pool.flatMap((candidate) => {
      const judgment = lookupJudgment(
        judgments,
        row.example.id,
        candidate.surface,
      );
      if (!judgment) return [];
      return [
        {
          exampleId: row.example.id,
          surface: candidate.surface,
          origin: candidate.origin,
          useful: isUseful(judgment.derivedClassification),
          severe: isSevereSemanticError(judgment.scores),
          semantic: judgment.scores.semanticEquivalence,
          naturalness: judgment.scores.contextualNaturalness,
          signals: {
            "concat-logprob": candidate.model?.logProbability ?? null,
            lexical: candidate.baselineScore,
            frequency: candidate.freq,
            prior: candidate.prior,
          },
        } satisfies JudgedCandidate,
      ];
    }),
  }));
}

function evaluateLists(options: {
  method: string;
  pools: ReturnType<typeof frozenPools>;
  judgments: Map<string, CandidateJudgment>;
  rank: (pool: HybridCandidateTrace[]) => string[];
}): RankingListMetrics {
  const distribution = { "0": 0, "1": 0, "2": 0, "3": 0, "4+": 0 };
  let judged = 0;
  let top1 = 0;
  let top1Denom = 0;
  const top1Origin: Record<string, number> = {};
  let top3 = 0;
  let usefulCoverage = 0;
  let abstained = 0;
  let appropriate = 0;
  let inappropriate = 0;
  let suggestionTotal = 0;
  let usefulSuggestions = 0;
  let judgedSuggestions = 0;
  let severeSuggestions = 0;
  let oracle = 0;
  let oracleDenom = 0;

  for (const row of options.pools) {
    const suggestions = options.rank(row.pool);
    const count = suggestions.length;
    suggestionTotal += count;
    if (count === 0) distribution["0"] += 1;
    else if (count === 1) distribution["1"] += 1;
    else if (count === 2) distribution["2"] += 1;
    else if (count === 3) distribution["3"] += 1;
    else distribution["4+"] += 1;

    const judgedPool = row.judged;
    const poolUseful = judgedPool.some((item) => item.useful);
    if (judgedPool.length === row.pool.length && row.pool.length >= 0) {
      oracleDenom += 1;
      if (poolUseful) oracle += 1;
    }
    if (!row.pool.length || judgedPool.length) judged += 1;

    const judgedSuggestionsForLookup = suggestions.flatMap((surface) => {
      const judgment = lookupJudgment(options.judgments, row.example.id, surface);
      return judgment ? [{ surface, judgment }] : [];
    });
    judgedSuggestions += judgedSuggestionsForLookup.length;
    usefulSuggestions += judgedSuggestionsForLookup.filter((item) =>
      isUseful(item.judgment.derivedClassification),
    ).length;
    severeSuggestions += judgedSuggestionsForLookup.filter((item) =>
      isSevereSemanticError(item.judgment.scores),
    ).length;

    const usefulFlags = suggestions.map((surface) => {
      const judgment = lookupJudgment(options.judgments, row.example.id, surface);
      return judgment ? isUseful(judgment.derivedClassification) : false;
    });
    if (usefulFlags.some(Boolean)) usefulCoverage += 1;
    if (count === 0) {
      abstained += 1;
      if (poolUseful) inappropriate += 1;
      else appropriate += 1;
    } else {
      top1Denom += 1;
      if (usefulFlags[0]) top1 += 1;
      if (usefulFlags.slice(0, 3).some(Boolean)) top3 += 1;
      const top = row.pool.find((candidate) => candidate.surface === suggestions[0]);
      if (top) top1Origin[top.origin] = (top1Origin[top.origin] ?? 0) + 1;
    }
  }

  const examples = options.pools.length;
  return {
    method: options.method,
    examples,
    judgedCoverage: examples ? judged / examples : null,
    top1Useful: top1Denom ? top1 / top1Denom : null,
    top1UsefulAll: examples ? top1 / examples : null,
    top3Success: examples ? top3 / examples : null,
    top1Origin,
    cyclingPrecision: judgedSuggestions
      ? usefulSuggestions / judgedSuggestions
      : null,
    severeSemanticErrorRate: judgedSuggestions
      ? severeSuggestions / judgedSuggestions
      : null,
    usefulCoverage: examples ? usefulCoverage / examples : null,
    abstentionRate: examples ? abstained / examples : null,
    appropriateAbstention: abstained ? appropriate / abstained : null,
    inappropriateAbstention: abstained ? inappropriate / abstained : null,
    averageSuggestionCount: examples ? suggestionTotal / examples : null,
    suggestionCountDistribution: distribution,
    oracleUsefulCoverage: oracleDenom ? oracle / oracleDenom : null,
    oracleGap:
      oracleDenom && examples
        ? oracle / oracleDenom - usefulCoverage / examples
        : null,
  };
}

function signalQuality(
  rows: JudgedCandidate[],
  signal: string,
  getter: (row: JudgedCandidate) => number | null,
): SignalQuality {
  const available = rows.filter((row) => getter(row) != null);
  const scores = available.map((row) => getter(row)!);
  const useful = available.map((row) => row.useful);
  const severe = available.filter((row) => row.useful || row.severe);
  const lookupAps: number[] = [];
  const byExample = new Map<string, JudgedCandidate[]>();
  for (const row of available) {
    const list = byExample.get(row.exampleId) ?? [];
    list.push(row);
    byExample.set(row.exampleId, list);
  }
  for (const judged of byExample.values()) {
    if (judged.length < 2) continue;
    const ap = averagePrecision(
      judged.map((row) => getter(row)!),
      judged.map((row) => row.useful),
    );
    if (ap != null) lookupAps.push(ap);
  }
  const byProvenance: SignalQuality["byProvenance"] = {};
  for (const origin of ["wordnet", "model", "both"]) {
    const subset = available.filter((row) => row.origin === origin);
    byProvenance[origin] = {
      n: subset.length,
      auroc: auroc(
        subset.map((row) => getter(row)!),
        subset.map((row) => row.useful),
      ),
      averagePrecision: averagePrecision(
        subset.map((row) => getter(row)!),
        subset.map((row) => row.useful),
      ),
    };
  }
  return {
    signal,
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
    useful: distribution(
      available.filter((row) => row.useful).map((row) => getter(row)!),
    ),
    unsuitable: distribution(
      available.filter((row) => !row.useful).map((row) => getter(row)!),
    ),
    byProvenance,
  };
}

function thresholdsFor(scores: number[], steps = 21): number[] {
  if (!scores.length) return [];
  const values = [];
  for (let i = 0; i < steps; i += 1) {
    const q = i / (steps - 1);
    const value = quantile(scores, q);
    if (value != null) values.push(value);
  }
  return [...new Set(values.map((value) => Number(value.toFixed(4))))];
}

export function fitAvailableWeights(options: {
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  judgments: Map<string, CandidateJudgment>;
}): { weights: RankWeights; train: RankingListMetrics } {
  const pools = frozenPools(options.examples, options.results, options.judgments);
  const candidates: RankWeights[] = [];
  for (let contextual = 5; contextual <= 10; contextual += 1) {
    for (let lexical = 0; lexical <= 10 - contextual; lexical += 1) {
      for (let prior = 0; prior <= 10 - contextual - lexical; prior += 1) {
        const freq = 10 - contextual - lexical - prior;
        candidates.push({
          contextual: contextual / 10,
          lexical: lexical / 10,
          prior: prior / 10,
          freq: freq / 10,
        });
      }
    }
  }
  let best = candidates[0]!;
  let bestMetrics: RankingListMetrics | null = null;
  for (const weights of candidates) {
    const metrics = evaluateLists({
      method: "fitted-available",
      pools,
      judgments: options.judgments,
      rank: (pool) =>
        rankCandidatePool(pool, {
          method: "available-hybrid",
          weights,
          suggestionLimit: 8,
        }).suggestions,
    });
    const better =
      !bestMetrics ||
      (metrics.top1Useful ?? -1) > (bestMetrics.top1Useful ?? -1) ||
      ((metrics.top1Useful ?? -1) === (bestMetrics.top1Useful ?? -1) &&
        (metrics.cyclingPrecision ?? -1) > (bestMetrics.cyclingPrecision ?? -1));
    if (better) {
      best = weights;
      bestMetrics = metrics;
    }
  }
  return { weights: best, train: bestMetrics! };
}

export function buildRankingReport(options: {
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  judgments: Map<string, CandidateJudgment>;
  weights?: RankWeights;
}) {
  const pools = frozenPools(options.examples, options.results, options.judgments);
  const judgedRows = pools.flatMap((row) => row.judged);
  const unjudged = pools.reduce(
    (sum, row) => sum + (row.pool.length - row.judged.length),
    0,
  );
  const fittedWeights = options.weights ?? FITTED_AVAILABLE_WEIGHTS;
  const methods = BASE_RANKING_METHODS.map((method) =>
    evaluateLists({
      method,
      pools,
      judgments: options.judgments,
      rank: (pool) =>
        rankCandidatePool(pool, {
          method,
          weights: weightsForMethod(method, fittedWeights),
          suggestionLimit: 8,
        }).suggestions,
    }),
  );

  const rankingSignals = methods.map((method) => {
    const scores: number[] = [];
    const labels: boolean[] = [];
    for (const row of pools) {
      const scored = scoreRankingPool(
        row.pool,
        method.method as RankingMethod,
        weightsForMethod(method.method, fittedWeights),
      );
      row.pool.forEach((candidate, index) => {
        const judgment = lookupJudgment(
          options.judgments,
          row.example.id,
          candidate.surface,
        );
        const score = scored[index]?.score;
        if (!judgment || score == null) return;
        const rankingScore =
          method.method === "dual-source"
            ? score + (candidate.origin === "both" ? 100 : 0)
            : score;
        scores.push(rankingScore);
        labels.push(isUseful(judgment.derivedClassification));
      });
    }
    return {
      method: method.method,
      averagePrecision: averagePrecision(scores, labels),
      auroc: auroc(scores, labels),
    };
  });

  const rawLogprob = signalQuality(
    judgedRows,
    "concat-logprob",
    (row) => row.signals["concat-logprob"] ?? null,
  );
  const minMaxRows: JudgedCandidate[] = [];
  const percentileRows: JudgedCandidate[] = [];
  const outlierGaps: number[] = [];
  for (const row of pools) {
    const raw = row.pool.map((candidate) => candidate.model?.logProbability ?? null);
    const normalized = presentMinMax(raw);
    const percentiles = rankPercentile(raw);
    const present = raw.filter((value): value is number => value != null);
    if (present.length >= 2) {
      const sorted = [...present].sort((a, b) => a - b);
      const range = sorted[sorted.length - 1]! - sorted[0]!;
      if (range > 0) {
        outlierGaps.push(
          (sorted[sorted.length - 1]! - sorted[sorted.length - 2]!) / range,
        );
      }
    }
    row.judged.forEach((judged) => {
      const index = row.pool.findIndex((candidate) => candidate.surface === judged.surface);
      minMaxRows.push({
        ...judged,
        signals: { ...judged.signals, "minmax-contextual": normalized[index] ?? null },
      });
      percentileRows.push({
        ...judged,
        signals: { ...judged.signals, "percentile-contextual": percentiles[index] ?? null },
      });
    });
  }

  const signals = [
    rawLogprob,
    signalQuality(judgedRows, "lexical", (row) => row.signals.lexical ?? null),
    signalQuality(judgedRows, "frequency", (row) => row.signals.frequency ?? null),
    signalQuality(judgedRows, "prior", (row) => row.signals.prior ?? null),
    signalQuality(
      judgedRows,
      "dual-source",
      (row) => (row.origin === "both" ? 1 : 0),
    ),
    signalQuality(
      minMaxRows,
      "minmax-contextual",
      (row) => row.signals["minmax-contextual"] ?? null,
    ),
    signalQuality(
      percentileRows,
      "percentile-contextual",
      (row) => row.signals["percentile-contextual"] ?? null,
    ),
  ];

  const pairwiseSignals = [
    "concat-logprob",
    "lexical",
    "frequency",
    "prior",
    "dual-source",
  ] as const;
  const pairwise: Record<string, number | null> = {};
  for (let i = 0; i < pairwiseSignals.length; i += 1) {
    for (let j = i + 1; j < pairwiseSignals.length; j += 1) {
      const left = pairwiseSignals[i]!;
      const right = pairwiseSignals[j]!;
      const xs: number[] = [];
      const ys: number[] = [];
      for (const row of judgedRows) {
        const x =
          left === "dual-source"
            ? row.origin === "both"
              ? 1
              : 0
            : (row.signals[left] ?? null);
        const y =
          right === "dual-source"
            ? row.origin === "both"
              ? 1
              : 0
            : (row.signals[right] ?? null);
        if (x == null || y == null) continue;
        xs.push(x);
        ys.push(y);
      }
      pairwise[`${left}~${right}`] = spearman(xs, ys);
    }
  }

  const bestMethod =
    [...methods].sort(
      (a, b) =>
        (b.top1Useful ?? -1) - (a.top1Useful ?? -1) ||
        (b.cyclingPrecision ?? -1) - (a.cyclingPrecision ?? -1),
    )[0]?.method ?? "concat-logprob";

  const thresholdScores: number[] = [];
  for (const row of pools) {
    const scored = scoreRankingPool(
      row.pool,
      bestMethod as RankingMethod,
      weightsForMethod(bestMethod, fittedWeights),
    );
    for (const item of scored) {
      if (item.score != null) thresholdScores.push(item.score);
    }
  }

  const adaptiveMethods = ["concat-logprob", "current-hybrid", bestMethod].filter(
    (method, index, all) => all.indexOf(method) === index,
  );
  const adaptiveByMethod = Object.fromEntries(
    adaptiveMethods.map((method) => {
      const scores: number[] = [];
      for (const row of pools) {
        const scored = scoreRankingPool(
          row.pool,
          method as RankingMethod,
          weightsForMethod(method, fittedWeights),
        );
        for (const item of scored) {
          if (item.score != null) scores.push(item.score);
        }
      }
      return [
        method,
        thresholdsFor(scores).map((threshold) => ({
          threshold,
          limit: null,
          ...evaluateLists({
            method,
            pools,
            judgments: options.judgments,
            rank: (pool) =>
              rankCandidatePool(pool, {
                method: method as RankingMethod,
                weights: weightsForMethod(method, fittedWeights),
                suggestionThreshold: threshold,
                suggestionLimit: null,
              }).suggestions,
          }),
        })),
      ];
    }),
  );

  const adaptive = thresholdsFor(thresholdScores).map((threshold) => ({
    threshold,
    limit: null,
    ...evaluateLists({
      method: bestMethod,
      pools,
      judgments: options.judgments,
      rank: (pool) =>
        rankCandidatePool(pool, {
          method: bestMethod as RankingMethod,
          weights: weightsForMethod(bestMethod, fittedWeights),
          suggestionThreshold: threshold,
          suggestionLimit: null,
        }).suggestions,
    }),
  }));

  const fixed = [1, 3, 5, 8].map((limit) => ({
    threshold: null,
    limit,
    ...evaluateLists({
      method: bestMethod,
      pools,
      judgments: options.judgments,
      rank: (pool) =>
        rankCandidatePool(pool, {
          method: bestMethod as RankingMethod,
          weights: weightsForMethod(bestMethod, fittedWeights),
          suggestionLimit: limit,
        }).suggestions,
    }),
  }));

  const failures: Record<string, number> = {};
  for (const row of pools) {
    const suggestions = rankCandidatePool(row.pool, {
      method: bestMethod as RankingMethod,
      weights: weightsForMethod(bestMethod, fittedWeights),
      suggestionLimit: 8,
    }).suggestions;
    for (const surface of suggestions) {
      const judgment = lookupJudgment(options.judgments, row.example.id, surface);
      if (!judgment || isUseful(judgment.derivedClassification)) continue;
      for (const category of judgment.errorCategories.length
        ? judgment.errorCategories
        : ["unspecified"]) {
        failures[category] = (failures[category] ?? 0) + 1;
      }
    }
  }

  const provenance = { wordnet: 0, model: 0, both: 0 };
  let useful = 0;
  let eligible = 0;
  for (const row of pools) {
    for (const candidate of row.pool) {
      eligible += 1;
      if (candidate.origin === "wordnet" || candidate.origin === "model" || candidate.origin === "both") {
        provenance[candidate.origin] += 1;
      }
    }
    useful += row.judged.filter((item) => item.useful).length;
  }

  return {
    examples: options.examples.length,
    eligibleCandidates: eligible,
    judgedCandidates: judgedRows.length,
    unjudgedCandidates: unjudged,
    averageEligible: options.examples.length ? eligible / options.examples.length : null,
    averageUseful: options.examples.length ? useful / options.examples.length : null,
    provenance,
    provenancePrecision: Object.fromEntries(
      ["wordnet", "model", "both"].map((origin) => {
        const rows = judgedRows.filter((row) => row.origin === origin);
        const usefulCount = rows.filter((row) => row.useful).length;
        return [
          origin,
          {
            n: rows.length,
            useful: usefulCount,
            precision: rows.length ? usefulCount / rows.length : null,
          },
        ];
      }),
    ),
    methods,
    rankingSignals,
    signals,
    pairwise,
    minMax: {
      meanOutlierGap: mean(outlierGaps),
      lookupsWithLargeOutlier: outlierGaps.filter((gap) => gap >= 0.35).length,
      lookupCount: outlierGaps.length,
    },
    bestMethod,
    adaptive,
    adaptiveByMethod,
    fixed,
    failures,
    weights: fittedWeights,
  };
}
