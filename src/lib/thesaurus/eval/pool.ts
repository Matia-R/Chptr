import type { EvalCandidateRecord, ExampleRunResult } from "./schema.ts";

export type CandidateRole =
  | "retrieved"
  | "eligible"
  | "suggestion"
  | "model-prediction"
  | "reference";

/**
 * Eligible candidates are the ones a strategy could still rank after its
 * existing structural filters. Suggestion-limit exclusions remain eligible:
 * they were available to the ranker and were dropped only by the list cap.
 */
export function isEligibleCandidate(
  result: ExampleRunResult,
  candidate: EvalCandidateRecord,
): boolean {
  if (candidate.survived) return true;
  if (
    candidate.exclusion &&
    candidate.exclusion !== "suggestion-limit" &&
    candidate.exclusion !== "below-threshold"
  ) {
    return false;
  }
  return !result.filtering.some(
    (item) =>
      item.lemma === candidate.lemma &&
      item.reason !== "suggestion-limit" &&
      item.reason !== "below-threshold",
  );
}

export function eligibleCandidates(
  result: ExampleRunResult,
): EvalCandidateRecord[] {
  return result.candidates.filter((candidate) =>
    isEligibleCandidate(result, candidate),
  );
}

export function candidateProvenanceSource(
  candidate: EvalCandidateRecord,
): string {
  if (candidate.origin === "model") return "model";
  if (candidate.origin === "both") {
    const provenance = candidate.provenance;
    if (
      provenance &&
      typeof provenance === "object" &&
      "source" in provenance &&
      typeof provenance.source === "string"
    ) {
      return `both:${provenance.source}`;
    }
    return "both";
  }
  const provenance = candidate.provenance;
  if (
    provenance &&
    typeof provenance === "object" &&
    "source" in provenance &&
    typeof provenance.source === "string"
  ) {
    return provenance.source;
  }
  return candidate.origin;
}

export function candidateRelationship(candidate: EvalCandidateRecord): string {
  if (candidate.origin === "model") return "model";
  const path = candidatePath(candidate);
  if (!path.length) return candidateProvenanceSource(candidate);
  if (path.includes("reverse-also")) {
    return path.length > 1 ? "multi-hop-reverse-also" : "reverse-also";
  }
  if (path.length > 1) return `multi-hop:${path.join(">")}`;
  return path[0] ?? candidateProvenanceSource(candidate);
}

export function candidateSenseRelation(
  candidate: EvalCandidateRecord,
): "same-sense" | "cross-sense" | "unknown" {
  if (candidate.origin === "model") return "unknown";
  const provenance = candidate.provenance;
  if (!provenance || typeof provenance !== "object") return "unknown";
  const original =
    "originalSenseId" in provenance ? provenance.originalSenseId : null;
  const destination =
    "destinationSenseId" in provenance ? provenance.destinationSenseId : null;
  if (typeof original !== "string" || typeof destination !== "string") {
    return "unknown";
  }
  return original === destination ? "same-sense" : "cross-sense";
}

export function candidatePath(candidate: EvalCandidateRecord): string[] {
  const provenance = candidate.provenance;
  if (
    provenance &&
    typeof provenance === "object" &&
    "path" in provenance &&
    Array.isArray(provenance.path)
  ) {
    return provenance.path.filter((item): item is string => typeof item === "string");
  }
  const source = candidateProvenanceSource(candidate);
  return source ? [source] : [];
}

export function graphDistance(candidate: EvalCandidateRecord): number | null {
  if (candidate.origin === "model") return null;
  const path = candidatePath(candidate);
  return path.length ? path.length : null;
}
