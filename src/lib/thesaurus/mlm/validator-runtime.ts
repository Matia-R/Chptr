import type { PreTrainedTokenizer } from "@huggingface/transformers";

import {
  THESAURUS_MODEL_ARTIFACTS,
  THESAURUS_MODEL_CACHE_NAME,
  THESAURUS_UPSTREAM_MODEL,
  resolveMlmAssetUrl,
  resolveWasmBasePath,
} from "./assets.ts";
import { cosineSimilarity, substituteSentence } from "./contextual.ts";
import { alignSpanTokens } from "./input-strategy.ts";
import type { MlmBackend, MlmDtype } from "./types.ts";

type OrtModule = typeof import("onnxruntime-web");
type OrtSession = import("onnxruntime-web").InferenceSession;
type OrtTensor = import("onnxruntime-web").Tensor;

export type LoadedValidator = {
  tokenizer: PreTrainedTokenizer;
  session: OrtSession;
  backend: MlmBackend;
  activeBackend: MlmBackend;
  fallbackReason: string | null;
  dtype: MlmDtype;
  padTokenId: number;
  assetBytes: number;
  modelVariant: "q4fp16" | "q8";
  cacheHit: boolean;
  probeSummary: string;
};

export type ContextualCandidateScore = {
  surface: string;
  substitutedSentence: string;
  targetLast: number | null;
  targetTop4: number | null;
  originalTokens: number;
  candidateTokens: number;
  originalAggregation: "single" | "mean-wordpiece" | "missing";
  candidateAggregation: "single" | "mean-wordpiece" | "missing";
};

export type ContextualValidationResult = {
  scores: ContextualCandidateScore[];
  timing: {
    tokenizeMs: number;
    inferMs: number;
    scoreMs: number;
    totalMs: number;
    sequences: number;
    batches: number;
    batchSize: number;
    inputTokens: number;
  };
};

export type StaticEmbeddingsResult = {
  ids: number[];
  values: Float32Array;
  hiddenSize: number;
  timingMs: number;
};

const VALIDATOR_Q8_REL_PATH = THESAURUS_MODEL_ARTIFACTS.q8.relativePath;
const VALIDATOR_Q4_FP16_REL_PATH = THESAURUS_MODEL_ARTIFACTS.q4fp16.relativePath;
const TOKENIZER_ID = THESAURUS_UPSTREAM_MODEL.tokenizerId;
const CACHE_NAME = THESAURUS_MODEL_CACHE_NAME;
const VALIDATOR_MAX_SEQUENCE_LENGTH = 512;

let ortModule: OrtModule | null = null;
let validator: LoadedValidator | null = null;

function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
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

function resolveUrl(relativePath: string) {
  if (!inBrowserLike()) return `public/mlm/${relativePath.replace(/^\/+/, "")}`;
  return resolveMlmAssetUrl(relativePath, { origin: browserOrigin() });
}

async function loadOrt(): Promise<OrtModule> {
  if (ortModule) return ortModule;
  // Browser and worker builds must stay on onnxruntime-web. Importing
  // onnxruntime-node pulls native bindings into the Next client bundle.
  ortModule = await import("onnxruntime-web");
  if (inBrowserLike()) {
    ortModule.env.wasm.wasmPaths = resolveWasmBasePath({
      origin: browserOrigin(),
    });
  }
  return ortModule;
}

type FetchedModelBuffer = {
  buffer: Uint8Array;
  cacheHit: boolean;
  commitCache: () => Promise<void>;
  evictCache: () => Promise<void>;
};

const noopAsync = (): Promise<void> => Promise.resolve();

