/**
 * Versioned lexical-substitution evaluation schema.
 *
 * Offset convention: `target.from` / `target.to` are JavaScript string offsets
 * (UTF-16 code units), matching the editor and `String.prototype.slice`.
 * The interval is half-open: `text.slice(from, to) === target.text`.
 * Python/Unicode code-point offsets are not used. For the BMP characters that
 * dominate these datasets, UTF-16 offsets coincide with Unicode code points.
 */

export const DATASET_SCHEMA = "chptr.thesaurus.eval.dataset.v1" as const;
export const RUN_SCHEMA = "chptr.thesaurus.eval.run.v1" as const;
export const JUDGMENT_SCHEMA = "chptr.thesaurus.eval.judgment.v1" as const;
export const REPORT_SCHEMA = "chptr.thesaurus.eval.report.v1" as const;
export const CALIBRATION_SCHEMA =
  "chptr.thesaurus.eval.calibration.v1" as const;

export const RUBRIC_VERSION = "rubric.v1" as const;
export const PROMPT_VERSION = "eval-prompt.v1" as const;
export const AGENT_PROMPT_VERSION = "agent-eval-prompt.v1" as const;
export const AGENT_BATCH_SCHEMA = "chptr.thesaurus.eval.agent-batch.v1" as const;
export const AGENT_EXPORT_SCHEMA =
  "chptr.thesaurus.eval.agent-export.v1" as const;
export const GENERATION_PROMPT_VERSION = "generate-prompt.v1" as const;

export const LINGUISTIC_CATEGORIES = [
  "polysemy",
  "grammatical-construction",
  "collocation",
  "verb-sense",
  "verb-tense",
  "noun-plurality",
  "comparative",
  "superlative",
  "abstract",
  "technical",
  "creative",
  "formal",
  "informal",
  "idiom",
  "rare-vocabulary",
  "negation",
  "repeated-target",
  "multi-token-candidate",
  "ambiguous-context",
  "no-suitable-replacement",
  "contrastive",
] as const;

export const WRITING_DOMAINS = [
  "personal-essay",
  "technical",
  "professional",
  "academic",
  "creative",
  "journalism",
  "informal",
  "product-business",
  "opinion",
  "everyday",
] as const;

export const ERROR_CATEGORIES = [
  "wrong-word-sense",
  "antonym-or-contradiction",
  "semantic-drift",
  "incorrect-grammatical-form",
  "part-of-speech-mismatch",
  "unnatural-collocation",
  "idiom-disruption",
  "register-mismatch",
  "invalid-or-incomplete-word",
  "excessive-specificity",
  "excessive-generalization",
  "ambiguous-interpretation",
  "other",
] as const;

export type LinguisticCategory = (typeof LINGUISTIC_CATEGORIES)[number];
export type WritingDomain = (typeof WRITING_DOMAINS)[number];
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export type EvaluationSourceType =
  | "benchmark"
  | "generated"
  | "organic"
  | "curated";
export type ExpectedBehavior = "suggest" | "abstain" | "ambiguous";
export type CandidateClassification =
  | "excellent"
  | "acceptable"
  | "marginal"
  | "incorrect";

export type EvaluationExample = {
  id: string;
  text: string;
  target: {
    text: string;
    from: number;
    to: number;
    lemma?: string;
    pos?: string;
    grammaticalForm?: string;
  };
  source: {
    type: EvaluationSourceType;
    dataset?: string;
    originalId?: string;
    generationModel?: string;
    originalSplit?: string;
  };
  categories: string[];
  domain?: string;
  register?: string;
  intendedMeaning?: string;
  contrastGroupId?: string;
  references?: {
    replacements: string[];
    annotationCounts?: Record<string, number>;
    notes?: string;
    provisional?: boolean;
    unsupportedReplacements?: string[];
    conceivableReplacements?: string[];
  };
  expectedBehavior?: ExpectedBehavior;
  misleadingReplacements?: string[];
  organic?: {
    suggestions: string[];
    preferredReplacements?: string[];
    notes?: string;
    diagnostics?: Record<string, unknown>;
  };
};

