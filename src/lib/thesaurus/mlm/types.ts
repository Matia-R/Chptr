export type ThesaurusStrategy = "baseline" | "model-only" | "hybrid";

export type MlmBackend = "wasm" | "webgpu";

export type MlmModelId =
  | "bert-tiny"
  | "bert-mini"
  | "bert-small"
  | "distilbert";

export type MlmDtype = "q8" | "fp32";

export type MlmInitState =
  | "idle"
  | "downloading"
  | "initializing"
  | "warming"
  | "ready"
  | "failed";

export type CandidateScoreMethod =
  | "single-token-logit"
  | "first-token-approx"
  | "pseudo-log-likelihood"
  | "unscored-multi-token"
  | "unscored-budget"
  | "unscored-unknown";

export type ExperimentConfig = {
  strategy: ThesaurusStrategy;
  modelId: MlmModelId;
  backend: MlmBackend;
  dtype: MlmDtype;
  contextWindowTokens: number | null;
};

export type MlmModelSpec = {
  id: MlmModelId;
  label: string;
  family: string;
  source: string;
  localId: string;
  parameters: string;
  architecture: string;
  license: string;
  maskToken: string;
  quantizedBytes: number;
  tokenizerBytes: number;
  notes: string;
};

export type MlmStatus = {
  selectedModel: MlmModelId;
  modelLabel: string;
  version: string;
  quantization: MlmDtype;
  requestedBackend: MlmBackend;
  activeBackend: MlmBackend | null;
  downloadStatus: "idle" | "cached" | "loading" | "ready" | "failed";
  initState: MlmInitState;
  assetBytes: number | null;
  initMs: number | null;
  warmupMs: number | null;
  available: boolean;
  fallback: boolean;
  fallbackReason: string | null;
  webgpuSupported: boolean;
  error: string | null;
};

export type MlmPrediction = {
  token: string;
  tokenId: number;
  logit: number;
  probability: number;
};

export type MlmCandidateScore = {
  surface: string;
  tokenIds: number[];
  tokens: string[];
  method: CandidateScoreMethod;
  logit: number | null;
  logProbability: number | null;
  meanLogProbability: number | null;
  comparableScore: number | null;
  exclusion: string | null;
};

export type MlmInferenceTiming = {
  tokenizeMs: number;
  inferMs: number;
  scoreMs: number;
  extraForwards: number;
  totalMs: number;
};

export type MlmInferenceResult = {
  maskedText: string;
  inputIds: number[];
  tokens: string[];
  tokenCount: number;
  maskIndex: number;
  contextWindowTokens: number | null;
  predictions: MlmPrediction[];
  candidateScores: MlmCandidateScore[];
  timing: MlmInferenceTiming;
};

export type HybridContribution = {
  contextual: number;
  lexical: number;
  prior: number;
  freq: number;
};

export type HybridCandidateTrace = {
  lemma: string;
  surface: string;
  origin: "wordnet" | "model";
  baselineRank: number | null;
  baselineScore: number | null;
  lexicalConfidence: number | null;
  prior: number | null;
  freq: number | null;
  model: MlmCandidateScore | null;
  normalized: HybridContribution | null;
  combinedScore: number | null;
  finalRank: number | null;
  survived: boolean;
  exclusion: string | null;
};

export type ModelLookupDiagnostics = {
  strategy: ThesaurusStrategy;
  requestedStrategy: ThesaurusStrategy;
  fallback: boolean;
  fallbackReason: string | null;
  model: MlmStatus | null;
  originalInput: string;
  maskedInput: string | null;
  tokens: string[];
  tokenCount: number | null;
  contextWindowTokens: number | null;
  rawPredictions: MlmPrediction[];
  validatedPredictions: string[];
  wordnetPool: HybridCandidateTrace[];
  multiTokenMethod: string;
  timing: {
    lookupMs: number;
    inferenceMs: number | null;
    workerRoundTripMs: number | null;
  };
};

export type StrategyComparisonRow = {
  strategy: ThesaurusStrategy;
  suggestions: string[];
  durationMs: number;
  fallback: boolean;
  fallbackReason: string | null;
  candidates: Array<{
    surface: string;
    rank: number;
    contextualScore: number | null;
    origin: "wordnet" | "model" | "baseline";
    survived: boolean;
  }>;
};

export type StrategyComparison = {
  capturedAt: string;
  input: {
    sentence: string;
    from: number;
    to: number;
    original: string;
  };
  modelId: MlmModelId;
  backend: MlmBackend;
  rows: StrategyComparisonRow[];
};
