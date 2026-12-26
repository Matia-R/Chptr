import type { PreTrainedTokenizer } from "@huggingface/transformers";

import { THESAURUS_UPSTREAM_MODEL } from "./assets.ts";
import { buildBoundedContext } from "./context-window.ts";
import {
  alignSpanTokens,
  buildModelInputTexts,
  findUniqueTokenIndex,
} from "./input-strategy.ts";
import {
  logSoftmax,
  logSumExp,
  rankFromLogits,
  topKFromLogits,
} from "./score.ts";
import type {
  MlmBackend,
  MlmCandidateScore,
  MlmDtype,
  MlmInferenceResult,
  MlmInputStrategy,
  MlmModelId,
  MlmPrediction,
  MlmStatus,
} from "./types.ts";
import {
  disposeValidatorRuntime,
  getLoadedValidator,
  loadValidatorRuntime,
  runContextualValidation as runValidatorContextualBatch,
  runValidatorMaskLogits,
  runValidatorStaticEmbeddings,
  type ContextualValidationResult,
  type StaticEmbeddingsResult,
} from "./validator-runtime.ts";

type LoadedRuntime = {
  modelId: MlmModelId;
  backend: MlmBackend;
  dtype: MlmDtype;
  tokenizer: PreTrainedTokenizer;
  status: MlmStatus;
};

const DISTILBERT_MAX_SEQUENCE_LENGTH = 512;

let loaded: LoadedRuntime | null = null;
let loading: Promise<LoadedRuntime> | null = null;
let currentStatus: MlmStatus = emptyStatus("distilbert", "q8", "webgpu");

function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function roundMs(value: number) {
  return Math.round(value * 100) / 100;
}

function webgpuSupported() {
  return typeof navigator !== "undefined" && "gpu" in navigator;
}

function emptyStatus(
  modelId: MlmModelId,
  dtype: MlmDtype,
  backend: MlmBackend,
): MlmStatus {
  return {
    selectedModel: modelId,
    modelLabel: "DistilBERT",
    version: THESAURUS_UPSTREAM_MODEL.id,
    quantization: dtype,
    requestedBackend: backend,
    activeBackend: null,
    downloadStatus: "idle",
    initState: "idle",
    assetBytes: null,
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
  const data = (value as { data?: ArrayLike<number | bigint> } | undefined)
    ?.data;
  if (!data) return [];
  const out: number[] = [];
  for (const item of Array.from(data)) {
    out.push(Number(item));
  }
  return out;
}

function encodeIds(
  tokenizer: PreTrainedTokenizer,
  text: string,
  addSpecialTokens: boolean,
): number[] {
  const encoded = tokenizer(text, {
    add_special_tokens: addSpecialTokens,
    truncation: false,
  });
  return tensorIds(encoded.input_ids);
}

function encodeSequence(
  tokenizer: PreTrainedTokenizer,
  text: string,
  textPair: string | null,
): { ids: number[]; attentionMask: number[] } {
  const encoded =
    textPair == null
      ? tokenizer(text, { add_special_tokens: true, truncation: false })
      : tokenizer(text, {
          text_pair: textPair,
          add_special_tokens: true,
          truncation: false,
        });
  return {
    ids: tensorIds(encoded.input_ids),
    attentionMask: tensorIds(encoded.attention_mask),
  };
}

function decodeToken(tokenizer: PreTrainedTokenizer, tokenId: number): string {
  const decoded = tokenizer.decode([tokenId], {
    skip_special_tokens: false,
    clean_up_tokenization_spaces: false,
  });
  return decoded.trim();
}

function spanInSentence(
  sentence: string,
  needle: string,
  fallbackFrom: number,
  fallbackTo: number,
) {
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
    leftIds: encodeIds(tokenizer, sentence.slice(0, from), false),
    spanIds: encodeIds(tokenizer, sentence.slice(from, to), false),
    rightIds: encodeIds(tokenizer, sentence.slice(to), false),
  });
}

