import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { deriveClassification } from "./classify.ts";
import { judgmentCacheKey } from "./cache-key.ts";
import { indexJudgments, judgmentKey } from "./metrics.ts";
import { curatedExamples } from "./curated.ts";
import { partitionExamples } from "./partition.ts";
import { regressionExamples } from "./regression.ts";
import { organicExampleFromTrace } from "./organic.ts";
import { contextReadyReplacement } from "./references.ts";
import { judgmentsForExamples, pairedStrategyComparisons } from "./report.ts";
import { LINGUISTIC_CATEGORIES } from "./schema.ts";
import {
  findTargetOccurrence,
  validateDataset,
  validateExample,
} from "./validate.ts";
import type { EvaluationExample } from "./schema.ts";
import type { LookupTrace } from "../trace-types.ts";

function example(
  partial: Partial<EvaluationExample> &
    Pick<EvaluationExample, "id" | "text" | "target">,
): EvaluationExample {
  return {
    source: { type: "generated", dataset: "test" },
    categories: ["polysemy"],
    intendedMeaning: "test",
    ...partial,
  };
}

describe("thesaurus evaluation schema", () => {
  test("accepts JavaScript string offsets", () => {
    const text = "I'm happy with the product.";
    const span = findTargetOccurrence(text, "happy");
    assert.ok(span);
    const issues = validateExample(
      example({
        id: "happy",
        text,
        target: {
          text: "happy",
          from: span.from,
          to: span.to,
          pos: "adjective",
        },
      }),
    );
    assert.equal(issues.length, 0);
  });

  test("inflects replacements into the target form", () => {
    const looked = example({
      id: "looked",
      text: "She looked at the map.",
      target: { text: "looked", from: 4, to: 10, pos: "verb" },
    });
    assert.equal(contextReadyReplacement(looked, "gaze"), "gazed");
    const imperative = example({
      id: "let",
      text: "Let me see if I can find him.",
      target: { text: "Let", from: 0, to: 3, pos: "verb" },
    });
    assert.equal(contextReadyReplacement(imperative, "allow"), "Allow");
    const eager = example({
      id: "eager",
      text: "The interns were eager to start.",
      target: { text: "eager", from: 17, to: 22, pos: "adjective" },
    });
    assert.equal(contextReadyReplacement(eager, "keen"), "keen");
    const walked = example({
      id: "had-walked",
      text: "They had walked home.",
      target: {
        text: "walked",
        from: 9,
        to: 15,
        pos: "verb",
        grammaticalForm: "past-participle",
      },
    });
    assert.equal(contextReadyReplacement(walked, "go"), "gone");
  });

  test("rejects mismatched offsets", () => {
    const issues = validateExample(
      example({
        id: "bad",
        text: "I'm happy with the product.",
        target: { text: "happy", from: 0, to: 5, pos: "adjective" },
      }),
    );
    assert.ok(issues.some((issue) => issue.code === "offset-mismatch"));
  });

  test("keeps contrast groups in one partition", () => {
    const examples = regressionExamples().filter(
      (item) => item.contrastGroupId === "happy-constructions",
    );
    const partitions = partitionExamples(examples, {
      version: "test",
      seed: 7,
    });
    const assigned = new Set(
      examples.map((item) => partitions.assignments[item.id]),
    );
    assert.equal(assigned.size, 1);
  });

  test("partitioning is deterministic", () => {
    const examples = regressionExamples();
    const a = partitionExamples(examples, { version: "test", seed: 99 });
    const b = partitionExamples(examples, { version: "test", seed: 99 });
    assert.deepEqual(a.assignments, b.assignments);
  });

  test("spreads contrast groups across partitions", () => {
    const examples = curatedExamples().filter((item) => item.contrastGroupId);
    const partitions = partitionExamples(examples, {
      version: "test",
      seed: 20261223,
    });
    const byPartition = { train: 0, validation: 0, test: 0 };
    const seen = new Set<string>();
    for (const example of examples) {
      const group = example.contrastGroupId!;
      if (seen.has(group)) continue;
      seen.add(group);
      const assigned = partitions.assignments[example.id];
      if (assigned === "train" || assigned === "validation" || assigned === "test") {
        byPartition[assigned] += 1;
      }
    }
    assert.ok(byPartition.validation >= 1);
    assert.ok(byPartition.test >= 1);
    assert.ok(byPartition.train >= 1);
  });
});

