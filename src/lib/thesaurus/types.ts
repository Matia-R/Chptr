import type { LookupTrace } from "./trace-types.ts";

export type PartOfSpeech = "noun" | "verb" | "adjective" | "adverb";

export type WordForm =
  | "base"
  | "past"
  | "third-person"
  | "gerund"
  | "past-participle"
  | "plural"
  | "comparative"
  | "superlative";

export type WordAnalysis = {
  original: string;
  lemma: string;
  pos: PartOfSpeech;
  form: WordForm;
};

export type CandidateSource =
  | "synonym"
  | "similar"
  | "hyponym"
  | "also"
  | "reverse-also";

/** Compact candidate: [lemma, source] or expanded [lemma, source, destSenseId, path]. */
export type PackedCandidate =
  | [lemma: string, source: CandidateSource]
  | [
      lemma: string,
      source: CandidateSource,
      destSenseId: string,
      path: string[],
    ];

/** Compact sense: [id, candidates, keywords, prior]. */
export type PackedSense = [
  id: string,
  candidates: PackedCandidate[],
  keywords: string[],
  prior: number,
];

export type SenseMetadata = {
  definition: string;
  keywords?: string[];
};

export const RELATION_CONFIDENCE: Record<string, number> = {
  synonym: 1,
  similar: 0.85,
  also: 0.65,
  "reverse-also": 0.6,
  hyponym: 0.35,
};

export type ThesaurusDictionary = {
  version: number;
  source: string;
  generatedAt?: string;
  lemmas: Record<string, Partial<Record<PartOfSpeech, PackedSense[]>>>;
  freq: Record<string, number>;
  senses?: Record<string, SenseMetadata>;
  preprocess?: {
    notes: string[];
  };
};

export type ContextWord = {
  text: string;
  lemma: string;
  pos: PartOfSpeech;
  distance: number;
  weight: number;
};

export type RankingSignals = {
  freq: number;
  overlap: number;
  prior: number;
  closeness: number;
  genericPenalty: number;
  sourcePenalty: number;
  confidence?: number;
  confidencePenalty?: number;
};

export type RankedCandidate = {
  lemma: string;
  score: number;
  source: CandidateSource;
  senseId: string;
  signals: RankingSignals;
};

export type ThesaurusInput = {
  sentence: string;
  from: number;
  to: number;
};

export type ThesaurusTarget = {
  from: number;
  to: number;
  word: string;
};

export type ThesaurusLookup = {
  analysis: WordAnalysis | null;
  synonyms: string[];
  context: ContextWord[];
  ranked: RankedCandidate[];
  unavailable?: boolean;
  unavailableReason?: string | null;
  degraded?: boolean;
  degradedReason?: string | null;
  trace?: LookupTrace;
};

export function packedCandidateLemma(candidate: PackedCandidate): string {
  return candidate[0];
}

export function packedCandidateSource(candidate: PackedCandidate): CandidateSource {
  return candidate[1];
}

export function packedCandidatePath(candidate: PackedCandidate): string[] {
  if (candidate.length >= 4 && Array.isArray(candidate[3])) {
    return candidate[3];
  }
  return [candidate[1]];
}

export function packedCandidateConfidence(candidate: PackedCandidate): number {
  return packedCandidatePath(candidate).reduce(
    (product, step) => product * (RELATION_CONFIDENCE[step] ?? 1),
    1,
  );
}

export function packedCandidateDestSenseId(
  candidate: PackedCandidate,
  fallbackSenseId: string,
): string {
  if (candidate.length >= 3 && typeof candidate[2] === "string") {
    return candidate[2];
  }
  return fallbackSenseId;
}

export function packedSenseDefinition(
  sense: PackedSense,
  dictionary?: ThesaurusDictionary,
): string | null {
  return dictionary?.senses?.[sense[0]]?.definition ?? null;
}
