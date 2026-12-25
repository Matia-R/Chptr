import type { CandidateClassification, DimensionScores } from "./schema.ts";

export const USEFUL_CLASSIFICATIONS: CandidateClassification[] = [
  "excellent",
  "acceptable",
];

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(4, Math.round(value)));
}

export function normalizeScores(scores: DimensionScores): DimensionScores {
  return {
    semanticEquivalence: clampScore(scores.semanticEquivalence),
    grammaticalCorrectness: clampScore(scores.grammaticalCorrectness),
    contextualNaturalness: clampScore(scores.contextualNaturalness),
    registerCompatibility: clampScore(scores.registerCompatibility),
  };
}

/**
 * Deterministic rubric.v1 mapping. Semantic equivalence and grammatical
 * correctness are hard requirements: a fluent antonym is never acceptable.
 */
export function deriveClassification(
  scores: DimensionScores,
): CandidateClassification {
  const s = normalizeScores(scores);
  if (s.semanticEquivalence <= 1 || s.grammaticalCorrectness <= 1) {
    return "incorrect";
  }
  if (
    s.semanticEquivalence >= 4 &&
    s.grammaticalCorrectness >= 3 &&
    s.contextualNaturalness >= 3 &&
    s.registerCompatibility >= 3
  ) {
    return "excellent";
  }
  if (
    s.semanticEquivalence >= 3 &&
    s.grammaticalCorrectness >= 3 &&
    s.contextualNaturalness >= 2
  ) {
    return "acceptable";
  }
  if (s.semanticEquivalence >= 2) return "marginal";
  return "incorrect";
}

export function isUseful(classification: CandidateClassification): boolean {
  return classification === "excellent" || classification === "acceptable";
}

export function isSevereSemanticError(scores: DimensionScores): boolean {
  return normalizeScores(scores).semanticEquivalence <= 1;
}
