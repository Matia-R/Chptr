import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { deriveClassification } from "./classify.ts";
import { attributeFailures, buildDiagnosticReport } from "./diagnose.ts";
import { indexJudgments } from "./metrics.ts";
import { buildOracleSuggestions, compareOracleCandidates } from "./oracle.ts";
import { isEligibleCandidate } from "./pool.ts";
import type {
  CandidateJudgment,
  EvaluationExample,
  ExampleRunResult,
} from "./schema.ts";

const example: EvaluationExample = {
  id: "happy",
  text: "I'm happy with the product.",
  target: { text: "happy", from: 4, to: 9, pos: "adjective" },
  source: { type: "curated", dataset: "test" },
  categories: ["polysemy"],
  expectedBehavior: "suggest",
  references: { replacements: ["pleased"] },
};

function judgment(
  candidate: string,
  scores: CandidateJudgment["scores"],
): CandidateJudgment {
  const derivedClassification = deriveClassification(scores);
  return {
    schema: "chptr.thesaurus.eval.judgment.v1",
    exampleId: example.id,
    candidate,
    scores,
    classification: derivedClassification,
    derivedClassification,
    classificationDisagreement: false,
    errorCategories:
      derivedClassification === "incorrect" ? ["semantic-drift"] : [],
    explanation: "test",
    uncertain: false,
    evaluator: {
      provider: "agent",
      model: "test",
      promptVersion: "agent-eval-prompt.v1",
      rubricVersion: "rubric.v1",
    },
    cached: false,
    judgedAt: "2026-12-23T00:00:00.000Z",
  };
}

function candidate(
  surface: string,
  extras: Partial<ExampleRunResult["candidates"][number]> = {},
): ExampleRunResult["candidates"][number] {
  return {
    lemma: surface,
    surface,
    origin: "baseline",
    baselineRank: 1,
    baselineScore: 0.5,
    lexicalConfidence: 1,
    prior: 0.4,
    freq: 0.5,
    tokenIds: null,
    tokens: null,
    scoringMethod: null,
    logit: null,
    logProbability: null,
    comparableScore: null,
    normalized: null,
    combinedScore: 0.5,
    finalRank: 1,
    survived: false,
    exclusion: null,
    provenance: { source: "synonym", path: ["synonym"], confidence: 1 },
    ...extras,
  };
}

const result: ExampleRunResult = {
  exampleId: example.id,
  strategy: "baseline",
  modelId: null,
  dtype: null,
  contextWindowTokens: null,
  suggestions: ["sad", "pleased"],
  cycleList: ["sad", "pleased", "happy"],
  candidates: [
    candidate("sad", { survived: true, combinedScore: 0.9 }),
    candidate("pleased", { survived: true, combinedScore: 0.8 }),
    candidate("glad", { exclusion: "suggestion-limit", combinedScore: 0.7 }),
    candidate("happiness", { combinedScore: 0.2 }),
  ],
  filtering: [
    { lemma: "happiness", reason: "inflection-failed" },
    { lemma: "glad", reason: "suggestion-limit" },
  ],
  fallback: false,
  fallbackReason: null,
  lookupMs: 1,
  inferenceMs: null,
  inferenceCacheHit: false,
  multiTokenMethod: null,
};

