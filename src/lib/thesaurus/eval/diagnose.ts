import { isSevereSemanticError, isUseful } from "./classify.ts";
import { evaluationReferences } from "./references.ts";
import {
  indexJudgments,
  pairedBinaryDifference,
  wilsonInterval,
} from "./metrics.ts";
import {
  buildOracleSuggestions,
  eligibleSurfaces,
  judgmentFor,
  uniqueSurfaces,
  type OracleKind,
} from "./oracle.ts";
import {
  candidatePath,
  candidateProvenanceSource,
  candidateRelationship,
  candidateSenseRelation,
  eligibleCandidates,
  graphDistance,
} from "./pool.ts";
import type {
  CandidateJudgment,
  EvalCandidateRecord,
  EvaluationExample,
  ExampleRunResult,
} from "./schema.ts";

export const DIAGNOSTIC_SCHEMA = "chptr.thesaurus.eval.diagnostic.v1";

export type Proportion = {
  numerator: number;
  denominator: number;
  rate: number | null;
  ci95: [number, number] | null;
};

export type ListMetrics = {
  examples: number;
  incompleteExamples: number;
  top1UsefulUnconditional: Proportion;
  top1UsefulConditional: Proportion;
  top3SuccessUnconditional: Proportion;
  top3SuccessConditional: Proportion;
  usefulCoverageUnconditional: Proportion;
  usefulCoverageConditional: Proportion;
  precision: number | null;
  precisionAt3: number | null;
  severeSemanticErrorRate: number | null;
  abstention: Proportion;
  averageSuggestions: number | null;
  averageUsefulSuggestions: number | null;
};

export type FailureTag =
  | "retrieval"
  | "selection"
  | "ranking"
  | "filtering"
  | "abstention"
  | "missing-judgments"
  | "ambiguous"
  | "appropriate-abstention"
  | "success";

type CountMap = Record<string, number>;

function proportion(numerator: number, denominator: number): Proportion {
  const rate = denominator === 0 ? null : numerator / denominator;
  return {
    numerator,
    denominator,
    rate,
    ci95: rate == null ? null : wilsonInterval(numerator, denominator),
  };
}

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function increment(map: CountMap, key: string, amount = 1) {
  map[key] = (map[key] ?? 0) + amount;
}

function judgedUseful(
  judgments: Map<string, CandidateJudgment>,
  exampleId: string,
  candidate: string,
): boolean | null {
  const judgment = judgmentFor(judgments, exampleId, candidate);
  if (!judgment) return null;
  return isUseful(judgment.derivedClassification);
}

export function loadCachedJudgments(
  rows: Array<{ judgment?: CandidateJudgment } | CandidateJudgment>,
): CandidateJudgment[] {
  return rows.map((row) =>
    "judgment" in row && row.judgment ? row.judgment : (row as CandidateJudgment),
  );
}

function evaluateLists(options: {
  examples: EvaluationExample[];
  lists: Map<string, { suggestions: string[]; incomplete: boolean }>;
  judgments: Map<string, CandidateJudgment>;
}): ListMetrics {
  let top1Uncond = 0;
  let top1Cond = 0;
  let top3Uncond = 0;
  let top3Cond = 0;
  let usefulUncond = 0;
  let usefulCond = 0;
  let returned = 0;
  let abstained = 0;
  let incompleteExamples = 0;
  const precision: number[] = [];
  const precision3: number[] = [];
  const severe: number[] = [];
  const suggestionCounts: number[] = [];
  const usefulCounts: number[] = [];

  for (const example of options.examples) {
    const row = options.lists.get(example.id) ?? {
      suggestions: [],
      incomplete: true,
    };
    if (row.incomplete) incompleteExamples += 1;
    else if (
      row.suggestions.some(
        (candidate) =>
          judgedUseful(options.judgments, example.id, candidate) == null,
      )
    ) {
      incompleteExamples += 1;
    }
    const suggestions = row.suggestions;
    suggestionCounts.push(suggestions.length);
    if (!row.incomplete && !suggestions.length) abstained += 1;
    else if (suggestions.length) returned += 1;

    const flags = suggestions.map((candidate) =>
      judgedUseful(options.judgments, example.id, candidate),
    );
    const unresolved = flags.some((flag) => flag == null);
    const usefulFlags = flags.map((flag) => flag === true);
    const usefulCount = usefulFlags.filter(Boolean).length;
    usefulCounts.push(usefulCount);
    if (usefulCount) usefulUncond += 1;
    if (suggestions.length && usefulCount) usefulCond += 1;
    if (usefulFlags[0]) {
      top1Uncond += 1;
      if (suggestions.length) top1Cond += 1;
    }
    if (usefulFlags.slice(0, 3).some(Boolean)) {
      top3Uncond += 1;
      if (suggestions.length) top3Cond += 1;
    }
    if (suggestions.length && !unresolved) {
      precision.push(usefulCount / suggestions.length);
      const top3 = suggestions.slice(0, 3);
      precision3.push(
        top3.filter(
          (candidate) =>
            judgedUseful(options.judgments, example.id, candidate) === true,
        ).length / top3.length,
      );
      const judged = suggestions
        .map((candidate) =>
          judgmentFor(options.judgments, example.id, candidate),
        )
        .filter((item): item is CandidateJudgment => Boolean(item));
      if (judged.length) {
        severe.push(
          judged.filter((item) => isSevereSemanticError(item.scores)).length /
            judged.length,
        );
      }
    }
  }

  const n = options.examples.length;
  return {
    examples: n,
    incompleteExamples,
    top1UsefulUnconditional: proportion(top1Uncond, n),
    top1UsefulConditional: proportion(top1Cond, returned),
    top3SuccessUnconditional: proportion(top3Uncond, n),
    top3SuccessConditional: proportion(top3Cond, returned),
    usefulCoverageUnconditional: proportion(usefulUncond, n),
    usefulCoverageConditional: proportion(usefulCond, returned),
    precision: mean(precision),
    precisionAt3: mean(precision3),
    severeSemanticErrorRate: mean(severe),
    abstention: proportion(abstained, n),
    averageSuggestions: mean(suggestionCounts),
    averageUsefulSuggestions: mean(usefulCounts),
  };
}

function currentLists(
  examples: EvaluationExample[],
  results: ExampleRunResult[],
): Map<string, { suggestions: string[]; incomplete: boolean }> {
  const byId = new Map(results.map((row) => [row.exampleId, row]));
  return new Map(
    examples.map((example) => [
      example.id,
      {
        suggestions: byId.get(example.id)?.suggestions ?? [],
        incomplete: !byId.has(example.id),
      },
    ]),
  );
}

function oracleLists(options: {
  kind: Exclude<OracleKind, "current">;
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  unionByExample?: Map<string, string[]>;
  judgments: Map<string, CandidateJudgment>;
  suggestionLimit: number;
}): Map<string, { suggestions: string[]; incomplete: boolean }> {
  const byId = new Map(options.results.map((row) => [row.exampleId, row]));
  return new Map(
    options.examples.map((example) => {
      const built = buildOracleSuggestions({
        kind: options.kind,
        exampleId: example.id,
        result: byId.get(example.id),
        unionSurfaces: options.unionByExample?.get(example.id),
        judgments: options.judgments,
        suggestionLimit: options.suggestionLimit,
      });
      return [
        example.id,
        { suggestions: built.suggestions, incomplete: built.incomplete },
      ];
    }),
  );
}

function usefulCountInPool(
  exampleId: string,
  surfaces: string[],
  judgments: Map<string, CandidateJudgment>,
): { useful: number; unjudged: number; judged: number } {
  let useful = 0;
  let unjudged = 0;
  let judged = 0;
  for (const surface of surfaces) {
    const flag = judgedUseful(judgments, exampleId, surface);
    if (flag == null) unjudged += 1;
    else {
      judged += 1;
      if (flag) useful += 1;
    }
  }
  return { useful, unjudged, judged };
}

function capacityBucket(count: number): string {
  if (count <= 0) return "0";
  if (count === 1) return "1";
  if (count === 2) return "2";
  if (count === 3) return "3";
  return "4+";
}

function referenceRecall(
  example: EvaluationExample,
  surfaces: string[],
): number | null {
  const refs = evaluationReferences(example);
  if (!refs.length) return null;
  const pool = new Set(surfaces);
  return refs.filter((item) => pool.has(item)).length / refs.length;
}

