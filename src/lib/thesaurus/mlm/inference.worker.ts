/// <reference lib="webworker" />

import {
  disposeMlmRuntime,
  getMlmStatus,
  loadMlmRuntime,
  runContextualValidation,
  runMaskedInference,
  runStaticEmbeddings,
} from "./runtime.ts";
import type { MlmWorkerRequest, MlmWorkerResponse } from "./protocol.ts";

function post(message: MlmWorkerResponse) {
  self.postMessage(message);
}

let queue = Promise.resolve();

async function handleMessage(message: MlmWorkerRequest) {
  try {
    if (message.type === "init") {
      const status = await loadMlmRuntime({
        modelId: message.modelId,
        backend: message.backend,
        dtype: message.dtype,
        contextualValidation: message.contextualValidation,
        onProgress: (next) => post({ type: "status", status: next }),
      });
      post({ type: "ready", requestId: message.requestId, status });
      return;
    }
    if (message.type === "infer") {
      const result = await runMaskedInference({
        maskedText: message.maskedText,
        candidates: message.candidates,
        topK: message.topK,
        contextWindowTokens: message.contextWindowTokens,
        multiTokenBudget: message.multiTokenBudget,
        inputStrategy: message.inputStrategy,
        sentence: message.sentence,
        targetFrom: message.targetFrom,
        targetTo: message.targetTo,
      });
      post({
        type: "result",
        requestId: message.requestId,
        generation: message.generation,
        result,
      });
      return;
    }
    if (message.type === "validate") {
      const result = await runContextualValidation({
        sentence: message.sentence,
        targetFrom: message.targetFrom,
        targetTo: message.targetTo,
        candidates: message.candidates,
        batchSize: message.batchSize,
        contextWindowTokens: message.contextWindowTokens,
      });
      post({
        type: "validation",
        requestId: message.requestId,
        generation: message.generation,
        result,
      });
      return;
    }
    if (message.type === "embed") {
      const result = await runStaticEmbeddings(message.tokenIds);
      post({
        type: "embeddings",
        requestId: message.requestId,
        generation: message.generation,
        result,
      });
      return;
    }
    if (message.type === "status") {
      post({
        type: "status",
        requestId: message.requestId,
        status: getMlmStatus(),
      });
      return;
    }
    if (message.type === "dispose") {
      await disposeMlmRuntime();
      post({
        type: "status",
        requestId: message.requestId,
        status: getMlmStatus(),
      });
    }
  } catch (error) {
    post({
      type: "error",
      requestId: message.requestId,
      error: error instanceof Error ? error.message : String(error),
      status: getMlmStatus(),
    });
  }
}

self.addEventListener("message", (event: MessageEvent<MlmWorkerRequest>) => {
  const message = event.data;
  queue = queue.then(() => handleMessage(message));
});
