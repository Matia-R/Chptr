import type {
  MlmBackend,
  MlmDtype,
  MlmInferenceResult,
  MlmModelId,
  MlmStatus,
} from "./types.ts";

export type MlmWorkerRequest =
  | {
      type: "init";
      requestId: string;
      modelId: MlmModelId;
      backend: MlmBackend;
      dtype: MlmDtype;
      contextualValidation?: boolean;
    }
  | {
      type: "infer";
      requestId: string;
      generation: number;
      maskedText: string;
      candidates: string[];
      topK: number;
      contextWindowTokens: number | null;
      multiTokenBudget: number;
      inputStrategy?: import("./types.ts").MlmInputStrategy;
      sentence?: string;
      targetFrom?: number;
      targetTo?: number;
    }
  | {
      type: "validate";
      requestId: string;
      generation: number;
      sentence: string;
      targetFrom: number;
      targetTo: number;
      candidates: string[];
      batchSize?: number;
      contextWindowTokens?: number | null;
    }
  | {
      type: "embed";
      requestId: string;
      generation: number;
      tokenIds: number[];
    }
  | { type: "status"; requestId: string }
  | { type: "dispose"; requestId: string };

export type MlmWorkerResponse =
  | { type: "status"; requestId?: string; status: MlmStatus }
  | { type: "ready"; requestId: string; status: MlmStatus }
  | {
      type: "result";
      requestId: string;
      generation: number;
      result: MlmInferenceResult;
    }
  | {
      type: "validation";
      requestId: string;
      generation: number;
      result: import("./validator-runtime.ts").ContextualValidationResult;
    }
  | {
      type: "embeddings";
      requestId: string;
      generation: number;
      result: import("./validator-runtime.ts").StaticEmbeddingsResult;
    }
  | { type: "error"; requestId: string; error: string; status?: MlmStatus };