describe("thesaurus evaluation rubric", () => {
  test("never marks a fluent antonym acceptable", () => {
    assert.equal(
      deriveClassification({
        semanticEquivalence: 0,
        grammaticalCorrectness: 4,
        contextualNaturalness: 4,
        registerCompatibility: 4,
      }),
      "incorrect",
    );
  });

  test("maps high scores to excellent", () => {
    assert.equal(
      deriveClassification({
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 4,
        registerCompatibility: 3,
      }),
      "excellent",
    );
  });
});

describe("thesaurus evaluation judgments", () => {
  test("keeps capitalized and lowercase replacements distinct", () => {
    assert.notEqual(
      judgmentKey("suddenly", "Abruptly"),
      judgmentKey("suddenly", "abruptly"),
    );
    const indexed = indexJudgments([
      {
        schema: "chptr.thesaurus.eval.judgment.v1",
        exampleId: "suddenly",
        candidate: "abruptly",
        scores: {
          semanticEquivalence: 4,
          grammaticalCorrectness: 2,
          contextualNaturalness: 3,
          registerCompatibility: 3,
        },
        classification: "marginal",
        derivedClassification: "marginal",
        classificationDisagreement: false,
        errorCategories: ["incorrect-grammatical-form"],
        explanation: "Missing sentence-initial capitalization.",
        uncertain: false,
        evaluator: {
          provider: "agent",
          model: "test",
          promptVersion: "agent-eval-prompt.v1",
          rubricVersion: "rubric.v1",
        },
        cached: false,
        judgedAt: "2026-12-23T00:00:00.000Z",
      },
      {
        schema: "chptr.thesaurus.eval.judgment.v1",
        exampleId: "suddenly",
        candidate: "Abruptly",
        scores: {
          semanticEquivalence: 4,
          grammaticalCorrectness: 4,
          contextualNaturalness: 4,
          registerCompatibility: 3,
        },
        classification: "excellent",
        derivedClassification: "excellent",
        classificationDisagreement: false,
        errorCategories: [],
        explanation: "Preserves the sudden onset.",
        uncertain: false,
        evaluator: {
          provider: "agent",
          model: "test",
          promptVersion: "agent-eval-prompt.v1",
          rubricVersion: "rubric.v1",
        },
        cached: false,
        judgedAt: "2026-12-23T00:00:00.000Z",
      },
    ]);
    assert.equal(
      indexed.get(judgmentKey("suddenly", "Abruptly"))?.derivedClassification,
      "excellent",
    );
    assert.equal(
      indexed.get(judgmentKey("suddenly", "abruptly"))?.derivedClassification,
      "marginal",
    );
  });
});

describe("thesaurus evaluation cache", () => {
  test("drops cached judgments whose key does not match the current example", () => {
    const current = example({
      id: "happy",
      text: "I'm happy with the product.",
      target: { text: "happy", from: 4, to: 9, pos: "adjective" },
    });
    const judgment = {
      schema: "chptr.thesaurus.eval.judgment.v1" as const,
      exampleId: "happy",
      candidate: "pleased",
      scores: {
        semanticEquivalence: 4,
        grammaticalCorrectness: 4,
        contextualNaturalness: 4,
        registerCompatibility: 4,
      },
      classification: "excellent" as const,
      derivedClassification: "excellent" as const,
      classificationDisagreement: false,
      errorCategories: [],
      explanation: "test",
      uncertain: false,
      evaluator: {
        provider: "agent",
        model: "grok-build",
        promptVersion: "agent-eval-prompt.v1",
        rubricVersion: "rubric.v1",
      },
      cached: true,
      judgedAt: "2026-01-01T00:00:00.000Z",
    };
    const staleKey = judgmentCacheKey({
      text: "I'm sad with the product.",
      from: 4,
      to: 7,
      candidate: "pleased",
      provider: "agent",
      model: "grok-build",
      promptVersion: "agent-eval-prompt.v1",
      rubricVersion: "rubric.v1",
    });
    assert.deepEqual(
      judgmentsForExamples([current], [{ key: staleKey, judgment }]),
      [],
    );
    const currentKey = judgmentCacheKey({
      text: current.text,
      from: current.target.from,
      to: current.target.to,
      candidate: "pleased",
      provider: "agent",
      model: "grok-build",
      promptVersion: "agent-eval-prompt.v1",
      rubricVersion: "rubric.v1",
    });
    assert.equal(
      judgmentsForExamples([current], [{ key: currentKey, judgment }]).length,
      1,
    );
  });

  test("judgment keys ignore ranking configuration", () => {
    const base = {
      text: "I'm happy with the product.",
      from: 4,
      to: 9,
      candidate: "pleased",
      provider: "google",
      model: "gemini-flash-latest",
      promptVersion: "eval-prompt.v1",
      rubricVersion: "rubric.v1",
    };
    assert.equal(judgmentCacheKey(base), judgmentCacheKey({ ...base }));
    assert.notEqual(
      judgmentCacheKey(base),
      judgmentCacheKey({ ...base, rubricVersion: "rubric.v2" }),
    );
  });
});