describe("thesaurus oracle diagnostics", () => {
  test("keeps suggestion-limit candidates eligible and drops structural rejects", () => {
    assert.equal(isEligibleCandidate(result, result.candidates[2]!), true);
    assert.equal(isEligibleCandidate(result, result.candidates[3]!), false);
  });

  test("orders oracle candidates by derived class and dimension scores", () => {
    const excellent = {
      surface: "pleased",
      judgment: judgment("pleased", {
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 4,
        registerCompatibility: 4,
      }),
    };
    const acceptable = {
      surface: "glad",
      judgment: judgment("glad", {
        semanticEquivalence: 3,
        grammaticalCorrectness: 4,
        contextualNaturalness: 3,
        registerCompatibility: 3,
      }),
    };
    assert.ok(compareOracleCandidates(excellent, acceptable) < 0);
  });

  test("reorders the final list without adding pool candidates", () => {
    const judgments = indexJudgments([
      judgment("sad", {
        semanticEquivalence: 0,
        grammaticalCorrectness: 4,
        contextualNaturalness: 3,
        registerCompatibility: 3,
      }),
      judgment("pleased", {
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 4,
        registerCompatibility: 4,
      }),
      judgment("glad", {
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 3,
        registerCompatibility: 4,
      }),
    ]);
    const oracle = buildOracleSuggestions({
      kind: "final-list-rank",
      exampleId: example.id,
      result,
      judgments,
      suggestionLimit: 8,
    });
    assert.deepEqual(oracle.suggestions, ["pleased", "sad"]);
  });

  test("filters the eligible pool to useful candidates only", () => {
    const judgments = indexJudgments([
      judgment("sad", {
        semanticEquivalence: 0,
        grammaticalCorrectness: 4,
        contextualNaturalness: 3,
        registerCompatibility: 3,
      }),
      judgment("pleased", {
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 4,
        registerCompatibility: 4,
      }),
      judgment("glad", {
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 3,
        registerCompatibility: 4,
      }),
    ]);
    const oracle = buildOracleSuggestions({
      kind: "full-pool-rank-filter",
      exampleId: example.id,
      result,
      judgments,
      suggestionLimit: 8,
    });
    assert.deepEqual(oracle.suggestions, ["pleased", "glad"]);
    assert.equal(oracle.incomplete, false);
  });

  test("attributes ranking failure when a useful suggestion is buried", () => {
    const judgments = indexJudgments([
      judgment("sad", {
        semanticEquivalence: 0,
        grammaticalCorrectness: 4,
        contextualNaturalness: 3,
        registerCompatibility: 3,
      }),
      judgment("pleased", {
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 4,
        registerCompatibility: 4,
      }),
      judgment("glad", {
        semanticEquivalence: 3,
        grammaticalCorrectness: 4,
        contextualNaturalness: 3,
        registerCompatibility: 3,
      }),
    ]);
    const attribution = attributeFailures({ example, result, judgments });
    assert.equal(attribution.primary, "ranking");
    assert.ok(attribution.tags.includes("filtering"));
  });

  test("does not treat unjudged pool candidates as retrieval failures", () => {
    const judgments = indexJudgments([
      judgment("sad", {
        semanticEquivalence: 0,
        grammaticalCorrectness: 4,
        contextualNaturalness: 3,
        registerCompatibility: 3,
      }),
      judgment("pleased", {
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 4,
        registerCompatibility: 4,
      }),
    ]);
    const attribution = attributeFailures({ example, result, judgments });
    assert.ok(attribution.tags.includes("missing-judgments"));
    assert.notEqual(attribution.primary, "retrieval");
  });

  test("builds a diagnostic report for current and oracle lists", () => {
    const report = buildDiagnosticReport({
      examples: [example],
      results: [result],
      judgments: [
        judgment("sad", {
          semanticEquivalence: 0,
          grammaticalCorrectness: 4,
          contextualNaturalness: 3,
          registerCompatibility: 3,
        }),
        judgment("pleased", {
          semanticEquivalence: 4,
          grammaticalCorrectness: 4,
          contextualNaturalness: 4,
          registerCompatibility: 4,
        }),
        judgment("glad", {
          semanticEquivalence: 4,
          grammaticalCorrectness: 4,
          contextualNaturalness: 3,
          registerCompatibility: 4,
        }),
      ],
    });
    assert.equal(
      report.performance.baseline?.current?.top1UsefulConditional.numerator,
      0,
    );
    assert.equal(
      report.performance.baseline?.["final-list-rank"]?.top1UsefulConditional
        .numerator,
      1,
    );
    assert.equal(
      report.performance.baseline?.["full-pool-rank-filter"]
        ?.averageUsefulSuggestions,
      2,
    );
  });
});
