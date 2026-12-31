import { combineHybridScore, minMaxNormalize } from "../mlm/score.ts";
import type { EvalCandidateRecord, RankWeights } from "./schema.ts";

export const DEFAULT_EVAL_WEIGHTS: RankWeights = {
  contextual: 0.7,
  lexical: 0.14,
  prior: 0.08,
  freq: 0.08,
};

export type RerankOptions = {
  weights?: RankWeights;
  suggestionLimit?: number;
  minLexicalConfidence?: number;
  minComparableScore?: number;
};

function combine(parts: RankWeights, weights: RankWeights): number {
  return (
    weights.contextual * parts.contextual +
    weights.lexical * parts.lexical +
    weights.prior * parts.prior +
    weights.freq * parts.freq
  );
}

export function rerankHybridCandidates(
  candidates: EvalCandidateRecord[],
  options: RerankOptions = {},
): { suggestions: string[]; candidates: EvalCandidateRecord[] } {
  const weights = options.weights ?? DEFAULT_EVAL_WEIGHTS;
  const limit = options.suggestionLimit ?? 8;
  const contextual = candidates.map((item) => item.comparableScore);
  const lexical = candidates.map((item) => item.baselineScore);
  const prior = candidates.map((item) => item.prior);
  const freq = candidates.map((item) => item.freq);
  const contextualNorm = minMaxNormalize(contextual);
  const lexicalNorm = minMaxNormalize(lexical);
  const priorNorm = minMaxNormalize(prior);
  const freqNorm = minMaxNormalize(freq);

  const next: EvalCandidateRecord[] = candidates.map((item, index) => {
    const normalized = {
      contextual: contextualNorm[index] ?? 0,
      lexical: lexicalNorm[index] ?? 0,
      prior: priorNorm[index] ?? 0,
      freq: freqNorm[index] ?? 0,
    };
    const structural =
      item.exclusion &&
      item.exclusion !== "suggestion-limit" &&
      item.exclusion !== "below-threshold"
        ? item.exclusion
        : null;
    let exclusion =
      structural ??
      (item.comparableScore == null
        ? (item.exclusion ?? "missing-contextual-score")
        : null);
    if (
      exclusion == null &&
      options.minLexicalConfidence != null &&
      (item.lexicalConfidence ?? 1) < options.minLexicalConfidence
    ) {
      exclusion = "lexical-confidence";
    }
    if (
      exclusion == null &&
      options.minComparableScore != null &&
      (item.comparableScore ?? 0) < options.minComparableScore
    ) {
      exclusion = "contextual-threshold";
    }
    return {
      ...item,
      normalized,
      combinedScore: combine(normalized, weights),
      exclusion,
      survived: false,
      finalRank: null,
    };
  });

  next.sort((a, b) => {
    if (a.exclusion && !b.exclusion) return 1;
    if (!a.exclusion && b.exclusion) return -1;
    return (
      (b.combinedScore ?? -Infinity) - (a.combinedScore ?? -Infinity) ||
      a.lemma.localeCompare(b.lemma)
    );
  });

  const suggestions: string[] = [];
  next.forEach((item, index) => {
    item.finalRank = index + 1;
    if (item.exclusion) return;
    if (suggestions.length >= limit) {
      item.exclusion = "suggestion-limit";
      return;
    }
    item.survived = true;
    suggestions.push(item.surface);
  });

  return { suggestions, candidates: next };
}

export function defaultHybridScore(parts: RankWeights): number {
  return combineHybridScore(parts);
}
