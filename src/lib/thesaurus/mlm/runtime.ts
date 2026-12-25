import type * as Transformers from "@huggingface/transformers";
import type {
  PreTrainedModel,
  PreTrainedTokenizer,
  Tensor as TransformersTensor,
} from "@huggingface/transformers";

import { mlmModelSpec } from "./catalog.ts";
import { logSoftmax, topKFromLogits } from "./score.ts";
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
  model: PreTrainedModel;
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

async function forwardLogits(
  runtime: LoadedRuntime,
  inputIds: number[],
): Promise<{ logits: number[][]; tokenIds: number[] }> {
  const outputs = (await runtime.model({
    input_ids: int64Tensor(inputIds),
    attention_mask: int64Tensor(inputIds.map(() => 1)),
  })) as { logits?: { dims: number[]; data: ArrayLike<number> } };
  const logits = outputs.logits;
  if (!logits?.dims || !logits.data) {
    throw new Error("Masked language model did not return logits.");
  }
  const seq = logits.dims[1] ?? 0;
  const rows: number[][] = [];
  for (let i = 0; i < seq; i += 1) rows.push(logitsAt(logits, i));
  return { logits: rows, tokenIds: inputIds };
}

function applyContextWindow(
  tokenizer: PreTrainedTokenizer,
  maskedText: string,
  windowTokens: number | null,
) {
  const ids = encodeIds(tokenizer, maskedText, true);
  if (windowTokens == null || windowTokens <= 0) {
    return { text: maskedText, ids };
  }
  const maskId = tokenizer.mask_token_id;
  const maskIndex = ids.indexOf(maskId ?? -1);
  if (maskIndex < 0) return { text: maskedText, ids };
  const start = Math.max(1, maskIndex - windowTokens);
  const end = Math.min(ids.length - 1, maskIndex + windowTokens + 1);
  const sliced = [ids[0]!, ...ids.slice(start, end), ids[ids.length - 1]!];
  return {
    text: tokenizer.decode(sliced, { skip_special_tokens: false }),
    ids: sliced,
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
}

export async function loadMlmRuntime(options: {
  modelId: MlmModelId;
  backend: MlmBackend;
  dtype: MlmDtype;
  onProgress?: (status: MlmStatus) => void;
}): Promise<MlmStatus> {
  await configureMlmEnvironment();
  if (
    loaded &&
    loaded.modelId === options.modelId &&
    loaded.backend === options.backend &&
    loaded.dtype === options.dtype
  ) {
    return loaded.status;
  }
  if (loading) await loading;
  if (
    loaded &&
    loaded.modelId === options.modelId &&
    loaded.backend === options.backend &&
    loaded.dtype === options.dtype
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
      const tokenizer = await AutoTokenizer.from_pretrained(spec.localId);
      const model = await AutoModelForMaskedLM.from_pretrained(spec.localId, {
        dtype: options.dtype,
        device: inBrowserLike() ? device : "cpu",
      });
      return { tokenizer, model };
    };

    let tokenizer: PreTrainedTokenizer;
    let model: PreTrainedModel;
    try {
      ({ tokenizer, model } = await loadOnce(backend));
    } catch (error) {
      if (backend === "webgpu") {
        backend = "wasm";
        status.fallback = true;
        status.fallbackReason = `WebGPU initialization failed; using WASM. ${
          error instanceof Error ? error.message : String(error)
        }`;
        ({ tokenizer, model } = await loadOnce("wasm"));
      } else {
        throw error;
      }
    }

    const architectures = (
      model.config as { architectures?: string[] } | undefined
    )?.architectures;
    if (!architectures?.some((name) => /MaskedLM/i.test(name))) {
      throw new Error(
        `${spec.label} is missing a masked language modeling head (${String(
          architectures ?? "unknown architecture",
        )}).`,
      );
    }

    status.initMs = roundMs(now() - started);
    status.initState = "warming";
    status.downloadStatus = "ready";
    options.onProgress?.(status);

    const warmStarted = now();
    const warm = tokenizer("The goal of life is [MASK].");
    await model(warm);
    status.warmupMs = roundMs(now() - warmStarted);
    status.initState = "ready";
    status.activeBackend = backend;
    status.available = true;
    status.downloadStatus = "cached";

    loaded = {
      modelId: options.modelId,
      backend,
      dtype: options.dtype,
      tokenizer,
      model,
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
}): Promise<MlmInferenceResult> {
  if (!loaded) throw new Error("Masked language model is not initialized.");
  const runtime = loaded;
  const started = now();
  const tokenizeStarted = now();
  const windowed = applyContextWindow(
    runtime.tokenizer,
    options.maskedText,
    options.contextWindowTokens ?? null,
  );
  const ids = windowed.ids;
  const maskId = runtime.tokenizer.mask_token_id;
  const maskIndex = ids.indexOf(maskId ?? -1);
  if (maskIndex < 0) {
    throw new Error("Masked input does not contain the model mask token.");
  }
  const tokens = ids.map(
    (id) => decodeToken(runtime.tokenizer, id) || String(id),
  );
  const tokenizeMs = now() - tokenizeStarted;

  const inferStarted = now();
  const first = await forwardLogits(runtime, ids);
  const maskLogits = first.logits[maskIndex];
  if (!maskLogits) throw new Error("Unable to read mask logits.");
  const inferMs = now() - inferStarted;

  const topK = options.topK ?? 50;
  const predictions: MlmPrediction[] = topKFromLogits(maskLogits, topK).map(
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
    const logProbability = logSoftmax(maskLogits, tokenId);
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

  return {
    maskedText: windowed.text,
    inputIds: ids,
    tokens,
    tokenCount: ids.length,
    maskIndex,
    contextWindowTokens: options.contextWindowTokens ?? null,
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
