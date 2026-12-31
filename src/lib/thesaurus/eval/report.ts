import { judgmentCacheKey } from "./cache-key.ts";
import {
  computeStrategyMetrics,
  contrastSensitivity,
  indexJudgments,
  pairedBinaryDifference,
  type StrategyMetrics,
} from "./metrics.ts";
import { evaluationReferences } from "./references.ts";
import {
  REPORT_SCHEMA,
  type CandidateJudgment,
  type EvaluationExample,
  type ExampleRunResult,
} from "./schema.ts";

type JudgmentRow = Partial<CandidateJudgment> & {
  key?: string;
  judgment?: CandidateJudgment;
};

function judgmentFromRow(row: JudgmentRow): CandidateJudgment {
  return (row.judgment ?? row) as CandidateJudgment;
}

function judgmentKeyForExample(
  example: EvaluationExample,
  judgment: CandidateJudgment,
) {
  return judgmentCacheKey({
    text: example.text,
    from: example.target.from,
    to: example.target.to,
    candidate: judgment.candidate,
    provider: judgment.evaluator?.provider ?? "agent",
    model: judgment.evaluator?.model ?? "grok-build",
    promptVersion:
      judgment.evaluator?.promptVersion ?? "agent-eval-prompt.v1",
    rubricVersion: judgment.evaluator?.rubricVersion ?? "rubric.v1",
  });
}

/** Keep labels whose stored key matches the current example text and span. */
export function judgmentsForExamples(
  examples: EvaluationExample[],
  rows: JudgmentRow[],
  options?: { requireKey?: boolean },
): CandidateJudgment[] {
  const byId = new Map(examples.map((example) => [example.id, example]));
  const selected: CandidateJudgment[] = [];
  for (const row of rows) {
    const judgment = judgmentFromRow(row);
    if (!judgment?.exampleId || !judgment.candidate) continue;
    if (options?.requireKey && !row.key) continue;
    if (row.key) {
      const matched = examples.find(
        (example) => judgmentKeyForExample(example, judgment) === row.key,
      );
      if (!matched) continue;
      selected.push({ ...judgment, exampleId: matched.id });
      continue;
    }
    if (!byId.has(judgment.exampleId)) continue;
    selected.push(judgment);
  }
  return selected;
}

export type StrategyReport = {
  strategy: string;
  modelId: string | null;
  metrics: StrategyMetrics;
  byCategory: Record<string, StrategyMetrics>;
  byPos: Record<string, StrategyMetrics>;
  byDomain: Record<string, StrategyMetrics>;
  byRegister: Record<string, StrategyMetrics>;
  byFrequency: Record<string, StrategyMetrics>;
  byTokenization: Record<string, StrategyMetrics>;
  bySource: Record<string, StrategyMetrics>;
  contrast: ReturnType<typeof contrastSensitivity>;
};

export type ExampleComparison = {
  exampleId: string;
  text: string;
  target: EvaluationExample["target"];
  references: string[];
  categories: string[];
  strategies: Record<
    string,
    {
      suggestions: string[];
      lookupMs: number;
      fallback: boolean;
    }
  >;
};

export type PairedComparison = {
  left: string;
  right: string;
  metric: string;
  n: number;
  delta: number;
  leftOnly: number;
  rightOnly: number;
};

function groupBy<T>(items: T[], key: (item: T) => string) {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const value = key(item);
    map.set(value, [...(map.get(value) ?? []), item]);
  }
  return map;
}

export function frequencyBucket(freq: number | undefined): string {
  if (freq == null || !Number.isFinite(freq)) return "unknown";
  if (freq < 3) return "rare";
  if (freq < 4.5) return "uncommon";
  if (freq < 6) return "common";
  return "very-common";
}

function tokenizationBucket(result: ExampleRunResult | undefined): string {
  if (!result?.suggestions.length) return "no-suggestions";
  const multi = result.suggestions.some((suggestion) => {
    const candidate = result.candidates.find(
      (item) => item.surface.toLowerCase() === suggestion.toLowerCase(),
    );
    return (candidate?.tokens?.length ?? 1) > 1;
  });
  return multi ? "has-multi-token-suggestion" : "single-token-suggestions";
}

