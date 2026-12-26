import { preserveCase } from "../case.ts";
import { inflectLemma, lemmaFor } from "../inflect.ts";
import type {
  RankedCandidate,
  ThesaurusDictionary,
  ThesaurusLookup,
  WordAnalysis,
} from "../types.ts";
import { rankCandidatePool, type RankPoolOptions } from "./ranking.ts";
import { combineHybridScore, minMaxNormalize } from "./score.ts";
import type {
  HybridCandidateTrace,
  MlmCandidateScore,
  MlmInferenceResult,
  MlmPrediction,
  ThesaurusStrategy,
} from "./types.ts";
import {
  cleanPredictionToken,
  grammaticallyCompatible,
  predictionRejectionReason,
  preservesLemma,
} from "./validate.ts";

const SUGGESTION_LIMIT = 8;

export type InflectedPoolItem = {
  lemma: string;
  surface: string;
  ranked: RankedCandidate;
  rank: number;
};

export function inflectedWordNetPool(
  lookup: ThesaurusLookup,
): InflectedPoolItem[] {
  if (!lookup.analysis) return [];
  const seen = new Set<string>([
    lookup.analysis.original.toLowerCase(),
    lookup.analysis.lemma,
  ]);
  const pool: InflectedPoolItem[] = [];
  lookup.ranked.forEach((candidate, index) => {
    const inflected = inflectLemma(candidate.lemma, lookup.analysis!);
    if (!inflected || /\s/.test(inflected)) return;
    const surface = preserveCase(lookup.analysis!.original, inflected);
    const key = surface.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    pool.push({
      lemma: candidate.lemma,
      surface,
      ranked: candidate,
      rank: index + 1,
    });
  });
  return pool;
}

export type RankFilterOptions = {
  suggestionLimit?: number;
  weights?: {
    contextual: number;
    lexical: number;
    prior: number;
    freq: number;
  };
};

function predictionScore(
  surface: string,
  prediction: MlmPrediction,
  exclusion: string | null,
): MlmCandidateScore {
  const logProbability = Math.log(Math.max(prediction.probability, 1e-12));
  return {
    surface,
    tokenIds: [prediction.tokenId],
    tokens: [prediction.token],
    method: "single-token-logit",
    logit: prediction.logit,
    logProbability,
    meanLogProbability: logProbability,
    comparableScore: prediction.probability,
    exclusion,
  };
}

export function collectModelCandidates(options: {
  inference: MlmInferenceResult;
  original: string;
  analysis: WordAnalysis | null;
}): HybridCandidateTrace[] {
  const traces: HybridCandidateTrace[] = [];
  const seen = new Set<string>();

  for (const prediction of options.inference.predictions) {
    const surface = preserveCase(
      options.original,
      cleanPredictionToken(prediction.token),
    );
    const rejection = predictionRejectionReason(
      prediction.token,
      options.original,
      options.analysis,
    );
    const compatible = grammaticallyCompatible(surface, options.analysis);
    const lemmaPreserved = preservesLemma(surface, options.analysis);
    let exclusion = rejection;
    if (!exclusion && !compatible) exclusion = "pos-incompatible";
    if (!exclusion && lemmaPreserved) exclusion = "same-lemma";
    if (!exclusion && seen.has(surface.toLowerCase())) exclusion = "duplicate";
    if (exclusion == null) seen.add(surface.toLowerCase());

    traces.push({
      lemma: surface.toLowerCase(),
      surface,
      origin: "model",
      baselineRank: null,
      baselineScore: null,
      lexicalConfidence: null,
      prior: null,
      freq: null,
      model: predictionScore(surface, prediction, exclusion),
      normalized: null,
      combinedScore: prediction.probability,
      finalRank: null,
      survived: false,
      exclusion,
    });
  }

  return traces;
}

