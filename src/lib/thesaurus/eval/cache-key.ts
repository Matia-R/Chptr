import { hashString } from "./rng.ts";

export type JudgmentCacheKeyInput = {
  text: string;
  from: number;
  to: number;
  candidate: string;
  provider: string;
  model: string;
  modelVersion?: string;
  promptVersion: string;
  rubricVersion: string;
  config?: Record<string, unknown>;
};

export function judgmentCacheKey(input: JudgmentCacheKeyInput): string {
  const payload = JSON.stringify({
    text: input.text,
    from: input.from,
    to: input.to,
    candidate: input.candidate,
    provider: input.provider,
    model: input.model,
    modelVersion: input.modelVersion ?? input.model,
    promptVersion: input.promptVersion,
    rubricVersion: input.rubricVersion,
    config: input.config ?? {},
  });
  return `j-${hashString(payload)}-${hashString(payload.split("").reverse().join(""))}`;
}

export type InferenceCacheKeyInput = {
  modelId: string;
  dtype: string;
  contextWindowTokens: number | null;
  maskedText: string;
  candidates: string[];
  inputStrategy?: string;
  sentence?: string;
  targetFrom?: number;
  targetTo?: number;
};

export function inferenceCacheKey(input: InferenceCacheKeyInput): string {
  const payload = JSON.stringify({
    modelId: input.modelId,
    dtype: input.dtype,
    contextWindowTokens: input.contextWindowTokens,
    maskedText: input.maskedText,
    inputStrategy: input.inputStrategy ?? "mask",
    sentence: input.sentence ?? null,
    targetFrom: input.targetFrom ?? null,
    targetTo: input.targetTo ?? null,
    candidates: [...input.candidates].map((item) => item.toLowerCase()).sort(),
  });
  return `i-${hashString(payload)}-${hashString(`${payload.length}:${payload}`)}`;
}