export function attributeFailures(options: {
  example: EvaluationExample;
  result: ExampleRunResult;
  judgments: Map<string, CandidateJudgment>;
}): {
  primary: FailureTag;
  tags: FailureTag[];
  usefulInPool: number;
  usefulInList: number;
  unjudgedEligible: number;
  observed: string[];
  hypothesized: string[];
} {
  const eligible = eligibleSurfaces(options.result);
  const pool = usefulCountInPool(
    options.example.id,
    eligible,
    options.judgments,
  );
  const suggestions = options.result.suggestions;
  const usefulInList = suggestions.filter(
    (candidate) =>
      judgedUseful(options.judgments, options.example.id, candidate) === true,
  ).length;
  const unsuitableInList = suggestions.filter((candidate) => {
    const flag = judgedUseful(options.judgments, options.example.id, candidate);
    return flag === false;
  }).length;
  const tags: FailureTag[] = [];
  const observed: string[] = [];
  const hypothesized: string[] = [];

  if (options.example.expectedBehavior === "ambiguous") tags.push("ambiguous");
  if (pool.unjudged) tags.push("missing-judgments");

  const complete = pool.unjudged === 0;
  if (
    options.example.expectedBehavior === "abstain" &&
    suggestions.length === 0
  ) {
    tags.push("appropriate-abstention");
  }
  if (complete && pool.useful === 0) tags.push("retrieval");
  if (complete && pool.useful > 0 && usefulInList === 0 && suggestions.length) {
    tags.push("selection");
  }
  if (usefulInList > 0) {
    const firstUseful = suggestions.findIndex(
      (candidate) =>
        judgedUseful(options.judgments, options.example.id, candidate) === true,
    );
    const unsuitableAbove = suggestions
      .slice(0, Math.max(0, firstUseful))
      .some(
        (candidate) =>
          judgedUseful(options.judgments, options.example.id, candidate) ===
          false,
      );
    if (unsuitableAbove) tags.push("ranking");
  }
  if (unsuitableInList > 0) tags.push("filtering");
  const listFullyJudged = suggestions.every(
    (candidate) =>
      judgedUseful(options.judgments, options.example.id, candidate) != null,
  );
  if (suggestions.length > 0 && usefulInList === 0 && listFullyJudged) {
    tags.push("abstention");
  }
  if (
    suggestions.length === 0 &&
    ((complete && pool.useful > 0) || (!complete && pool.useful > 0))
  ) {
    tags.push("abstention");
  }

  for (const candidate of suggestions) {
    const judgment = judgmentFor(
      options.judgments,
      options.example.id,
      candidate,
    );
    if (!judgment || isUseful(judgment.derivedClassification)) continue;
    observed.push(...judgment.errorCategories);
    const record = options.result.candidates.find(
      (item) => item.surface === candidate,
    );
    if (record?.scoringMethod === "first-token-approx") {
      observed.push("first-token-approx");
    }
    if ((graphDistance(record ?? ({} as EvalCandidateRecord)) ?? 1) > 1) {
      observed.push("multi-hop-expansion");
    }
  }

  if (options.example.categories.includes("idiom")) {
    hypothesized.push("idiomatic-expression");
  }
  const multiTokenMethod = options.result.multiTokenMethod;
  if (
    multiTokenMethod &&
    multiTokenMethod !== "none" &&
    (options.example.target.text.includes(" ") ||
      options.result.candidates.some(
        (candidate) => candidate.scoringMethod === "first-token-approx",
      ))
  ) {
    hypothesized.push("multi-token-or-first-token-scoring");
  }

  let primary: FailureTag = "success";
  if (tags.includes("missing-judgments") && pool.useful === 0) {
    primary = "missing-judgments";
  } else if (tags.includes("appropriate-abstention") && !suggestions.length) {
    primary = "appropriate-abstention";
  } else if (tags.includes("retrieval")) primary = "retrieval";
  else if (tags.includes("abstention") && !suggestions.length) {
    primary = "abstention";
  } else if (tags.includes("selection")) primary = "selection";
  else if (tags.includes("ranking")) primary = "ranking";
  else if (tags.includes("filtering")) primary = "filtering";
  else if (tags.includes("abstention")) primary = "abstention";
  else if (usefulInList > 0 && unsuitableInList === 0) primary = "success";

  return {
    primary,
    tags: [...new Set(tags)],
    usefulInPool: pool.useful,
    usefulInList,
    unjudgedEligible: pool.unjudged,
    observed: [...new Set(observed)],
    hypothesized: [...new Set(hypothesized)],
  };
}

function scoreValue(
  candidate: EvalCandidateRecord,
  signal: string,
): number | null {
  switch (signal) {
    case "logit":
      return candidate.logit;
    case "logProbability":
      return candidate.logProbability;
    case "comparableScore":
      return candidate.comparableScore;
    case "normalizedContextual":
      return candidate.normalized?.contextual ?? null;
    case "normalizedLexical":
      return candidate.normalized?.lexical ?? null;
    case "normalizedPrior":
      return candidate.normalized?.prior ?? null;
    case "normalizedFreq":
      return candidate.normalized?.freq ?? null;
    case "lexicalConfidence":
      return candidate.lexicalConfidence;
    case "prior":
      return candidate.prior;
    case "freq":
      return candidate.freq;
    case "baselineScore":
      return candidate.baselineScore;
    case "combinedScore":
      return candidate.combinedScore;
    default:
      return null;
  }
}

function ranks(values: number[]): number[] {
  const indexed = values
    .map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value || a.index - b.index);
  const out: number[] = Array.from({ length: values.length }, () => 0);
  for (let i = 0; i < indexed.length; ) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1]!.value === indexed[i]!.value) {
      j += 1;
    }
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) out[indexed[k]!.index] = rank;
    i = j + 1;
  }
  return out;
}

function pearson(xs: number[], ys: number[]): number | null {
  if (xs.length < 3 || xs.length !== ys.length) return null;
  const mx = mean(xs)!;
  const my = mean(ys)!;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i += 1) {
    const a = xs[i]! - mx;
    const b = ys[i]! - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (!dx || !dy) return null;
  return num / Math.sqrt(dx * dy);
}

function spearman(xs: number[], ys: number[]): number | null {
  return pearson(ranks(xs), ranks(ys));
}

function averagePrecision(scores: number[], labels: number[]): number | null {
  if (!scores.length || scores.length !== labels.length) return null;
  const rows = scores
    .map((score, index) => ({ score, label: labels[index]! }))
    .sort((a, b) => b.score - a.score);
  const positives = labels.filter(Boolean).length;
  if (!positives) return null;
  let hit = 0;
  let sum = 0;
  rows.forEach((row, index) => {
    if (!row.label) return;
    hit += 1;
    sum += hit / (index + 1);
  });
  return sum / positives;
}

function summarize(values: number[]) {
  if (!values.length) {
    return { n: 0, mean: null, p25: null, median: null, p75: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))]!;
  return {
    n: values.length,
    mean: mean(values),
    p25: at(0.25),
    median: at(0.5),
    p75: at(0.75),
  };
}

const SIGNALS = [
  "logit",
  "logProbability",
  "comparableScore",
  "normalizedContextual",
  "normalizedLexical",
  "normalizedPrior",
  "normalizedFreq",
  "lexicalConfidence",
  "prior",
  "freq",
  "baselineScore",
  "combinedScore",
] as const;

