import { cycleList, lookupSynonyms } from "../engine.ts";
import type { LookupOptions } from "../trace-types.ts";
import type {
  ThesaurusDictionary,
  ThesaurusInput,
  ThesaurusLookup,
} from "../types.ts";
import {
  currentInferenceGeneration,
  ensureMlmReady,
  getClientMlmStatus,
  inferMasked,
  nextInferenceGeneration,
} from "./client.ts";
import { getExperimentConfig } from "./experiment.ts";
import { maskTargetSpan } from "./mask.ts";
import {
  inflectedWordNetPool,
  rankHybrid,
  rankModelOnly,
  strategyNeedsModel,
} from "./strategies.ts";
import type {
  ExperimentConfig,
  MlmInferenceResult,
  MlmStatus,
  ModelLookupDiagnostics,
  StrategyComparison,
  ThesaurusStrategy,
} from "./types.ts";

export type InferenceAdapter = {
  ensureReady: (config?: ExperimentConfig) => Promise<MlmStatus>;
  infer: (options: {
    maskedText: string;
    candidates: string[];
    generation: number;
    config?: ExperimentConfig;
  }) => Promise<{ result: MlmInferenceResult; workerRoundTripMs: number }>;
  status: () => MlmStatus | null;
  nextGeneration: () => number;
  currentGeneration: () => number;
};

const browserAdapter: InferenceAdapter = {
  ensureReady: (config) => ensureMlmReady(config),
  infer: inferMasked,
  status: getClientMlmStatus,
  nextGeneration: nextInferenceGeneration,
  currentGeneration: currentInferenceGeneration,
};

function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function attachDiagnostics(
  lookup: ThesaurusLookup,
  diagnostics: ModelLookupDiagnostics,
) {
  if (!lookup.trace) return;
  lookup.trace.suggestions = lookup.synonyms;
  lookup.trace.cycleList = lookup.analysis
    ? cycleList(lookup.analysis.original, lookup.synonyms)
    : [];
  lookup.trace.extra = {
    ...lookup.trace.extra,
    strategy: diagnostics.strategy,
    model: diagnostics,
  };
}

export async function lookupThesaurus(
  dictionary: ThesaurusDictionary,
  input: ThesaurusInput,
  options?: LookupOptions & {
    strategy?: ThesaurusStrategy;
    adapter?: InferenceAdapter;
    config?: ExperimentConfig;
    rank?: {
      suggestionLimit?: number;
      weights?: {
        contextual: number;
        lexical: number;
        prior: number;
        freq: number;
      };
    };
  },
): Promise<ThesaurusLookup> {
  const started = now();
  const config = options?.config ?? getExperimentConfig();
  const requested = options?.strategy ?? config.strategy;
  const baseline = lookupSynonyms(dictionary, input, options);
  if (!strategyNeedsModel(requested) || !baseline.analysis) {
    if (baseline.trace) {
      attachDiagnostics(baseline, {
        strategy: "baseline",
        requestedStrategy: requested,
        fallback: false,
        fallbackReason: null,
        model: null,
        originalInput: input.sentence,
        maskedInput: null,
        tokens: [],
        tokenCount: null,
        contextWindowTokens: config.contextWindowTokens,
        rawPredictions: [],
        validatedPredictions: [],
        wordnetPool: [],
        multiTokenMethod: "none",
        timing: {
          lookupMs: Math.round((now() - started) * 100) / 100,
          inferenceMs: null,
          workerRoundTripMs: null,
        },
      });
    }
    return baseline;
  }

  const adapter = options?.adapter ?? browserAdapter;
  const masked = maskTargetSpan({
    text: input.sentence,
    from: input.from,
    to: input.to,
  });
  const pool = inflectedWordNetPool(baseline);
  const generation = adapter.nextGeneration();

  try {
    const status = await adapter.ensureReady(config);
    if (!status.available) {
      throw new Error(
        status.fallbackReason ?? "Contextual model is unavailable.",
      );
    }
    const inferred = await adapter.infer({
      maskedText: masked.maskedText,
      candidates:
        requested === "hybrid" ? pool.map((item) => item.surface) : [],
      generation,
      config,
    });
    if (generation !== adapter.currentGeneration()) {
      throw new Error("Obsolete inference result discarded.");
    }

    let suggestions = baseline.synonyms;
    let traces = [] as ModelLookupDiagnostics["wordnetPool"];
    let validated: string[] = [];
    if (requested === "model-only") {
      const ranked = rankModelOnly({
        inference: inferred.result,
        original: baseline.analysis.original,
        analysis: baseline.analysis,
        suggestionLimit: options?.rank?.suggestionLimit,
      });
      suggestions = ranked.suggestions;
      traces = ranked.traces;
      validated = ranked.validated;
    } else {
      const ranked = rankHybrid({
        pool,
        inference: inferred.result,
        weights: options?.rank?.weights,
        suggestionLimit: options?.rank?.suggestionLimit,
      });
      suggestions = ranked.suggestions;
      traces = ranked.traces;
    }

    const lookup: ThesaurusLookup = {
      ...baseline,
      synonyms: suggestions,
    };
    attachDiagnostics(lookup, {
      strategy: requested,
      requestedStrategy: requested,
      fallback: false,
      fallbackReason: null,
      model: adapter.status() ?? status,
      originalInput: input.sentence,
      maskedInput: inferred.result.maskedText,
      tokens: inferred.result.tokens,
      tokenCount: inferred.result.tokenCount,
      contextWindowTokens: inferred.result.contextWindowTokens,
      rawPredictions: inferred.result.predictions,
      validatedPredictions: validated,
      wordnetPool: traces,
      multiTokenMethod:
        "All candidates are scored from one masked-logit pass using the first WordPiece token. Naive pseudo-log-likelihood was rejected for ranking because later subword fragments are trivially predictable and not comparable to single-token probabilities.",
      timing: {
        lookupMs: Math.round((now() - started) * 100) / 100,
        inferenceMs: inferred.result.timing.totalMs,
        workerRoundTripMs: inferred.workerRoundTripMs,
      },
    });
    if (lookup.trace) {
      lookup.trace.durationMs = Math.round((now() - started) * 100) / 100;
    }
    return lookup;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (baseline.trace) {
      attachDiagnostics(baseline, {
        strategy: "baseline",
        requestedStrategy: requested,
        fallback: true,
        fallbackReason: reason,
        model: adapter.status(),
        originalInput: input.sentence,
        maskedInput: masked.maskedText,
        tokens: [],
        tokenCount: null,
        contextWindowTokens: config.contextWindowTokens,
        rawPredictions: [],
        validatedPredictions: [],
        wordnetPool: [],
        multiTokenMethod: "fallback-baseline",
        timing: {
          lookupMs: Math.round((now() - started) * 100) / 100,
          inferenceMs: null,
          workerRoundTripMs: null,
        },
      });
    }
    return baseline;
  }
}

