import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cpus, platform } from "node:os";

import { preserveCase } from "../case.ts";
import { cycleList, lookupSynonyms } from "../engine.ts";
import { inflectLemma } from "../inflect.ts";
import { maskTargetSpan } from "../mlm/mask.ts";
import {
  createNodeInferenceAdapter,
  lookupThesaurus,
  type InferenceAdapter,
} from "../mlm/lookup.ts";
import type {
  ExperimentConfig,
  HybridCandidateTrace,
  MlmInferenceResult,
  ModelLookupDiagnostics,
  ThesaurusStrategy,
} from "../mlm/types.ts";
import type { ThesaurusDictionary, ThesaurusLookup } from "../types.ts";
import { inferenceCacheKey } from "./cache-key.ts";
import {
  appendJsonl,
  ensureDir,
  readJson,
  readJsonl,
  writeJson,
  writeJsonl,
} from "./io.ts";
import type {
  EvalCandidateRecord,
  EvaluationExample,
  ExampleRunResult,
  RankWeights,
  RunManifest,
} from "./schema.ts";
import { RUN_SCHEMA } from "./schema.ts";

export type RunnerStrategy = {
  id: string;
  strategy: ThesaurusStrategy;
  modelId?: ExperimentConfig["modelId"];
  dtype?: ExperimentConfig["dtype"];
  inputStrategy?: ExperimentConfig["inputStrategy"];
};

export type RunnerOptions = {
  dictionary: ThesaurusDictionary;
  examples: EvaluationExample[];
  strategies: RunnerStrategy[];
  datasetVersion: string;
  partition: string;
  outDir: string;
  contextWindowTokens?: number | null;
  weights?: RankWeights;
  suggestionLimit?: number;
  resume?: boolean;
  maxExamples?: number;
};