async function fetchModelBuffer(
  relativePath: string,
  options?: { bypassCache?: boolean },
): Promise<FetchedModelBuffer> {
  if (!inBrowserLike()) {
    const specifier = "node:fs";
    const { readFileSync } = (await import(
      /* webpackIgnore: true */ specifier
    )) as { readFileSync: (filePath: string) => Uint8Array };
    return {
      buffer: new Uint8Array(readFileSync(resolveUrl(relativePath))),
      cacheHit: true,
      commitCache: noopAsync,
      evictCache: noopAsync,
    };
  }
  const url = resolveUrl(relativePath);
  const canUseCache = typeof caches !== "undefined";
  const evictCache = async () => {
    if (!canUseCache) return;
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.delete(url);
    } catch {
      // Ignore cache eviction errors.
    }
  };
  if (canUseCache && !options?.bypassCache) {
    try {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        return {
          buffer: new Uint8Array(await cached.arrayBuffer()),
          cacheHit: true,
          commitCache: noopAsync,
          evictCache,
        };
      }
    } catch {
      // Fall through to network fetch.
    }
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Validator model is unavailable at ${url}.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const commitCache = async () => {
    if (!canUseCache) return;
    try {
      const cache = await caches.open(CACHE_NAME);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      await cache.put(
        url,
        new Response(copy, {
          headers: { "Content-Type": "application/octet-stream" },
        }),
      );
    } catch {
      // Ignore quota failures; inference still proceeds from memory.
    }
  };
  return {
    buffer: bytes,
    cacheHit: false,
    commitCache,
    evictCache,
  };
}

async function loadVerifiedModelBuffer<T>(
  relativePath: string,
  verifyAndCreate: (buffer: Uint8Array) => Promise<T>,
): Promise<{ value: T; assetBytes: number; cacheHit: boolean }> {
  let evictedCachedEntry = false;
  const attempt = async (bypassCache: boolean) => {
    const loadedBuf = await fetchModelBuffer(relativePath, { bypassCache });
    try {
      const value = await verifyAndCreate(loadedBuf.buffer);
      if (!loadedBuf.cacheHit) {
        void loadedBuf.commitCache().catch(() => {
          // Ignore cache write failures after verified load.
        });
      }
      return {
        value,
        assetBytes: loadedBuf.buffer.byteLength,
        cacheHit: loadedBuf.cacheHit,
      };
    } catch (error) {
      if (loadedBuf.cacheHit && !bypassCache) {
        evictedCachedEntry = true;
        await loadedBuf.evictCache();
      }
      throw error;
    }
  };

  try {
    return await attempt(false);
  } catch (error) {
    if (!evictedCachedEntry) throw error;
    // Retry once from network after evicting a rejected browser cache entry.
    return attempt(true);
  }
}

function tensorIds(value: unknown): number[] {
  if (!value || typeof value !== "object") return [];
  const tensor = value as {
    data?: ArrayLike<number | bigint>;
    tolist?: () => unknown;
  };
  if (typeof tensor.tolist === "function") {
    const listed: unknown = tensor.tolist();
    const row: unknown = Array.isArray(listed) ? listed[0] : listed;
    if (Array.isArray(row)) return row.map((item) => Number(item));
  }
  if (tensor.data) return Array.from(tensor.data, (item) => Number(item));
  return [];
}

function encodePlain(tokenizer: PreTrainedTokenizer, text: string) {
  if (!text) return [];
  return tensorIds(tokenizer(text, { add_special_tokens: false }).input_ids);
}

function encodeSentence(tokenizer: PreTrainedTokenizer, sentence: string) {
  const encoded = tokenizer(sentence);
  const ids = tensorIds(encoded.input_ids);
  const attentionMask =
    tensorIds(encoded.attention_mask).length === ids.length
      ? tensorIds(encoded.attention_mask)
      : ids.map(() => 1);
  return { ids, attentionMask };
}

function windowAroundSpan(
  sentence: string,
  from: number,
  to: number,
  radiusChars: number,
) {
  let start = Math.max(0, from - radiusChars);
  let end = Math.min(sentence.length, to + radiusChars);
  if (start > 0) {
    const boundary = sentence.indexOf(" ", start);
    if (boundary > start && boundary < from) start = boundary + 1;
  }
  if (end < sentence.length) {
    const boundary = sentence.lastIndexOf(" ", end);
    if (boundary > to && boundary < end) end = boundary;
  }
  return {
    sentence: sentence.slice(start, end),
    from: from - start,
    to: to - start,
  };
}