export function buildDiagnosticReport(options: {
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  judgments: CandidateJudgment[];
  suggestionLimit?: number;
  strategies?: string[];
}) {
  const suggestionLimit = options.suggestionLimit ?? 8;
  const judgments = indexJudgments(options.judgments);
  const selectedIds = new Set(options.examples.map((example) => example.id));
  const selectedResults = options.results.filter((row) =>
    selectedIds.has(row.exampleId),
  );
  const strategies =
    options.strategies ??
    [...new Set(selectedResults.map((row) => row.strategy))];
  const resultsByStrategy = new Map(
    strategies.map((strategy) => [
      strategy,
      selectedResults.filter((row) => row.strategy === strategy),
    ]),
  );

  const completeness = {
    cacheJudgments: options.judgments.length,
    strategies: {} as Record<string, unknown>,
    uniqueEligible: { total: 0, judged: 0, unjudged: 0 },
    references: { total: 0, judged: 0, unjudged: 0, skippedOriginal: 0 },
    inferenceCache: null as null | {
      rows: number;
      uniqueKeys: number;
      duplicateKeys: number;
      modelStrategyResults: number;
      note: string;
    },
    notes: [
      "Unjudged candidates are excluded from usefulness counts and are never treated as incorrect.",
      "Reference replacements that merely repeat the original target are skipped by the judging selector.",
    ],
  };

  const uniqueEligible = new Set<string>();
  const uniqueEligibleJudged = new Set<string>();
  for (const strategy of strategies) {
    const rows = resultsByStrategy.get(strategy) ?? [];
    const bySource: Record<
      string,
      { retrieved: number; eligible: number; judged: number; unjudged: number }
    > = {};
    let retrieved = 0;
    let eligible = 0;
    let suggestions = 0;
    let modelPredictions = 0;
    let judgedEligible = 0;
    let unjudgedEligible = 0;
    let judgedSuggestions = 0;
    for (const result of rows) {
      const eligibleSet = new Set(
        eligibleCandidates(result).map((item) => item.surface),
      );
      for (const candidate of result.candidates) {
        retrieved += 1;
        if (candidate.origin === "model") modelPredictions += 1;
        const source = candidateProvenanceSource(candidate);
        const sourceRow = (bySource[source] ??= {
          retrieved: 0,
          eligible: 0,
          judged: 0,
          unjudged: 0,
        });
        sourceRow.retrieved += 1;
        const judged = Boolean(
          judgmentFor(judgments, result.exampleId, candidate.surface),
        );
        if (eligibleSet.has(candidate.surface)) {
          eligible += 1;
          sourceRow.eligible += 1;
          uniqueEligible.add(`${result.exampleId}::${candidate.surface}`);
          if (judged) {
            judgedEligible += 1;
            sourceRow.judged += 1;
            uniqueEligibleJudged.add(`${result.exampleId}::${candidate.surface}`);
          } else {
            unjudgedEligible += 1;
            sourceRow.unjudged += 1;
          }
        }
      }
      for (const suggestion of result.suggestions) {
        suggestions += 1;
        if (judgmentFor(judgments, result.exampleId, suggestion)) {
          judgedSuggestions += 1;
        }
      }
    }
    completeness.strategies[strategy] = {
      examples: rows.length,
      retrieved,
      eligible,
      suggestions,
      modelPredictions,
      judgedEligible,
      unjudgedEligible,
      judgedSuggestions,
      bySource,
    };
  }
  completeness.uniqueEligible = {
    total: uniqueEligible.size,
    judged: uniqueEligibleJudged.size,
    unjudged: uniqueEligible.size - uniqueEligibleJudged.size,
  };
  for (const example of options.examples) {
    for (const replacement of evaluationReferences(example)) {
      if (replacement === example.target.text) {
        completeness.references.skippedOriginal += 1;
        continue;
      }
      completeness.references.total += 1;
      if (judgmentFor(judgments, example.id, replacement)) {
        completeness.references.judged += 1;
      } else {
        completeness.references.unjudged += 1;
      }
    }
  }

  const unionByExample = new Map<string, string[]>();
  for (const example of options.examples) {
    const surfaces = uniqueSurfaces(
      options.results
        .filter((row) => row.exampleId === example.id)
        .flatMap((row) => eligibleSurfaces(row)),
    );
    unionByExample.set(example.id, surfaces);
  }

  const performance: Record<string, Record<string, ListMetrics>> = {};
  const paired: Array<Record<string, unknown>> = [];
  for (const strategy of strategies) {
    const rows = resultsByStrategy.get(strategy) ?? [];
    const current = currentLists(options.examples, rows);
    const variants: Record<string, ListMetrics> = {
      current: evaluateLists({
        examples: options.examples,
        lists: current,
        judgments,
      }),
    };
    for (const kind of [
      "final-list-rank",
      "full-pool-rank",
      "full-pool-rank-filter",
    ] as const) {
      const lists = oracleLists({
        kind,
        examples: options.examples,
        results: rows,
        judgments,
        suggestionLimit,
      });
      variants[kind] = evaluateLists({
        examples: options.examples,
        lists,
        judgments,
      });
      const left = options.examples.map((example) => {
        const suggestions = current.get(example.id)?.suggestions ?? [];
        return suggestions
          .slice(0, 3)
          .some(
            (candidate) =>
              judgedUseful(judgments, example.id, candidate) === true,
          );
      });
      const right = options.examples.map((example) => {
        const suggestions = lists.get(example.id)?.suggestions ?? [];
        return suggestions
          .slice(0, 3)
          .some(
            (candidate) =>
              judgedUseful(judgments, example.id, candidate) === true,
          );
      });
      const comparison = pairedBinaryDifference(left, right);
      paired.push({
        strategy,
        left: "current",
        right: kind,
        metric: "top3-useful-unconditional",
        ...comparison,
        oracleMinusCurrent: -comparison.delta,
      });
    }
    performance[strategy] = variants;
  }

  const unionPerformance: Record<string, ListMetrics> = {};
  for (const kind of ["union-pool-rank", "union-pool-rank-filter"] as const) {
    unionPerformance[kind] = evaluateLists({
      examples: options.examples,
      lists: oracleLists({
        kind,
        examples: options.examples,
        results: selectedResults,
        unionByExample,
        judgments,
        suggestionLimit,
      }),
      judgments,
    });
  }

  const retrieval: Record<string, unknown> = {};
  for (const strategy of strategies) {
    const rows = resultsByStrategy.get(strategy) ?? [];
    const byId = new Map(rows.map((row) => [row.exampleId, row]));
    const distribution: CountMap = { "0": 0, "1": 0, "2": 0, "3": 0, "4+": 0 };
    const status: CountMap = {};
    type CapacityBreakdown = {
      examples: number;
      usefulCoverage: number;
      usefulCandidates: number;
    };
    const byPos: Record<string, CapacityBreakdown> = {};
    const bySource: Record<string, CapacityBreakdown> = {};
    const byCategory: Record<string, CapacityBreakdown> = {};
    const byProvenance: Record<string, { useful: number; judged: number }> = {};
    let completeExamples = 0;
    let usefulCoverage = 0;
    let usefulRichness = 0;
    const lowRecallUseful: string[] = [];
    for (const example of options.examples) {
      const result = byId.get(example.id);
      const surfaces = result ? eligibleSurfaces(result) : [];
      const pool = usefulCountInPool(example.id, surfaces, judgments);
      const recall = referenceRecall(example, surfaces);
      if (pool.unjudged) increment(status, "missing-judgments");
      else if (example.expectedBehavior === "abstain") {
        increment(status, "appropriate-abstention-candidate");
      } else if (example.expectedBehavior === "ambiguous") {
        increment(status, "ambiguous");
      } else if (pool.useful === 0) increment(status, "retrieval-failure");
      else increment(status, "retrieval-success");

      if (!pool.unjudged) {
        completeExamples += 1;
        increment(distribution, capacityBucket(pool.useful));
        if (pool.useful) usefulCoverage += 1;
        usefulRichness += pool.useful;
        const pos = example.target.pos ?? "unknown";
        const posRow = (byPos[pos] ??= {
          examples: 0,
          usefulCoverage: 0,
          usefulCandidates: 0,
        });
        posRow.examples += 1;
        posRow.usefulCandidates += pool.useful;
        if (pool.useful) posRow.usefulCoverage += 1;
        const source = example.source.dataset ?? example.source.type;
        const sourceRow = (bySource[source] ??= {
          examples: 0,
          usefulCoverage: 0,
          usefulCandidates: 0,
        });
        sourceRow.examples += 1;
        sourceRow.usefulCandidates += pool.useful;
        if (pool.useful) sourceRow.usefulCoverage += 1;
        for (const category of example.categories.length
          ? example.categories
          : ["uncategorized"]) {
          const categoryRow = (byCategory[category] ??= {
            examples: 0,
            usefulCoverage: 0,
            usefulCandidates: 0,
          });
          categoryRow.examples += 1;
          categoryRow.usefulCandidates += pool.useful;
          if (pool.useful) categoryRow.usefulCoverage += 1;
        }
      }
      if (
        recall != null &&
        recall < 0.5 &&
        pool.useful > 0 &&
        pool.unjudged === 0
      ) {
        lowRecallUseful.push(example.id);
      }
      if (result) {
        for (const candidate of eligibleCandidates(result)) {
          const source = candidateProvenanceSource(candidate);
          const provenanceRow = (byProvenance[source] ??= {
            useful: 0,
            judged: 0,
          });
          const flag = judgedUseful(
            judgments,
            example.id,
            candidate.surface,
          );
          if (flag == null) continue;
          provenanceRow.judged += 1;
          if (flag) provenanceRow.useful += 1;
        }
      }
    }
    retrieval[strategy] = {
      completeExamples,
      usefulCoverage: proportion(usefulCoverage, completeExamples),
      averageUsefulCandidates: completeExamples
        ? usefulRichness / completeExamples
        : null,
      distribution,
      status,
      byPos,
      bySource,
      byCategory,
      byProvenance,
      lowReferenceRecallButUseful: lowRecallUseful.length,
      lowReferenceRecallButUsefulExamples: lowRecallUseful.slice(0, 12),
    };
  }

  const failures: Record<string, unknown> = {};
  const exampleInspections = [];
  for (const strategy of strategies) {
    const rows = resultsByStrategy.get(strategy) ?? [];
    const byId = new Map(rows.map((row) => [row.exampleId, row]));
    const primary: CountMap = {};
    const tags: CountMap = {};
    const byCategory: Record<string, CountMap> = {};
    const observed: CountMap = {};
    const hypothesized: CountMap = {};
    for (const example of options.examples) {
      const result = byId.get(example.id);
      if (!result) continue;
      const attribution = attributeFailures({ example, result, judgments });
      increment(primary, attribution.primary);
      for (const tag of attribution.tags) increment(tags, tag);
      for (const item of attribution.observed) increment(observed, item);
      for (const item of attribution.hypothesized) increment(hypothesized, item);
      for (const category of example.categories.length
        ? example.categories
        : ["uncategorized"]) {
        const categoryCounts = (byCategory[category] ??= {});
        increment(categoryCounts, attribution.primary);
      }
    }
    failures[strategy] = { primary, tags, byCategory, observed, hypothesized };
  }

  const provenance: Record<string, unknown> = {};
  for (const strategy of strategies) {
    const rows = resultsByStrategy.get(strategy) ?? [];
    const bySource: Record<
      string,
      {
        judged: number;
        useful: number;
        severe: number;
        uniqueUseful: number;
      }
    > = {};
    const byRelationship: Record<
      string,
      { judged: number; useful: number; severe: number }
    > = {};
    const bySense: Record<string, { judged: number; useful: number; severe: number }> =
      {};
    const byDistance: Record<string, { judged: number; useful: number }> = {};
    const byConfidence: Record<string, { judged: number; useful: number }> = {};
    const usefulSources = new Map<string, Set<string>>();
    for (const result of rows) {
      for (const candidate of eligibleCandidates(result)) {
        const judgment = judgmentFor(
          judgments,
          result.exampleId,
          candidate.surface,
        );
        if (!judgment) continue;
        const source = candidateProvenanceSource(candidate);
        const sourceStats = (bySource[source] ??= {
          judged: 0,
          useful: 0,
          severe: 0,
          uniqueUseful: 0,
        });
        sourceStats.judged += 1;
        const useful = isUseful(judgment.derivedClassification);
        if (useful) {
          sourceStats.useful += 1;
          const key = `${result.exampleId}::${candidate.surface}`;
          const set = usefulSources.get(key) ?? new Set<string>();
          set.add(source);
          usefulSources.set(key, set);
        }
        if (isSevereSemanticError(judgment.scores)) sourceStats.severe += 1;
        const relationship = candidateRelationship(candidate);
        const relationshipStats = (byRelationship[relationship] ??= {
          judged: 0,
          useful: 0,
          severe: 0,
        });
        relationshipStats.judged += 1;
        if (useful) relationshipStats.useful += 1;
        if (isSevereSemanticError(judgment.scores)) relationshipStats.severe += 1;
        const sense = candidateSenseRelation(candidate);
        const senseStats = (bySense[sense] ??= {
          judged: 0,
          useful: 0,
          severe: 0,
        });
        senseStats.judged += 1;
        if (useful) senseStats.useful += 1;
        if (isSevereSemanticError(judgment.scores)) senseStats.severe += 1;
        const distance = graphDistance(candidate);
        if (distance != null) {
          const bucket = String(distance);
          const distanceRow = (byDistance[bucket] ??= { judged: 0, useful: 0 });
          distanceRow.judged += 1;
          if (useful) distanceRow.useful += 1;
        }
        const confidence = candidate.lexicalConfidence;
        if (confidence != null) {
          const bucket =
            confidence >= 0.85 ? "high" : confidence >= 0.6 ? "mid" : "low";
          const confidenceRow = (byConfidence[bucket] ??= {
            judged: 0,
            useful: 0,
          });
          confidenceRow.judged += 1;
          if (useful) confidenceRow.useful += 1;
        }
      }
    }
    for (const sources of usefulSources.values()) {
      if (sources.size === 1) {
        const source = [...sources][0]!;
        bySource[source]!.uniqueUseful += 1;
      }
    }
    provenance[strategy] = {
      bySource,
      byRelationship,
      bySense,
      byDistance,
      byConfidence,
      note: "Persisted provenance stores the selected path for each lemma, not every retrieval path that produced it. Unique useful counts therefore describe the selected source, not exclusive multi-path ownership.",
    };
  }

  const rankingSignals: Record<string, unknown> = {};
  for (const strategy of strategies) {
    const rows = resultsByStrategy.get(strategy) ?? [];
    const signalStats: Record<string, unknown> = {};
    for (const signal of SIGNALS) {
      const useful: number[] = [];
      const marginal: number[] = [];
      const incorrect: number[] = [];
      const xs: number[] = [];
      const usefulLabels: number[] = [];
      const semantic: number[] = [];
      const grammar: number[] = [];
      const naturalness: number[] = [];
      const register: number[] = [];
      for (const result of rows) {
        for (const candidate of eligibleCandidates(result)) {
          const judgment = judgmentFor(
            judgments,
            result.exampleId,
            candidate.surface,
          );
          const value = scoreValue(candidate, signal);
          if (!judgment || value == null) continue;
          xs.push(value);
          usefulLabels.push(
            isUseful(judgment.derivedClassification) ? 1 : 0,
          );
          semantic.push(judgment.scores.semanticEquivalence);
          grammar.push(judgment.scores.grammaticalCorrectness);
          naturalness.push(judgment.scores.contextualNaturalness);
          register.push(judgment.scores.registerCompatibility);
          if (isUseful(judgment.derivedClassification)) useful.push(value);
          else if (judgment.derivedClassification === "marginal") {
            marginal.push(value);
          } else incorrect.push(value);
        }
      }
      const bins = [0, 0.25, 0.5, 0.75, 1.01];
      const usefulnessByRange: Array<{
        range: string;
        n: number;
        usefulRate: number | null;
      }> = [];
      if (xs.length) {
        const min = Math.min(...xs);
        const max = Math.max(...xs);
        const span = max - min || 1;
        for (let i = 0; i < bins.length - 1; i += 1) {
          const lo = min + bins[i]! * span;
          const hi = min + bins[i + 1]! * span;
          const selected = xs
            .map((value, index) => ({ value, label: usefulLabels[index]! }))
            .filter((row) =>
              i === bins.length - 2
                ? row.value >= lo && row.value <= hi
                : row.value >= lo && row.value < hi,
            );
          usefulnessByRange.push({
            range: `${lo.toFixed(3)}–${hi.toFixed(3)}`,
            n: selected.length,
            usefulRate: selected.length
              ? selected.filter((row) => row.label).length / selected.length
              : null,
          });
        }
      }
      signalStats[signal] = {
        useful: summarize(useful),
        marginal: summarize(marginal),
        incorrect: summarize(incorrect),
        spearmanUsefulness: spearman(xs, usefulLabels),
        spearmanSemantic: spearman(xs, semantic),
        spearmanGrammar: spearman(xs, grammar),
        spearmanNaturalness: spearman(xs, naturalness),
        spearmanRegister: spearman(xs, register),
        averagePrecision: averagePrecision(xs, usefulLabels),
        usefulnessByRange,
      };
    }

    let misleadingHighNormalized = 0;
    let lookupsWithNormalization = 0;
    for (const result of rows) {
      const scored = eligibleCandidates(result).filter(
        (candidate) =>
          candidate.normalized?.contextual != null &&
          candidate.comparableScore != null,
      );
      if (!scored.length) continue;
      lookupsWithNormalization += 1;
      const usefulRaw = scored
        .filter(
          (candidate) =>
            judgedUseful(judgments, result.exampleId, candidate.surface) ===
            true,
        )
        .map((candidate) => candidate.comparableScore!) ;
      const usefulMedian = usefulRaw.length
        ? [...usefulRaw].sort((a, b) => a - b)[
            Math.floor((usefulRaw.length - 1) / 2)
          ]!
        : null;
      for (const candidate of scored) {
        const useful = judgedUseful(
          judgments,
          result.exampleId,
          candidate.surface,
        );
        if (
          useful === false &&
          (candidate.normalized?.contextual ?? 0) >= 0.8 &&
          usefulMedian != null &&
          (candidate.comparableScore ?? 0) < usefulMedian
        ) {
          misleadingHighNormalized += 1;
        }
      }
    }

    const methodRates: Record<string, { judged: number; useful: number }> = {};
    for (const result of rows) {
      for (const candidate of eligibleCandidates(result)) {
        const method = candidate.scoringMethod ?? "none";
        const flag = judgedUseful(
          judgments,
          result.exampleId,
          candidate.surface,
        );
        if (flag == null) continue;
        const methodRow = (methodRates[method] ??= { judged: 0, useful: 0 });
        methodRow.judged += 1;
        if (flag) methodRow.useful += 1;
      }
    }

    rankingSignals[strategy] = {
      signals: signalStats,
      scoringMethods: methodRates,
      normalization: {
        lookupsWithNormalization,
        misleadingHighNormalized,
        note: "A high normalized contextual score is counted as potentially misleading when an unsuitable candidate is at least 0.8 after per-lookup min-max scaling and its raw comparable score is below that lookup's median useful raw score. This is a descriptive check, not a production threshold.",
      },
    };
  }

  for (const example of options.examples) {
    const strategiesForExample: Record<string, unknown> = {};
    for (const strategy of strategies) {
      const result = (resultsByStrategy.get(strategy) ?? []).find(
        (row) => row.exampleId === example.id,
      );
      if (!result) continue;
      const attribution = attributeFailures({ example, result, judgments });
      const oracles = Object.fromEntries(
        (
          [
            "final-list-rank",
            "full-pool-rank",
            "full-pool-rank-filter",
          ] as const
        ).map((kind) => [
          kind,
          buildOracleSuggestions({
            kind,
            exampleId: example.id,
            result,
            judgments,
            suggestionLimit,
          }).suggestions,
        ]),
      );
      strategiesForExample[strategy] = {
        suggestions: result.suggestions,
        oracles,
        failure: attribution,
        pool: eligibleCandidates(result).map((candidate) => {
          const judgment = judgmentFor(
            judgments,
            example.id,
            candidate.surface,
          );
          return {
            surface: candidate.surface,
            lemma: candidate.lemma,
            origin: candidate.origin,
            source: candidateProvenanceSource(candidate),
            relationship: candidateRelationship(candidate),
            path: candidatePath(candidate),
            senseRelation: candidateSenseRelation(candidate),
            exclusion: candidate.exclusion,
            survived: candidate.survived,
            combinedScore: candidate.combinedScore,
            comparableScore: candidate.comparableScore,
            normalized: candidate.normalized,
            lexicalConfidence: candidate.lexicalConfidence,
            prior: candidate.prior,
            freq: candidate.freq,
            scoringMethod: candidate.scoringMethod,
            judgment: judgment
              ? {
                  derivedClassification: judgment.derivedClassification,
                  scores: judgment.scores,
                  errorCategories: judgment.errorCategories,
                  explanation: judgment.explanation,
                }
              : null,
          };
        }),
      };
    }
    exampleInspections.push({
      exampleId: example.id,
      text: example.text,
      target: example.target,
      categories: example.categories,
      expectedBehavior: example.expectedBehavior ?? "suggest",
      references: evaluationReferences(example),
      unionOracle: buildOracleSuggestions({
        kind: "union-pool-rank-filter",
        exampleId: example.id,
        unionSurfaces: unionByExample.get(example.id),
        judgments,
        suggestionLimit,
      }).suggestions,
      strategies: strategiesForExample,
    });
  }

  const representatives = pickRepresentatives(exampleInspections, strategies);
  const recommendation = recommendNextInvestment({
    performance,
    retrieval,
    rankingSignals,
    unionPerformance,
    completeness,
  });

  return {
    schema: DIAGNOSTIC_SCHEMA,
    suggestionLimit,
    completeness,
    performance,
    unionPerformance,
    paired,
    retrieval,
    failures,
    provenance,
    rankingSignals,
    representatives,
    recommendation,
    notes: [
      "Oracle rankings use offline judgments that are unavailable during production inference.",
      "Oracle results are theoretical ceilings for the existing candidate pools, not deployable strategies.",
      "The union-pool oracle is a complementary-generation diagnostic and is not a ceiling of any single current strategy.",
      "Human reference replacements are non-exhaustive.",
      "Agent judgments are provisional and should be read with calibration results.",
      "Held-out test examples were not used.",
    ],
    examples: exampleInspections,
  };
}