export async function compareStrategies(
  dictionary: ThesaurusDictionary,
  input: ThesaurusInput,
  adapter?: InferenceAdapter,
): Promise<StrategyComparison> {
  const config = getExperimentConfig();
  const strategies: ThesaurusStrategy[] = ["baseline", "model-only", "hybrid"];
  const rows = [];
  for (const strategy of strategies) {
    const started = now();
    const lookup = await lookupThesaurus(dictionary, input, {
      tracing: true,
      strategy,
      adapter,
      config,
    });
    const diagnostics = lookup.trace?.extra.model as
      | ModelLookupDiagnostics
      | undefined;
    rows.push({
      strategy,
      suggestions: lookup.synonyms,
      durationMs: Math.round((now() - started) * 100) / 100,
      fallback: diagnostics?.fallback ?? false,
      fallbackReason: diagnostics?.fallbackReason ?? null,
      candidates: (
        diagnostics?.wordnetPool ??
        lookup.ranked.slice(0, 8).map((candidate, index) => ({
          surface: candidate.lemma,
          origin: "wordnet" as const,
          model: null,
          survived: lookup.synonyms.includes(candidate.lemma),
          finalRank: index + 1,
        }))
      ).map((candidate, index) => ({
        surface: candidate.surface,
        rank: candidate.finalRank ?? index + 1,
        contextualScore: candidate.model?.comparableScore ?? null,
        origin: candidate.origin,
        survived: candidate.survived,
      })),
    });
  }
  return {
    capturedAt: new Date().toISOString(),
    input: {
      sentence: input.sentence,
      from: input.from,
      to: input.to,
      original: input.sentence.slice(input.from, input.to),
    },
    modelId: config.modelId,
    backend: config.backend,
    rows,
  };
}

export function createNodeInferenceAdapter(): InferenceAdapter {
  let generation = 0;
  return {
    async ensureReady(config = getExperimentConfig()) {
      const { loadMlmRuntime } = await import("./runtime.ts");
      return loadMlmRuntime({
        modelId: config.modelId,
        backend: "wasm",
        dtype: config.dtype,
      });
    },
    async infer(options) {
      const { runMaskedInference } = await import("./runtime.ts");
      const started = now();
      const result = await runMaskedInference({
        maskedText: options.maskedText,
        candidates: options.candidates,
        contextWindowTokens: options.config?.contextWindowTokens,
      });
      return {
        result,
        workerRoundTripMs: Math.round((now() - started) * 100) / 100,
      };
    },
    status() {
      return null;
    },
    nextGeneration() {
      generation += 1;
      return generation;
    },
    currentGeneration() {
      return generation;
    },
  };
}
