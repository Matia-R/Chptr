import type { FeatureConfig } from "./features.ts";
import type { LogisticModel } from "./logistic.ts";
import type { RankingMethod } from "./types.ts";

export type LearnedRankerBundle = {
  version: 1;
  trainedOn: "train";
  models: Partial<Record<FeatureConfig, LogisticModel>>;
};

export type ContextualRankerEntry = {
  shortlist: number;
  firstStage: FeatureConfig;
  model: LogisticModel;
  means: Record<string, number>;
  names: string[];
};

export type ContextualRankerBundle = {
  version: 1 | 2;
  trainedOn: "train";
  quantizedSource?: string;
  shortlist: number;
  firstStage: FeatureConfig;
  model: LogisticModel;
  means: Record<string, number>;
  names: string[];
  byShortlist?: Record<string, ContextualRankerEntry>;
  byBackend?: Partial<Record<"q8" | "q4fp16", Record<string, ContextualRankerEntry>>>;
};

export const RANKING_METHOD_CONFIG: Partial<Record<RankingMethod, FeatureConfig>> = {
  "lr-existing": "existing",
  "lr-embed": "embed",
  "lr-antonym": "antonym",
  "lr-both": "both",
  "lr-both-freq": "both-freq",
};

let bundle: LearnedRankerBundle | null = null;
let contextualBundle: ContextualRankerBundle | null = null;

export function setLearnedRankerBundle(next: LearnedRankerBundle | null) {
  bundle = next;
}

export function getLearnedRankerBundle() {
  return bundle;
}

export function setContextualRankerBundle(next: ContextualRankerBundle | null) {
  contextualBundle = next;
}

export function getContextualRankerBundle() {
  return contextualBundle;
}

export function selectContextualRanker(options?: {
  shortlistSize?: number | null;
  backend?: "q8" | "q4fp16" | null;
}): ContextualRankerEntry | null {
  if (!contextualBundle) return null;
  const key = options?.shortlistSize != null ? String(options.shortlistSize) : null;
  const backendMap =
    options?.backend && contextualBundle.byBackend
      ? contextualBundle.byBackend[options.backend]
      : undefined;
  if (key && backendMap?.[key]) return backendMap[key]!;
  if (key && contextualBundle.byShortlist?.[key]) {
    return contextualBundle.byShortlist[key]!;
  }
  return {
    shortlist: contextualBundle.shortlist,
    firstStage: contextualBundle.firstStage,
    model: contextualBundle.model,
    means: contextualBundle.means,
    names: contextualBundle.names,
  };
}

export function rankerForMethod(method: RankingMethod): LogisticModel | null {
  const config = RANKING_METHOD_CONFIG[method];
  if (!config) return null;
  return bundle?.models[config] ?? null;
}