function encodeBoundedSentence(
  tokenizer: PreTrainedTokenizer,
  sentence: string,
  from: number,
  to: number,
  maxLength = VALIDATOR_MAX_SEQUENCE_LENGTH,
) {
  let currentSentence = sentence;
  let currentFrom = from;
  let currentTo = to;
  let encoded = encodeSentence(tokenizer, currentSentence);
  let radius = currentSentence.length;
  while (encoded.ids.length > maxLength && radius > 1) {
    radius = Math.max(1, Math.floor(radius * 0.75));
    const windowed = windowAroundSpan(
      currentSentence,
      currentFrom,
      currentTo,
      radius,
    );
    currentSentence = windowed.sentence;
    currentFrom = windowed.from;
    currentTo = windowed.to;
    encoded = encodeSentence(tokenizer, currentSentence);
  }
  if (encoded.ids.length > maxLength) {
    throw new Error(
      `Validation sequence exceeds model limit (${encoded.ids.length} > ${maxLength} tokens).`,
    );
  }
  return {
    sentence: currentSentence,
    from: currentFrom,
    to: currentTo,
    ...encoded,
  };
}

function spanIndices(
  tokenizer: PreTrainedTokenizer,
  sentence: string,
  from: number,
  to: number,
  ids: number[],
) {
  const alignment = alignSpanTokens({
    fullIds: ids,
    leftIds: encodePlain(tokenizer, sentence.slice(0, from)),
    spanIds: encodePlain(tokenizer, sentence.slice(from, to)),
    rightIds: encodePlain(tokenizer, sentence.slice(to)),
  });
  if (!alignment.ok || alignment.start < 0) return [];
  return alignment.tokenIds.map((_, index) => alignment.start + index);
}

function aggregationOf(count: number): "single" | "mean-wordpiece" | "missing" {
  if (count <= 0) return "missing";
  return count === 1 ? "single" : "mean-wordpiece";
}

function padBatchWithSpanMask(
  rows: Array<{ ids: number[]; attentionMask: number[]; span: number[] }>,
  padTokenId: number,
) {
  const length = Math.max(...rows.map((row) => row.ids.length), 1);
  const batch = rows.length;
  const inputIds = new BigInt64Array(batch * length);
  const attentionMask = new BigInt64Array(batch * length);
  const spanMask = new Float32Array(batch * length);
  for (let b = 0; b < batch; b += 1) {
    const row = rows[b]!;
    const base = b * length;
    for (let i = 0; i < length; i += 1) {
      inputIds[base + i] = BigInt(row.ids[i] ?? padTokenId);
      attentionMask[base + i] = BigInt(row.attentionMask[i] ?? 0);
    }
    for (const tokenIndex of row.span) {
      if (tokenIndex >= 0 && tokenIndex < length) {
        spanMask[base + tokenIndex] = 1;
      }
    }
  }
  return { inputIds, attentionMask, spanMask, batch, length };
}

async function downloadTensors(result: Record<string, OrtTensor>) {
  await Promise.all(
    Object.values(result).map(async (tensor) => {
      if (tensor && typeof tensor.getData === "function") {
        await tensor.getData();
      }
    }),
  );
}

function disposeTensors(result: Record<string, OrtTensor>) {
  for (const tensor of Object.values(result)) {
    if (tensor && typeof tensor.dispose === "function") {
      try {
        tensor.dispose();
      } catch {
        // Ignore double-dispose.
      }
    }
  }
}

async function runV2MaskLogitsOnSession(
  session: OrtSession,
  inputIds: number[],
  attentionMask: number[],
  maskIndex: number,
): Promise<Float32Array> {
  const ort = await loadOrt();
  const seq = inputIds.length;
  const feeds = {
    input_ids: new ort.Tensor(
      "int64",
      BigInt64Array.from(inputIds, (id) => BigInt(id)),
      [1, seq],
    ),
    attention_mask: new ort.Tensor(
      "int64",
      BigInt64Array.from(attentionMask, (id) => BigInt(id)),
      [1, seq],
    ),
    span_mask: new ort.Tensor("float32", new Float32Array(seq), [1, seq]),
    mask_index: new ort.Tensor("int64", BigInt64Array.from([BigInt(maskIndex)]), [
      1,
    ]),
    embed_ids: new ort.Tensor("int64", new BigInt64Array(0), [0]),
    run_encoder: new ort.Tensor("bool", [true], []),
    run_mlm: new ort.Tensor("bool", [true], []),
    run_embed: new ort.Tensor("bool", [false], []),
  };
  const result = await session.run(feeds, ["mask_logits"]);
  await downloadTensors(result);
  const tensor = result.mask_logits;
  if (!tensor) {
    disposeTensors(result);
    throw new Error("Validator v2 graph did not return mask_logits.");
  }
  const copy = new Float32Array(tensor.data as ArrayLike<number>);
  disposeTensors(result);
  return copy;
}