export function buildStrategyReport(options: {
  strategy: string;
  modelId: string | null;
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  judgments: CandidateJudgment[];
  exhaustive?: boolean;
  targetFreq?: Record<string, number>;
}): StrategyReport {
  const judgments = indexJudgments(options.judgments);
  const metrics = computeStrategyMetrics({
    examples: options.examples,
    results: options.results,
    judgments,
    exhaustive: options.exhaustive,
  });
  const slice = (
    predicate: (example: EvaluationExample) => boolean,
  ): StrategyMetrics =>
    computeStrategyMetrics({
      examples: options.examples.filter(predicate),
      results: options.results,
      judgments,
      exhaustive: options.exhaustive,
    });

  const categories = new Set(
    options.examples.flatMap((example) => example.categories),
  );
  const byCategory: Record<string, StrategyMetrics> = {};
  for (const category of [...categories].sort()) {
    byCategory[category] = slice((example) =>
      example.categories.includes(category),
    );
  }
  const byPos: Record<string, StrategyMetrics> = {};
  for (const [pos, group] of groupBy(
    options.examples,
    (example) => example.target.pos ?? "unknown",
  )) {
    byPos[pos] = computeStrategyMetrics({
      examples: group,
      results: options.results,
      judgments,
      exhaustive: options.exhaustive,
    });
  }
  const byDomain: Record<string, StrategyMetrics> = {};
  for (const [domain, group] of groupBy(
    options.examples,
    (example) => example.domain ?? "unspecified",
  )) {
    byDomain[domain] = computeStrategyMetrics({
      examples: group,
      results: options.results,
      judgments,
      exhaustive: options.exhaustive,
    });
  }
  const byRegister: Record<string, StrategyMetrics> = {};
  for (const [register, group] of groupBy(
    options.examples,
    (example) => example.register ?? "unspecified",
  )) {
    byRegister[register] = computeStrategyMetrics({
      examples: group,
      results: options.results,
      judgments,
      exhaustive: options.exhaustive,
    });
  }
  const resultById = new Map(
    options.results.map((row) => [row.exampleId, row]),
  );
  const byFrequency: Record<string, StrategyMetrics> = {};
  for (const [bucket, group] of groupBy(options.examples, (example) => {
    const lemma = (example.target.lemma ?? example.target.text).toLowerCase();
    return frequencyBucket(options.targetFreq?.[lemma]);
  })) {
    byFrequency[bucket] = computeStrategyMetrics({
      examples: group,
      results: options.results,
      judgments,
      exhaustive: options.exhaustive,
    });
  }
  const byTokenization: Record<string, StrategyMetrics> = {};
  for (const [bucket, group] of groupBy(options.examples, (example) =>
    tokenizationBucket(resultById.get(example.id)),
  )) {
    byTokenization[bucket] = computeStrategyMetrics({
      examples: group,
      results: options.results,
      judgments,
      exhaustive: options.exhaustive,
    });
  }
  const bySource: Record<string, StrategyMetrics> = {};
  for (const [source, group] of groupBy(
    options.examples,
    (example) => example.source.dataset ?? example.source.type,
  )) {
    bySource[source] = computeStrategyMetrics({
      examples: group,
      results: options.results,
      judgments,
      exhaustive: options.exhaustive,
    });
  }

  return {
    strategy: options.strategy,
    modelId: options.modelId,
    metrics,
    byCategory,
    byPos,
    byDomain,
    byRegister,
    byFrequency,
    byTokenization,
    bySource,
    contrast: contrastSensitivity(options.examples, options.results),
  };
}

