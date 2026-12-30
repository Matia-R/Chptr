import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import {
  assertBlindBatch,
  buildAgentBatch,
  collectJudgeItems,
  defaultAgentEvaluator,
  importAgentJudgments,
  pendingJudgeItems,
  writeAgentExport,
  type AgentExportManifest,
} from "./agent-judge.ts";
import { judgmentCacheKey } from "./cache-key.ts";
import { readJson, writeJsonl } from "./io.ts";
import type { EvaluationExample, ExampleRunResult } from "./schema.ts";

const example: EvaluationExample = {
  id: "happy",
  text: "I'm happy with the product.",
  target: { text: "happy", from: 4, to: 9, pos: "adjective" },
  source: { type: "curated", dataset: "test" },
  categories: ["polysemy"],
  references: { replacements: ["pleased"] },
};

const result: ExampleRunResult = {
  exampleId: "happy",
  strategy: "baseline",
  modelId: null,
  dtype: null,
  contextWindowTokens: null,
  suggestions: ["pleased", "glad"],
  cycleList: ["pleased", "glad"],
  candidates: [
    {
      lemma: "pleased",
      surface: "pleased",
      origin: "baseline",
      baselineRank: 1,
      baselineScore: 0.9,
      lexicalConfidence: 0.8,
      prior: 0.2,
      freq: 4,
      tokenIds: null,
      tokens: null,
      scoringMethod: null,
      logit: null,
      logProbability: null,
      comparableScore: null,
      normalized: null,
      combinedScore: 0.9,
      finalRank: 1,
      survived: true,
      exclusion: null,
    },
  ],
  filtering: [],
  fallback: false,
  fallbackReason: null,
  lookupMs: 1,
  inferenceMs: null,
  inferenceCacheHit: false,
  multiTokenMethod: null,
};

