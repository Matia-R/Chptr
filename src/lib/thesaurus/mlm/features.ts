import type { HybridCandidateTrace } from "./types.ts";

export const FEATURE_CONFIGS = [
  "existing",
  "embed",
  "antonym",
  "both",
  "both-freq",
] as const;

export type FeatureConfig = (typeof FEATURE_CONFIGS)[number];

export type CandidateFeatures = {
  concatLogprob: number | null;
  contextualPercentile: number | null;
  originWordnet: number;
  originModel: number;
  originBoth: number;
  lexical: number | null;
  lexicalMissing: number;
  prior: number | null;
  priorMissing: number;
  multiToken: number;
  embeddingCosine: number | null;
  embeddingMissing: number;
  antonymSense: number;
  antonymLemma: number;
  freq: number | null;
  freqMissing: number;
};

export const FEATURE_NAMES: Record<FeatureConfig, Array<keyof CandidateFeatures>> = {
  existing: [
    "concatLogprob",
    "contextualPercentile",
    "originWordnet",
    "originModel",
    "originBoth",
    "lexical",
    "lexicalMissing",
    "prior",
    "priorMissing",
    "multiToken",
  ],
  embed: [
    "concatLogprob",
    "contextualPercentile",
    "originWordnet",
    "originModel",
    "originBoth",
    "lexical",
    "lexicalMissing",
    "prior",
    "priorMissing",
    "multiToken",
    "embeddingCosine",
    "embeddingMissing",
  ],
  antonym: [
    "concatLogprob",
    "contextualPercentile",
    "originWordnet",
    "originModel",
    "originBoth",
    "lexical",
    "lexicalMissing",
    "prior",
    "priorMissing",
    "multiToken",
    "antonymSense",
    "antonymLemma",
  ],
  both: [
    "concatLogprob",
    "contextualPercentile",
    "originWordnet",
    "originModel",
    "originBoth",
    "lexical",
    "lexicalMissing",
    "prior",
    "priorMissing",
    "multiToken",
    "embeddingCosine",
    "embeddingMissing",
    "antonymSense",
    "antonymLemma",
  ],
  "both-freq": [
    "concatLogprob",
    "contextualPercentile",
    "originWordnet",
    "originModel",
    "originBoth",
    "lexical",
    "lexicalMissing",
    "prior",
    "priorMissing",
    "multiToken",
    "embeddingCosine",
    "embeddingMissing",
    "antonymSense",
    "antonymLemma",
    "freq",
    "freqMissing",
  ],
};

export function contextualPercentiles(
  traces: HybridCandidateTrace[],
): Array<number | null> {
  const values = traces.map(
    (trace) => trace.model?.logProbability ?? trace.model?.comparableScore ?? null,
  );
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

export function candidateFeatures(
  trace: HybridCandidateTrace,
  percentile: number | null,
): CandidateFeatures {
  return {
    concatLogprob: trace.model?.logProbability ?? trace.model?.comparableScore ?? null,
    contextualPercentile: percentile,
    originWordnet: trace.origin === "wordnet" ? 1 : 0,
    originModel: trace.origin === "model" ? 1 : 0,
    originBoth: trace.origin === "both" ? 1 : 0,
    lexical: trace.baselineScore,
    lexicalMissing: trace.baselineScore == null ? 1 : 0,
    prior: trace.prior,
    priorMissing: trace.prior == null ? 1 : 0,
    multiToken: trace.model?.method === "first-token-approx" ? 1 : 0,
    embeddingCosine: trace.embeddingCosine ?? null,
    embeddingMissing: trace.embeddingCosine == null ? 1 : 0,
    antonymSense: trace.antonymSense ? 1 : 0,
    antonymLemma: trace.antonymLemma && !trace.antonymSense ? 1 : 0,
    freq: trace.freq,
    freqMissing: trace.freq == null ? 1 : 0,
  };
}

export function featureVector(
  features: CandidateFeatures,
  config: FeatureConfig,
  means: Partial<Record<keyof CandidateFeatures, number>> = {},
): number[] {
  return FEATURE_NAMES[config].map((name) => {
    const value = features[name];
    if (typeof value === "number") return value;
    return means[name] ?? 0;
  });
}