async function runV2SpanRepresentationsOnSession(
  session: OrtSession,
  padded: ReturnType<typeof padBatchWithSpanMask>,
): Promise<{ targetLast: Float32Array; targetTop4: Float32Array }> {
  const ort = await loadOrt();
  const feeds = {
    input_ids: new ort.Tensor("int64", padded.inputIds, [
      padded.batch,
      padded.length,
    ]),
    attention_mask: new ort.Tensor("int64", padded.attentionMask, [
      padded.batch,
      padded.length,
    ]),
    span_mask: new ort.Tensor("float32", padded.spanMask, [
      padded.batch,
      padded.length,
    ]),
    mask_index: new ort.Tensor("int64", new BigInt64Array(0), [0]),
    embed_ids: new ort.Tensor("int64", new BigInt64Array(0), [0]),
    run_encoder: new ort.Tensor("bool", [true], []),
    run_mlm: new ort.Tensor("bool", [false], []),
    run_embed: new ort.Tensor("bool", [false], []),
  };
  const result = await session.run(feeds, ["target_last", "target_top4"]);
  await downloadTensors(result);
  const lastTensor = result.target_last;
  const top4Tensor = result.target_top4;
  if (!lastTensor || !top4Tensor) {
    disposeTensors(result);
    throw new Error("Validator v2 graph did not return pooled target representations.");
  }
  const targetLast = new Float32Array(lastTensor.data as ArrayLike<number>);
  const targetTop4 = new Float32Array(top4Tensor.data as ArrayLike<number>);
  disposeTensors(result);
  return { targetLast, targetTop4 };
}

async function runV2StaticEmbeddingsOnSession(
  session: OrtSession,
  ids: number[],
): Promise<Float32Array> {
  if (!ids.length) return new Float32Array(0);
  const ort = await loadOrt();
  const feeds = {
    input_ids: new ort.Tensor("int64", BigInt64Array.from([101n]), [1, 1]),
    attention_mask: new ort.Tensor("int64", BigInt64Array.from([1n]), [1, 1]),
    span_mask: new ort.Tensor("float32", new Float32Array([0]), [1, 1]),
    mask_index: new ort.Tensor("int64", new BigInt64Array(0), [0]),
    embed_ids: new ort.Tensor(
      "int64",
      BigInt64Array.from(ids, (id) => BigInt(id)),
      [ids.length],
    ),
    run_encoder: new ort.Tensor("bool", [false], []),
    run_mlm: new ort.Tensor("bool", [false], []),
    run_embed: new ort.Tensor("bool", [true], []),
  };
  const result = await session.run(feeds, ["static_embeddings"]);
  await downloadTensors(result);
  const tensor = result.static_embeddings;
  if (!tensor) {
    disposeTensors(result);
    throw new Error("Validator v2 graph did not return static_embeddings.");
  }
  const copy = new Float32Array(tensor.data as ArrayLike<number>);
  disposeTensors(result);
  return copy;
}

/**
 * Multi-probe WebGPU validation covering ConCat vocabulary logits, mixed-length
 * contextual cosine ordering, and static embedding lookup.
 */
