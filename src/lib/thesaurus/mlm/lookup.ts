import { isThesaurusTracingEnabled } from "../diagnostics.ts";
import { cycleList, lookupSynonyms } from "../engine.ts";
import type { LookupOptions } from "../trace-types.ts";
import type {
  ThesaurusDictionary,
  ThesaurusInput,
  ThesaurusLookup,
} from "../types.ts";
import {
  currentInferenceGeneration,
  embedStaticTokens,
  ensureMlmReady,
  getClientMlmStatus,
  inferMasked,
  nextInferenceGeneration,
  validateSubstitutes,
} from "./client.ts";
import { sparseTableFromVectors } from "./embeddings.ts";
import {
  getThesaurusConfig,
  resolveShortlistSizeForBackend,
} from "./config.ts";
import { rankerForMethod, selectContextualRanker } from "./learned-rankers.ts";
import { maskTargetSpan } from "./mask.ts";
import { isLearnedRankingMethod, rankCandidatePool } from "./ranking.ts";
import {
  attachSemanticSignals,
  scoreContextualUsefulness,
  scoreLearnedUsefulness,
} from "./semantic.ts";
import { loadSemanticAssets } from "./semantic-assets.ts";
import { wordPieceSurface } from "./wordpiece.ts";
import {
  buildCombinedPool,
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
    inputStrategy?: ExperimentConfig["inputStrategy"];
    sentence?: string;
    targetFrom?: number;
    targetTo?: number;
  }) => Promise<{ result: MlmInferenceResult; workerRoundTripMs: number }>;
  status: () => MlmStatus | null;
  nextGeneration: () => number;
  currentGeneration: () => number;
  validate?: (options: {
    sentence: string;
    targetFrom: number;
    targetTo: number;
    candidates: string[];
    generation: number;
    contextWindowTokens?: number | null;
  }) => Promise<{
    result: import("./validator-runtime.ts").ContextualValidationResult;
    workerRoundTripMs: number;
  }>;
  embedTokens?: (options: {
    tokenIds: number[];
    generation: number;
  }) => Promise<{
    result: import("./validator-runtime.ts").StaticEmbeddingsResult;
    workerRoundTripMs: number;
  }>;
};

type CachedLookupEntry = {
  lookup: Omit<ThesaurusLookup, "trace">;
  diagnostics: ModelLookupDiagnostics;
};

const lookupCache = new Map<string, CachedLookupEntry>();

export function clearLookupCacheForTests() {
  lookupCache.clear();
}