function pickRepresentatives(
  examples: Array<{
    exampleId: string;
    text: string;
    target: EvaluationExample["target"];
    strategies: Record<string, unknown>;
  }>,
  strategies: string[],
) {
  const wanted: FailureTag[] = [
    "retrieval",
    "selection",
    "ranking",
    "filtering",
    "abstention",
  ];
  const picked: Record<string, unknown> = {};
  const used = new Set<string>();
  for (const tag of wanted) {
    for (const example of examples) {
      if (used.has(example.exampleId)) continue;
      for (const strategy of strategies) {
        const row = example.strategies[strategy] as
          | {
              failure?: { primary?: string; tags?: string[] };
              suggestions?: string[];
            }
          | undefined;
        if (!row) continue;
        const matched =
          row.failure?.primary === tag ||
          (tag === "abstention" && row.failure?.tags?.includes("abstention"));
        if (!matched) continue;
        picked[tag] = {
          exampleId: example.exampleId,
          strategy,
          text: example.text,
          target: example.target.text,
          suggestions: row.suggestions ?? [],
          failure: row.failure,
        };
        used.add(example.exampleId);
        break;
      }
      if (picked[tag]) break;
    }
  }
  return picked;
}

function recommendNextInvestment(input: {
  performance: Record<string, Record<string, ListMetrics>>;
  retrieval: Record<string, unknown>;
  rankingSignals: Record<string, unknown>;
  unionPerformance: Record<string, ListMetrics>;
  completeness: { uniqueEligible: { unjudged: number } };
}) {
  const baseline = input.performance.baseline;
  const distilbert = input.performance["distilbert-hybrid"];
  const modelOnly = input.performance["bert-mini-model-only"];
  const retrieval = input.retrieval.baseline as
    | { usefulCoverage?: Proportion; distribution?: CountMap }
    | undefined;
  const currentUseful =
    baseline?.current?.usefulCoverageUnconditional.rate ?? null;
  const currentTop1 = baseline?.current?.top1UsefulUnconditional.rate ?? null;
  const currentPrecision = baseline?.current?.precision ?? null;
  const finalListTop1 =
    baseline?.["final-list-rank"]?.top1UsefulUnconditional.rate ?? null;
  const rankCeiling =
    baseline?.["full-pool-rank"]?.usefulCoverageUnconditional.rate ?? null;
  const filterCeiling =
    baseline?.["full-pool-rank-filter"]?.usefulCoverageUnconditional.rate ??
    null;
  const retrievalCeiling = retrieval?.usefulCoverage?.rate ?? null;
  const zeroUseful = retrieval?.distribution?.["0"] ?? null;
  const unionCeiling =
    input.unionPerformance["union-pool-rank-filter"]?.usefulCoverageUnconditional
      .rate ?? null;
  const distilFilter =
    distilbert?.["full-pool-rank-filter"]?.usefulCoverageUnconditional.rate ??
    null;
  const distilTop1 = distilbert?.current?.top1UsefulUnconditional.rate ?? null;
  const distilCurrentCoverage =
    distilbert?.current?.usefulCoverageUnconditional.rate ?? null;
  const modelOnlyCeiling =
    modelOnly?.["full-pool-rank-filter"]?.usefulCoverageUnconditional.rate ??
    null;
  const distilSignals = input.rankingSignals["distilbert-hybrid"] as
    | {
        signals?: Record<
          string,
          { averagePrecision?: number | null; spearmanUsefulness?: number | null }
        >;
      }
    | undefined;
  const bestDistilAp =
    distilSignals?.signals?.logProbability?.averagePrecision ??
    distilSignals?.signals?.combinedScore?.averagePrecision ??
    null;

  const pct = (value: number | null) =>
    value == null ? "unavailable" : `${(value * 100).toFixed(1)}%`;

  const priorities: string[] = [];
  if (input.completeness.uniqueEligible.unjudged > 0) {
    priorities.push(
      `Oracle ceilings are incomplete: ${input.completeness.uniqueEligible.unjudged} eligible candidates are still unjudged and are excluded from usefulness counts.`,
    );
  }
  if (
    currentUseful != null &&
    filterCeiling != null &&
    filterCeiling - currentUseful >= 0.05
  ) {
    priorities.push(
      `Coverage is limited by retrieval. Perfect ranking and filtering of the baseline eligible pool raise useful coverage from ${pct(currentUseful)} to ${pct(filterCeiling)}. ${zeroUseful ?? "Some"} validation examples have no useful eligible candidate.`,
    );
  }
  if (
    currentTop1 != null &&
    finalListTop1 != null &&
    (finalListTop1 - currentTop1 >= 0.05 ||
      (currentPrecision != null && currentPrecision < 0.95))
  ) {
    priorities.push(
      `Ranking and filtering remain quality bottlenecks inside retrieved lists. Baseline top-1 usefulness is ${pct(currentTop1)} now and ${pct(finalListTop1)} after perfectly reordering the current list; measured precision is ${pct(currentPrecision)}.`,
    );
  }
  if (
    unionCeiling != null &&
    retrievalCeiling != null &&
    unionCeiling - retrievalCeiling >= 0.05
  ) {
    priorities.push(
      `Complementary candidate generation is supported by the union-pool ceiling of ${pct(unionCeiling)}, which is ${(
        (unionCeiling - retrievalCeiling) *
        100
      ).toFixed(1)} points above the baseline pool ceiling. This union is not a single-strategy architecture ceiling.`,
    );
  }
  if (modelOnlyCeiling != null) {
    priorities.push(
      `The existing model-only pool ceiling is ${pct(modelOnlyCeiling)}, so the current masked-model generator is not a stronger standalone replacement for WordNet retrieval.`,
    );
  }
  if (
    distilTop1 != null &&
    currentTop1 != null &&
    distilTop1 > currentTop1
  ) {
    priorities.push(
    `DistilBERT hybrid currently leads WordNet-backed strategies on top-1 usefulness (${pct(distilTop1)}) and useful coverage (${pct(distilCurrentCoverage)}), but its filtered pool ceiling is still ${pct(distilFilter)}.${
      bestDistilAp == null
        ? ""
        : ` Contextual log-probability average precision is ${bestDistilAp.toFixed(3)}.`
    } Even high-scoring candidates are often unusable. Current signals can support experiments with a lightweight ranker or cautious filtering, but they are not reliable enough for production confidence thresholds.`,
    );
  }
  if (
    currentUseful != null &&
    filterCeiling != null &&
    filterCeiling - currentUseful >= 0.05
  ) {
    priorities.push(
      "The next investment should prioritize better candidate generation or semantic modeling for coverage, while treating ranking and filtering of the current architecture as a secondary quality improvement. Ranking-only optimization cannot close the retrieval gap.",
    );
  }

  return {
    incompleteJudgments: input.completeness.uniqueEligible.unjudged,
    currentBaselineUsefulCoverage: currentUseful,
    currentBaselineTop1: currentTop1,
    baselineFinalListTop1: finalListTop1,
    baselineRankingCeiling: rankCeiling,
    baselineFilteringCeiling: filterCeiling,
    baselineRetrievalCeiling: retrievalCeiling,
    distilbertFilteringCeiling: distilFilter,
    modelOnlyFilteringCeiling: modelOnlyCeiling,
    unionFilteringCeiling: unionCeiling,
    priorities,
    caveat:
      "These recommendations are diagnostic. They do not change production ranking, retrieval, or filtering. Oracle judgments are unavailable during production inference.",
  };
}

