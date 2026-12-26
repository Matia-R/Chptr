import type * as Transformers from "@huggingface/transformers";
import type {
  PreTrainedModel,
  PreTrainedTokenizer,
  Tensor as TransformersTensor,
} from "@huggingface/transformers";

import { mlmModelSpec } from "./catalog.ts";
import { buildBoundedContext } from "./context-window.ts";
import {
  alignSpanTokens,
  buildModelInputTexts,
  findUniqueTokenIndex,
  type MlmInputStrategy,
} from "./input-strategy.ts";
import { logSoftmax, logSumExp, rankFromLogits, topKFromLogits } from "./score.ts";
import {
  disposeValidatorRuntime,
  getLoadedValidator,
  loadValidatorRuntime,
  runContextualValidation as runValidatorContextualValidation,
  runValidatorMaskLogits,
  runValidatorStaticEmbeddings,
} from "./validator-runtime.ts";
import type {
  MlmBackend,
  MlmCandidateScore,
  MlmDtype,
  MlmInferenceResult,
  MlmModelId,
  MlmPrediction,
  MlmStatus,
} from "./types.ts";

type LoadedRuntime = {
  modelId: MlmModelId;
  backend: MlmBackend;
  dtype: MlmDtype;
  tokenizer: PreTrainedTokenizer;
  model: PreTrainedModel | null;
  validator: boolean;
  status: MlmStatus;
};

let loaded: LoadedRuntime | null = null;
let loading: Promise<LoadedRuntime> | null = null;
let transformersModule: typeof Transformers | null = null;

async function loadTransformers() {
  if (transformersModule) return transformersModule;
  transformersModule = await import("@huggingface/transformers");
  return transformersModule;
}

function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function roundMs(value: number) {
  return Math.round(value * 100) / 100;
}

function inBrowserLike() {
  return (
    typeof self !== "undefined" &&
    typeof (self as { location?: unknown }).location !== "undefined"
  );
}

function browserOrigin() {
  return typeof self !== "undefined" &&
    self.location?.origin &&
    self.location.origin !== "null"
    ? self.location.origin
    : "";
}

function resolveBrowserUrl(urlOrPath: string) {
  if (/^(https?:|blob:|data:)/.test(urlOrPath)) return urlOrPath;
  const origin = browserOrigin();
  if (!origin) return urlOrPath;
  if (urlOrPath.startsWith("/")) return `${origin}${urlOrPath}`;
  return new URL(urlOrPath, `${origin}/`).href;
}

export async function configureMlmEnvironment() {
  const transformers = await loadTransformers();
  const { env } = transformers;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useBrowserCache = inBrowserLike();
  if (inBrowserLike()) {
    // Keep localModelPath path-absolute so Transformers.js treats files as local.
    // Turbopack workers run from blob: URLs, so rewrite fetches to the page origin.
    env.localModelPath = "/mlm/";
    const originalFetch = (env.fetch?.bind(globalThis) ??
      fetch.bind(globalThis)) as typeof fetch;
    env.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof input === "string") {
        return originalFetch(resolveBrowserUrl(input), init);
      }
      if (input instanceof URL) {
        return originalFetch(resolveBrowserUrl(input.href), init);
      }
      const rewritten = resolveBrowserUrl(input.url);
      return originalFetch(
        rewritten === input.url ? input : new Request(rewritten, input),
        init,
      );
    }) as typeof env.fetch;
    if (typeof caches !== "undefined") {
      const cache = await caches.open("chptr-mlm-v1");
      env.useBrowserCache = false;
      env.useCustomCache = true;
      env.customCache = {
        match: (request: RequestInfo | URL) =>
          cache.match(
            typeof request === "string" ? resolveBrowserUrl(request) : request,
          ),
        put: (request: RequestInfo | URL, response: Response) =>
          cache.put(
            typeof request === "string" ? resolveBrowserUrl(request) : request,
            response,
          ),
      };
    }
    if (env.backends?.onnx?.wasm) {
      env.backends.onnx.wasm.wasmPaths = `${browserOrigin()}/mlm/wasm/`;
    }
  } else {
    env.localModelPath = "public/mlm/";
  }
}