export function rankModelOnly(options: {
  inference: MlmInferenceResult;
  original: string;
  analysis: WordAnalysis | null;
  suggestionLimit?: number;
}): {
  suggestions: string[];
  raw: string[];
  validated: string[];
  traces: HybridCandidateTrace[];
} {
  const raw = options.inference.predictions.map((item) =>
    cleanPredictionToken(item.token),
  );
  const traces = collectModelCandidates(options);
  const validated: string[] = [];
  const limit = options.suggestionLimit ?? SUGGESTION_LIMIT;

  for (const trace of traces) {
    const survived = trace.exclusion == null && validated.length < limit;
    if (survived) {
      validated.push(trace.surface);
      trace.survived = true;
      trace.finalRank = validated.length;
    } else if (trace.exclusion == null) {
      trace.exclusion = "suggestion-limit";
      if (trace.model) trace.model.exclusion = "suggestion-limit";
    }
  }

  return { suggestions: validated, raw, validated, traces };
}

function frequencySignal(
  dictionary: ThesaurusDictionary | undefined,
  lemma: string,
): number | null {
  if (!dictionary) return null;
  const zipf = dictionary.freq[lemma];
  if (zipf == null) return null;
  return Math.min(1, zipf / 6);
}

function concatScoreForSurface(
  surface: string,
  scores: Map<string, MlmCandidateScore>,
  prediction: MlmPrediction | undefined,
): MlmCandidateScore | null {
  const scored = scores.get(surface.toLowerCase());
  if (scored?.logProbability != null) {
    return { ...scored, comparableScore: scored.logProbability };
  }
  if (!prediction) return scored ?? null;
  const logProbability = Math.log(Math.max(prediction.probability, 1e-12));
  return {
    surface,
    tokenIds: [prediction.tokenId],
    tokens: [prediction.token],
    method: "single-token-logit",
    logit: prediction.logit,
    logProbability,
    meanLogProbability: logProbability,
    comparableScore: logProbability,
    exclusion: null,
  };
}

export function buildCombinedPool(options: {
  pool: InflectedPoolItem[];
  inference: MlmInferenceResult;
  original: string;
  analysis: WordAnalysis | null;
  dictionary?: ThesaurusDictionary;
}): HybridCandidateTrace[] {
  const scores = new Map(
    options.inference.candidateScores.map((item) => [
      item.surface.toLowerCase(),
      item,
    ]),
  );
  const predictions = new Map(
    options.inference.predictions.map((item) => [
      preserveCase(
        options.original,
        cleanPredictionToken(item.token),
      ).toLowerCase(),
      item,
    ]),
  );
  const merged = new Map<string, HybridCandidateTrace>();

  for (const item of options.pool) {
    const key = item.surface.toLowerCase();
    const model = concatScoreForSurface(
      item.surface,
      scores,
      predictions.get(key),
    );
    merged.set(key, {
      lemma: item.lemma,
      surface: item.surface,
      origin: "wordnet",
      baselineRank: item.rank,
      baselineScore: item.ranked.score,
      lexicalConfidence: item.ranked.signals.confidence ?? 1,
      prior: item.ranked.signals.prior,
      freq: item.ranked.signals.freq,
      model,
      normalized: null,
      combinedScore: model?.logProbability ?? null,
      finalRank: null,
      survived: false,
      exclusion:
        model?.logProbability == null
          ? (model?.exclusion ?? "missing-contextual-score")
          : null,
    });
  }

  for (const modelTrace of collectModelCandidates(options)) {
    const key = modelTrace.surface.toLowerCase();
    const existing = merged.get(key);
    const prediction = predictions.get(key);
    const model =
      concatScoreForSurface(modelTrace.surface, scores, prediction) ??
      modelTrace.model;
    if (existing) {
      const wordnetEligible = existing.exclusion == null;
      const modelEligible = modelTrace.exclusion == null;
      existing.origin = "both";
      existing.model = model ?? existing.model;
      existing.combinedScore = existing.model?.logProbability ?? null;
      if (wordnetEligible || modelEligible) {
        existing.exclusion =
          existing.model?.logProbability == null
            ? (existing.model?.exclusion ?? "missing-contextual-score")
            : null;
      }
      continue;
    }

    const lemma = options.analysis
      ? lemmaFor(
          modelTrace.surface,
          options.analysis.pos,
          options.analysis.form,
        )
      : modelTrace.lemma;
    merged.set(key, {
      ...modelTrace,
      lemma,
      origin: "model",
      freq: frequencySignal(options.dictionary, lemma),
      model,
      combinedScore: model?.logProbability ?? null,
      exclusion:
        modelTrace.exclusion ??
        (model?.logProbability == null
          ? (model?.exclusion ?? "missing-contextual-score")
          : null),
    });
  }

  return [...merged.values()];
}

