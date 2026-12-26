import type {
  CandidateSource,
  ContextWord,
  RankingSignals,
  WordAnalysis,
} from "./types.ts";

export type DiagnosticWarningCode =
  | "zero-context-overlap"
  | "no-candidates-after-filter"
  | "missing-dictionary-entry"
  | "multiple-lookups-in-session"
  | "inconsistent-suggestions"
  | "unexpected-session-invalidation"
  | "unexpected-session-restart";

export type DiagnosticWarning = {
  code: DiagnosticWarningCode;
  message: string;
};

export type SentenceBoundaryTrace = {
  index: number;
  start: number;
  end: number;
  text: string;
  containsTarget: boolean;
};

export type ExcludedContextToken = {
  text: string;
  start: number | null;
  tags: string[];
  reason: string;
};

export type NeighborToken = {
  side: "previous" | "next";
  text: string;
  tags: string[];
  lemma: string | null;
};

export type SenseTrace = {
  senseId: string;
  definition: string | null;
  keywords: string[];
  prior: number;
  overlap: number;
  candidateCount: number;
};

export type ScoreBreakdown = {
  signals: RankingSignals;
  contributions: Record<string, number>;
  score: number;
};

export type CandidateSenseScore = ScoreBreakdown & {
  senseId: string;
  source: CandidateSource;
  used: boolean;
};

export type CandidateProvenance = {
  source: CandidateSource;
  originalSenseId: string;
  destinationSenseId: string;
  destinationDefinition: string | null;
  destinationKeywords: string[];
  path: string[];
  confidence: number;
};

export type CandidateTrace = {
  lemma: string;
  rank: number;
  senseId: string;
  provenance: CandidateProvenance;
  score: number;
  breakdown: ScoreBreakdown;
  senseScores: CandidateSenseScore[];
  inCyclingList: boolean;
};

export type FilterRejection = {
  lemma: string;
  inflected: string | null;
  reason: string;
};

export type LookupTrace = {
  schema: "chptr.thesaurus.trace.v1";
  lookupId: string;
  sessionId: string | null;
  dictionaryVersion: number;
  dictionaryGeneratedAt: string | null;
  input: {
    sentence: string;
    from: number;
    to: number;
    original: string;
  };
  analysis: WordAnalysis | null;
  sentences: SentenceBoundaryTrace[];
  context: ContextWord[];
  excludedContext: ExcludedContextToken[];
  neighbors: NeighborToken[];
  senses: SenseTrace[];
  candidates: CandidateTrace[];
  filtering: FilterRejection[];
  suggestions: string[];
  cycleList: string[];
  durationMs: number;
  warnings: DiagnosticWarning[];
  extra: Record<string, unknown>;
};

export type SessionEvent = {
  at: string;
  type: string;
  detail: string;
};

export type SessionTrace = {
  sessionId: string;
  original: string;
  preview: string;
  index: number;
  cycle: string[];
  engineInvocations: number;
  lastCycleMs: number | null;
  events: SessionEvent[];
  ended: boolean;
  endReason: string | null;
};

export type LookupOptions = {
  tracing?: boolean;
  sessionId?: string | null;
};

export type AnalyzeDiagnostics = {
  sentences: SentenceBoundaryTrace[];
  excludedContext: ExcludedContextToken[];
  neighbors: NeighborToken[];
};
