import type { HybridContribution } from "./types.ts";

export const HYBRID_WEIGHTS = {
  contextual: 0.7,
  lexical: 0.14,
  prior: 0.08,
  freq: 0.08,
} as const;

export function logSumExp(logits: ArrayLike<number>): number {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i += 1) {
    const value = logits[i]!;
    if (value > max) max = value;
  }
  let sum = 0;
  for (let i = 0; i < logits.length; i += 1) {
    sum += Math.exp(logits[i]! - max);
  }
  return max + Math.log(sum);
}

export function logSoftmax(
  logits: ArrayLike<number>,
  index: number,
  precomputedLogZ?: number,
): number {
  const logZ = precomputedLogZ ?? logSumExp(logits);
  return logits[index]! - logZ;
}

export function softmaxProbability(
  logits: ArrayLike<number>,
  index: number,
  precomputedLogZ?: number,
): number {
  return Math.exp(logSoftmax(logits, index, precomputedLogZ));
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

export function rankFromLogits(
  logits: ArrayLike<number>,
  tokenId: number,
): number {
  const target = logits[tokenId];
  if (target == null) return logits.length;
  let rank = 1;
  for (let index = 0; index < logits.length; index += 1) {
    const logit = logits[index]!;
    if (logit > target || (logit === target && index < tokenId)) rank += 1;
  }
  return rank;
}

export function topKFromLogits(
  logits: ArrayLike<number>,
  k: number,
  precomputedLogZ?: number,
): Array<{ tokenId: number; logit: number; probability: number }> {
  const logZ = precomputedLogZ ?? logSumExp(logits);
  // Maintain a small top-k list without sorting all 30,522 entries when k << N.
  const top: Array<{ tokenId: number; logit: number }> = [];
  for (let tokenId = 0; tokenId < logits.length; tokenId += 1) {
    const logit = logits[tokenId]!;
    if (top.length < k || logit > top[top.length - 1]!.logit) {
      let pos = top.length;
      while (
        pos > 0 &&
        (logit > top[pos - 1]!.logit ||
          (logit === top[pos - 1]!.logit && tokenId < top[pos - 1]!.tokenId))
      ) {
        pos -= 1;
      }
      top.splice(pos, 0, { tokenId, logit });
      if (top.length > k) top.pop();
    }
  }
  return top.map((item) => ({
    ...item,
    probability: Math.exp(item.logit - logZ),
  }));
}