async function verifyWebGpuSession(
  session: OrtSession,
  tokenizer: PreTrainedTokenizer,
  padTokenId: number,
): Promise<{ ok: boolean; reason: string | null; summary: string }> {
  // Probe 1: ConCat vocabulary distribution sanity on a polysemous sentence.
  const concatEncoded = tokenizer("He gave her a [MASK] response.", {
    text_pair: "He gave her a cold response.",
  });
  const ids = tensorIds(concatEncoded.input_ids);
  const mask = tensorIds(concatEncoded.attention_mask);
  const maskIdx = ids.indexOf(tokenizer.mask_token_id ?? 103);
  if (maskIdx < 0) {
    return { ok: false, reason: "Probe mask token missing.", summary: "probe-error" };
  }
  const logits = await runV2MaskLogitsOnSession(session, ids, mask, maskIdx);
  let topId = -1;
  let topVal = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < logits.length; i += 1) {
    const v = logits[i]!;
    if (!Number.isFinite(v)) {
      return {
        ok: false,
        reason: "WebGPU ConCat produced non-finite logits.",
        summary: "nan-logits",
      };
    }
    if (v > topVal) {
      topVal = v;
      topId = i;
    }
  }
  // Check top-10 contains "cold" (3147) or "chilly"/"cool"/"warm"/"icy" and non-degenerate logit
  const top10 = Array.from(logits, (v, i) => [v, i] as const)
    .sort((a, b) => b[0] - a[0])
    .slice(0, 10)
    .map(([, i]) => i);
  if (topVal < 3 || !top10.includes(3147)) {
    return {
      ok: false,
      reason: `WebGPU ConCat logits failed distribution check (top=${topId}:${topVal.toFixed(2)}).`,
      summary: `bad-concat:${topId}`,
    };
  }

  // Probe 2: Mixed-length padded batch contextual similarity (single + multi-token candidate)
  const baseSentence = "He gave her a cold response.";
  const from = baseSentence.indexOf("cold");
  const to = from + "cold".length;
  const rows = [
    { sentence: baseSentence, from, to },
    substituteSentence(baseSentence, from, to, "distant"),
    substituteSentence(baseSentence, from, to, "aloof"),
    substituteSentence(baseSentence, from, to, "bicycle"),
  ].map((item) => {
    const enc = encodeSentence(tokenizer, item.sentence);
    return {
      ...enc,
      span: spanIndices(tokenizer, item.sentence, item.from, item.to, enc.ids),
    };
  });
  const padded = padBatchWithSpanMask(rows, padTokenId);
  const { targetTop4 } = await runV2SpanRepresentationsOnSession(session, padded);
  const orig = targetTop4.subarray(0, 3072);
  const cosDistant = cosineSimilarity(orig, targetTop4.subarray(3072, 6144));
  const cosAloof = cosineSimilarity(orig, targetTop4.subarray(6144, 9216));
  const cosBicycle = cosineSimilarity(orig, targetTop4.subarray(9216, 12288));
  if (
    cosDistant == null ||
    cosAloof == null ||
    cosBicycle == null ||
    !Number.isFinite(cosDistant) ||
    !Number.isFinite(cosAloof) ||
    !Number.isFinite(cosBicycle) ||
    cosDistant <= cosBicycle ||
    cosDistant < 0.5
  ) {
    return {
      ok: false,
      reason: `WebGPU contextual cosines failed parity check (distant=${cosDistant}, aloof=${cosAloof}, bicycle=${cosBicycle}).`,
      summary: "bad-contextual",
    };
  }

  // Probe 3: Static embedding lookup from shared graph weights
  const emb = await runV2StaticEmbeddingsOnSession(session, [3147, 8401]);
  const e0 = emb.subarray(0, 768);
  const e1 = emb.subarray(768, 1536);
  const embCos = cosineSimilarity(e0, e1);
  if (embCos == null || !Number.isFinite(embCos) || embCos < 0.1 || embCos > 0.99) {
    return {
      ok: false,
      reason: `WebGPU static embedding probe failed (cos=${embCos}).`,
      summary: "bad-embed",
    };
  }

  return {
    ok: true,
    reason: null,
    summary: `ok(top=${topId}:${topVal.toFixed(1)},cos=${cosDistant.toFixed(3)}>${cosBicycle.toFixed(3)},emb=${embCos.toFixed(3)})`,
  };
}

export function getLoadedValidator() {
  return validator;
}

export async function disposeValidatorRuntime() {
  const current = validator;
  validator = null;
  if (current?.session && "release" in current.session) {
    try {
      await current.session.release();
    } catch {
      // A later load creates a fresh session.
    }
  }
}

async function loadTokenizer(): Promise<PreTrainedTokenizer> {
  const tokenizerJsonRel = `${TOKENIZER_ID}/tokenizer.json`;
  const tokenizerConfigRel = `${TOKENIZER_ID}/tokenizer_config.json`;
  const decoder = new TextDecoder("utf-8");

  const [tokenizerJsonLoaded, tokenizerConfigLoaded] = await Promise.all([
    loadVerifiedModelBuffer(tokenizerJsonRel, async (buffer) =>
      JSON.parse(decoder.decode(buffer)) as Record<string, unknown>,
    ),
    loadVerifiedModelBuffer(tokenizerConfigRel, async (buffer) =>
      JSON.parse(decoder.decode(buffer)) as Record<string, unknown>,
    ),
  ]);

  const transformers = await import("@huggingface/transformers");
  // Construct DistilBertTokenizer directly from the fetched JSON files rather
  // than calling AutoTokenizer.from_pretrained with an http(s) localModelPath:
  // @huggingface/transformers v4 skips http(s) localModelPath entries in
  // _get_file_metadata when allowRemoteModels is false.
  return new transformers.DistilBertTokenizer(
    tokenizerJsonLoaded.value,
    tokenizerConfigLoaded.value,
  );
}

