export const MLM_INPUT_STRATEGIES = [
  "mask",
  "keep",
  "duplicate",
  "concat",
] as const;

export type MlmInputStrategy = (typeof MLM_INPUT_STRATEGIES)[number];

export type ModelInputTexts = {
  strategy: MlmInputStrategy;
  text: string;
  textPair: string | null;
  prediction: "mask" | "target";
  constructedInput: string;
};

export function isMlmInputStrategy(value: string): value is MlmInputStrategy {
  return (MLM_INPUT_STRATEGIES as readonly string[]).includes(value);
}

export function inputStrategyLabel(strategy: MlmInputStrategy): string {
  switch (strategy) {
    case "mask":
      return "Full mask";
    case "keep":
      return "Keep target";
    case "duplicate":
      return "Duplicate input";
    case "concat":
      return "ConCat";
  }
}

/**
 * Build the sentence or sentence-pair strings for one input strategy.
 * Pair strategies keep the two sentences separate so the tokenizer can apply
 * model-specific special tokens and segment ids.
 */
export function buildModelInputTexts(options: {
  strategy: MlmInputStrategy;
  sentence: string;
  maskedSentence: string;
}): ModelInputTexts {
  const { strategy, sentence, maskedSentence } = options;
  if (strategy === "mask") {
    return {
      strategy,
      text: maskedSentence,
      textPair: null,
      prediction: "mask",
      constructedInput: maskedSentence,
    };
  }
  if (strategy === "keep") {
    return {
      strategy,
      text: sentence,
      textPair: null,
      prediction: "target",
      constructedInput: sentence,
    };
  }
  if (strategy === "duplicate") {
    return {
      strategy,
      text: sentence,
      textPair: maskedSentence,
      prediction: "mask",
      constructedInput: `${sentence} [SEP] ${maskedSentence}`,
    };
  }
  return {
    strategy,
    text: maskedSentence,
    textPair: sentence,
    prediction: "mask",
    constructedInput: `${maskedSentence} [SEP] ${sentence}`,
  };
}

export type TokenAlignment = {
  ok: boolean;
  start: number;
  tokenIds: number[];
  reason: string | null;
};

export function alignSpanTokens(options: {
  fullIds: number[];
  leftIds: number[];
  spanIds: number[];
  rightIds: number[];
}): TokenAlignment {
  const { fullIds, leftIds, spanIds, rightIds } = options;
  if (fullIds.length < 2) {
    return {
      ok: false,
      start: -1,
      tokenIds: [],
      reason: "sequence-missing-special-tokens",
    };
  }
  if (spanIds.length === 0) {
    return {
      ok: false,
      start: -1,
      tokenIds: [],
      reason: "target-tokenized-empty",
    };
  }
  const rebuilt = [fullIds[0]!, ...leftIds, ...spanIds, ...rightIds, fullIds.at(-1)!];
  const matches =
    rebuilt.length === fullIds.length &&
    rebuilt.every((id, index) => id === fullIds[index]);
  if (!matches) {
    return {
      ok: false,
      start: -1,
      tokenIds: spanIds,
      reason: "token-alignment-mismatch",
    };
  }
  return {
    ok: true,
    start: 1 + leftIds.length,
    tokenIds: spanIds,
    reason: null,
  };
}

export function findUniqueTokenIndex(ids: number[], tokenId: number): number {
  let found = -1;
  for (let index = 0; index < ids.length; index += 1) {
    if (ids[index] !== tokenId) continue;
    if (found >= 0) return -2;
    found = index;
  }
  return found;
}

/**
 * Drop tokens farthest from the prediction index until the sequence fits.
 * Special tokens at both ends are preserved. Returns null when the prediction
 * token itself cannot be kept inside the limit.
 */
export function truncateAroundIndex(
  ids: number[],
  index: number,
  maxLength: number,
): number[] | null {
  if (ids.length <= maxLength) return ids;
  if (maxLength < 3 || index <= 0 || index >= ids.length - 1) return null;
  const budget = maxLength - 2;
  let start = Math.max(1, index - Math.floor((budget - 1) / 2));
  let end = start + budget;
  if (end > ids.length - 1) {
    end = ids.length - 1;
    start = Math.max(1, end - budget);
  }
  if (index < start || index >= end) return null;
  return [ids[0]!, ...ids.slice(start, end), ids[ids.length - 1]!];
}