describe("curated coverage", () => {
  test("covers every linguistic category with valid offsets", () => {
    const examples = curatedExamples();
    const issues = validateDataset(examples);
    assert.equal(issues.issues.length, 0);
    const counts: Record<string, number> = {};
    for (const example of examples) {
      for (const category of example.categories) {
        counts[category] = (counts[category] ?? 0) + 1;
      }
    }
    for (const category of LINGUISTIC_CATEGORIES) {
      assert.ok(
        (counts[category] ?? 0) >= 8,
        `${category} has ${counts[category] ?? 0} curated examples`,
      );
    }
    const groups = new Map<string, number>();
    for (const example of examples) {
      if (!example.contrastGroupId) continue;
      groups.set(
        example.contrastGroupId,
        (groups.get(example.contrastGroupId) ?? 0) + 1,
      );
    }
    assert.ok(
      [...groups.values()].filter((count) => count >= 2).length >= 8,
      "expected several contrastive groups",
    );
  });
});

describe("paired comparison", () => {
  test("counts reference hits on the same examples", () => {
    const examples = [
      example({
        id: "a",
        text: "I'm happy with the product.",
        target: { text: "happy", from: 4, to: 9, pos: "adjective" },
        references: { replacements: ["pleased"] },
      }),
    ];
    const paired = pairedStrategyComparisons({
      examples,
      strategies: ["baseline", "hybrid"],
      results: [
        {
          exampleId: "a",
          strategy: "baseline",
          modelId: null,
          dtype: null,
          contextWindowTokens: null,
          suggestions: ["glad"],
          cycleList: [],
          candidates: [],
          filtering: [],
          fallback: false,
          fallbackReason: null,
          lookupMs: 1,
          inferenceMs: null,
          inferenceCacheHit: false,
          multiTokenMethod: null,
        },
        {
          exampleId: "a",
          strategy: "hybrid",
          modelId: "distilbert",
          dtype: "q8",
          contextWindowTokens: null,
          suggestions: ["pleased"],
          cycleList: [],
          candidates: [],
          filtering: [],
          fallback: false,
          fallbackReason: null,
          lookupMs: 1,
          inferenceMs: 1,
          inferenceCacheHit: false,
          multiTokenMethod: "first-token",
        },
      ],
    });
    assert.equal(paired[0]?.rightOnly, 1);
    assert.equal(paired[0]?.leftOnly, 0);
  });
});

describe("organic export", () => {
  test("captures offsets and suggestions without filesystem writes", () => {
    const trace = {
      lookupId: "lookup-1",
      dictionaryVersion: 3,
      input: {
        sentence: "I'm happy with the product.",
        from: 4,
        to: 9,
        original: "happy",
      },
      analysis: {
        original: "happy",
        lemma: "happy",
        pos: "adjective",
        form: "base",
      },
      suggestions: ["pleased", "satisfied"],
      durationMs: 12,
      warnings: [],
      extra: {},
    } as unknown as LookupTrace;
    const captured = organicExampleFromTrace({
      trace,
      preferredReplacements: ["satisfied"],
      notes: "good",
    });
    assert.equal(
      captured.text.slice(captured.target.from, captured.target.to),
      "happy",
    );
    assert.deepEqual(captured.organic?.suggestions, ["pleased", "satisfied"]);
    const validation = validateDataset([captured]);
    assert.equal(validation.issues.length, 0);
  });
});