function webgpuSupported() {
  return typeof navigator !== "undefined" && "gpu" in navigator;
}

function emptyStatus(
  modelId: MlmModelId,
  dtype: MlmDtype,
  backend: MlmBackend,
): MlmStatus {
  const spec = mlmModelSpec(modelId);
  return {
    selectedModel: modelId,
    modelLabel: spec.label,
    version: spec.source,
    quantization: dtype,
    requestedBackend: backend,
    activeBackend: null,
    downloadStatus: "idle",
    initState: "idle",
    assetBytes: spec.quantizedBytes + spec.tokenizerBytes,
    initMs: null,
    warmupMs: null,
    available: false,
    fallback: false,
    fallbackReason: null,
    webgpuSupported: webgpuSupported(),
    error: null,
    validatorLoaded: false,
    cacheStatus: "unknown",
  };
}

function tensorIds(value: unknown): number[] {
  if (!value || typeof value !== "object") return [];
  const tensor = value as {
    tolist?: () => unknown;
    data?: ArrayLike<number | bigint>;
  };
  if (typeof tensor.tolist === "function") {
    const listed: unknown = tensor.tolist();
    const row: unknown = Array.isArray(listed) ? listed[0] : listed;
    if (Array.isArray(row)) return row.map((item) => Number(item));
  }
  if (tensor.data) return Array.from(tensor.data, (item) => Number(item));
  return [];
}

function logitsAt(
  logits: { dims: number[]; data: ArrayLike<number> },
  index: number,
) {
  const vocab = logits.dims.at(-1) ?? 0;
  const offset = index * vocab;
  const values = new Array<number>(vocab);
  for (let i = 0; i < vocab; i += 1) {
    values[i] = Number(logits.data[offset + i]);
  }
  return values;
}

function encodeIds(
  tokenizer: PreTrainedTokenizer,
  text: string,
  special: boolean,
) {
  const encoded = tokenizer(text, { add_special_tokens: special });
  return tensorIds(encoded.input_ids);
}

function decodeToken(tokenizer: PreTrainedTokenizer, id: number) {
  return tokenizer.decode([id], { skip_special_tokens: false }).trim();
}

function int64Tensor(ids: number[]): TransformersTensor {
  if (!transformersModule) {
    throw new Error("Transformers.js is not loaded.");
  }
  return new transformersModule.Tensor(
    "int64",
    BigInt64Array.from(ids.map((id) => BigInt(id))),
    [1, ids.length],
  );
}

function usesTokenTypeIds(runtime: LoadedRuntime) {
  return runtime.modelId !== "distilbert";
}

function maxSequenceLength(runtime: LoadedRuntime) {
  const config = runtime.model?.config as
    | { max_position_embeddings?: number }
    | undefined;
  return config?.max_position_embeddings ?? 512;
}

function encodeSequence(
  tokenizer: PreTrainedTokenizer,
  text: string,
  textPair: string | null,
) {
  const encoded = textPair
    ? tokenizer(text, { text_pair: textPair })
    : tokenizer(text);
  return {
    ids: tensorIds(encoded.input_ids),
    attentionMask: tensorIds(encoded.attention_mask),
    tokenTypeIds: encoded.token_type_ids
      ? tensorIds(encoded.token_type_ids)
      : null,
  };
}

function encodePlain(tokenizer: PreTrainedTokenizer, text: string) {
  if (!text) return [];
  return encodeIds(tokenizer, text, false);
}