describe("agent judgment export", () => {
  test("blinds strategy, rank, scores, and references", () => {
    const evaluator = defaultAgentEvaluator();
    const items = collectJudgeItems({
      examples: [example],
      results: [result],
      evaluator,
    });
    assert.ok(items.some((item) => item.candidate === "pleased"));
    const batch = buildAgentBatch({
      batchId: "batch-0001",
      items,
      evaluator,
    });
    assertBlindBatch(batch);
    const serialized = JSON.stringify(batch.items);
    assert.equal(serialized.includes("baseline"), false);
    assert.equal(serialized.includes("finalRank"), false);
    assert.equal(serialized.includes("pleased") && batch.items[0]?.originalText, example.text);
    assert.equal(
      batch.items.find((item) => item.candidate === "glad")?.replacedText,
      "I'm glad with the product.",
    );
    assert.match(batch.instructions, /Semantic equivalence/);
    assert.equal(batch.outputSchema.required.includes("itemId"), true);
  });

  test("skips cached candidates and imports validated judgments", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-judge-"));
    const evaluator = defaultAgentEvaluator();
    const items = collectJudgeItems({
      examples: [example],
      results: [result],
      evaluator,
    });
    const cached = items[0]!;
    const cachePath = join(dir, "cache.jsonl");
    writeJsonl(cachePath, [
      {
        key: judgmentCacheKey({
          text: cached.text,
          from: cached.from,
          to: cached.to,
          candidate: cached.candidate,
          ...evaluator,
        }),
        judgment: {
          schema: "chptr.thesaurus.eval.judgment.v1",
          exampleId: cached.exampleId,
          candidate: cached.candidate,
          scores: {
            semanticEquivalence: 4,
            grammaticalCorrectness: 4,
            contextualNaturalness: 4,
            registerCompatibility: 4,
          },
          classification: "excellent",
          derivedClassification: "excellent",
          classificationDisagreement: false,
          errorCategories: [],
          explanation: "cached",
          uncertain: false,
          evaluator,
          cached: true,
          judgedAt: "2026-12-23T00:00:00.000Z",
        },
      },
    ]);
    const pending = pendingJudgeItems({
      items,
      evaluator,
      cache: new Map([
        [
          judgmentCacheKey({
            text: cached.text,
            from: cached.from,
            to: cached.to,
            candidate: cached.candidate,
            ...evaluator,
          }),
          {
            schema: "chptr.thesaurus.eval.judgment.v1",
            exampleId: cached.exampleId,
            candidate: cached.candidate,
            scores: {
              semanticEquivalence: 4,
              grammaticalCorrectness: 4,
              contextualNaturalness: 4,
              registerCompatibility: 4,
            },
            classification: "excellent",
            derivedClassification: "excellent",
            classificationDisagreement: false,
            errorCategories: [],
            explanation: "cached",
            uncertain: false,
            evaluator,
            cached: true,
            judgedAt: "2026-12-23T00:00:00.000Z",
          },
        ],
      ]),
    });
    assert.equal(pending.length, items.length - 1);

    writeAgentExport({
      outDir: dir,
      runDir: dir,
      datasetVersion: "v1",
      partition: "validation",
      examples: [example],
      items,
      pending,
      evaluator,
      batchSize: 8,
      seed: 1,
      exhaustive: false,
    });
    const remaining = pending[0]!;
    writeJsonl(join(dir, "batches", "batch-0001.judgments.jsonl"), [
      {
        itemId: remaining.itemId,
        candidate: remaining.candidate,
        scores: {
          semanticEquivalence: 3,
          grammaticalCorrectness: 4,
          contextualNaturalness: 3,
          registerCompatibility: 3,
        },
        classification: "acceptable",
        errorCategories: [],
        explanation: "Fits the sentence with a small nuance.",
        uncertain: false,
      },
    ]);
    const imported = importAgentJudgments({
      exportDir: dir,
      cachePath,
      outPath: join(dir, "judgments.jsonl"),
      evaluator,
    });
    assert.equal(imported.errors.length, 0);
    assert.equal(imported.imported.length, 2);
    assert.equal(imported.pending, items.length - 2);
    const stored = readFileSync(join(dir, "judgments.jsonl"), "utf8");
    assert.match(stored, /agent-eval-prompt.v1/);
    assert.match(stored, /rubric.v1/);
  });

  test("rebuilds batches when a resumed export has newly pending items", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-judge-resume-"));
    const evaluator = defaultAgentEvaluator();
    const items = collectJudgeItems({
      examples: [example],
      results: [result],
      evaluator,
    });
    assert.ok(items.length > 1);
    const cached = items[0]!;
    const pending = items.slice(1);
    writeAgentExport({
      outDir: dir,
      runDir: dir,
      datasetVersion: "v1",
      partition: "validation",
      examples: [example],
      items,
      pending,
      evaluator,
      batchSize: 8,
      seed: 1,
      exhaustive: false,
    });
    const first = readJson<AgentExportManifest>(join(dir, "manifest.json"));
    assert.equal(
      first.batches.some((batch) => batch.itemIds.includes(cached.itemId)),
      false,
    );

    const resumed = writeAgentExport({
      outDir: dir,
      runDir: dir,
      datasetVersion: "v1",
      partition: "validation",
      examples: [example],
      items,
      pending: items,
      evaluator,
      batchSize: 8,
      seed: 1,
      exhaustive: false,
      resume: true,
    });
    assert.equal(resumed.pendingCount, items.length);
    assert.equal(
      resumed.batches.some((batch) => batch.itemIds.includes(cached.itemId)),
      true,
    );
    const index = readFileSync(join(dir, "item-index.jsonl"), "utf8");
    assert.match(index, new RegExp(cached.itemId));
  });

  test("rejects a candidate mismatch", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-judge-bad-"));
    const evaluator = defaultAgentEvaluator();
    const items = collectJudgeItems({
      examples: [example],
      results: [result],
      evaluator,
    });
    writeAgentExport({
      outDir: dir,
      runDir: dir,
      datasetVersion: "v1",
      partition: "validation",
      examples: [example],
      items,
      pending: items,
      evaluator,
      batchSize: 8,
      seed: 1,
      exhaustive: false,
    });
    writeJsonl(join(dir, "batches", "batch-0001.judgments.jsonl"), [
      {
        itemId: items[0]!.itemId,
        candidate: "not-the-candidate",
        scores: {
          semanticEquivalence: 1,
          grammaticalCorrectness: 1,
          contextualNaturalness: 1,
          registerCompatibility: 1,
        },
        classification: "incorrect",
        errorCategories: ["other"],
        explanation: "mismatch",
        uncertain: false,
      },
    ]);
    const imported = importAgentJudgments({
      exportDir: dir,
      cachePath: join(dir, "cache.jsonl"),
      outPath: join(dir, "judgments.jsonl"),
      evaluator,
    });
    assert.equal(imported.errors.length, 1);
    assert.match(imported.errors[0] ?? "", /Candidate mismatch/);
  });
});