export function buildExampleComparisons(options: {
  examples: EvaluationExample[];
  results: ExampleRunResult[];
}): ExampleComparison[] {
  const byExample = new Map<string, ExampleRunResult[]>();
  for (const row of options.results) {
    byExample.set(row.exampleId, [...(byExample.get(row.exampleId) ?? []), row]);
  }
  return options.examples.map((example) => {
    const rows = byExample.get(example.id) ?? [];
    const strategies: ExampleComparison["strategies"] = {};
    for (const row of rows) {
      strategies[row.strategy] = {
        suggestions: row.suggestions,
        lookupMs: row.lookupMs,
        fallback: row.fallback,
      };
    }
    return {
      exampleId: example.id,
      text: example.text,
      target: example.target,
      references: evaluationReferences(example),
      categories: example.categories,
      strategies,
    };
  });
}

function cyclingReferenceHit(
  example: EvaluationExample,
  result: ExampleRunResult | undefined,
): boolean {
  if (!result) return false;
  const refs = new Set(evaluationReferences(example));
  if (!refs.size) return false;
  return result.suggestions
    .slice(0, 3)
    .some((suggestion) => refs.has(suggestion));
}

export function pairedStrategyComparisons(options: {
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  strategies: string[];
}): PairedComparison[] {
  const byKey = new Map(
    options.results.map((row) => [`${row.exampleId}::${row.strategy}`, row]),
  );
  const comparisons: PairedComparison[] = [];
  for (let i = 0; i < options.strategies.length; i += 1) {
    for (let j = i + 1; j < options.strategies.length; j += 1) {
      const left = options.strategies[i]!;
      const right = options.strategies[j]!;
      const leftFlags: boolean[] = [];
      const rightFlags: boolean[] = [];
      for (const example of options.examples) {
        if (!evaluationReferences(example).length) continue;
        const leftRow = byKey.get(`${example.id}::${left}`);
        const rightRow = byKey.get(`${example.id}::${right}`);
        if (!leftRow || !rightRow) continue;
        leftFlags.push(cyclingReferenceHit(example, leftRow));
        rightFlags.push(cyclingReferenceHit(example, rightRow));
      }
      const paired = pairedBinaryDifference(leftFlags, rightFlags);
      comparisons.push({
        left,
        right,
        metric: "top3-reference-hit",
        ...paired,
      });
    }
  }
  return comparisons;
}

export function failureAnalysis(options: {
  examples: EvaluationExample[];
  baseline: ExampleRunResult[];
  hybrid: ExampleRunResult[];
  judgments: CandidateJudgment[];
}) {
  const judgments = indexJudgments(options.judgments);
  const baseline = new Map(options.baseline.map((row) => [row.exampleId, row]));
  const hybrid = new Map(options.hybrid.map((row) => [row.exampleId, row]));
  const useful = (exampleId: string, suggestions: string[]) =>
    suggestions.some((candidate) => {
      const judgment = judgments.get(`${exampleId}::${candidate}`);
      return (
        judgment?.derivedClassification === "excellent" ||
        judgment?.derivedClassification === "acceptable"
      );
    });

  const hybridWins: string[] = [];
  const hybridLosses: string[] = [];
  const retrievedButPoorlyRanked: string[] = [];
  const neverRetrieved: string[] = [];
  const firstTokenRisk: string[] = [];
  const fewerWouldHelp: string[] = [];

  for (const example of options.examples) {
    const base = baseline.get(example.id);
    const hyb = hybrid.get(example.id);
    if (!base || !hyb) continue;
    const judgedTop3 = (suggestions: string[]) =>
      suggestions
        .slice(0, 3)
        .every((candidate) => judgments.has(`${example.id}::${candidate}`));
    const baseUseful = useful(example.id, base.suggestions.slice(0, 3));
    const hybUseful = useful(example.id, hyb.suggestions.slice(0, 3));
    const baseResolved = baseUseful || judgedTop3(base.suggestions);
    const hybResolved = hybUseful || judgedTop3(hyb.suggestions);
    if (baseResolved && hybResolved) {
      if (hybUseful && !baseUseful) hybridWins.push(example.id);
      if (baseUseful && !hybUseful) hybridLosses.push(example.id);
    }

    const usefulPool = hyb.candidates.filter((candidate) => {
      const judgment = judgments.get(`${example.id}::${candidate.surface}`);
      return (
        judgment?.derivedClassification === "excellent" ||
        judgment?.derivedClassification === "acceptable"
      );
    });
    if (usefulPool.some((candidate) => !candidate.survived) && !hybUseful) {
      retrievedButPoorlyRanked.push(example.id);
    }
    const refs = evaluationReferences(example);
    if (
      refs.length &&
      refs.every(
        (ref) => !hyb.candidates.some((candidate) => candidate.surface === ref),
      )
    ) {
      neverRetrieved.push(example.id);
    }
    if (
      usefulPool.some(
        (candidate) =>
          candidate.scoringMethod === "first-token-approx" &&
          !candidate.survived,
      )
    ) {
      firstTokenRisk.push(example.id);
    }
    const judged = hyb.suggestions
      .map((candidate) =>
        judgments.get(`${example.id}::${candidate}`),
      )
      .filter(Boolean);
    if (
      judged.length >= 4 &&
      judged.filter((item) => item!.derivedClassification === "incorrect")
        .length >= 3
    ) {
      fewerWouldHelp.push(example.id);
    }
  }

  const errorCounts: Record<string, number> = {};
  for (const judgment of options.judgments) {
    if (
      judgment.derivedClassification === "marginal" ||
      judgment.derivedClassification === "incorrect"
    ) {
      for (const category of judgment.errorCategories) {
        errorCounts[category] = (errorCounts[category] ?? 0) + 1;
      }
    }
  }

  return {
    hybridWins,
    hybridLosses,
    retrievedButPoorlyRanked,
    neverRetrieved,
    firstTokenRisk,
    fewerWouldHelp,
    errorCounts,
  };
}