function rateCell(stats: { judged: number; useful: number; severe?: number }) {
  return {
    useful: stats.judged ? stats.useful / stats.judged : null,
    severe:
      stats.severe == null || !stats.judged ? null : stats.severe / stats.judged,
  };
}

function appendBreakdown(
  lines: string[],
  title: string,
  rows: Record<string, { examples: number; usefulCoverage: number; usefulCandidates: number }>,
) {
  lines.push("", `### ${title}`, "");
  lines.push("| Group | Examples | Useful coverage | Avg useful candidates |");
  lines.push("|---|---:|---:|---:|");
  for (const [name, stats] of Object.entries(rows).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    lines.push(
      `| ${name} | ${stats.examples} | ${fmt(stats.examples ? stats.usefulCoverage / stats.examples : null)} | ${fmt(stats.examples ? stats.usefulCandidates / stats.examples : null)} |`,
    );
  }
}

export function renderDiagnosticMarkdown(report: ReturnType<typeof buildDiagnosticReport>) {
  const exampleCount =
    report.performance.baseline?.current?.examples ??
    Object.values(report.performance)[0]?.current?.examples ??
    0;
  const lines = [
    "# Thesaurus architecture diagnostic",
    "",
    "Oracle judgments are unavailable during production inference. Oracle results are theoretical ceilings, not deployable strategies.",
    "",
    "## Judgment completeness",
    "",
    `Unique eligible candidates: ${report.completeness.uniqueEligible.judged}/${report.completeness.uniqueEligible.total} judged; ${report.completeness.uniqueEligible.unjudged} unjudged.`,
    `Human reference replacements: ${report.completeness.references.judged}/${report.completeness.references.total} judged; ${report.completeness.references.unjudged} unjudged; ${report.completeness.references.skippedOriginal} original-target references skipped.`,
    report.completeness.uniqueEligible.unjudged
      ? "Oracle and retrieval-capacity numbers below exclude unjudged candidates and are lower bounds until those judgments are complete."
      : "Eligible-pool judgments are complete for the strategies in this run.",
    report.completeness.inferenceCache
      ? `Inference cache: ${report.completeness.inferenceCache.uniqueKeys} unique keys across ${report.completeness.inferenceCache.rows} rows.`
      : "Inference cache summary was not attached.",
    "Unjudged candidates are never treated as incorrect.",
    "",
    "| Strategy | Retrieved | Eligible | Model predictions | Judged eligible | Unjudged eligible | Suggestions judged |",
    "|---|---:|---:|---:|---:|---:|---:|",
  ];
  for (const [strategy, row] of Object.entries(report.completeness.strategies)) {
    const item = row as {
      retrieved: number;
      eligible: number;
      modelPredictions: number;
      judgedEligible: number;
      unjudgedEligible: number;
      judgedSuggestions: number;
      suggestions: number;
      bySource: Record<
        string,
        { retrieved: number; eligible: number; judged: number; unjudged: number }
      >;
    };
    lines.push(
      `| ${strategy} | ${item.retrieved} | ${item.eligible} | ${item.modelPredictions} | ${item.judgedEligible} | ${item.unjudgedEligible} | ${item.judgedSuggestions}/${item.suggestions} |`,
    );
  }
  lines.push("", "### Completeness by candidate source", "");
  lines.push("| Strategy | Source | Retrieved | Eligible | Judged | Unjudged |");
  lines.push("|---|---|---:|---:|---:|---:|");
  for (const [strategy, row] of Object.entries(report.completeness.strategies)) {
    const item = row as {
      bySource: Record<
        string,
        { retrieved: number; eligible: number; judged: number; unjudged: number }
      >;
    };
    for (const [source, stats] of Object.entries(item.bySource)) {
      lines.push(
        `| ${strategy} | ${source} | ${stats.retrieved} | ${stats.eligible} | ${stats.judged} | ${stats.unjudged} |`,
      );
    }
  }

  lines.push("", "## Current versus oracle performance", "");
  lines.push(
    "Conditional metrics are computed only on examples that returned at least one suggestion. Oracle variants use offline judgments and are not deployable.",
  );
  const incompleteLists = Object.values(report.performance).some((variants) =>
    Object.values(variants).some((metrics) => metrics.incompleteExamples > 0),
  );
  if (incompleteLists) {
    lines.push(
      "Lists with a missing result or an unjudged suggestion are incomplete. Top-1, top-3, and coverage rates are lower bounds: an unjudged suggestion is not counted as useful. Precision excludes incomplete lists.",
    );
  }
  lines.push("");
  lines.push(
    "| Strategy | Variant | Top-1 uncond. | Top-1 cond. | Top-3 uncond. | Top-3 cond. | Coverage uncond. | Coverage cond. | Precision | Severe semantic | Abstention | Avg suggestions | Avg useful |",
  );
  lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const [strategy, variants] of Object.entries(report.performance)) {
    for (const [variant, metrics] of Object.entries(variants)) {
      lines.push(
        `| ${strategy} | ${variant} | ${fmt(metrics.top1UsefulUnconditional.rate)} | ${fmt(metrics.top1UsefulConditional.rate)} | ${fmt(metrics.top3SuccessUnconditional.rate)} | ${fmt(metrics.top3SuccessConditional.rate)} | ${fmt(metrics.usefulCoverageUnconditional.rate)} | ${fmt(metrics.usefulCoverageConditional.rate)} | ${fmt(metrics.precision)} | ${fmt(metrics.severeSemanticErrorRate)} | ${fmt(metrics.abstention.rate)} | ${fmt(metrics.averageSuggestions)} | ${fmt(metrics.averageUsefulSuggestions)} |`,
      );
    }
  }
  lines.push("", "### Union-pool diagnostic", "");
  lines.push(
    "The union pool combines eligible candidates retrieved by any evaluated strategy. It is not a ceiling of the current single-strategy architecture.",
  );
  lines.push("");
  lines.push(
    "| Variant | Top-1 uncond. | Top-1 cond. | Top-3 uncond. | Coverage uncond. | Precision | Severe semantic | Abstention | Avg suggestions | Avg useful |",
  );
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const [variant, metrics] of Object.entries(report.unionPerformance)) {
    lines.push(
      `| ${variant} | ${fmt(metrics.top1UsefulUnconditional.rate)} | ${fmt(metrics.top1UsefulConditional.rate)} | ${fmt(metrics.top3SuccessUnconditional.rate)} | ${fmt(metrics.usefulCoverageUnconditional.rate)} | ${fmt(metrics.precision)} | ${fmt(metrics.severeSemanticErrorRate)} | ${fmt(metrics.abstention.rate)} | ${fmt(metrics.averageSuggestions)} | ${fmt(metrics.averageUsefulSuggestions)} |`,
    );
  }

  lines.push("", "### Paired top-3 comparisons", "");
  lines.push(
    "Positive oracle-minus-current values mean the oracle recovered examples that the current list missed. Intervals are Wilson intervals on the underlying rates in the JSON report.",
  );
  lines.push("");
  lines.push("| Strategy | Oracle | Current only | Oracle only | Oracle minus current |");
  lines.push("|---|---|---:|---:|---:|");
  for (const row of report.paired) {
    const item = row as {
      strategy: string;
      right: string;
      leftOnly: number;
      rightOnly: number;
      oracleMinusCurrent?: number;
      delta: number;
    };
    lines.push(
      `| ${item.strategy} | ${item.right} | ${item.leftOnly} | ${item.rightOnly} | ${fmt(item.oracleMinusCurrent ?? -item.delta)} |`,
    );
  }

  lines.push("", "## Retrieval capacity", "");
  lines.push(
    "Useful coverage is the maximum achievable suggestion coverage of the eligible pool. Zero-useful rows are retrieval-capacity limits, not ranking failures.",
  );
  lines.push("");
  lines.push(
    "| Strategy | Complete examples | Useful coverage | Avg useful candidates | 0 | 1 | 2 | 3 | 4+ | Low reference recall but useful |",
  );
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const [strategy, row] of Object.entries(report.retrieval)) {
    const item = row as {
      completeExamples: number;
      usefulCoverage: Proportion;
      averageUsefulCandidates: number | null;
      distribution: CountMap;
      lowReferenceRecallButUseful: number;
    };
    lines.push(
      `| ${strategy} | ${item.completeExamples} | ${fmt(item.usefulCoverage.rate)} | ${fmt(item.averageUsefulCandidates)} | ${item.distribution["0"] ?? 0} | ${item.distribution["1"] ?? 0} | ${item.distribution["2"] ?? 0} | ${item.distribution["3"] ?? 0} | ${item.distribution["4+"] ?? 0} | ${item.lowReferenceRecallButUseful} |`,
    );
  }
  lines.push("", "### Retrieval status", "");
  lines.push(
    "Status separates genuine retrieval failures from ambiguous examples, expected abstentions, and missing judgments. Ambiguous and abstain labels take precedence over a zero-useful count.",
  );
  lines.push("");
  lines.push("| Strategy | Retrieval success | Retrieval failure | Ambiguous | Expected abstention | Missing judgments |");
  lines.push("|---|---:|---:|---:|---:|---:|");
  for (const [strategy, row] of Object.entries(report.retrieval)) {
    const item = row as { status: CountMap };
    lines.push(
      `| ${strategy} | ${item.status["retrieval-success"] ?? 0} | ${item.status["retrieval-failure"] ?? 0} | ${item.status.ambiguous ?? 0} | ${item.status["appropriate-abstention-candidate"] ?? 0} | ${item.status["missing-judgments"] ?? 0} |`,
    );
  }
  const baselineRetrieval = report.retrieval.baseline as
    | {
        byPos: Record<string, { examples: number; usefulCoverage: number; usefulCandidates: number }>;
        bySource: Record<string, { examples: number; usefulCoverage: number; usefulCandidates: number }>;
        byCategory: Record<string, { examples: number; usefulCoverage: number; usefulCandidates: number }>;
        byProvenance: Record<string, { useful: number; judged: number }>;
        lowReferenceRecallButUsefulExamples: string[];
      }
    | undefined;
  if (baselineRetrieval) {
    appendBreakdown(lines, "Baseline retrieval by part of speech", baselineRetrieval.byPos);
    appendBreakdown(lines, "Baseline retrieval by dataset source", baselineRetrieval.bySource);
    appendBreakdown(lines, "Baseline retrieval by linguistic category", baselineRetrieval.byCategory);
    lines.push("", "### Baseline useful candidates by provenance", "");
    lines.push("| Source | Judged | Useful | Useful rate |");
    lines.push("|---|---:|---:|---:|");
    for (const [source, stats] of Object.entries(baselineRetrieval.byProvenance)) {
      lines.push(
        `| ${source} | ${stats.judged} | ${stats.useful} | ${fmt(stats.judged ? stats.useful / stats.judged : null)} |`,
      );
    }
    if (baselineRetrieval.lowReferenceRecallButUsefulExamples.length) {
      lines.push("");
      lines.push(
        `Low human-reference recall with useful alternatives, first examples: ${baselineRetrieval.lowReferenceRecallButUsefulExamples
          .map((id) => `\`${id}\``)
          .join(", ")}.`,
      );
    }
  }

  lines.push("", "## Failure attribution", "");
  lines.push(
    "Primary attribution assigns one label per example. Tags are non-exclusive. Abstention is usually tagged when unsuitable suggestions are returned, even if the primary label is retrieval or selection.",
  );
  lines.push("");
  lines.push("| Strategy | Retrieval | Selection | Ranking | Filtering | Abstention | Success |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  for (const [strategy, row] of Object.entries(report.failures)) {
    const item = row as { primary: CountMap };
    const pct = (count: number | undefined) =>
      `${count ?? 0} (${fmt(exampleCount ? (count ?? 0) / exampleCount : null)})`;
    lines.push(
      `| ${strategy} | ${pct(item.primary.retrieval)} | ${pct(item.primary.selection)} | ${pct(item.primary.ranking)} | ${pct(item.primary.filtering)} | ${pct(item.primary.abstention)} | ${pct(item.primary.success)} |`,
    );
  }
  lines.push("", "### Non-exclusive failure tags", "");
  lines.push("| Strategy | Retrieval | Selection | Ranking | Filtering | Abstention | Ambiguous |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  for (const [strategy, row] of Object.entries(report.failures)) {
    const item = row as { tags: CountMap };
    lines.push(
      `| ${strategy} | ${item.tags.retrieval ?? 0} | ${item.tags.selection ?? 0} | ${item.tags.ranking ?? 0} | ${item.tags.filtering ?? 0} | ${item.tags.abstention ?? 0} | ${item.tags.ambiguous ?? 0} |`,
    );
  }
  lines.push("", "### Observed error evidence and hypothesized causes", "");
  lines.push(
    "Observed counts come from judged unsuitable suggestions and candidate traces. Hypothesized causes are labels only; they are not treated as proven causality.",
  );
  for (const [strategy, row] of Object.entries(report.failures)) {
    const item = row as { observed: CountMap; hypothesized: CountMap };
    const observed = Object.entries(item.observed)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => `${name} ${count}`)
      .join(", ");
    const hypothesized = Object.entries(item.hypothesized)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => `${name} ${count}`)
      .join(", ");
    lines.push("");
    lines.push(`- **${strategy} observed:** ${observed || "none"}`);
    lines.push(`- **${strategy} hypothesized:** ${hypothesized || "none"}`);
  }
  const baselineFailures = report.failures.baseline as
    | { byCategory: Record<string, CountMap> }
    | undefined;
  if (baselineFailures) {
    lines.push("", "### Baseline primary failures by linguistic category", "");
    lines.push("| Category | Retrieval | Selection | Ranking | Filtering | Success |");
    lines.push("|---|---:|---:|---:|---:|---:|");
    for (const [category, counts] of Object.entries(baselineFailures.byCategory).sort(
      (a, b) => a[0].localeCompare(b[0]),
    )) {
      lines.push(
        `| ${category} | ${counts.retrieval ?? 0} | ${counts.selection ?? 0} | ${counts.ranking ?? 0} | ${counts.filtering ?? 0} | ${counts.success ?? 0} |`,
      );
    }
  }

  lines.push("", "## Candidate provenance", "");
  lines.push(
    "Persisted traces keep one selected path per lemma. Relationship rows split also-see expansion into direct, reverse, and multi-hop paths.",
  );
  for (const [strategy, row] of Object.entries(report.provenance)) {
    const item = row as {
      bySource: Record<
        string,
        { judged: number; useful: number; severe: number; uniqueUseful: number }
      >;
      byRelationship: Record<
        string,
        { judged: number; useful: number; severe: number }
      >;
      bySense: Record<string, { judged: number; useful: number; severe: number }>;
      byDistance: Record<string, { judged: number; useful: number }>;
      byConfidence: Record<string, { judged: number; useful: number }>;
    };
    lines.push("", `### ${strategy}`, "");
    lines.push("| Source | Judged | Useful rate | Severe rate | Useful count |");
    lines.push("|---|---:|---:|---:|---:|");
    for (const [source, stats] of Object.entries(item.bySource)) {
      const rates = rateCell(stats);
      lines.push(
        `| ${source} | ${stats.judged} | ${fmt(rates.useful)} | ${fmt(rates.severe)} | ${stats.useful} |`,
      );
    }
    lines.push("");
    lines.push("| Relationship | Judged | Useful rate | Severe rate |");
    lines.push("|---|---:|---:|---:|");
    for (const [relationship, stats] of Object.entries(item.byRelationship ?? {})) {
      const rates = rateCell(stats);
      lines.push(
        `| ${relationship} | ${stats.judged} | ${fmt(rates.useful)} | ${fmt(rates.severe)} |`,
      );
    }
    lines.push("");
    lines.push("| Sense relation | Judged | Useful rate | Severe rate |");
    lines.push("|---|---:|---:|---:|");
    for (const [sense, stats] of Object.entries(item.bySense ?? {})) {
      const rates = rateCell(stats);
      lines.push(
        `| ${sense} | ${stats.judged} | ${fmt(rates.useful)} | ${fmt(rates.severe)} |`,
      );
    }
    lines.push("");
    lines.push("| Graph distance | Judged | Useful rate |");
    lines.push("|---|---:|---:|");
    for (const [distance, stats] of Object.entries(item.byDistance)) {
      lines.push(
        `| ${distance} | ${stats.judged} | ${fmt(stats.judged ? stats.useful / stats.judged : null)} |`,
      );
    }
    lines.push("");
    lines.push("| Lexical confidence | Judged | Useful rate |");
    lines.push("|---|---:|---:|");
    for (const [bucket, stats] of Object.entries(item.byConfidence)) {
      lines.push(
        `| ${bucket} | ${stats.judged} | ${fmt(stats.judged ? stats.useful / stats.judged : null)} |`,
      );
    }
  }

  lines.push("", "## Ranking signals", "");
  lines.push(
    "These associations are descriptive. They do not select production weights or thresholds.",
  );
  lines.push("");
  lines.push(
    "| Strategy | Signal | Spearman usefulness | Spearman semantic | Spearman grammar | Spearman naturalness | Average precision | Useful median | Incorrect median |",
  );
  lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const [strategy, row] of Object.entries(report.rankingSignals)) {
    const item = row as {
      signals: Record<
        string,
        {
          spearmanUsefulness: number | null;
          spearmanSemantic: number | null;
          spearmanGrammar: number | null;
          spearmanNaturalness: number | null;
          averagePrecision: number | null;
          useful: { median: number | null };
          incorrect: { median: number | null };
          usefulnessByRange: Array<{
            range: string;
            n: number;
            usefulRate: number | null;
          }>;
        }
      >;
      scoringMethods: Record<string, { judged: number; useful: number }>;
      normalization: {
        lookupsWithNormalization: number;
        misleadingHighNormalized: number;
      };
    };
    for (const [signal, stats] of Object.entries(item.signals)) {
      if (stats.spearmanUsefulness == null && stats.averagePrecision == null) {
        continue;
      }
      lines.push(
        `| ${strategy} | ${signal} | ${fmt(stats.spearmanUsefulness)} | ${fmt(stats.spearmanSemantic)} | ${fmt(stats.spearmanGrammar)} | ${fmt(stats.spearmanNaturalness)} | ${fmt(stats.averagePrecision)} | ${fmt(stats.useful.median)} | ${fmt(stats.incorrect.median)} |`,
      );
    }
  }
  lines.push("", "### Usefulness by combined-score range", "");
  for (const strategy of ["baseline", "distilbert-hybrid", "bert-mini-model-only"]) {
    const item = report.rankingSignals[strategy] as
      | {
          signals: Record<
            string,
            {
              usefulnessByRange: Array<{
                range: string;
                n: number;
                usefulRate: number | null;
              }>;
            }
          >;
        }
      | undefined;
    const ranges =
      item?.signals.combinedScore?.usefulnessByRange ??
      item?.signals.logProbability?.usefulnessByRange ??
      [];
    if (!ranges.length) continue;
    lines.push("", `#### ${strategy}`, "");
    lines.push("| Range | N | Useful rate |");
    lines.push("|---|---:|---:|");
    for (const range of ranges) {
      lines.push(`| ${range.range} | ${range.n} | ${fmt(range.usefulRate)} |`);
    }
  }
  lines.push("", "### Scoring method and normalization", "");
  lines.push("| Strategy | Method | Judged | Useful rate |");
  lines.push("|---|---|---:|---:|");
  for (const [strategy, row] of Object.entries(report.rankingSignals)) {
    const item = row as {
      scoringMethods: Record<string, { judged: number; useful: number }>;
    };
    for (const [method, stats] of Object.entries(item.scoringMethods)) {
      lines.push(
        `| ${strategy} | ${method} | ${stats.judged} | ${fmt(stats.judged ? stats.useful / stats.judged : null)} |`,
      );
    }
  }
  lines.push("");
  for (const [strategy, row] of Object.entries(report.rankingSignals)) {
    const item = row as {
      normalization: {
        lookupsWithNormalization: number;
        misleadingHighNormalized: number;
      };
    };
    lines.push(
      `- **${strategy}:** ${item.normalization.lookupsWithNormalization} lookups had normalized contextual scores; ${item.normalization.misleadingHighNormalized} unsuitable candidates received a high normalized score while remaining below that lookup's median useful raw score.`,
    );
  }

  lines.push("", "## Representative failures", "");
  for (const [tag, row] of Object.entries(report.representatives)) {
    const item = row as {
      exampleId: string;
      strategy: string;
      text: string;
      target: string;
      suggestions: string[];
    };
    lines.push(
      `- **${tag}** · ${item.strategy} · \`${item.exampleId}\` · target \`${item.target}\` · suggestions: ${item.suggestions.join(", ") || "none"}`,
    );
    lines.push(`  ${item.text}`);
  }

  lines.push("", "## Recommendation", "");
  for (const priority of report.recommendation.priorities) {
    lines.push(`- ${priority}`);
  }
  lines.push("");
  lines.push(report.recommendation.caveat);
  lines.push("");
  lines.push("## Notes", "");
  for (const note of report.notes) lines.push(`- ${note}`);
  lines.push("");
  return `${lines.join("\n")}\n`;
}

function fmt(value: number | null | undefined) {
  return value == null ? "—" : value.toFixed(3);
}