async function forwardMaskLogits(
  runtime: LoadedRuntime,
  inputIds: number[],
  attentionMask: number[],
  tokenTypeIds: number[] | null,
  predictionIndex: number,
): Promise<ArrayLike<number>> {
  if (runtime.validator) {
    return runValidatorMaskLogits({
      inputIds,
      attentionMask,
      maskIndex: predictionIndex,
    });
  }
  const inputs: Record<string, TransformersTensor> = {
    input_ids: int64Tensor(inputIds),
    attention_mask: int64Tensor(attentionMask),
  };
  if (tokenTypeIds && usesTokenTypeIds(runtime)) {
    inputs.token_type_ids = int64Tensor(tokenTypeIds);
  }
  if (!runtime.model) {
    throw new Error("Masked language model is not initialized.");
  }
  const outputs = (await runtime.model(inputs)) as {
    logits?: { dims: number[]; data: ArrayLike<number> };
  };
  const logits = outputs.logits;
  if (!logits?.dims || !logits.data) {
    throw new Error("Masked language model did not return logits.");
  }
  return logitsAt(logits, predictionIndex);
}

function windowSentence(
  sentence: string,
  from: number,
  to: number,
  windowChars: number,
) {
  const start = Math.max(0, from - windowChars);
  const end = Math.min(sentence.length, to + windowChars);
  return {
    sentence: sentence.slice(start, end),
    from: from - start,
    to: to - start,
  };
}

function spanInSentence(sentence: string, needle: string, fallbackFrom: number, fallbackTo: number) {
  const index = sentence.indexOf(needle);
  if (index < 0) return { from: fallbackFrom, to: fallbackTo };
  return { from: index, to: index + needle.length };
}

function alignTarget(
  tokenizer: PreTrainedTokenizer,
  sentence: string,
  from: number,
  to: number,
) {
  return alignSpanTokens({
    fullIds: encodeSequence(tokenizer, sentence, null).ids,
    leftIds: encodePlain(tokenizer, sentence.slice(0, from)),
    spanIds: encodePlain(tokenizer, sentence.slice(from, to)),
    rightIds: encodePlain(tokenizer, sentence.slice(to)),
  });
}

function shrinkToLimit(options: {
  tokenizer: PreTrainedTokenizer;
  text: string;
  textPair: string | null;
  textFrom: number;
  textTo: number;
  pairFrom: number;
  pairTo: number;
  maxLength: number;
}) {
  let text = options.text;
  let textPair = options.textPair;
  let textFrom = options.textFrom;
  let textTo = options.textTo;
  let pairFrom = options.pairFrom;
  let pairTo = options.pairTo;
  let encoded = encodeSequence(options.tokenizer, text, textPair);
  let truncated = false;
  let radius = Math.max(text.length, textPair?.length ?? 0);
  while (encoded.ids.length > options.maxLength && radius > 1) {
    truncated = true;
    radius = Math.max(1, Math.floor(radius * 0.75));
    const left = windowSentence(text, textFrom, textTo, radius);
    text = left.sentence;
    textFrom = left.from;
    textTo = left.to;
    if (textPair) {
      const right = windowSentence(textPair, pairFrom, pairTo, radius);
      textPair = right.sentence;
      pairFrom = right.from;
      pairTo = right.to;
    }
    encoded = encodeSequence(options.tokenizer, text, textPair);
  }
  return {
    text,
    textPair,
    textFrom,
    textTo,
    pairFrom,
    pairTo,
    encoded,
    truncated,
  };
}

export function getMlmStatus(): MlmStatus {
  if (loaded) return loaded.status;
  return emptyStatus("bert-mini", "q8", "wasm");
}

export async function disposeMlmRuntime() {
  const current = loaded;
  loaded = null;
  loading = null;
  if (current?.model && "dispose" in current.model) {
    try {
      await (
        current.model as unknown as { dispose: () => Promise<unknown> }
      ).dispose();
    } catch {
      // Session teardown can fail after a backend switch; the next load creates
      // a fresh runtime.
    }
  }
  await disposeValidatorRuntime();
}