export function renderMarkdownReport(report: {
  datasetVersion: string;
  partition: string;
  strategies: StrategyReport[];
  failures?: ReturnType<typeof failureAnalysis>;
  paired?: PairedComparison[];
  cost?: Record<string, unknown>;
  notes?: string[];
}): string {
  const lines = [
    `# Thesaurus evaluation report`,
    ``,
    `Dataset: \`${report.datasetVersion}\``,
    `Partition: \`${report.partition}\``,
    ``,
    `Node inference timings are not representative of browser latency.`,
    ``,
    `Usefulness metrics use the derived rubric classification, not the evaluator’s subjective label.`,
    ``,
    `| Strategy | Model | Top-1 useful | Top-3 success | Precision@3 | Cycling precision | Incorrect suggestion rate | Severe semantic error rate | Useful coverage | Abstention | Appropriate abstention | Coverage |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|`,
  ];
  for (const strategy of report.strategies) {
    const m = strategy.metrics;
    lines.push(
      `| ${strategy.strategy} | ${strategy.modelId ?? "—"} | ${fmtProp(m.top1Useful)} | ${fmtProp(m.top3Success)} | ${fmt(m.precisionAt3)} | ${fmt(m.cyclingPrecision)} | ${fmt(m.incorrectSuggestionRate)} | ${fmt(m.severeSemanticErrorRate)} | ${fmtProp(m.usefulCoverage)} | ${fmtProp(m.abstention)} | ${fmtProp(m.appropriateAbstention)} | ${fmtProp(m.coverage)} |`,
    );
  }
  lines.push(``, `## Reference recall`, ``);
  lines.push(
    `| Strategy | Pool reference recall | Cycling reference recall |`,
  );
  lines.push(`|---|---:|---:|`);
  for (const strategy of report.strategies) {
    const m = strategy.metrics;
    lines.push(
      `| ${strategy.strategy} | ${fmt(m.referenceRecall)} | ${fmt(m.referenceSuggestionRecall)} |`,
    );
  }
  lines.push(``, `## Coverage intervals`, ``);
  for (const strategy of report.strategies) {
    const ci = strategy.metrics.coverage.ci95;
    lines.push(
      `- ${strategy.strategy}: coverage ${fmt(strategy.metrics.coverage.rate)}` +
        (ci ? ` (95% CI ${fmt(ci[0])}–${fmt(ci[1])})` : ""),
    );
  }
  if (report.paired?.length) {
    lines.push(``, `## Paired top-3 reference hits`, ``);
    for (const row of report.paired) {
      lines.push(
        `- ${row.left} vs ${row.right}: Δ ${fmt(row.delta)} on ${row.n} examples (${row.leftOnly} left-only, ${row.rightOnly} right-only)`,
      );
    }
  }
  if (report.failures) {
    lines.push(``, `## Failure analysis`, ``);
    lines.push(
      `- Hybrid wins over baseline: ${report.failures.hybridWins.length}`,
    );
    lines.push(
      `- Hybrid losses versus baseline: ${report.failures.hybridLosses.length}`,
    );
    lines.push(
      `- Useful candidates ranked poorly: ${report.failures.retrievedButPoorlyRanked.length}`,
    );
    lines.push(
      `- Human references never retrieved: ${report.failures.neverRetrieved.length}`,
    );
    lines.push(
      `- First-token ranking risk: ${report.failures.firstTokenRisk.length}`,
    );
  }
  if (report.cost) {
    lines.push(``, `## Evaluation cost`, ``);
    lines.push("```json");
    lines.push(JSON.stringify(report.cost, null, 2));
    lines.push("```");
  }
  if (report.notes?.length) {
    lines.push(``, `## Notes`, ``);
    for (const note of report.notes) lines.push(`- ${note}`);
  }
  lines.push(``, `Schema: \`${REPORT_SCHEMA}\``);
  return `${lines.join("\n")}\n`;
}