const browserAdapter: InferenceAdapter = {
  ensureReady: (config) => ensureMlmReady(config),
  infer: inferMasked,
  status: getClientMlmStatus,
  nextGeneration: nextInferenceGeneration,
  currentGeneration: currentInferenceGeneration,
  validate: validateSubstitutes,
  embedTokens: embedStaticTokens,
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
    allowBaselineFallback?: boolean;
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
  const config = options?.config ?? getThesaurusConfig();
  const requested = options?.strategy ?? config.strategy;
  const cacheKey = JSON.stringify({
    sentence: input.sentence,
    from: input.from,
    to: input.to,
    requested,
    config,
    suggestionLimit: options?.rank?.suggestionLimit ?? null,
  });
  const cached = lookupCache.get(cacheKey);
  if (cached) {
    const durationMs = Math.round((now() - started) * 100) / 100;
    const tracing = options?.tracing ?? isThesaurusTracingEnabled();
    if (!tracing) {
      return { ...cached.lookup };
    }
    const baselineForTrace = lookupSynonyms(dictionary, input, options);
    const hit: ThesaurusLookup = {
      ...cached.lookup,
      trace: baselineForTrace.trace,
    };
    attachDiagnostics(hit, {
      ...cached.diagnostics,
      timing: {
        ...cached.diagnostics.timing,
        lookupMs: durationMs,
      },
    });
    if (hit.trace) {
      hit.trace.durationMs = durationMs;
    }
    return hit;
  }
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
        constructedInput: null,
        inputStrategy: config.inputStrategy ?? "mask",
        tokens: [],
        tokenCount: null,
        predictionIndex: null,
        truncated: false,
        targetTokenCount: null,
        limitations: [],
        originalTarget: null,
        contextWindowTokens: config.contextWindowTokens,
        rawPredictions: [],
        validatedPredictions: [],
        wordnetPool: [],
        rankingMethod: null,
        suggestionThreshold: null,
        suggestionLimit: null,
        multiTokenMethod: "none",
        calibration: null,
        semanticAssets: null,
        timing: {
          lookupMs: Math.round((now() - started) * 100) / 100,
          inferenceMs: null,
          workerRoundTripMs: null,
          rankingMs: null,
          semanticMs: null,
          validationMs: null,
          cycleMs: null,
        },
        contextualValidation: null,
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
        requested === "hybrid" || requested === "combined"
          ? pool.map((item) => item.surface)
          : [],
      generation,
      config,
      inputStrategy: config.inputStrategy ?? "mask",
      sentence: masked.sentence,
      targetFrom: masked.localFrom,
      targetTo: masked.localTo,
    });
    if (generation !== adapter.currentGeneration()) {
      throw new Error("Obsolete inference result discarded.");
    }

    let suggestions = baseline.synonyms;
    let traces = [] as ModelLookupDiagnostics["wordnetPool"];
    let validated: string[] = [];
    let validationDegradedReason: string | null = null;
    let inferredSemantic: {
      rankingMs: number | null;
      semanticMs: number | null;
      validationMs: number | null;
      calibration: ModelLookupDiagnostics["calibration"];
      semanticAssets: ModelLookupDiagnostics["semanticAssets"];
      contextualValidation: ModelLookupDiagnostics["contextualValidation"];
    } = {
      rankingMs: null,
      semanticMs: null,
      validationMs: null,
      calibration: null,
      semanticAssets: null,
      contextualValidation: null,
    };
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
    } else if (requested === "combined") {
      const rankingStarted = now();
      const wantsValidation =
        Boolean(config.contextualValidation) || config.rankingMethod === "lr-target";
      const method = wantsValidation
        ? "lr-both"
        : (config.rankingMethod ?? "concat-logprob");
      let poolTraces = buildCombinedPool({
        pool,
        inference: inferred.result,
        original: baseline.analysis.original,
        analysis: baseline.analysis,
        dictionary,
      });
      const senseByLemma = new Map(
        baseline.ranked.map((candidate) => [candidate.lemma, candidate.senseId]),
      );
      const destByLemma = new Map(
        (baseline.trace?.candidates ?? []).map((candidate) => [
          candidate.lemma,
          candidate.provenance.destinationSenseId,
        ]),
      );
      const originalSenseId =
        baseline.ranked[0]?.senseId ??
        baseline.trace?.senses[0]?.senseId ??
        null;
      poolTraces = poolTraces.map((trace) => ({
        ...trace,
        originalSenseId: senseByLemma.get(trace.lemma) ?? originalSenseId,
        destinationSenseId: destByLemma.get(trace.lemma) ?? null,
      }));
      const semanticStarted = now();
      const useGraphEmbeddings =
        wantsValidation &&
        Boolean(adapter.embedTokens) &&
        Boolean((adapter.status() ?? status)?.validatorLoaded);
      const assets = await loadSemanticAssets({
        skipEmbeddings: useGraphEmbeddings,
      });
      let embeddingTable = assets.embeddings;
      if (useGraphEmbeddings && assets.vocab && adapter.embedTokens) {
        const idSet = new Set<number>();
        for (const id of wordPieceSurface(
          baseline.analysis.original,
          assets.vocab,
        ).ids) {
          idSet.add(id);
        }
        for (const trace of poolTraces) {
          for (const id of wordPieceSurface(trace.surface, assets.vocab).ids) {
            idSet.add(id);
          }
        }
        const uniqueIds = [...idSet];
        if (uniqueIds.length) {
          const embedded = await adapter.embedTokens({
            tokenIds: uniqueIds,
            generation,
          });
          if (generation !== adapter.currentGeneration()) {
            throw new Error("Obsolete inference result discarded.");
          }
          embeddingTable = sparseTableFromVectors(
            embedded.result.ids,
            embedded.result.values,
            embedded.result.hiddenSize,
            "validator-v2-shared-word-embeddings",
          );
        }
      }
      poolTraces = attachSemanticSignals({
        traces: poolTraces,
        target: baseline.analysis.original,
        originalLemma: baseline.analysis.lemma,
        originalPos: baseline.analysis.pos,
        originalSenseId,
        vocab: assets.vocab,
        embeddings: embeddingTable,
        antonyms: assets.antonyms,
      });
      if (isLearnedRankingMethod(method)) {
        if (!rankerForMethod(method)) {
          throw new Error(
            `Required learned ranker (${method}) could not be loaded.`,
          );
        }
        poolTraces = scoreLearnedUsefulness(poolTraces, method);
      }
      const semanticMs = Math.round((now() - semanticStarted) * 100) / 100;
      const suggestionLimit =
        options?.rank?.suggestionLimit ?? config.suggestionLimit ?? 3;
      const activeBackend = (adapter.status() ?? status)?.activeBackend;
      const effectiveShortlistSize = resolveShortlistSizeForBackend(
        config,
        activeBackend,
      );
      let validationMs: number | null = null;
      let contextualValidation: ModelLookupDiagnostics["contextualValidation"] =
        wantsValidation
          ? {
              requested: true,
              performed: false,
              skipped: true,
              skipReason: null,
              shortlistSize: effectiveShortlistSize,
              sequences: null,
              batches: null,
              batchSize: null,
              inputTokens: null,
            }
          : null;
      let ranked = rankCandidatePool(poolTraces, {
        method,
        weights: options?.rank?.weights,
        suggestionLimit: wantsValidation ? 10_000 : suggestionLimit,
        suggestionThreshold: wantsValidation
          ? null
          : (config.suggestionThreshold ?? null),
      });
      if (wantsValidation) {
        const shortlist = ranked.traces
          .filter((trace) => trace.exclusion == null)
          .slice(0, effectiveShortlistSize);
        const firstStageBySurface = new Map(
          shortlist.map((trace) => [trace.surface, trace.usefulnessRaw ?? null]),
        );
        if (!adapter.validate) {
          contextualValidation = {
            ...contextualValidation!,
            skipReason: "Contextual validation is unavailable in this runtime.",
          };
          ranked = rankCandidatePool(shortlist, {
            method,
            weights: options?.rank?.weights,
            suggestionLimit,
            suggestionThreshold: config.suggestionThreshold ?? null,
          });
        } else if (!shortlist.length) {
          contextualValidation = {
            ...contextualValidation!,
            skipReason: "No shortlist candidates were available to validate.",
          };
        } else {
          try {
            const validatedResult = await adapter.validate({
              sentence: masked.sentence,
              targetFrom: masked.localFrom,
              targetTo: masked.localTo,
              candidates: shortlist.map((trace) => trace.surface),
              generation,
              contextWindowTokens: config.contextWindowTokens,
            });
            if (generation !== adapter.currentGeneration()) {
              throw new Error("Obsolete inference result discarded.");
            }
            validationMs = validatedResult.result.timing.totalMs;
            const scoreBySurface = new Map(
              validatedResult.result.scores.map((row) => [row.surface, row]),
            );
            const resolvedBackend = (adapter.status() ?? status)?.activeBackend;
            const backendKey = resolvedBackend === "webgpu" ? "q4fp16" : "q8";
            if (
              !selectContextualRanker({
                shortlistSize: effectiveShortlistSize,
                backend: backendKey,
              })
            ) {
              throw new Error("Required contextual ranker could not be loaded.");
            }
            const rescored = scoreContextualUsefulness(
              shortlist.map((trace) => {
                const score = scoreBySurface.get(trace.surface);
                return {
                  ...trace,
                  firstStageScore: firstStageBySurface.get(trace.surface) ?? null,
                  targetLast: score?.targetLast ?? null,
                  targetTop4: score?.targetTop4 ?? null,
                  contextualValidated: Boolean(score),
                };
              }),
              {
                shortlistSize: effectiveShortlistSize,
                backend: backendKey,
              },
            );
            ranked = rankCandidatePool(rescored, {
              method: "lr-target",
              suggestionLimit,
              suggestionThreshold: config.suggestionThreshold ?? null,
            });
            contextualValidation = {
              requested: true,
              performed: true,
              skipped: false,
              skipReason: null,
              shortlistSize: shortlist.length,
              sequences: validatedResult.result.timing.sequences,
              batches: validatedResult.result.timing.batches,
              batchSize: validatedResult.result.timing.batchSize,
              inputTokens: validatedResult.result.timing.inputTokens,
            };
          } catch (error) {
            validationDegradedReason =
              error instanceof Error
                ? error.message
                : "Contextual validation failed.";
            contextualValidation = {
              ...contextualValidation!,
              skipReason: validationDegradedReason,
            };
            ranked = rankCandidatePool(shortlist, {
              method: "lr-both",
              suggestionLimit,
              suggestionThreshold: config.suggestionThreshold ?? null,
            });
          }
        }
      }
      const rankingMs = Math.round((now() - rankingStarted) * 100) / 100;
      suggestions = ranked.suggestions;
      traces = ranked.traces;
      validated = traces
        .filter((trace) => trace.origin !== "wordnet" && trace.exclusion == null)
        .map((trace) => trace.surface);
      inferredSemantic = {
        rankingMs,
        semanticMs,
        validationMs,
        contextualValidation,
        calibration:
          traces.find((trace) => trace.calibration)?.calibration ??
          (isLearnedRankingMethod(method) || wantsValidation
            ? "uncalibrated"
            : "none"),
        semanticAssets: {
          embeddings: Boolean(embeddingTable),
          antonyms: Boolean(assets.antonyms),
          ranker: Boolean(assets.rankers),
          validator: Boolean(assets.contextualRanker),
        },
      };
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
      ...(validationDegradedReason
        ? {
            degraded: true,
            degradedReason: validationDegradedReason,
          }
        : {}),
    };
    const diagnostics: ModelLookupDiagnostics = {
      strategy: requested,
      requestedStrategy: requested,
      fallback: Boolean((adapter.status() ?? status)?.fallback),
      fallbackReason: (adapter.status() ?? status)?.fallbackReason ?? null,
      model: adapter.status() ?? status,
      originalInput: input.sentence,
      maskedInput: inferred.result.maskedText,
      constructedInput: inferred.result.constructedInput,
      inputStrategy: inferred.result.inputStrategy,
      tokens: inferred.result.tokens,
      tokenCount: inferred.result.tokenCount,
      predictionIndex: inferred.result.predictionIndex,
      truncated: inferred.result.truncated,
      targetTokenCount: inferred.result.targetTokenCount,
      limitations: inferred.result.limitations,
      originalTarget: inferred.result.originalTarget,
      contextWindowTokens: inferred.result.contextWindowTokens,
      rawPredictions: inferred.result.predictions,
      validatedPredictions: validated,
      wordnetPool: traces,
      rankingMethod:
        requested === "combined"
          ? config.contextualValidation || config.rankingMethod === "lr-target"
            ? validationDegradedReason
              ? "lr-both"
              : "lr-target"
            : (config.rankingMethod ?? "concat-logprob")
          : null,
      suggestionThreshold:
        requested === "combined" ? (config.suggestionThreshold ?? null) : null,
      suggestionLimit:
        options?.rank?.suggestionLimit ?? config.suggestionLimit ?? 3,
      multiTokenMethod:
        requested === "combined"
          ? "WordNet and model candidates share one ConCat forward pass. Single-token candidates use the mask log probability directly. Multi-token WordNet candidates are scored from the first WordPiece only. Model retrieval still proposes single WordPiece tokens, so combined retrieval does not add multi-token model candidates. Lexical score, sense prior, and WordNet provenance are missing for model-only candidates."
          : "All candidates are scored from one masked-logit pass using the first WordPiece token. Naive pseudo-log-likelihood was rejected for ranking because later subword fragments are trivially predictable and not comparable to single-token probabilities.",
      calibration: inferredSemantic.calibration,
      semanticAssets: inferredSemantic.semanticAssets,
      timing: {
        lookupMs: Math.round((now() - started) * 100) / 100,
        inferenceMs: inferred.result.timing.totalMs,
        workerRoundTripMs: inferred.workerRoundTripMs,
        rankingMs: inferredSemantic.rankingMs,
        semanticMs: inferredSemantic.semanticMs,
        validationMs: inferredSemantic.validationMs,
        cycleMs: null,
      },
      contextualValidation: inferredSemantic.contextualValidation,
    };
    attachDiagnostics(lookup, diagnostics);
    if (lookup.trace) {
      lookup.trace.durationMs = Math.round((now() - started) * 100) / 100;
    }
    if (!validationDegradedReason) {
      const cacheableLookup: Omit<ThesaurusLookup, "trace"> = {
        analysis: lookup.analysis,
        synonyms: lookup.synonyms,
        context: lookup.context,
        ranked: lookup.ranked,
        unavailable: lookup.unavailable,
        unavailableReason: lookup.unavailableReason,
      };
      lookupCache.set(cacheKey, {
        lookup: cacheableLookup,
        diagnostics,
      });
      if (lookupCache.size > 32) {
        const oldest = lookupCache.keys().next().value;
        if (oldest) lookupCache.delete(oldest);
      }
    }
    return lookup;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const result: ThesaurusLookup = options?.allowBaselineFallback
      ? { ...baseline, unavailable: false, unavailableReason: reason }
      : {
          ...baseline,
          synonyms: [],
          unavailable: true,
          unavailableReason: reason,
        };
    if (result.trace) {
      attachDiagnostics(result, {
        strategy: options?.allowBaselineFallback ? "baseline" : requested,
        requestedStrategy: requested,
        fallback: true,
        fallbackReason: reason,
        model: adapter.status(),
        originalInput: input.sentence,
        maskedInput: masked.maskedText,
        constructedInput: null,
        inputStrategy: config.inputStrategy ?? "concat",
        tokens: [],
        tokenCount: null,
        predictionIndex: null,
        truncated: false,
        targetTokenCount: null,
        limitations: [],
        originalTarget: null,
        contextWindowTokens: config.contextWindowTokens,
        rawPredictions: [],
        validatedPredictions: [],
        wordnetPool: [],
        rankingMethod: null,
        suggestionThreshold: null,
        suggestionLimit: null,
        multiTokenMethod: options?.allowBaselineFallback
          ? "fallback-baseline"
          : "unavailable",
        calibration: null,
        semanticAssets: null,
        timing: {
          lookupMs: Math.round((now() - started) * 100) / 100,
          inferenceMs: null,
          workerRoundTripMs: null,
          rankingMs: null,
          semanticMs: null,
          validationMs: null,
          cycleMs: null,
        },
        contextualValidation: null,
      });
    }
    return result;
  }
}

