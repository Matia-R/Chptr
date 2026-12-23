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
  | { type: "error"; requestId: string; error: string; status?: MlmStatus };
