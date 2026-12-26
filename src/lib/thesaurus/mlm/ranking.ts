import {
  combineHybridScore,
  HYBRID_WEIGHTS,
  minMaxNormalize,
} from "./score.ts";
import type {
  HybridCandidateTrace,
  HybridContribution,
  RankingMethod,
} from "./types.ts";

export const BASE_RANKING_METHODS: RankingMethod[] = [
  "concat-logprob",
  "normalized-contextual",
  "lexical",
  "frequency",
  "prior",
  "current-hybrid",
  "available-hybrid",
  "concat-lexical",
  "concat-prior",
  "concat-freq",
  "fitted-available",
  "dual-source",
];

export const RANKING_METHODS: RankingMethod[] = [
  ...BASE_RANKING_METHODS,
  "lr-existing",
  "lr-embed",
  "lr-antonym",
  "lr-both",
  "lr-both-freq",
  "lr-target",
];

export const RANKING_METHOD_LABELS: Record<RankingMethod, string> = {
  "concat-logprob": "ConCat log probability",
  "normalized-contextual": "Normalized contextual",
  lexical: "Lexical score",
  frequency: "Frequency",
  prior: "Sense prior",
  "current-hybrid": "Current hybrid",
  "available-hybrid": "Available hybrid",
  "concat-lexical": "ConCat + lexical",
  "concat-prior": "ConCat + prior",
  "concat-freq": "ConCat + frequency",
  "fitted-available": "Fitted available",
  "dual-source": "Dual-source first",
  "lr-existing": "Logistic existing features",
  "lr-embed": "Logistic + embeddings",
  "lr-antonym": "Logistic + antonyms",
  "lr-both": "Logistic + embeddings + antonyms",
  "lr-both-freq": "Logistic + semantic + frequency",
  "lr-target": "Contextual target validation",
};

export const LEARNED_RANKING_METHODS: RankingMethod[] = [
  "lr-existing",
  "lr-embed",
  "lr-antonym",
  "lr-both",
  "lr-both-freq",
  "lr-target",
];

export function isLearnedRankingMethod(method: RankingMethod) {
  return LEARNED_RANKING_METHODS.includes(method);
}

/** Training-partition search selected contextual-only available ranking. */
export const FITTED_AVAILABLE_WEIGHTS: HybridContribution = {
  contextual: 1,
  lexical: 0,
  prior: 0,
  freq: 0,
};

export const SELECTION_EXCLUSIONS = new Set([
  "suggestion-limit",
  "below-threshold",
]);

export type RankPoolOptions = {
  method?: RankingMethod;
  weights?: HybridContribution;
  suggestionLimit?: number | null;
  suggestionThreshold?: number | null;
};

export function isStructuralExclusion(exclusion: string | null | undefined) {
  return Boolean(exclusion && !SELECTION_EXCLUSIONS.has(exclusion));
}

export function rankingMethodNeedsNormalizedScale(method: RankingMethod) {
  return method !== "concat-logprob" && method !== "dual-source";
}

export function rankingMethodUsesProbabilityScale(method: RankingMethod) {
  return isLearnedRankingMethod(method);
}

function presentMinMax(values: Array<number | null>): Array<number | null> {
  const present = values.filter((value): value is number => value != null);
  if (present.length === 0) return values.map(() => null);
  const min = Math.min(...present);
  const max = Math.max(...present);
  if (max === min) {
    return values.map((value) => (value == null ? null : 1));
  }
  return values.map((value) =>
    value == null ? null : (value - min) / (max - min),
  );
}

function rankPercentile(values: Array<number | null>): Array<number | null> {
  const present = values
    .map((value, index) => ({ value, index }))
    .filter((item): item is { value: number; index: number } => item.value != null)
    .sort((a, b) => a.value - b.value || a.index - b.index);
  const ranked = values.map(() => null as number | null);
  if (present.length === 1) {
    ranked[present[0]!.index] = 1;
    return ranked;
  }
  present.forEach((item, order) => {
    ranked[item.index] = order / (present.length - 1);
  });
  return ranked;
}

