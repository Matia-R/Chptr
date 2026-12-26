import { isSevereSemanticError, isUseful } from "./classify.ts";
import { judgmentKey } from "./metrics.ts";
import { eligibleCandidates } from "./pool.ts";
import type {
  CandidateJudgment,
  EvaluationExample,
  ExampleRunResult,
} from "./schema.ts";

export type PoolQuality = {
  strategy: string;
  examples: number;
  judgedExamples: number;
  usefulCoverage: number | null;
  averageUsefulCandidates: number | null;
  richness: Record<"0" | "1" | "2" | "3" | "4+", number>;
  poolPrecision: number | null;
  severeSemanticErrorRate: number | null;
  usefulOutsideWordNet: number;
  usefulOutsideWordNetExamples: number;
  copyRate: number | null;
  averagePoolSize: number | null;
  unjudgedEligible: number;
  fallbacks: number;
  multiTokenTargets: number;
  limitations: Record<string, number>;
};

function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

export function summarizeStrategyPool(options: {
  strategy: string;
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  baseline: ExampleRunResult[];
  judgments: Map<string, CandidateJudgment>;
}): PoolQuality {
  const byExample = new Map(
    options.results
      .filter((row) => row.strategy === options.strategy)
      .map((row) => [row.exampleId, row]),
  );
  const baselineByExample = new Map(
    options.baseline.map((row) => [row.exampleId, row]),
  );
  const richness = { "0": 0, "1": 0, "2": 0, "3": 0, "4+": 0 };
  let judgedExamples = 0;
  let covered = 0;
  let usefulTotal = 0;
  let judgedEligible = 0;
  let usefulEligible = 0;
  let severe = 0;
  let usefulOutsideWordNet = 0;
  let usefulOutsideWordNetExamples = 0;
  let copies = 0;
  let copyDenom = 0;
  let poolTotal = 0;
  let unjudgedEligible = 0;
  let fallbacks = 0;
  let multiTokenTargets = 0;
  const limitations: Record<string, number> = {};

  for (const example of options.examples) {
    const result = byExample.get(example.id);
    if (!result) continue;
    if (result.fallback) fallbacks += 1;
    if ((result.targetTokenCount ?? 1) > 1) multiTokenTargets += 1;
    for (const limitation of result.limitations ?? []) {
      limitations[limitation] = (limitations[limitation] ?? 0) + 1;
    }
    if (result.originalTarget) {
      copyDenom += 1;
      if (result.originalTarget.copyAtRank1) copies += 1;
    }

    const eligible = eligibleCandidates(result);
    poolTotal += eligible.length;
    const wordnet = new Set(
      eligibleCandidates(baselineByExample.get(example.id) ?? result).map(
        (candidate) => candidate.surface.toLowerCase(),
      ),
    );
    let useful = 0;
    let missing = false;
    let outside = 0;
    for (const candidate of eligible) {
      const judgment = options.judgments.get(
        judgmentKey(example.id, candidate.surface),
      );
      if (!judgment) {
        missing = true;
        unjudgedEligible += 1;
        continue;
      }
      judgedEligible += 1;
      if (isUseful(judgment.derivedClassification)) {
        useful += 1;
        usefulEligible += 1;
        if (!wordnet.has(candidate.surface.toLowerCase())) {
          usefulOutsideWordNet += 1;
          outside += 1;
        }
      }
      if (isSevereSemanticError(judgment.scores)) severe += 1;
    }
    if (missing) continue;
    judgedExamples += 1;
    usefulTotal += useful;
    if (useful > 0) covered += 1;
    if (outside > 0) usefulOutsideWordNetExamples += 1;
    if (useful >= 4) richness["4+"] += 1;
    else richness[String(useful) as "0" | "1" | "2" | "3"] += 1;
  }

  return {
    strategy: options.strategy,
    examples: options.examples.length,
    judgedExamples,
    usefulCoverage: rate(covered, judgedExamples),
    averageUsefulCandidates: rate(usefulTotal, judgedExamples),
    richness,
    poolPrecision: rate(usefulEligible, judgedEligible),
    severeSemanticErrorRate: rate(severe, judgedEligible),
    usefulOutsideWordNet,
    usefulOutsideWordNetExamples,
    copyRate: rate(copies, copyDenom),
    averagePoolSize: rate(poolTotal, options.examples.length),
    unjudgedEligible,
    fallbacks,
    multiTokenTargets,
    limitations,
  };
}

export function summarizeUnionPool(options: {
  strategy: string;
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  baseline: ExampleRunResult[];
  judgments: Map<string, CandidateJudgment>;
}): {
  strategy: string;
  usefulCoverage: number | null;
  averageUsefulCandidates: number | null;
  judgedExamples: number;
  unjudged: number;
} {
  const byExample = new Map(
    options.results
      .filter((row) => row.strategy === options.strategy)
      .map((row) => [row.exampleId, row]),
  );
  const baselineByExample = new Map(
    options.baseline.map((row) => [row.exampleId, row]),
  );
  let judgedExamples = 0;
  let covered = 0;
  let usefulTotal = 0;
  let unjudged = 0;
  for (const example of options.examples) {
    const model = byExample.get(example.id);
    const baseline = baselineByExample.get(example.id);
    if (!model || !baseline) continue;
    const surfaces = new Set<string>();
    for (const candidate of [
      ...eligibleCandidates(baseline),
      ...eligibleCandidates(model),
    ]) {
      surfaces.add(candidate.surface);
    }
    let useful = 0;
    let missing = false;
    for (const surface of surfaces) {
      const judgment = options.judgments.get(judgmentKey(example.id, surface));
      if (!judgment) {
        missing = true;
        unjudged += 1;
        continue;
      }
      if (isUseful(judgment.derivedClassification)) useful += 1;
    }
    if (missing) continue;
    judgedExamples += 1;
    usefulTotal += useful;
    if (useful > 0) covered += 1;
  }
  return {
    strategy: options.strategy,
    usefulCoverage: rate(covered, judgedExamples),
    averageUsefulCandidates: rate(usefulTotal, judgedExamples),
    judgedExamples,
    unjudged,
  };
}