function gitCommit(): string | null {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function baselineCandidates(lookup: ThesaurusLookup): EvalCandidateRecord[] {
  const provenance = new Map(
    (lookup.trace?.candidates ?? []).map((item) => [
      item.lemma,
      item.provenance,
    ]),
  );
  return lookup.ranked.map((candidate, index) => {
    const inflected = lookup.analysis
      ? inflectLemma(candidate.lemma, lookup.analysis)
      : candidate.lemma;
    const surface =
      lookup.analysis && inflected
        ? preserveCase(lookup.analysis.original, inflected)
        : candidate.lemma;
    return {
      lemma: candidate.lemma,
      surface,
      origin: "baseline",
      baselineRank: index + 1,
      baselineScore: candidate.score,
      lexicalConfidence: candidate.signals.confidence ?? 1,
      prior: candidate.signals.prior,
      freq: candidate.signals.freq,
      tokenIds: null,
      tokens: null,
      scoringMethod: null,
      logit: null,
      logProbability: null,
      comparableScore: null,
      normalized: null,
      combinedScore: candidate.score,
      finalRank: index + 1,
      survived: lookup.synonyms
        .map((item) => item.toLowerCase())
        .includes(surface.toLowerCase()),
      exclusion: null,
      provenance: provenance.get(candidate.lemma),
    };
  });
}

function fromHybridTrace(
  trace: HybridCandidateTrace,
  provenance?: unknown,
): EvalCandidateRecord {
  return {
    lemma: trace.lemma,
    surface: trace.surface,
    origin: trace.origin,
    baselineRank: trace.baselineRank,
    baselineScore: trace.baselineScore,
    lexicalConfidence: trace.lexicalConfidence,
    prior: trace.prior,
    freq: trace.freq,
    tokenIds: trace.model?.tokenIds ?? null,
    tokens: trace.model?.tokens ?? null,
    scoringMethod: trace.model?.method ?? null,
    logit: trace.model?.logit ?? null,
    logProbability: trace.model?.logProbability ?? null,
    comparableScore: trace.model?.comparableScore ?? null,
    normalized: trace.normalized,
    combinedScore: trace.combinedScore,
    finalRank: trace.finalRank,
    survived: trace.survived,
    exclusion: trace.exclusion,
    provenance,
  };
}

function resultFromLookup(options: {
  exampleId: string;
  strategyId: string;
  lookup: ThesaurusLookup;
  config: ExperimentConfig | null;
  inferenceCacheHit: boolean;
}): ExampleRunResult {
  const diagnostics = options.lookup.trace?.extra.model as
    | ModelLookupDiagnostics
    | undefined;
  const provenance = new Map(
    (options.lookup.trace?.candidates ?? []).map((item) => [
      item.lemma,
      item.provenance,
    ]),
  );
  const candidates = diagnostics?.wordnetPool?.length
    ? diagnostics.wordnetPool.map((trace) =>
        fromHybridTrace(trace, provenance.get(trace.lemma)),
      )
    : baselineCandidates(options.lookup);
  return {
    exampleId: options.exampleId,
    strategy: options.strategyId,
    modelId: options.config?.modelId ?? null,
    dtype: options.config?.dtype ?? null,
    contextWindowTokens: options.config?.contextWindowTokens ?? null,
    suggestions: options.lookup.synonyms,
    cycleList: options.lookup.analysis
      ? cycleList(options.lookup.analysis.original, options.lookup.synonyms)
      : [],
    candidates,
    filtering:
      options.lookup.trace?.filtering.map((item) => ({
        lemma: item.lemma,
        reason: item.reason,
      })) ?? [],
    fallback: diagnostics?.fallback ?? false,
    fallbackReason: diagnostics?.fallbackReason ?? null,
    lookupMs:
      diagnostics?.timing.lookupMs ?? options.lookup.trace?.durationMs ?? 0,
    inferenceMs: diagnostics?.timing.inferenceMs ?? null,
    inferenceCacheHit: options.inferenceCacheHit,
    multiTokenMethod: diagnostics?.multiTokenMethod ?? null,
    inputStrategy: diagnostics?.inputStrategy ?? null,
    constructedInput: diagnostics?.constructedInput ?? null,
    tokenCount: diagnostics?.tokenCount ?? null,
    predictionIndex: diagnostics?.predictionIndex ?? null,
    truncated: diagnostics?.truncated ?? false,
    targetTokenCount: diagnostics?.targetTokenCount ?? null,
    limitations: diagnostics?.limitations ?? [],
    originalTarget: diagnostics?.originalTarget ?? null,
  };
}

class CachedInferenceAdapter implements InferenceAdapter {
  private hits = new Set<string>();
  private readonly inner: InferenceAdapter;
  private readonly cachePath: string;
  private readonly config: ExperimentConfig;

  constructor(
    inner: InferenceAdapter,
    cachePath: string,
    config: ExperimentConfig,
  ) {
    this.inner = inner;
    this.cachePath = cachePath;
    this.config = config;
  }

  lastHit = false;

  async ensureReady(config?: ExperimentConfig) {
    return this.inner.ensureReady(config);
  }

  status() {
    return this.inner.status();
  }

  nextGeneration() {
    return this.inner.nextGeneration();
  }

  currentGeneration() {
    return this.inner.currentGeneration();
  }

  async infer(options: {
    maskedText: string;
    candidates: string[];
    generation: number;
    config?: ExperimentConfig;
    inputStrategy?: ExperimentConfig["inputStrategy"];
    sentence?: string;
    targetFrom?: number;
    targetTo?: number;
  }) {
    const config = options.config ?? this.config;
    const key = inferenceCacheKey({
      modelId: config.modelId,
      dtype: config.dtype,
      contextWindowTokens: config.contextWindowTokens,
      maskedText: options.maskedText,
      candidates: options.candidates,
      inputStrategy: options.inputStrategy ?? config.inputStrategy ?? "mask",
      sentence: options.sentence,
      targetFrom: options.targetFrom,
      targetTo: options.targetTo,
    });
    const cached = this.readCache().get(key);
    if (cached) {
      this.lastHit = true;
      this.hits.add(key);
      return { result: cached, workerRoundTripMs: 0 };
    }
    this.lastHit = false;
    const inferred = await this.inner.infer(options);
    appendJsonl(this.cachePath, { key, result: inferred.result });
    return inferred;
  }

  private cache = new Map<string, MlmInferenceResult>();
  private loaded = false;

  private readCache() {
    if (!this.loaded) {
      for (const row of readJsonl<{ key: string; result: MlmInferenceResult }>(
        this.cachePath,
        { optional: true },
      )) {
        this.cache.set(row.key, row.result);
      }
      this.loaded = true;
    }
    return this.cache;
  }
}

export async function runEvaluation(options: RunnerOptions) {
  ensureDir(options.outDir);
  const resultsPath = `${options.outDir}/results.jsonl`;
  if (!options.resume) {
    writeJsonl(resultsPath, []);
  }
  const manifestPath = `${options.outDir}/manifest.json`;
  const requestedIdentity = {
    datasetVersion: options.datasetVersion,
    partition: options.partition,
    strategies: options.strategies.map((item) => ({
      id: item.id,
      modelId: item.modelId ?? null,
      dtype: item.dtype ?? null,
      inputStrategy: item.inputStrategy ?? null,
    })),
    contextWindowTokens: options.contextWindowTokens ?? null,
    weights: options.weights ?? null,
    suggestionLimit: options.suggestionLimit ?? 8,
  };
  const existing = options.resume
    ? readJsonl<ExampleRunResult>(resultsPath, { optional: true })
    : [];
  if (options.resume && existing.length) {
    if (!existsSync(manifestPath)) {
      throw new Error(
        "Refusing to resume: saved run identity is missing.",
      );
    }
    const previous = readJson<{
      config?: Record<string, unknown>;
    }>(manifestPath);
    const previousIdentity = previous.config?.runIdentity;
    if (
      !previousIdentity ||
      JSON.stringify(previousIdentity) !== JSON.stringify(requestedIdentity)
    ) {
      throw new Error(
        "Refusing to resume: saved run identity does not match the requested dataset, strategies, or settings.",
      );
    }
  }
  const examples = options.examples.slice(
    0,
    options.maxExamples ?? options.examples.length,
  );
  const manifest: RunManifest = {
    schema: RUN_SCHEMA,
    runId: options.outDir.split("/").pop() ?? "run",
    capturedAt: new Date().toISOString(),
    gitCommit: gitCommit(),
    dictionaryVersion: options.dictionary.version,
    dictionaryGeneratedAt: options.dictionary.generatedAt ?? null,
    datasetVersion: options.datasetVersion,
    partition: options.partition,
    exampleCount: examples.length,
    strategies: options.strategies.map((item) => item.id),
    environment: {
      runtime: "node",
      platform: `${platform()} ${cpus()[0]?.model ?? ""}`.trim(),
      node: process.version,
      note: "Node inference latency is not representative of browser latency.",
    },
    config: {
      contextWindowTokens: options.contextWindowTokens ?? null,
      weights: options.weights ?? null,
      suggestionLimit: options.suggestionLimit ?? 8,
      runIdentity: requestedIdentity,
    },
  };
  writeJson(manifestPath, manifest);
  const done = new Set(
    existing.map((row) => `${row.exampleId}::${row.strategy}`),
  );
  const inner = createNodeInferenceAdapter();
  const results: ExampleRunResult[] = [...existing];

  for (const strategy of options.strategies) {
    const config: ExperimentConfig | null =
      strategy.strategy === "baseline"
        ? null
        : {
            strategy: strategy.strategy,
            modelId: strategy.modelId ?? "distilbert",
            backend: "wasm",
            dtype: strategy.dtype ?? "q8",
            contextWindowTokens: options.contextWindowTokens ?? null,
            inputStrategy: strategy.inputStrategy ?? "mask",
            rankingMethod: "concat-logprob",
            suggestionThreshold: null,
            suggestionLimit: 8,
            contextualValidation: false,
            shortlistSize: 10,
          };
    const adapter =
      config == null
        ? undefined
        : new CachedInferenceAdapter(
            inner,
            `${options.outDir}/inference-cache.jsonl`,
            config,
          );

    for (const [index, example] of examples.entries()) {
      const key = `${example.id}::${strategy.id}`;
      if (done.has(key)) continue;
      if (adapter) adapter.lastHit = false;
      const lookup = await lookupThesaurus(
        options.dictionary,
        {
          sentence: example.text,
          from: example.target.from,
          to: example.target.to,
        },
        {
          tracing: true,
          strategy: strategy.strategy,
          adapter,
          config: config ?? undefined,
          rank: {
            suggestionLimit: options.suggestionLimit,
            weights: options.weights,
          },
        },
      );
      const row = resultFromLookup({
        exampleId: example.id,
        strategyId: strategy.id,
        lookup,
        config,
        inferenceCacheHit: adapter?.lastHit ?? false,
      });
      results.push(row);
      appendJsonl(resultsPath, row);
      if ((index + 1) % 25 === 0 || index === examples.length - 1) {
        console.log(
          `${strategy.id}: ${index + 1}/${examples.length} ${example.id}`,
        );
      }
    }
  }

  results.sort(
    (a, b) =>
      a.exampleId.localeCompare(b.exampleId) ||
      a.strategy.localeCompare(b.strategy),
  );
  manifest.capturedAt = new Date().toISOString();
  writeJson(manifestPath, manifest);
  return { manifest, results };
}

export function loadDictionary(path = "public/thesaurus/oewn-2026.json") {
  return JSON.parse(readFileSync(path, "utf8")) as ThesaurusDictionary;
}

export function parseInputStrategyId(id: string): RunnerStrategy | null {
  const match =
    /^(distilbert)-(mask|keep|duplicate|concat)-(model-only|hybrid|combined)$/.exec(
      id,
    );
  if (!match) return null;
  return {
    id,
    strategy: match[3] as RunnerStrategy["strategy"],
    modelId: match[1] as ExperimentConfig["modelId"],
    inputStrategy: match[2] as ExperimentConfig["inputStrategy"],
  };
}

export function defaultStrategies(): RunnerStrategy[] {
  return [
    { id: "baseline", strategy: "baseline" },
    {
      id: "distilbert-concat-combined",
      strategy: "combined",
      modelId: "distilbert",
      inputStrategy: "concat",
    },
    { id: "distilbert-hybrid", strategy: "hybrid", modelId: "distilbert" },
  ];
}

void lookupSynonyms;
void maskTargetSpan;
void existsSync;