function availableScore(
  parts: {
    contextual: number | null;
    lexical: number | null;
    prior: number | null;
    freq: number | null;
  },
  weights: HybridContribution,
): number | null {
  const entries: Array<[number, number]> = [];
  if (parts.contextual != null) entries.push([parts.contextual, weights.contextual]);
  if (parts.lexical != null) entries.push([parts.lexical, weights.lexical]);
  if (parts.prior != null) entries.push([parts.prior, weights.prior]);
  if (parts.freq != null) entries.push([parts.freq, weights.freq]);
  const weightSum = entries.reduce((sum, [, weight]) => sum + weight, 0);
  if (!entries.length || weightSum <= 0) return null;
  return entries.reduce(
    (sum, [value, weight]) => sum + (weight / weightSum) * value,
    0,
  );
}

function pairScore(
  contextual: number | null,
  signal: number | null,
  contextualWeight = 0.85,
) {
  if (contextual == null && signal == null) return null;
  if (signal == null) return contextual;
  if (contextual == null) return signal;
  return contextualWeight * contextual + (1 - contextualWeight) * signal;
}

export function scoreRankingPool(
  traces: HybridCandidateTrace[],
  method: RankingMethod,
  weights: HybridContribution = HYBRID_WEIGHTS,
): Array<{
  score: number | null;
  normalized: HybridContribution | null;
  missingSignals: string[];
}> {
  const contextualRaw = traces.map(
    (trace) => trace.model?.logProbability ?? trace.model?.comparableScore ?? null,
  );
  const lexicalRaw = traces.map((trace) => trace.baselineScore);
  const priorRaw = traces.map((trace) => trace.prior);
  const freqRaw = traces.map((trace) => trace.freq);
  const contextualNorm = presentMinMax(contextualRaw);
  const lexicalNorm = presentMinMax(lexicalRaw);
  const priorNorm = presentMinMax(priorRaw);
  const freqNorm = presentMinMax(freqRaw);
  const contextualZero = minMaxNormalize(contextualRaw);
  const lexicalZero = minMaxNormalize(lexicalRaw);
  const priorZero = minMaxNormalize(priorRaw);
  const freqZero = minMaxNormalize(freqRaw);
  const fitted = weights;

  return traces.map((trace, index) => {
    const missingSignals: string[] = [];
    if (contextualRaw[index] == null) missingSignals.push("contextual");
    if (lexicalRaw[index] == null) missingSignals.push("lexical");
    if (priorRaw[index] == null) missingSignals.push("prior");
    if (freqRaw[index] == null) missingSignals.push("freq");

    if (method === "concat-logprob" || method === "dual-source") {
      return {
        score: contextualRaw[index] ?? null,
        normalized: null,
        missingSignals,
      };
    }

    if (isLearnedRankingMethod(method)) {
      return {
        score: trace.usefulnessRaw ?? trace.usefulnessCalibrated ?? null,
        normalized: null,
        missingSignals,
      };
    }

    if (method === "normalized-contextual") {
      return {
        score: contextualNorm[index] ?? null,
        normalized: {
          contextual: contextualNorm[index] ?? 0,
          lexical: 0,
          prior: 0,
          freq: 0,
        },
        missingSignals,
      };
    }

    if (method === "lexical") {
      return {
        score: lexicalNorm[index] ?? contextualNorm[index] ?? null,
        normalized: {
          contextual: contextualNorm[index] ?? 0,
          lexical: lexicalNorm[index] ?? 0,
          prior: 0,
          freq: 0,
        },
        missingSignals,
      };
    }

    if (method === "frequency") {
      return {
        score: freqNorm[index] ?? contextualNorm[index] ?? null,
        normalized: {
          contextual: contextualNorm[index] ?? 0,
          lexical: 0,
          prior: 0,
          freq: freqNorm[index] ?? 0,
        },
        missingSignals,
      };
    }

    if (method === "prior") {
      return {
        score: priorNorm[index] ?? contextualNorm[index] ?? null,
        normalized: {
          contextual: contextualNorm[index] ?? 0,
          lexical: 0,
          prior: priorNorm[index] ?? 0,
          freq: 0,
        },
        missingSignals,
      };
    }

    if (method === "current-hybrid") {
      const normalized = {
        contextual: contextualZero[index] ?? 0,
        lexical: lexicalZero[index] ?? 0,
        prior: priorZero[index] ?? 0,
        freq: freqZero[index] ?? 0,
      };
      return {
        score:
          contextualRaw[index] == null
            ? null
            : combineHybridScore(normalized, weights),
        normalized,
        missingSignals,
      };
    }

    const availableParts = {
      contextual: contextualNorm[index] ?? null,
      lexical: lexicalNorm[index] ?? null,
      prior: priorNorm[index] ?? null,
      freq: freqNorm[index] ?? null,
    };
    const normalized = {
      contextual: availableParts.contextual ?? 0,
      lexical: availableParts.lexical ?? 0,
      prior: availableParts.prior ?? 0,
      freq: availableParts.freq ?? 0,
    };

    if (method === "concat-lexical") {
      return {
        score: pairScore(availableParts.contextual, availableParts.lexical),
        normalized,
        missingSignals,
      };
    }
    if (method === "concat-prior") {
      return {
        score: pairScore(availableParts.contextual, availableParts.prior),
        normalized,
        missingSignals,
      };
    }
    if (method === "concat-freq") {
      return {
        score: pairScore(availableParts.contextual, availableParts.freq),
        normalized,
        missingSignals,
      };
    }

    return {
      score: availableScore(availableParts, fitted),
      normalized,
      missingSignals,
    };
  });
}