export type DatasetManifest = {
  schema: typeof DATASET_SCHEMA;
  version: string;
  createdAt: string;
  seed: number;
  offsetConvention: "utf16-js-half-open";
  exampleCount: number;
  sources: Record<string, number>;
  partitions: Record<string, number>;
  licenses: Array<{ dataset: string; license: string; attribution: string }>;
  notes: string[];
};

export type DatasetPartitions = {
  schema: typeof DATASET_SCHEMA;
  version: string;
  seed: number;
  ratios: { train: number; validation: number; test: number };
  assignments: Record<string, "train" | "validation" | "test" | "regression">;
  groups: Record<string, string[]>;
};

export type DimensionScores = {
  semanticEquivalence: number;
  grammaticalCorrectness: number;
  contextualNaturalness: number;
  registerCompatibility: number;
};

export type CandidateJudgment = {
  schema: typeof JUDGMENT_SCHEMA;
  exampleId: string;
  candidate: string;
  scores: DimensionScores;
  classification: CandidateClassification;
  derivedClassification: CandidateClassification;
  classificationDisagreement: boolean;
  errorCategories: string[];
  explanation: string;
  uncertain: boolean;
  evaluator: {
    provider: string;
    model: string;
    promptVersion: string;
    rubricVersion: string;
  };
  cached: boolean;
  judgedAt: string;
};

export type HumanJudgment = {
  exampleId: string;
  candidate: string;
  scores: DimensionScores;
  classification: CandidateClassification;
  errorCategories: string[];
  explanation: string;
  reviewer: string;
  judgedAt: string;
};

export type RankWeights = {
  contextual: number;
  lexical: number;
  prior: number;
  freq: number;
};

export type EvalCandidateRecord = {
  lemma: string;
  surface: string;
  origin: "wordnet" | "model" | "both" | "baseline";
  baselineRank: number | null;
  baselineScore: number | null;
  lexicalConfidence: number | null;
  prior: number | null;
  freq: number | null;
  tokenIds: number[] | null;
  tokens: string[] | null;
  scoringMethod: string | null;
  logit: number | null;
  logProbability: number | null;
  comparableScore: number | null;
  normalized: RankWeights | null;
  combinedScore: number | null;
  finalRank: number | null;
  survived: boolean;
  exclusion: string | null;
  provenance?: unknown;
};

export type ExampleRunResult = {
  exampleId: string;
  strategy: string;
  modelId: string | null;
  dtype: string | null;
  contextWindowTokens: number | null;
  suggestions: string[];
  cycleList: string[];
  candidates: EvalCandidateRecord[];
  filtering: Array<{ lemma: string; reason: string }>;
  fallback: boolean;
  fallbackReason: string | null;
  lookupMs: number;
  inferenceMs: number | null;
  inferenceCacheHit: boolean;
  multiTokenMethod: string | null;
  inputStrategy?: string | null;
  constructedInput?: string | null;
  tokenCount?: number | null;
  predictionIndex?: number | null;
  truncated?: boolean;
  targetTokenCount?: number | null;
  limitations?: string[];
  originalTarget?: {
    token: string;
    tokenId: number;
    probability: number;
    rank: number;
    copyAtRank1: boolean;
  } | null;
};

export type RunManifest = {
  schema: typeof RUN_SCHEMA;
  runId: string;
  capturedAt: string;
  gitCommit: string | null;
  dictionaryVersion: number;
  dictionaryGeneratedAt: string | null;
  datasetVersion: string;
  partition: string;
  exampleCount: number;
  strategies: string[];
  environment: {
    runtime: "node";
    platform: string;
    node: string;
    note: string;
  };
  config: Record<string, unknown>;
};
