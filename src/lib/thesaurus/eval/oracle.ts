import { isUseful } from "./classify.ts";
import { judgmentKey } from "./metrics.ts";
import { eligibleCandidates } from "./pool.ts";
import type {
  CandidateClassification,
  CandidateJudgment,
  EvalCandidateRecord,
  ExampleRunResult,
} from "./schema.ts";

export const ORACLE_SCHEMA = "chptr.thesaurus.eval.oracle.v1";

export type OracleKind =
  | "current"
  | "final-list-rank"
  | "full-pool-rank"
  | "full-pool-rank-filter"
  | "union-pool-rank"
  | "union-pool-rank-filter";

const CLASS_RANK: Record<CandidateClassification, number> = {
  excellent: 4,
  acceptable: 3,
  marginal: 2,
  incorrect: 1,
};

export type OracleCandidate = {
  surface: string;
  judgment: CandidateJudgment | null;
};

export function compareOracleCandidates(
  left: OracleCandidate,
  right: OracleCandidate,
): number {
  const leftJudged = left.judgment ? 1 : 0;
  const rightJudged = right.judgment ? 1 : 0;
  if (leftJudged !== rightJudged) return rightJudged - leftJudged;
  if (left.judgment && right.judgment) {
    const classDelta =
      CLASS_RANK[right.judgment.derivedClassification] -
      CLASS_RANK[left.judgment.derivedClassification];
    if (classDelta) return classDelta;
    const dimensions: Array<keyof CandidateJudgment["scores"]> = [
      "semanticEquivalence",
      "grammaticalCorrectness",
      "contextualNaturalness",
      "registerCompatibility",
    ];
    for (const dimension of dimensions) {
      const delta =
        right.judgment.scores[dimension] - left.judgment.scores[dimension];
      if (delta) return delta;
    }
  }
  return left.surface.localeCompare(right.surface);
}

export function judgmentFor(
  judgments: Map<string, CandidateJudgment>,
  exampleId: string,
  candidate: string,
): CandidateJudgment | null {
  return judgments.get(judgmentKey(exampleId, candidate)) ?? null;
}

export function oracleSort(
  exampleId: string,
  surfaces: string[],
  judgments: Map<string, CandidateJudgment>,
): OracleCandidate[] {
  return surfaces
    .map((surface) => ({
      surface,
      judgment: judgmentFor(judgments, exampleId, surface),
    }))
    .sort(compareOracleCandidates);
}

export function uniqueSurfaces(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function eligibleSurfaces(result: ExampleRunResult): string[] {
  return uniqueSurfaces(
    eligibleCandidates(result).map((candidate) => candidate.surface),
  );
}

export function poolCompleteness(
  exampleId: string,
  surfaces: string[],
  judgments: Map<string, CandidateJudgment>,
): { judged: number; unjudged: string[]; complete: boolean } {
  const unjudged = surfaces.filter(
    (surface) => !judgmentFor(judgments, exampleId, surface),
  );
  return {
    judged: surfaces.length - unjudged.length,
    unjudged,
    complete: unjudged.length === 0,
  };
}

export function buildOracleSuggestions(options: {
  kind: Exclude<OracleKind, "current">;
  exampleId: string;
  result?: ExampleRunResult;
  unionSurfaces?: string[];
  judgments: Map<string, CandidateJudgment>;
  suggestionLimit: number;
}): {
  suggestions: string[];
  incomplete: boolean;
  unjudged: string[];
} {
  const limit = Math.max(0, options.suggestionLimit);
  if (options.kind === "final-list-rank") {
    if (!options.result) {
      return { suggestions: [], incomplete: true, unjudged: [] };
    }
    const surfaces = uniqueSurfaces(options.result.suggestions);
    const completeness = poolCompleteness(
      options.exampleId,
      surfaces,
      options.judgments,
    );
    return {
      suggestions: oracleSort(
        options.exampleId,
        surfaces,
        options.judgments,
      ).map((item) => item.surface),
      incomplete: !completeness.complete,
      unjudged: completeness.unjudged,
    };
  }

  if (
    options.kind !== "union-pool-rank" &&
    options.kind !== "union-pool-rank-filter" &&
    !options.result
  ) {
    return { suggestions: [], incomplete: true, unjudged: [] };
  }

  const surfaces =
    options.kind === "union-pool-rank" ||
    options.kind === "union-pool-rank-filter"
      ? uniqueSurfaces(options.unionSurfaces ?? [])
      : eligibleSurfaces(options.result!);
  const completeness = poolCompleteness(
    options.exampleId,
    surfaces,
    options.judgments,
  );
  const ranked = oracleSort(
    options.exampleId,
    surfaces.filter((surface) =>
      Boolean(judgmentFor(options.judgments, options.exampleId, surface)),
    ),
    options.judgments,
  );
  const filterUseful =
    options.kind === "full-pool-rank-filter" ||
    options.kind === "union-pool-rank-filter";
  const selected = ranked
    .filter((item) =>
      filterUseful
        ? Boolean(
            item.judgment && isUseful(item.judgment.derivedClassification),
          )
        : true,
    )
    .slice(0, limit)
    .map((item) => item.surface);
  return {
    suggestions: selected,
    incomplete: !completeness.complete,
    unjudged: completeness.unjudged,
  };
}

export function findCandidate(
  result: ExampleRunResult,
  surface: string,
): EvalCandidateRecord | undefined {
  return result.candidates.find((candidate) => candidate.surface === surface);
}