export async function loadMlmRuntime(options: {
  modelId: MlmModelId;
  backend: MlmBackend;
  dtype: MlmDtype;
  contextualValidation?: boolean;
  onProgress?: (status: MlmStatus) => void;
}): Promise<MlmStatus> {
  await configureMlmEnvironment();
  const wantsValidator =
    Boolean(options.contextualValidation) && options.modelId === "distilbert";
  if (
    loaded &&
    loaded.modelId === options.modelId &&
    loaded.backend === options.backend &&
    loaded.dtype === options.dtype &&
    loaded.validator === wantsValidator
  ) {
    return loaded.status;
  }
  if (loading) await loading;
  if (
    loaded &&
    loaded.modelId === options.modelId &&
    loaded.backend === options.backend &&
    loaded.dtype === options.dtype &&
    loaded.validator === wantsValidator
  ) {
    return loaded.status;
  }

  await disposeMlmRuntime();
  const spec = mlmModelSpec(options.modelId);
  const status = emptyStatus(options.modelId, options.dtype, options.backend);
  status.initState = "initializing";
  status.downloadStatus = "loading";
  options.onProgress?.(status);

  const started = now();
  loading = (async () => {
    let backend = options.backend;
    if (backend === "webgpu" && !webgpuSupported()) {
      backend = "wasm";
      status.fallback = true;
      status.fallbackReason = "WebGPU is unavailable; using WASM.";
    }

    const loadOnce = async (device: MlmBackend) => {
      const transformers = await loadTransformers();
      const { AutoTokenizer, AutoModelForMaskedLM, env } = transformers;
      if (inBrowserLike() && env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.wasmPaths = `${browserOrigin()}/mlm/wasm/`;
      }
      if (wantsValidator) {
        const validator = await loadValidatorRuntime({
          backend: device,
          dtype: options.dtype,
        });
        status.assetBytes = validator.assetBytes + spec.tokenizerBytes;
        if (validator.fallbackReason) {
          status.fallback = true;
          status.fallbackReason = validator.fallbackReason;
          backend = validator.activeBackend;
        }
        return {
          tokenizer: validator.tokenizer,
          model: null,
          validator: true,
        };
      }
      const tokenizer = await AutoTokenizer.from_pretrained(spec.localId);
      const model = await AutoModelForMaskedLM.from_pretrained(spec.localId, {
        dtype: options.dtype,
        device: inBrowserLike() ? device : "cpu",
      });
      return { tokenizer, model, validator: false };
    };

    let tokenizer: PreTrainedTokenizer;
    let model: PreTrainedModel | null;
    // Assign fields explicitly. Turbopack constant-folds a `let` flag that is
    // only updated through object destructuring, which skipped validator warmup.
    let usingValidator = false;
    try {
      const loadedOnce = await loadOnce(backend);
      tokenizer = loadedOnce.tokenizer;
      model = loadedOnce.model;
      usingValidator = loadedOnce.validator;
    } catch (error) {
      if (backend === "webgpu") {
        backend = "wasm";
        status.fallback = true;
        status.fallbackReason = `WebGPU initialization failed; using WASM. ${
          error instanceof Error ? error.message : String(error)
        }`;
        const loadedOnce = await loadOnce("wasm");
        tokenizer = loadedOnce.tokenizer;
        model = loadedOnce.model;
        usingValidator = loadedOnce.validator;
      } else {
        throw error;
      }
    }

    if (!usingValidator) {
      const architectures = (
        model?.config as { architectures?: string[] } | undefined
      )?.architectures;
      if (!architectures?.some((name) => /MaskedLM/i.test(name))) {
        throw new Error(
          `${spec.label} is missing a masked language modeling head (${String(
            architectures ?? "unknown architecture",
          )}).`,
        );
      }
    }

    status.initMs = roundMs(now() - started);
    status.initState = "warming";
    status.downloadStatus = "ready";
    options.onProgress?.(status);

    const warmStarted = now();
    const warm = tokenizer("The goal of life is [MASK].");
    if (usingValidator) {
      const ids = tensorIds(warm.input_ids);
      const attentionMask = tensorIds(warm.attention_mask);
      const maskIdx = Math.max(0, ids.indexOf(tokenizer.mask_token_id ?? 103));
      await runValidatorMaskLogits({
        inputIds: ids,
        attentionMask:
          attentionMask.length === ids.length ? attentionMask : ids.map(() => 1),
        maskIndex: maskIdx,
      });
    } else if (model) {
      await model(warm);
    }
    status.warmupMs = roundMs(now() - warmStarted);
    status.initState = "ready";
    const activeValidator = usingValidator ? getLoadedValidator() : null;
    status.activeBackend = activeValidator?.activeBackend ?? backend;
    status.available = true;
    status.downloadStatus = "cached";
    status.validatorLoaded = usingValidator;
    status.cacheStatus = activeValidator
      ? activeValidator.cacheHit
        ? "hit"
        : "miss"
      : status.initMs != null && status.initMs < 250
        ? "hit"
        : "miss";

    loaded = {
      modelId: options.modelId,
      backend,
      dtype: options.dtype,
      tokenizer,
      model,
      validator: usingValidator,
      status,
    };
    return loaded;
  })();

  try {
    const runtime = await loading;
    options.onProgress?.(runtime.status);
    return runtime.status;
  } catch (error) {
    status.initState = "failed";
    status.downloadStatus = "failed";
    status.available = false;
    status.error = error instanceof Error ? error.message : String(error);
    status.fallback = true;
    status.fallbackReason = status.error;
    options.onProgress?.(status);
    throw error;
  } finally {
    loading = null;
  }
}