export async function loadValidatorRuntime(options: {
  backend: MlmBackend;
  dtype: MlmDtype;
}): Promise<LoadedValidator> {
  if (
    validator &&
    validator.backend === options.backend &&
    validator.dtype === options.dtype
  ) {
    return validator;
  }
  await disposeValidatorRuntime();
  const tokenizer = await loadTokenizer();
  const padTokenId = tokenizer.pad_token_id ?? 0;
  const ort = await loadOrt();
  const wantsWebGpu =
    inBrowserLike() &&
    options.backend === "webgpu" &&
    typeof navigator !== "undefined" &&
    "gpu" in navigator;
  const wasmProviders = inBrowserLike() ? ["wasm"] : ["cpu"];

  let activeBackend: MlmBackend = wantsWebGpu ? "webgpu" : "wasm";
  let fallbackReason: string | null = null;
  let modelVariant: "q4fp16" | "q8" = wantsWebGpu ? "q4fp16" : "q8";
  let session: OrtSession | null = null;
  let assetBytes = 0;
  let cacheHit = false;
  let probeSummary = "wasm-direct";

  if (wantsWebGpu) {
    try {
      const loadedGpu = await loadVerifiedModelBuffer(
        VALIDATOR_Q4_FP16_REL_PATH,
        async (buffer) => {
          let gpuSession: OrtSession | null = null;
          try {
            gpuSession = await ort.InferenceSession.create(buffer, {
              executionProviders: ["webgpu"],
              preferredOutputLocation: "cpu",
            });
            const probe = await verifyWebGpuSession(
              gpuSession,
              tokenizer,
              padTokenId,
            );
            if (!probe.ok) {
              throw new Error(probe.reason ?? "WebGPU verification failed.");
            }
            const verified = gpuSession;
            gpuSession = null;
            return { session: verified, probeSummary: probe.summary };
          } finally {
            if (gpuSession && "release" in gpuSession) {
              try {
                await gpuSession.release();
              } catch {
                // Ignore session cleanup errors.
              }
            }
          }
        },
      );
      session = loadedGpu.value.session;
      assetBytes = loadedGpu.assetBytes;
      cacheHit = loadedGpu.cacheHit;
      probeSummary = loadedGpu.value.probeSummary;
    } catch (error) {
      fallbackReason = `WebGPU validator failed (${
        error instanceof Error ? error.message : String(error)
      }); using WASM fallback.`;
      activeBackend = "wasm";
      modelVariant = "q8";
    }
  }

  if (!session) {
    const loadedWasm = await loadVerifiedModelBuffer(
      VALIDATOR_Q8_REL_PATH,
      async (buffer) =>
        ort.InferenceSession.create(buffer, {
          executionProviders: wasmProviders,
          preferredOutputLocation: "cpu",
        }),
    );
    session = loadedWasm.value;
    assetBytes = loadedWasm.assetBytes;
    cacheHit = loadedWasm.cacheHit;
  }

  validator = {
    tokenizer,
    session,
    backend: options.backend,
    activeBackend,
    fallbackReason,
    dtype: options.dtype,
    padTokenId,
    assetBytes,
    modelVariant,
    cacheHit,
    probeSummary,
  };
  return validator;
}

export async function runValidatorMaskLogits(options: {
  inputIds: number[];
  attentionMask: number[];
  maskIndex: number;
}): Promise<Float32Array> {
  if (!validator) throw new Error("Contextual validator is not initialized.");
  return runV2MaskLogitsOnSession(
    validator.session,
    options.inputIds,
    options.attentionMask,
    options.maskIndex,
  );
}

export async function runValidatorStaticEmbeddings(
  ids: number[],
): Promise<StaticEmbeddingsResult> {
  if (!validator) throw new Error("Contextual validator is not initialized.");
  const started = now();
  const uniqueIds = [...new Set(ids.filter((id) => Number.isInteger(id) && id >= 0 && id < 30522))];
  const values = await runV2StaticEmbeddingsOnSession(validator.session, uniqueIds);
  return {
    ids: uniqueIds,
    values,
    hiddenSize: 768,
    timingMs: Math.round((now() - started) * 100) / 100,
  };
}

