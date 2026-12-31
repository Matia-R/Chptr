import { isSevereSemanticError, isUseful } from "./classify.ts";
import { eligibleCandidates } from "./pool.ts";
import { evaluationReferences } from "./references.ts";
import type {
  CandidateJudgment,
  EvaluationExample,
  ExampleRunResult,
} from "./schema.ts";

export type Proportion = {
  numerator: number;
  denominator: number;
  rate: number | null;
  ci95: [number, number] | null;
};

export type StrategyMetrics = {
  examples: number;
  judgedExamples: number;
  coverage: Proportion;
  usefulCoverage: Proportion;
  noUsefulDespiteSuggestions: Proportion;
  abstention: Proportion;
  appropriateAbstention: Proportion;
  top1Useful: Proportion;
  top1Excellent: Proportion;
  top3Success: Proportion;
  precisionAt3: number | null;
  cyclingPrecision: number | null;
  mrr: number | null;
  ndcg: number | null;
  referenceRecall: number | null;
  referenceSuggestionRecall: number | null;
  usefulPoolAvailability: Proportion;
  averagePoolSize: number | null;
  averageUsefulRetrieved: number | null;
  averageUsefulExcluded: number | null;
  incorrectSuggestionRate: number | null;
  severeSemanticErrorRate: number | null;
  antonymRate: number | null;
  grammaticalErrorRate: number | null;
  unnaturalRate: number | null;
  registerMismatchRate: number | null;
  averageUsefulSuggestions: number | null;
  averageUnsuitableSuggestions: number | null;
  retrievalMode: "exhaustive" | "partial";
};

function proportion(numerator: number, denominator: number): Proportion {
  const rate = denominator === 0 ? null : numerator / denominator;
  return {
    numerator,
    denominator,
    rate,
    ci95: rate == null ? null : wilsonInterval(numerator, denominator),
  };
}

export function wilsonInterval(
  successes: number,
  n: number,
  z = 1.96,
): [number, number] {
  if (n <= 0) return [0, 0];
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return [
    Math.max(0, (center - margin) / denom),
    Math.min(1, (center + margin) / denom),
  ];
}

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function dcg(relevances: number[]): number {
  return relevances.reduce(
    (sum, rel, index) => sum + rel / Math.log2(index + 2),
    0,
  );
}

function relevance(judgment: CandidateJudgment | undefined): number {
  if (!judgment) return 0;
  if (judgment.derivedClassification === "excellent") return 3;
  if (judgment.derivedClassification === "acceptable") return 2;
  if (judgment.derivedClassification === "marginal") return 1;
  return 0;
}

export function judgmentKey(exampleId: string, candidate: string): string {
  // Case is part of the surface form. Sentence-initial `Abruptly` and the
  // uncapitalized reference `abruptly` are distinct replacements.
  return `${exampleId}::${candidate}`;
}

export function indexJudgments(judgments: CandidateJudgment[]) {
  const map = new Map<string, CandidateJudgment>();
  for (const judgment of judgments) {
    map.set(judgmentKey(judgment.exampleId, judgment.candidate), judgment);
  }
  return map;
}