export async function runMaskedInference(options: {
  maskedText: string;
  candidates: string[];
  topK?: number;
  contextWindowTokens?: number | null;
  multiTokenBudget?: number;
  inputStrategy?: MlmInputStrategy;
  sentence?: string;
  targetFrom?: number;
  targetTo?: number;
}): Promise<MlmInferenceResult> {
  if (!loaded) throw new Error("Masked language model is not initialized.");
  const runtime = loaded;
  const started = now();
  const tokenizeStarted = now();
  const strategy = options.inputStrategy ?? "mask";
  const limitations: string[] = [];
  if (
    strategy !== "mask" &&
    (options.sentence == null ||
      options.targetFrom == null ||
      options.targetTo == null)
  ) {
    throw new Error(
      "Target-aware inference requires the original sentence and target offsets.",
    );
  }

  let workingSentence = options.sentence ?? options.maskedText;
  let workingMasked = options.maskedText;
  let workingFrom = options.targetFrom ?? 0;
  let workingTo = options.targetTo ?? workingFrom;
  const maskSpan = spanInSentence(
    workingMasked,
    "[MASK]",
    workingFrom,
    workingFrom + "[MASK]".length,
  );
  let maskFrom = maskSpan.from;
  let maskTo = maskSpan.to;

  let boundedTruncated = false;
  if (
    options.contextWindowTokens != null &&
    options.contextWindowTokens > 0 &&
    options.sentence != null &&
    options.targetFrom != null &&
    options.targetTo != null
  ) {
    const bounded = buildBoundedContext({
      sentence: workingSentence,
      from: workingFrom,
      to: workingTo,
      maxTokens: options.contextWindowTokens,
      mode: "centered",
      countTokens: (piece) => encodePlain(runtime.tokenizer, piece).length,
    });
    workingSentence = bounded.sentence;
    workingFrom = bounded.from;
    workingTo = bounded.to;
    workingMasked = `${bounded.sentence.slice(0, bounded.from)}[MASK]${bounded.sentence.slice(bounded.to)}`;
    maskFrom = bounded.from;
    maskTo = bounded.from + "[MASK]".length;
    boundedTruncated = bounded.truncated;
    if (bounded.truncated) {
      limitations.push(`context-window-centered-${options.contextWindowTokens}`);
    }
  }

  const texts = buildModelInputTexts({
    strategy,
    sentence: workingSentence,
    maskedSentence: workingMasked,
  });
  const textUsesMask = strategy === "mask" || strategy === "concat";
  const fitted = shrinkToLimit({
    tokenizer: runtime.tokenizer,
    text: texts.text,
    textPair: texts.textPair,
    textFrom: textUsesMask ? maskFrom : workingFrom,
    textTo: textUsesMask ? maskTo : workingTo,
    pairFrom: strategy === "duplicate" ? maskFrom : workingFrom,
    pairTo: strategy === "duplicate" ? maskTo : workingTo,
    maxLength: maxSequenceLength(runtime),
  });
  if (fitted.truncated) limitations.push("truncated-to-max-length");
  if (fitted.encoded.ids.length > maxSequenceLength(runtime)) {
    throw new Error("Input exceeds the model sequence length after truncation.");
  }

  const ids = fitted.encoded.ids;
  const attentionMask =
    fitted.encoded.attentionMask.length === ids.length
      ? fitted.encoded.attentionMask
      : ids.map(() => 1);
  const tokenTypeIds = usesTokenTypeIds(runtime)
    ? (fitted.encoded.tokenTypeIds ?? ids.map(() => 0))
    : null;

  const targetSurface =
    options.sentence != null && options.targetFrom != null && options.targetTo != null
      ? options.sentence.slice(options.targetFrom, options.targetTo)
      : "";
  const targetTokenIds = targetSurface
    ? encodePlain(runtime.tokenizer, targetSurface)
    : [];
  const targetAlignment =
    strategy === "keep"
      ? alignTarget(
          runtime.tokenizer,
          fitted.text,
          fitted.textFrom,
          fitted.textTo,
        )
      : {
          ok: targetTokenIds.length > 0,
          start: -1,
          tokenIds: targetTokenIds,
          reason: targetTokenIds.length > 0 ? null : "target-offsets-unavailable",
        };

  const maskId = runtime.tokenizer.mask_token_id;
  let predictionIndex = -1;
  if (texts.prediction === "mask") {
    if (maskId == null) throw new Error("Tokenizer is missing a mask token.");
    const found = findUniqueTokenIndex(ids, maskId);
    if (found === -2) {
      throw new Error("Model input contains more than one mask token.");
    }
    if (found < 0) {
      throw new Error("Masked input does not contain the model mask token.");
    }
    predictionIndex = found;
  } else {
    if (!targetAlignment.ok) {
      throw new Error(
        `Unable to locate the keep-target prediction position: ${targetAlignment.reason}.`,
      );
    }
    predictionIndex = targetAlignment.start;
  }

  const targetTokenCount = targetAlignment.ok ? targetAlignment.tokenIds.length : 0;
  if (!targetAlignment.ok && options.sentence != null) {
    limitations.push(targetAlignment.reason ?? "token-alignment-mismatch");
  } else if (targetTokenCount > 1) {
    limitations.push(
      strategy === "keep"
        ? "multi-token-target-first-position"
        : "multi-token-target-single-mask",
    );
  }

  const tokens = ids.map(
    (id) => decodeToken(runtime.tokenizer, id) || String(id),
  );
  const tokenizeMs = now() - tokenizeStarted;

  const inferStarted = now();
  const maskLogits = await forwardMaskLogits(
    runtime,
    ids,
    attentionMask,
    tokenTypeIds,
    predictionIndex,
  );
  if (!maskLogits || maskLogits.length === 0) {
    throw new Error("Unable to read prediction logits.");
  }
  const inferMs = now() - inferStarted;

  const logZ = logSumExp(maskLogits);
  const originalTokenId = targetAlignment.ok ? targetAlignment.tokenIds[0] : null;
  const originalTarget =
    originalTokenId == null
      ? null
      : {
          token: decodeToken(runtime.tokenizer, originalTokenId),
          tokenId: originalTokenId,
          probability: Math.exp(logSoftmax(maskLogits, originalTokenId, logZ)),
          rank: rankFromLogits(maskLogits, originalTokenId),
          copyAtRank1: rankFromLogits(maskLogits, originalTokenId) === 1,
        };

  const topK = options.topK ?? 50;
  const predictions: MlmPrediction[] = topKFromLogits(maskLogits, topK, logZ).map(
    (item) => ({
      token: decodeToken(runtime.tokenizer, item.tokenId),
      tokenId: item.tokenId,
      logit: item.logit,
      probability: item.probability,
    }),
  );

  const scoreStarted = now();
  const unique = [
    ...new Set(options.candidates.map((item) => item.trim()).filter(Boolean)),
  ];
  const candidateScores: MlmCandidateScore[] = [];
  const extraForwards = 0;

  // Rank every candidate from the original mask distribution using its first
  // token. Naive pseudo-log-likelihood is retained only as an optional diagnostic
  // because later WordPiece fragments are often trivial to predict and are not
  // comparable to single-token mask probabilities.
  for (const surface of unique) {
    const tokenIds = encodeIds(runtime.tokenizer, surface, false);
    const tokens = tokenIds.map((id) => decodeToken(runtime.tokenizer, id));
    if (tokenIds.length === 0) {
      candidateScores.push({
        surface,
        tokenIds,
        tokens,
        method: "unscored-unknown",
        logit: null,
        logProbability: null,
        meanLogProbability: null,
        comparableScore: null,
        exclusion: "tokenization-failed",
      });
      continue;
    }
    const tokenId = tokenIds[0]!;
    const logProbability = logSoftmax(maskLogits, tokenId, logZ);
    candidateScores.push({
      surface,
      tokenIds,
      tokens,
      method: tokenIds.length === 1 ? "single-token-logit" : "first-token-approx",
      logit: maskLogits[tokenId] ?? null,
      logProbability,
      meanLogProbability: logProbability,
      comparableScore: logProbability,
      exclusion: null,
    });
  }
  void options.multiTokenBudget;

  const constructedInput = fitted.textPair
    ? `${fitted.text} [SEP] ${fitted.textPair}`
    : fitted.text;

  return {
    maskedText: constructedInput,
    constructedInput,
    inputStrategy: strategy,
    inputIds: ids,
    tokenTypeIds,
    tokens,
    tokenCount: ids.length,
    maskIndex: predictionIndex,
    predictionIndex,
    contextWindowTokens: options.contextWindowTokens ?? null,
    truncated: fitted.truncated || boundedTruncated,
    targetTokenCount: targetAlignment.tokenIds.length,
    limitations,
    originalTarget,
    predictions,
    candidateScores,
    timing: {
      tokenizeMs: roundMs(tokenizeMs),
      inferMs: roundMs(inferMs),
      scoreMs: roundMs(now() - scoreStarted),
      extraForwards,
      totalMs: roundMs(now() - started),
    },
  };
}