export function rankCandidatePool(
  traces: HybridCandidateTrace[],
  options: RankPoolOptions = {},
): { suggestions: string[]; traces: HybridCandidateTrace[] } {
  const method = options.method ?? "concat-logprob";
  const weights =
    options.weights ??
    (method === "fitted-available" ? FITTED_AVAILABLE_WEIGHTS : HYBRID_WEIGHTS);
  const scored = scoreRankingPool(traces, method, weights);
  const ranked = traces.map((trace, index) => {
    const next: HybridCandidateTrace = {
      ...trace,
      normalized: scored[index]?.normalized ?? null,
      combinedScore: scored[index]?.score ?? null,
      finalRank: null,
      survived: false,
      exclusion: isStructuralExclusion(trace.exclusion) ? trace.exclusion : null,
    };
    if (!next.exclusion && next.combinedScore == null) {
      next.exclusion = "missing-ranking-score";
    }
    return next;
  });

  ranked.sort((a, b) => {
    if (a.exclusion && !b.exclusion) return 1;
    if (!a.exclusion && b.exclusion) return -1;
    if (method === "dual-source") {
      const aBoth = a.origin === "both" ? 1 : 0;
      const bBoth = b.origin === "both" ? 1 : 0;
      if (aBoth !== bBoth) return bBoth - aBoth;
    }
    const scoreDelta = (b.combinedScore ?? -Infinity) - (a.combinedScore ?? -Infinity);
    if (scoreDelta !== 0) return scoreDelta;
    const logDelta =
      (b.model?.logProbability ?? -Infinity) -
      (a.model?.logProbability ?? -Infinity);
    if (logDelta !== 0) return logDelta;
    return a.surface.localeCompare(b.surface);
  });

  const suggestions: string[] = [];
  const threshold = options.suggestionThreshold;
  const limit =
    threshold != null ? (options.suggestionLimit ?? null) : (options.suggestionLimit ?? 8);

  ranked.forEach((trace, index) => {
    trace.finalRank = index + 1;
    if (trace.exclusion) return;
    if (threshold != null && (trace.combinedScore ?? -Infinity) < threshold) {
      trace.exclusion = "below-threshold";
      return;
    }
    if (limit != null && suggestions.length >= limit) {
      trace.exclusion = "suggestion-limit";
      return;
    }
    trace.survived = true;
    suggestions.push(trace.surface);
  });

  return { suggestions, traces: ranked };
}

export function outlierCompression(
  values: Array<number | null>,
): {
  minMaxSpread: number | null;
  percentileSpread: number | null;
  outlierGap: number | null;
} {
  const present = values.filter((value): value is number => value != null);
  if (present.length < 2) {
    return { minMaxSpread: null, percentileSpread: null, outlierGap: null };
  }
  const normalized = presentMinMax(values).filter(
    (value): value is number => value != null,
  );
  const percentiles = rankPercentile(values).filter(
    (value): value is number => value != null,
  );
  const sorted = [...present].sort((a, b) => a - b);
  const top = sorted[sorted.length - 1]!;
  const second = sorted[sorted.length - 2]!;
  const range = top - sorted[0]!;
  return {
    minMaxSpread:
      Math.max(...normalized) - Math.min(...normalized.filter((value) => value < 1)),
    percentileSpread: Math.max(...percentiles) - Math.min(...percentiles),
    outlierGap: range === 0 ? 0 : (top - second) / range,
  };
}

export { presentMinMax, rankPercentile };