export function computeStrategyMetrics(options: {
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  judgments: Map<string, CandidateJudgment>;
  exhaustive?: boolean;
}): StrategyMetrics {
  const byId = new Map(options.results.map((row) => [row.exampleId, row]));
  let judgedExamples = 0;
  let withSuggestions = 0;
  let withUseful = 0;
  let noUseful = 0;
  let abstained = 0;
  let abstainExpected = 0;
  let appropriateAbstain = 0;
  let top1Useful = 0;
  let top1Excellent = 0;
  let top3 = 0;
  let judgedTop1 = 0;
  let judgedTop3 = 0;
  const precision3: number[] = [];
  const cyclingPrecision: number[] = [];
  const mrr: number[] = [];
  const ndcg: number[] = [];
  const recalls: number[] = [];
  const suggestionRecalls: number[] = [];
  let usefulPool = 0;
  let poolJudged = 0;
  const poolSizes: number[] = [];
  const usefulRetrieved: number[] = [];
  const usefulExcluded: number[] = [];
  const incorrectRates: number[] = [];
  const severeRates: number[] = [];
  const antonymRates: number[] = [];
  const grammarRates: number[] = [];
  const unnaturalRates: number[] = [];
  const registerRates: number[] = [];
  const usefulCounts: number[] = [];
  const unsuitableCounts: number[] = [];

  for (const example of options.examples) {
    const result = byId.get(example.id);
    if (!result) continue;
    const suggestions = result.suggestions;
    if (suggestions.length) withSuggestions += 1;
    else abstained += 1;
    if (example.expectedBehavior === "abstain") {
      abstainExpected += 1;
      if (!suggestions.length) appropriateAbstain += 1;
    }

    const judgedSuggestions = suggestions
      .map((candidate) =>
        options.judgments.get(judgmentKey(example.id, candidate)),
      )
      .filter((item): item is CandidateJudgment => Boolean(item));
    const completeList =
      suggestions.length > 0 && judgedSuggestions.length === suggestions.length;
    if (completeList) judgedExamples += 1;

    const usefulFlags = suggestions.map((candidate) => {
      const judgment = options.judgments.get(
        judgmentKey(example.id, candidate),
      );
      return judgment ? isUseful(judgment.derivedClassification) : false;
    });
    const first = suggestions.length
      ? options.judgments.get(judgmentKey(example.id, suggestions[0] ?? ""))
      : undefined;
    if (first) {
      judgedTop1 += 1;
      if (isUseful(first.derivedClassification)) top1Useful += 1;
      if (first.derivedClassification === "excellent") top1Excellent += 1;
    }
    const top3Judged = suggestions
      .slice(0, 3)
      .map((candidate) =>
        options.judgments.get(judgmentKey(example.id, candidate)),
      );
    const top3Complete =
      suggestions.length > 0 &&
      top3Judged.every((item) => Boolean(item));
    if (top3Complete) {
      judgedTop3 += 1;
      if (usefulFlags.slice(0, 3).some(Boolean)) top3 += 1;
    }
    if (completeList) {
      if (usefulFlags.some(Boolean)) withUseful += 1;
      else noUseful += 1;
      const top3Judged = suggestions.slice(0, 3);
      if (top3Judged.length) {
        precision3.push(
          top3Judged.filter((candidate) => {
            const judgment = options.judgments.get(
              judgmentKey(example.id, candidate),
            );
            return judgment ? isUseful(judgment.derivedClassification) : false;
          }).length / top3Judged.length,
        );
      }
      cyclingPrecision.push(
        usefulFlags.filter(Boolean).length / suggestions.length,
      );
      const firstUseful = usefulFlags.findIndex(Boolean);
      mrr.push(firstUseful >= 0 ? 1 / (firstUseful + 1) : 0);
      const rels = suggestions.map((candidate) =>
        relevance(options.judgments.get(judgmentKey(example.id, candidate))),
      );
      const ideal = [...rels].sort((a, b) => b - a);
      const idealDcg = dcg(ideal);
      ndcg.push(idealDcg === 0 ? 0 : dcg(rels) / idealDcg);
      usefulCounts.push(usefulFlags.filter(Boolean).length);
      unsuitableCounts.push(usefulFlags.filter((flag) => !flag).length);
      incorrectRates.push(
        judgedSuggestions.filter(
          (item) => item.derivedClassification === "incorrect",
        ).length / judgedSuggestions.length,
      );
      severeRates.push(
        judgedSuggestions.filter((item) => isSevereSemanticError(item.scores))
          .length / judgedSuggestions.length,
      );
      antonymRates.push(
        judgedSuggestions.filter((item) =>
          item.errorCategories.includes("antonym-or-contradiction"),
        ).length / judgedSuggestions.length,
      );
      grammarRates.push(
        judgedSuggestions.filter(
          (item) => item.scores.grammaticalCorrectness <= 1,
        ).length / judgedSuggestions.length,
      );
      unnaturalRates.push(
        judgedSuggestions.filter(
          (item) => item.scores.contextualNaturalness <= 1,
        ).length / judgedSuggestions.length,
      );
      registerRates.push(
        judgedSuggestions.filter(
          (item) => item.scores.registerCompatibility <= 1,
        ).length / judgedSuggestions.length,
      );
    }

    const refs = evaluationReferences(example);
    if (refs.length) {
      const pool = new Set(
        eligibleCandidates(result).map((item) => item.surface),
      );
      const hit = refs.filter((item) => pool.has(item)).length;
      recalls.push(hit / refs.length);
      const cycling = new Set(suggestions);
      suggestionRecalls.push(
        refs.filter((item) => cycling.has(item)).length / refs.length,
      );
    }

    poolSizes.push(result.candidates.length);
    const judgedPool = eligibleCandidates(result)
      .map((item) =>
        options.judgments.get(judgmentKey(example.id, item.surface)),
      )
      .filter((item): item is CandidateJudgment => Boolean(item));
    if (judgedPool.length) {
      poolJudged += 1;
      const usefulInPool = judgedPool.filter((item) =>
        isUseful(item.derivedClassification),
      );
      if (usefulInPool.length) usefulPool += 1;
      usefulRetrieved.push(usefulInPool.length);
      const cycling = new Set(suggestions);
      usefulExcluded.push(
        usefulInPool.filter((item) => !cycling.has(item.candidate)).length,
      );
    }
  }

  const n = options.examples.filter((example) => byId.has(example.id)).length;
  return {
    examples: n,
    judgedExamples,
    coverage: proportion(withSuggestions, n),
    usefulCoverage: proportion(withUseful, judgedExamples),
    noUsefulDespiteSuggestions: proportion(noUseful, judgedExamples),
    abstention: proportion(abstained, n),
    appropriateAbstention: proportion(appropriateAbstain, abstainExpected),
    top1Useful: proportion(top1Useful, judgedTop1),
    top1Excellent: proportion(top1Excellent, judgedTop1),
    top3Success: proportion(top3, judgedTop3),
    precisionAt3: mean(precision3),
    cyclingPrecision: mean(cyclingPrecision),
    mrr: mean(mrr),
    ndcg: mean(ndcg),
    referenceRecall: mean(recalls),
    referenceSuggestionRecall: mean(suggestionRecalls),
    usefulPoolAvailability: proportion(usefulPool, poolJudged),
    averagePoolSize: mean(poolSizes),
    averageUsefulRetrieved: mean(usefulRetrieved),
    averageUsefulExcluded: mean(usefulExcluded),
    incorrectSuggestionRate: mean(incorrectRates),
    severeSemanticErrorRate: mean(severeRates),
    antonymRate: mean(antonymRates),
    grammaticalErrorRate: mean(grammarRates),
    unnaturalRate: mean(unnaturalRates),
    registerMismatchRate: mean(registerRates),
    averageUsefulSuggestions: mean(usefulCounts),
    averageUnsuitableSuggestions: mean(unsuitableCounts),
    retrievalMode: options.exhaustive ? "exhaustive" : "partial",
  };
}