export async function runContextualValidation(options: {
  sentence: string;
  targetFrom: number;
  targetTo: number;
  candidates: string[];
  batchSize?: number;
  contextWindowTokens?: number | null;
}) {
  if (!loaded?.validator || !getLoadedValidator()) {
    throw new Error(
      "Contextual validation is unavailable because the validator graph is not loaded.",
    );
  }
  let sentence = options.sentence;
  let targetFrom = options.targetFrom;
  let targetTo = options.targetTo;
  if (options.contextWindowTokens != null && options.contextWindowTokens > 0) {
    const bounded = buildBoundedContext({
      sentence,
      from: targetFrom,
      to: targetTo,
      maxTokens: options.contextWindowTokens,
      mode: "centered",
      countTokens: (piece) => encodePlain(loaded!.tokenizer, piece).length,
    });
    sentence = bounded.sentence;
    targetFrom = bounded.from;
    targetTo = bounded.to;
  }
  return runValidatorContextualValidation({
    sentence,
    targetFrom,
    targetTo,
    candidates: options.candidates,
    batchSize: options.batchSize,
  });
}

export async function runStaticEmbeddings(tokenIds: number[]) {
  if (!loaded?.validator || !getLoadedValidator()) {
    throw new Error(
      "Static graph embeddings are unavailable because the validator graph is not loaded.",
    );
  }
  return runValidatorStaticEmbeddings(tokenIds);
}