function fmt(value: number | null | undefined) {
  if (value == null) return "—";
  return value.toFixed(3);
}

function fmtProp(value: { numerator: number; denominator: number; rate: number | null }) {
  if (value.rate == null) return "—";
  return `${value.numerator}/${value.denominator} (${value.rate.toFixed(3)})`;
}

export function agreementReport(
  llm: CandidateJudgment[],
  human: Array<{
    exampleId: string;
    candidate: string;
    classification: string;
    scores: CandidateJudgment["scores"];
  }>,
) {
  const llmMap = new Map(
    llm.map((item) => [`${item.exampleId}::${item.candidate}`, item]),
  );
  let compared = 0;
  let classAgree = 0;
  let usefulAgree = 0;
  const scoreDiff = {
    semanticEquivalence: 0,
    grammaticalCorrectness: 0,
    contextualNaturalness: 0,
    registerCompatibility: 0,
  };
  for (const item of human) {
    const other = llmMap.get(`${item.exampleId}::${item.candidate}`);
    if (!other) continue;
    compared += 1;
    if (other.derivedClassification === item.classification) classAgree += 1;
    const llmUseful =
      other.derivedClassification === "excellent" ||
      other.derivedClassification === "acceptable";
    const humanUseful =
      item.classification === "excellent" ||
      item.classification === "acceptable";
    if (llmUseful === humanUseful) usefulAgree += 1;
    scoreDiff.semanticEquivalence += Math.abs(
      other.scores.semanticEquivalence - item.scores.semanticEquivalence,
    );
    scoreDiff.grammaticalCorrectness += Math.abs(
      other.scores.grammaticalCorrectness - item.scores.grammaticalCorrectness,
    );
    scoreDiff.contextualNaturalness += Math.abs(
      other.scores.contextualNaturalness - item.scores.contextualNaturalness,
    );
    scoreDiff.registerCompatibility += Math.abs(
      other.scores.registerCompatibility - item.scores.registerCompatibility,
    );
  }
  return {
    compared,
    classificationAgreement: compared ? classAgree / compared : null,
    usefulAgreement: compared ? usefulAgree / compared : null,
    meanAbsoluteScoreDiff: compared
      ? {
          semanticEquivalence: scoreDiff.semanticEquivalence / compared,
          grammaticalCorrectness: scoreDiff.grammaticalCorrectness / compared,
          contextualNaturalness: scoreDiff.contextualNaturalness / compared,
          registerCompatibility: scoreDiff.registerCompatibility / compared,
        }
      : null,
  };
}
