import { getThesaurusConfig } from "./config.ts";
import type { MlmWorkerRequest, MlmWorkerResponse } from "./protocol.ts";
import type {
  ExperimentConfig,
  MlmInferenceResult,
  MlmStatus,
} from "./types.ts";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

let worker: Worker | null = null;
let generation = 0;
let status: MlmStatus | null = null;
const pending = new Map<string, Pending>();
const statusListeners = new Set<(status: MlmStatus) => void>();

function requestId() {
  return `mlm-${Math.random().toString(16).slice(2)}-${Date.now()}`;
}

function emit(next: MlmStatus) {
  status = next;
  for (const listener of statusListeners) listener(next);
}

function ensureWorker() {
  if (worker) return worker;
  const instance = new Worker(
    new URL("./inference.worker.ts", import.meta.url),
  );
  worker = instance;
  instance.addEventListener(
    "message",
    (event: MessageEvent<MlmWorkerResponse>) => {
      const message = event.data;
      if (message.type === "status") {
        emit(message.status);
        if (message.requestId)
          pending.get(message.requestId)?.resolve(message.status);
        return;
      }
      if (message.type === "ready") {
        emit(message.status);
        pending.get(message.requestId)?.resolve(message.status);
        pending.delete(message.requestId);
        return;
      }
      if (
        message.type === "result" ||
        message.type === "validation" ||
        message.type === "embeddings"
      ) {
        pending.get(message.requestId)?.resolve(message);
        pending.delete(message.requestId);
        return;
      }
      if (message.type === "error") {
        if (message.status) emit(message.status);
        pending.get(message.requestId)?.reject(new Error(message.error));
        pending.delete(message.requestId);
      }
    },
  );
  instance.addEventListener("error", (event) => {
    const error = new Error(event.message || "MLM worker failed");
    for (const item of pending.values()) item.reject(error);
    pending.clear();
    try {
      instance.terminate();
    } catch {
      // Ignore termination failures on an already-aborted worker.
    }
    if (worker === instance) {
      worker = null;
      status = null;
    }
  });
  return instance;
}

function send<T>(message: MlmWorkerRequest): Promise<T> {
  const instance = ensureWorker();
  return new Promise<T>((resolve, reject) => {
    pending.set(message.requestId, {
      resolve: (value) => resolve(value as T),
      reject,
    });
    instance.postMessage(message);
  });
}

export function getClientMlmStatus() {
  return status;
}

export function subscribeMlmStatus(listener: (status: MlmStatus) => void) {
  statusListeners.add(listener);
  if (status) listener(status);
  return () => {
    statusListeners.delete(listener);
  };
}

export function nextInferenceGeneration() {
  generation += 1;
  return generation;
}

export function currentInferenceGeneration() {
  return generation;
}

export async function ensureMlmReady(
  override?: Partial<ExperimentConfig>,
): Promise<MlmStatus> {
  const config = { ...getThesaurusConfig(), ...override };
  if (
    status?.available &&
    status.selectedModel === config.modelId &&
    status.requestedBackend === config.backend &&
    status.quantization === config.dtype &&
    Boolean(status.validatorLoaded) ===
      Boolean(config.contextualValidation && config.modelId === "distilbert")
  ) {
    return status;
  }
  return send<MlmStatus>({
    type: "init",
    requestId: requestId(),
    modelId: config.modelId,
    backend: config.backend,
    dtype: config.dtype,
    contextualValidation: config.contextualValidation,
  });
}

export async function inferMasked(options: {
  maskedText: string;
  candidates: string[];
  generation: number;
  topK?: number;
  multiTokenBudget?: number;
  config?: Partial<ExperimentConfig>;
  inputStrategy?: ExperimentConfig["inputStrategy"];
  sentence?: string;
  targetFrom?: number;
  targetTo?: number;
}): Promise<{ result: MlmInferenceResult; workerRoundTripMs: number }> {
  const config = {
    ...getThesaurusConfig(),
    ...options.config,
  };
  const started =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const response = await send<{
    type: "result";
    generation: number;
    result: MlmInferenceResult;
  }>({
    type: "infer",
    requestId: requestId(),
    generation: options.generation,
    maskedText: options.maskedText,
    candidates: options.candidates,
    topK: options.topK ?? 50,
    contextWindowTokens: config.contextWindowTokens,
    multiTokenBudget: options.multiTokenBudget ?? 32,
    inputStrategy: options.inputStrategy ?? config.inputStrategy,
    sentence: options.sentence,
    targetFrom: options.targetFrom,
    targetTo: options.targetTo,
  });
  if (response.generation !== currentInferenceGeneration()) {
    throw new Error("Obsolete inference result discarded.");
  }
  const ended =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    result: response.result,
    workerRoundTripMs: Math.round((ended - started) * 100) / 100,
  };
}

export async function validateSubstitutes(options: {
  sentence: string;
  targetFrom: number;
  targetTo: number;
  candidates: string[];
  generation: number;
  batchSize?: number;
  contextWindowTokens?: number | null;
}): Promise<{
  result: import("./validator-runtime.ts").ContextualValidationResult;
  workerRoundTripMs: number;
}> {
  const started =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const response = await send<{
    type: "validation";
    generation: number;
    result: import("./validator-runtime.ts").ContextualValidationResult;
  }>({
    type: "validate",
    requestId: requestId(),
    generation: options.generation,
    sentence: options.sentence,
    targetFrom: options.targetFrom,
    targetTo: options.targetTo,
    candidates: options.candidates,
    batchSize: options.batchSize,
    contextWindowTokens: options.contextWindowTokens,
  });
  if (response.generation !== currentInferenceGeneration()) {
    throw new Error("Obsolete inference result discarded.");
  }
  const ended =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    result: response.result,
    workerRoundTripMs: Math.round((ended - started) * 100) / 100,
  };
}

export async function embedStaticTokens(options: {
  tokenIds: number[];
  generation: number;
}): Promise<{
  result: import("./validator-runtime.ts").StaticEmbeddingsResult;
  workerRoundTripMs: number;
}> {
  const started =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const response = await send<{
    type: "embeddings";
    generation: number;
    result: import("./validator-runtime.ts").StaticEmbeddingsResult;
  }>({
    type: "embed",
    requestId: requestId(),
    generation: options.generation,
    tokenIds: options.tokenIds,
  });
  if (response.generation !== currentInferenceGeneration()) {
    throw new Error("Obsolete inference result discarded.");
  }
  const ended =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    result: response.result,
    workerRoundTripMs: Math.round((ended - started) * 100) / 100,
  };
}

export function disposeMlmClient() {
  worker?.terminate();
  worker = null;
  status = null;
  pending.clear();
}
