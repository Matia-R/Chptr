import { antonymEvidence, type AntonymIndex } from "../antonyms.ts";
import { surfaceSimilarity, type EmbeddingTable } from "./embeddings.ts";
import {
  candidateFeatures,
  contextualPercentiles,
  featureVector,
  FEATURE_NAMES,
  type FeatureConfig,
} from "./features.ts";
import {
  selectContextualRanker,
  rankerForMethod,
} from "./learned-rankers.ts";
import { predictLogit, predictProbability, sigmoid } from "./logistic.ts";
import type { HybridCandidateTrace, RankingMethod } from "./types.ts";
import type { WordPieceVocab } from "./wordpiece.ts";
import { RANKING_METHOD_CONFIG } from "./learned-rankers.ts";

export function attachSemanticSignals(options: {
  traces: HybridCandidateTrace[];
  target: string;
  originalLemma: string;
  originalPos: string | null;
  originalSenseId: string | null;
  vocab: WordPieceVocab | null;
  embeddings: EmbeddingTable | null;
  antonyms: AntonymIndex | null;
}): HybridCandidateTrace[] {
  return options.traces.map((trace) => {
    const similarity =
      options.vocab && options.embeddings
        ? surfaceSimilarity(
            options.target,
            trace.surface,
            options.vocab,
            options.embeddings,
          )
        : null;
    const antonym = antonymEvidence({
      index: options.antonyms,
      originalLemma: options.originalLemma,
      originalPos: options.originalPos,
      originalSenseId: trace.originalSenseId ?? options.originalSenseId,
      candidateLemma: trace.lemma,
      destinationSenseId: trace.destinationSenseId ?? null,
    });
    return {
      ...trace,
      originalSenseId: trace.originalSenseId ?? options.originalSenseId,
      embeddingCosine: similarity?.cosine ?? null,
      embeddingTargetTokens: similarity?.target.tokenCount ?? null,
      embeddingCandidateTokens: similarity?.candidate.tokenCount ?? null,
      embeddingAggregation: similarity?.candidate.aggregation ?? "missing",
      antonymSense: antonym.sense,
      antonymLemma: antonym.lemma,
    };
  });
}

export function scoreLearnedUsefulness(
  traces: HybridCandidateTrace[],
  method: RankingMethod,
): HybridCandidateTrace[] {
  const config = RANKING_METHOD_CONFIG[method];
  const model = rankerForMethod(method);
  if (!config || !model) {
    return traces.map((trace) => ({
      ...trace,
      usefulnessRaw: null,
      usefulnessCalibrated: null,
      calibration: null,
    }));
  }
  const percentiles = contextualPercentiles(traces);
  const means = Object.fromEntries(
    FEATURE_NAMES[config].map((name, index) => [
      name,
      model.standardizer.mean[index] ?? 0,
    ]),
  ) as Partial<Record<string, number>>;

  return traces.map((trace, index) => {
    const features = candidateFeatures(trace, percentiles[index] ?? null);
    const raw = featureVector(features, config, means);
    const logit = predictLogit({ ...model, platt: null }, raw);
    return {
      ...trace,
      usefulnessRaw: sigmoid(logit),
      usefulnessCalibrated: predictProbability(model, raw),
      calibration: "uncalibrated",
    };
  });
}

export function imputeMeansFromModel(
  config: FeatureConfig,
  modelMeans: number[],
) {
  return Object.fromEntries(
    FEATURE_NAMES[config].map((name, index) => [name, modelMeans[index] ?? 0]),
  );
}

export function scoreContextualUsefulness(
  traces: HybridCandidateTrace[],
  options?: { shortlistSize?: number | null; backend?: "q8" | "q4fp16" | null },
): HybridCandidateTrace[] {
  const bundle = selectContextualRanker(options);
  if (!bundle) {
    return traces.map((trace) => ({
      ...trace,
      usefulnessRaw: trace.firstStageScore ?? trace.usefulnessRaw ?? null,
      calibration: "uncalibrated",
    }));
  }
  const percentiles = contextualPercentiles(traces);
  return traces.map((trace, index) => {
    const features = {
      ...candidateFeatures(trace, percentiles[index] ?? null),
      targetLast: trace.targetLast ?? null,
      targetTop4: trace.targetTop4 ?? null,
    } as Record<string, number | null>;
    const vector = bundle.names.map((name) => {
      const value = features[name];
      return typeof value === "number" ? value : (bundle.means[name] ?? 0);
    });
    const logit = predictLogit({ ...bundle.model, platt: null }, vector);
    return {
      ...trace,
      usefulnessRaw: sigmoid(logit),
      usefulnessCalibrated: predictProbability(bundle.model, vector),
      calibration: "uncalibrated" as const,
    };
  });
}