export function rankCombined(options: {
  pool: InflectedPoolItem[];
  inference: MlmInferenceResult;
  original: string;
  analysis: WordAnalysis | null;
  dictionary?: ThesaurusDictionary;
  rank?: RankPoolOptions;
}): {
  suggestions: string[];
  traces: HybridCandidateTrace[];
} {
  return rankCandidatePool(buildCombinedPool(options), options.rank);
}

export function rankHybrid(options: {
  pool: InflectedPoolItem[];
  inference: MlmInferenceResult;
  weights?: RankFilterOptions["weights"];
  suggestionLimit?: number;
}): {
  suggestions: string[];
  traces: HybridCandidateTrace[];
} {
  const scores = new Map(
    options.inference.candidateScores.map((item) => [
      item.surface.toLowerCase(),
      item,
    ]),
  );
  const comparable = options.pool.map((item) => {
    const model = scores.get(item.surface.toLowerCase()) ?? null;
    return model?.comparableScore ?? null;
  });
  const lexical = options.pool.map((item) => item.ranked.score);
  const prior = options.pool.map((item) => item.ranked.signals.prior);
  const freq = options.pool.map((item) => item.ranked.signals.freq);
  const contextualNorm = minMaxNormalize(comparable);
  const lexicalNorm = minMaxNormalize(lexical);
  const priorNorm = minMaxNormalize(prior);
  const freqNorm = minMaxNormalize(freq);

  const traces: HybridCandidateTrace[] = options.pool.map((item, index) => {
    const model = scores.get(item.surface.toLowerCase()) ?? null;
    const normalized = {
      contextual: contextualNorm[index] ?? 0,
      lexical: lexicalNorm[index] ?? 0,
      prior: priorNorm[index] ?? 0,
      freq: freqNorm[index] ?? 0,
    };
    const combinedScore = combineHybridScore(normalized, options.weights);
    const exclusion =
      model?.comparableScore == null
        ? (model?.exclusion ?? "missing-contextual-score")
        : null;
    return {
      lemma: item.lemma,
      surface: item.surface,
      origin: "wordnet" as const,
      baselineRank: item.rank,
      baselineScore: item.ranked.score,
      lexicalConfidence: item.ranked.signals.confidence ?? 1,
      prior: item.ranked.signals.prior,
      freq: item.ranked.signals.freq,
      model,
      normalized,
      combinedScore,
      finalRank: null,
      survived: false,
      exclusion,
    };
  });

  const ranked = [...traces].sort((a, b) => {
    const aScore = a.combinedScore ?? -Infinity;
    const bScore = b.combinedScore ?? -Infinity;
    if (a.exclusion && !b.exclusion) return 1;
    if (!a.exclusion && b.exclusion) return -1;
    return bScore - aScore || a.lemma.localeCompare(b.lemma);
  });

  const suggestions: string[] = [];
  ranked.forEach((trace, index) => {
    trace.finalRank = index + 1;
    if (trace.exclusion) return;
    if (suggestions.length >= (options.suggestionLimit ?? SUGGESTION_LIMIT)) {
      trace.exclusion = "suggestion-limit";
      return;
    }
    trace.survived = true;
    suggestions.push(trace.surface);
  });

  return { suggestions, traces: ranked };
}

export function strategyNeedsModel(strategy: ThesaurusStrategy) {
  return (
    strategy === "model-only" || strategy === "hybrid" || strategy === "combined"
  );
}