function windowSentence(
  sentence: string,
  from: number,
  to: number,
  radius: number,
): { sentence: string; from: number; to: number } {
  const start = Math.max(0, from - radius);
  const end = Math.min(sentence.length, to + radius);
  return {
    sentence: sentence.slice(start, end),
    from: from - start,
    to: to - start,
  };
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
  return currentStatus;
}

export async function disposeMlmRuntime() {
  loaded = null;
  loading = null;
  currentStatus = emptyStatus("distilbert", "q8", "webgpu");
  await disposeValidatorRuntime();
}

export async function loadMlmRuntime(options: {
  modelId: MlmModelId;
  backend: MlmBackend;
  dtype: MlmDtype;
  contextualValidation?: boolean;
  onProgress?: (status: MlmStatus) => void;
}): Promise<MlmStatus> {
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
  const status = emptyStatus(options.modelId, options.dtype, options.backend);
  status.initState = "initializing";
  status.downloadStatus = "loading";
  currentStatus = status;
  options.onProgress?.(status);

  const started = now();
  loading = (async () => {
    let backend = options.backend;
    if (backend === "webgpu" && !webgpuSupported()) {
      backend = "wasm";
      status.fallback = true;
      status.fallbackReason = "WebGPU is unavailable; using WASM.";
    }

    const validator = await loadValidatorRuntime({
      backend,
      dtype: options.dtype,
    });
    status.assetBytes =
      validator.assetBytes + THESAURUS_UPSTREAM_MODEL.tokenizerBytes;
    if (validator.fallbackReason) {
      status.fallback = true;
      status.fallbackReason = validator.fallbackReason;
    }

    status.initMs = roundMs(now() - started);
    status.initState = "warming";
    status.downloadStatus = "ready";
    options.onProgress?.(status);

    const warmStarted = now();
    const warm = validator.tokenizer("The goal of life is [MASK].");
    const ids = tensorIds(warm.input_ids);
    const attentionMask = tensorIds(warm.attention_mask);
    const maskIdx = Math.max(
      0,
      ids.indexOf(validator.tokenizer.mask_token_id ?? 103),
    );
    await runValidatorMaskLogits({
      inputIds: ids,
      attentionMask:
        attentionMask.length === ids.length ? attentionMask : ids.map(() => 1),
      maskIndex: maskIdx,
    });
    status.warmupMs = roundMs(now() - warmStarted);
    status.initState = "ready";
    status.activeBackend = validator.activeBackend;
    status.available = true;
    status.downloadStatus = "cached";
    status.validatorLoaded = true;
    status.cacheStatus = validator.cacheHit ? "hit" : "miss";

    loaded = {
      modelId: options.modelId,
      backend: options.backend,
      dtype: options.dtype,
      tokenizer: validator.tokenizer,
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
    currentStatus = status;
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
  if (!loaded) throw new Error("Contextual thesaurus model is not initialized.");
  const runtime = loaded;
  const started = now();
  const tokenizeStarted = now();
  const strategy = options.inputStrategy ?? "concat";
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
      countTokens: (piece) => encodeIds(runtime.tokenizer, piece, false).length,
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
    maxLength: DISTILBERT_MAX_SEQUENCE_LENGTH,
  });
  if (fitted.truncated) limitations.push("truncated-to-max-length");
  if (fitted.encoded.ids.length > DISTILBERT_MAX_SEQUENCE_LENGTH) {
    throw new Error("Input exceeds the model sequence length after truncation.");
  }

  const ids = fitted.encoded.ids;
  const attentionMask =
    fitted.encoded.attentionMask.length === ids.length
      ? fitted.encoded.attentionMask
      : ids.map(() => 1);

  const targetSurface =
    options.sentence != null &&
    options.targetFrom != null &&
    options.targetTo != null
      ? options.sentence.slice(options.targetFrom, options.targetTo)
      : "";
  const targetTokenIds = targetSurface
    ? encodeIds(runtime.tokenizer, targetSurface, false)
    : [];
  const targetAlignment =
    strategy === "keep"
      ? alignTarget(runtime.tokenizer, fitted.text, fitted.textFrom, fitted.textTo)
      : {
          ok: targetTokenIds.length > 0,
          start: -1,
          tokenIds: targetTokenIds,
          reason:
            targetTokenIds.length > 0 ? null : "target-offsets-unavailable",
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

  const targetTokenCount = targetAlignment.ok
    ? targetAlignment.tokenIds.length
    : 0;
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
  const maskLogits = await runValidatorMaskLogits({
    inputIds: ids,
    attentionMask,
    maskIndex: predictionIndex,
  });
  if (!maskLogits || maskLogits.length === 0) {
    throw new Error("Unable to read prediction logits.");
  }
  const inferMs = now() - inferStarted;

  const logZ = logSumExp(maskLogits);
  const originalTokenId = targetAlignment.ok
    ? targetAlignment.tokenIds[0]
    : null;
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
  const predictions: MlmPrediction[] = topKFromLogits(
    maskLogits,
    topK,
    logZ,
  ).map((item) => ({
    token: decodeToken(runtime.tokenizer, item.tokenId),
    tokenId: item.tokenId,
    logit: item.logit,
    probability: item.probability,
  }));

  const scoreStarted = now();
  const unique = [
    ...new Set(options.candidates.map((item) => item.trim()).filter(Boolean)),
  ];
  const candidateScores: MlmCandidateScore[] = [];

  for (const surface of unique) {
    const tokenIds = encodeIds(runtime.tokenizer, surface, false);
    const candTokens = tokenIds.map((id) => decodeToken(runtime.tokenizer, id));
    if (tokenIds.length === 0) {
      candidateScores.push({
        surface,
        tokenIds,
        tokens: candTokens,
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
      tokens: candTokens,
      method:
        tokenIds.length === 1 ? "single-token-logit" : "first-token-approx",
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
    tokenTypeIds: null,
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
      extraForwards: 0,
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
}): Promise<ContextualValidationResult> {
  if (!loaded || !getLoadedValidator()) {
    throw new Error("Contextual validator is not initialized.");
  }
  let sentence = options.sentence;
  let targetFrom = options.targetFrom;
  let targetTo = options.targetTo;
  if (
    options.contextWindowTokens != null &&
    options.contextWindowTokens > 0
  ) {
    const bounded = buildBoundedContext({
      sentence,
      from: targetFrom,
      to: targetTo,
      maxTokens: Math.min(
        options.contextWindowTokens,
        DISTILBERT_MAX_SEQUENCE_LENGTH - 2,
      ),
      mode: "centered",
      countTokens: (piece) => encodeIds(loaded!.tokenizer, piece, false).length,
    });
    sentence = bounded.sentence;
    targetFrom = bounded.from;
    targetTo = bounded.to;
  } else {
    const fitted = shrinkToLimit({
      tokenizer: loaded.tokenizer,
      text: sentence,
      textPair: null,
      textFrom: targetFrom,
      textTo: targetTo,
      pairFrom: 0,
      pairTo: 0,
      maxLength: DISTILBERT_MAX_SEQUENCE_LENGTH,
    });
    sentence = fitted.text;
    targetFrom = fitted.textFrom;
    targetTo = fitted.textTo;
  }
  return runValidatorContextualBatch({
    sentence,
    targetFrom,
    targetTo,
    candidates: options.candidates,
    batchSize: options.batchSize ?? 12,
  });
}

export async function runStaticEmbeddings(
  tokenIds: number[],
): Promise<StaticEmbeddingsResult> {
  if (!loaded || !getLoadedValidator()) {
    throw new Error("Contextual validator is not initialized.");
  }
  return runValidatorStaticEmbeddings(tokenIds);
}