export async function runContextualValidation(options: {
  sentence: string;
  targetFrom: number;
  targetTo: number;
  candidates: string[];
  batchSize?: number;
}): Promise<ContextualValidationResult> {
  if (!validator) throw new Error("Contextual validator is not initialized.");
  const started = now();
  const tokenizeStarted = now();
  // Validator v2 supports single mixed-length padded batching with inside-graph
  // target-span pooling and 100% MLM-head bypass (run_mlm=false, mask_index=[]).
  const batchSize = Math.max(1, options.batchSize ?? 12);
  const original = encodeBoundedSentence(
    validator.tokenizer,
    options.sentence,
    options.targetFrom,
    options.targetTo,
  );
  const originalSpan = spanIndices(
    validator.tokenizer,
    original.sentence,
    original.from,
    original.to,
    original.ids,
  );
  const substituted = options.candidates.map((surface) => {
    const replaced = substituteSentence(
      options.sentence,
      options.targetFrom,
      options.targetTo,
      surface,
    );
    const encoded = encodeBoundedSentence(
      validator!.tokenizer,
      replaced.sentence,
      replaced.from,
      replaced.to,
    );
    return {
      surface,
      ...encoded,
      sentence: replaced.sentence,
      span: spanIndices(
        validator!.tokenizer,
        encoded.sentence,
        encoded.from,
        encoded.to,
        encoded.ids,
      ),
    };
  });
  const tokenizeMs = now() - tokenizeStarted;

  const inferStarted = now();
  const sequences = [
    { ids: original.ids, attentionMask: original.attentionMask, span: originalSpan },
    ...substituted.map((row) => ({
      ids: row.ids,
      attentionMask: row.attentionMask,
      span: row.span,
    })),
  ];

  const lastReps: Array<Float32Array | null> = Array.from(
    { length: sequences.length },
    () => null,
  );
  const top4Reps: Array<Float32Array | null> = Array.from(
    { length: sequences.length },
    () => null,
  );
  let batches = 0;
  let inputTokens = 0;
  let largestBatch = 1;

  for (let start = 0; start < sequences.length; start += batchSize) {
    const chunk = sequences.slice(start, start + batchSize);
    const padded = padBatchWithSpanMask(chunk, validator.padTokenId);
    inputTokens += padded.batch * padded.length;
    largestBatch = Math.max(largestBatch, padded.batch);
    const { targetLast, targetTop4 } = await runV2SpanRepresentationsOnSession(
      validator.session,
      padded,
    );
    for (let b = 0; b < padded.batch; b += 1) {
      lastReps[start + b] = targetLast.subarray(b * 768, (b + 1) * 768);
      top4Reps[start + b] = targetTop4.subarray(b * 3072, (b + 1) * 3072);
    }
    batches += 1;
  }
  const inferMs = now() - inferStarted;

  const scoreStarted = now();
  const origLast = lastReps[0] ?? null;
  const origTop4 = top4Reps[0] ?? null;
  const scores: ContextualCandidateScore[] = [];
  for (let index = 0; index < substituted.length; index += 1) {
    const candidate = substituted[index]!;
    scores.push({
      surface: candidate.surface,
      substitutedSentence: candidate.sentence,
      targetLast:
        originalSpan.length && candidate.span.length
          ? cosineSimilarity(origLast, lastReps[index + 1] ?? null)
          : null,
      targetTop4:
        originalSpan.length && candidate.span.length
          ? cosineSimilarity(origTop4, top4Reps[index + 1] ?? null)
          : null,
      originalTokens: originalSpan.length,
      candidateTokens: candidate.span.length,
      originalAggregation: aggregationOf(originalSpan.length),
      candidateAggregation: aggregationOf(candidate.span.length),
    });
  }

  return {
    scores,
    timing: {
      tokenizeMs: Math.round(tokenizeMs * 100) / 100,
      inferMs: Math.round(inferMs * 100) / 100,
      scoreMs: Math.round((now() - scoreStarted) * 100) / 100,
      totalMs: Math.round((now() - started) * 100) / 100,
      sequences: sequences.length,
      batches,
      batchSize: largestBatch,
      inputTokens,
    },
  };
}