export function pairedBinaryDifference(
  left: boolean[],
  right: boolean[],
): { n: number; delta: number; leftOnly: number; rightOnly: number } {
  const n = Math.min(left.length, right.length);
  let leftOnly = 0;
  let rightOnly = 0;
  let delta = 0;
  for (let i = 0; i < n; i += 1) {
    if (left[i] && !right[i]) leftOnly += 1;
    if (!left[i] && right[i]) rightOnly += 1;
    delta += Number(left[i]) - Number(right[i]);
  }
  return { n, delta: n ? delta / n : 0, leftOnly, rightOnly };
}

export function contrastSensitivity(
  examples: EvaluationExample[],
  results: ExampleRunResult[],
) {
  const groups = new Map<string, EvaluationExample[]>();
  for (const example of examples) {
    if (!example.contrastGroupId) continue;
    groups.set(example.contrastGroupId, [
      ...(groups.get(example.contrastGroupId) ?? []),
      example,
    ]);
  }
  const byId = new Map(results.map((row) => [row.exampleId, row]));
  let groupsCompared = 0;
  let rankingChanged = 0;
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const lists = members.flatMap((example) => {
      const result = byId.get(example.id);
      if (!result) return [];
      return [result.suggestions.join("|")];
    });
    if (lists.length < 2) continue;
    groupsCompared += 1;
    if (new Set(lists).size > 1) rankingChanged += 1;
  }
  return {
    groupsCompared,
    rankingChanged,
    rankingChangedRate:
      groupsCompared === 0 ? null : rankingChanged / groupsCompared,
  };
}

export function groupedBootstrapMeanCi(
  groups: Array<{ values: number[] }>,
  seed = 20261223,
  rounds = 400,
): [number, number] | null {
  const usable = groups.filter((group) => group.values.length > 0);
  if (usable.length < 2) return null;
  return bootstrapMeanCi(
    usable.map(
      (group) =>
        group.values.reduce((sum, value) => sum + value, 0) / group.values.length,
    ),
    seed,
    rounds,
  );
}

export function bootstrapMeanCi(
  values: number[],
  seed = 20261223,
  rounds = 400,
): [number, number] | null {
  if (values.length < 2) return null;
  let state = seed >>> 0;
  const random = () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const means: number[] = [];
  for (let i = 0; i < rounds; i += 1) {
    let sum = 0;
    for (const _unused of values) {
      void _unused;
      sum += values[Math.floor(random() * values.length)]!;
    }
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return [
    means[Math.floor(rounds * 0.025)]!,
    means[Math.floor(rounds * 0.975)]!,
  ];
}
