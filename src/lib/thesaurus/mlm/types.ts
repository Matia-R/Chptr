export type ThesaurusStrategy =
  | "baseline"
  | "model-only"
  | "hybrid"
  | "combined";

export type RankingMethod =
  | "concat-logprob"
  | "normalized-contextual"
  | "lexical"
  | "frequency"
  | "prior"
  | "current-hybrid"
  | "available-hybrid"
  | "concat-lexical"
  | "concat-prior"
  | "concat-freq"
  | "fitted-available"
  | "dual-source"
  | "lr-existing"
  | "lr-embed"
  | "lr-antonym"
  | "lr-both"
  | "lr-both-freq"
  | "lr-target";

export type CandidateOrigin = "wordnet" | "model" | "both";

export type MlmInputStrategy = "mask" | "keep" | "duplicate" | "concat";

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
  inputStrategy: MlmInputStrategy;
  rankingMethod: RankingMethod;
  suggestionThreshold: number | null;
  suggestionLimit: number | null;
  contextualValidation: boolean;
  shortlistSize: number;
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
  validatorLoaded?: boolean;
  cacheStatus?: "unknown" | "miss" | "hit";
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

export type OriginalTargetPrediction = {
  token: string;
  tokenId: number;
  probability: number;
  rank: number;
  copyAtRank1: boolean;
};

export type MlmInferenceResult = {
  maskedText: string;
  constructedInput: string;
  inputStrategy: MlmInputStrategy;
  inputIds: number[];
  tokenTypeIds: number[] | null;
  tokens: string[];
  tokenCount: number;
  maskIndex: number;
  predictionIndex: number;
  contextWindowTokens: number | null;
  truncated: boolean;
  targetTokenCount: number;
  limitations: string[];
  originalTarget: OriginalTargetPrediction | null;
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
  origin: CandidateOrigin;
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
  originalSenseId?: string | null;
  destinationSenseId?: string | null;
  embeddingCosine?: number | null;
  embeddingTargetTokens?: number | null;
  embeddingCandidateTokens?: number | null;
  embeddingAggregation?: "single" | "mean-wordpiece" | "missing" | null;
  antonymSense?: boolean;
  antonymLemma?: boolean;
  usefulnessRaw?: number | null;
  usefulnessCalibrated?: number | null;
  calibration?: "platt" | "uncalibrated" | null;
  firstStageScore?: number | null;
  targetLast?: number | null;
  targetTop4?: number | null;
  contextualValidated?: boolean;
};

export type ModelLookupDiagnostics = {
  strategy: ThesaurusStrategy;
  requestedStrategy: ThesaurusStrategy;
  fallback: boolean;
  fallbackReason: string | null;
  model: MlmStatus | null;
  originalInput: string;
  maskedInput: string | null;
  constructedInput: string | null;
  inputStrategy: MlmInputStrategy;
  tokens: string[];
  tokenCount: number | null;
  predictionIndex: number | null;
  truncated: boolean;
  targetTokenCount: number | null;
  limitations: string[];
  originalTarget: OriginalTargetPrediction | null;
  contextWindowTokens: number | null;
  rawPredictions: MlmPrediction[];
  validatedPredictions: string[];
  wordnetPool: HybridCandidateTrace[];
  rankingMethod: RankingMethod | null;
  suggestionThreshold: number | null;
  suggestionLimit: number | null;
  multiTokenMethod: string;
  calibration: "platt" | "uncalibrated" | "none" | null;
  semanticAssets: {
    embeddings: boolean;
    antonyms: boolean;
    ranker: boolean;
    validator: boolean;
  } | null;
  contextualValidation: {
    requested: boolean;
    performed: boolean;
    skipped: boolean;
    skipReason: string | null;
    shortlistSize: number | null;
    sequences: number | null;
    batches: number | null;
    batchSize: number | null;
    inputTokens: number | null;
  } | null;
  timing: {
    lookupMs: number;
    inferenceMs: number | null;
    workerRoundTripMs: number | null;
    rankingMs: number | null;
    semanticMs: number | null;
    validationMs: number | null;
    cycleMs: number | null;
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
    origin: CandidateOrigin | "baseline";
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
