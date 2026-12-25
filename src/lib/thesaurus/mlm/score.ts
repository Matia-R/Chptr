import type { HybridContribution } from "./types.ts";

export const HYBRID_WEIGHTS = {
  contextual: 0.7,
  lexical: 0.14,
  prior: 0.08,
  freq: 0.08,
} as const;

export function logSoftmax(logits: number[], index: number): number {
  let max = -Infinity;
  for (const value of logits) {
    if (value > max) max = value;
  }
  let sum = 0;
  for (const value of logits) {
    sum += Math.exp(value - max);
  }
  return logits[index]! - max - Math.log(sum);
}

export function softmaxProbability(logits: number[], index: number): number {
  return Math.exp(logSoftmax(logits, index));
}

export function minMaxNormalize(values: Array<number | null>): number[] {
  const present = values.filter((value): value is number => value != null);
  if (present.length === 0) return values.map(() => 0);
  const min = Math.min(...present);
  const max = Math.max(...present);
  if (max === min) {
    return values.map((value) => (value == null ? 0 : 1));
  }
  return values.map((value) =>
    value == null ? 0 : (value - min) / (max - min),
  );
}

export function combineHybridScore(
  parts: HybridContribution,
  weights: HybridContribution = HYBRID_WEIGHTS,
): number {
  return (
    weights.contextual * parts.contextual +
    weights.lexical * parts.lexical +
    weights.prior * parts.prior +
    weights.freq * parts.freq
  );
}

export function topKFromLogits(
  logits: number[],
  k: number,
): Array<{ tokenId: number; logit: number; probability: number }> {
  const scored = logits.map((logit, tokenId) => ({ tokenId, logit }));
  scored.sort((a, b) => b.logit - a.logit || a.tokenId - b.tokenId);
  return scored.slice(0, k).map((item) => ({
    ...item,
    probability: softmaxProbability(logits, item.tokenId),
  }));
}