export async function compareStrategies(
  dictionary: ThesaurusDictionary,
  input: ThesaurusInput,
  adapter?: InferenceAdapter,
): Promise<StrategyComparison> {
  const config = getThesaurusConfig();
  const strategies: ThesaurusStrategy[] = [
    "baseline",
    "model-only",
    "hybrid",
    "combined",
  ];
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

async function loadNodeRuntime() {
  // Node-only offline evaluation path; browser/editor inference runs inside
  // `inference.worker.ts` so Next.js SSR and page bundles must never trace
  // `runtime.ts` / `@huggingface/transformers` here.
  const specifier = "./runtime.ts";
  return (await import(
    /* webpackIgnore: true */ specifier
  )) as typeof import("./runtime.ts");
}

export function createNodeInferenceAdapter(): InferenceAdapter {
  let generation = 0;
  return {
    async ensureReady(config = getThesaurusConfig()) {
      const { loadMlmRuntime } = await loadNodeRuntime();
      return loadMlmRuntime({
        modelId: config.modelId,
        backend: "wasm",
        dtype: config.dtype,
        contextualValidation: config.contextualValidation,
      });
    },
    async infer(options) {
      const { runMaskedInference } = await loadNodeRuntime();
      const started = now();
      const result = await runMaskedInference({
        maskedText: options.maskedText,
        candidates: options.candidates,
        contextWindowTokens: options.config?.contextWindowTokens,
        inputStrategy: options.inputStrategy ?? options.config?.inputStrategy,
        sentence: options.sentence,
        targetFrom: options.targetFrom,
        targetTo: options.targetTo,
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
    async validate(options) {
      const { runContextualValidation } = await loadNodeRuntime();
      const started = now();
      const result = await runContextualValidation(options);
      return {
        result,
        workerRoundTripMs: Math.round((now() - started) * 100) / 100,
      };
    },
    async embedTokens(options) {
      const { runStaticEmbeddings } = await loadNodeRuntime();
      const started = now();
      const result = await runStaticEmbeddings(options.tokenIds);
      return {
        result,
        workerRoundTripMs: Math.round((now() - started) * 100) / 100,
      };
    },
  };
}

export function clearLookupCache() {
  lookupCache.clear();
}
