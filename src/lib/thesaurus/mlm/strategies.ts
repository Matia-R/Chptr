import { preserveCase } from "../case.ts";
import { inflectLemma } from "../inflect.ts";
import type {
  RankedCandidate,
  ThesaurusLookup,
  WordAnalysis,
} from "../types.ts";
import { combineHybridScore, minMaxNormalize } from "./score.ts";
import type {
  HybridCandidateTrace,
  MlmInferenceResult,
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
  const traces: HybridCandidateTrace[] = [];
  const validated: string[] = [];
  const seen = new Set<string>();
  const limit = options.suggestionLimit ?? SUGGESTION_LIMIT;

  for (const prediction of options.inference.predictions) {
    const surface = preserveCase(
      options.original,
      cleanPredictionToken(prediction.token),
    );
    const rejection = predictionRejectionReason(
      surface,
      options.original,
      options.analysis,
    );
    const compatible = grammaticallyCompatible(surface, options.analysis);
    const lemmaPreserved = preservesLemma(surface, options.analysis);
    let exclusion = rejection;
    if (!exclusion && !compatible) exclusion = "pos-incompatible";
    if (!exclusion && lemmaPreserved) exclusion = "same-lemma";
    if (!exclusion && seen.has(surface.toLowerCase())) exclusion = "duplicate";

    const survived = exclusion == null && validated.length < limit;
    if (survived) {
      seen.add(surface.toLowerCase());
      validated.push(surface);
    } else if (exclusion == null) {
      exclusion = "suggestion-limit";
    }

    traces.push({
      lemma: surface.toLowerCase(),
      surface,
      origin: "model",
      baselineRank: null,
      baselineScore: null,
      lexicalConfidence: null,
      prior: null,
      freq: null,
      model: {
        surface,
        tokenIds: [prediction.tokenId],
        tokens: [prediction.token],
        method: "single-token-logit",
        logit: prediction.logit,
        logProbability: Math.log(Math.max(prediction.probability, 1e-12)),
        meanLogProbability: Math.log(Math.max(prediction.probability, 1e-12)),
        comparableScore: prediction.probability,
        exclusion,
      },
      normalized: null,
      combinedScore: prediction.probability,
      finalRank: survived ? validated.length : null,
      survived,
      exclusion,
    });
  }

  return { suggestions: validated, raw, validated, traces };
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
  return strategy === "model-only" || strategy === "hybrid";
}
