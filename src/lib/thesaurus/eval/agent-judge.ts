import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { judgmentCacheKey } from "./cache-key.ts";
import { assertBatchSize } from "./judge.ts";
import {
  appendJsonl,
  readJson,
  readJsonl,
  writeJson,
  writeJsonl,
} from "./io.ts";
import {
  judgmentResponseSchema,
  replacementSentence,
  selectCandidatesForJudging,
  toStoredJudgment,
} from "./judge.ts";
import { eligibleCandidates } from "./pool.ts";
import { mulberry32, shuffleInPlace, stableId } from "./rng.ts";
import {
  AGENT_BATCH_SCHEMA,
  AGENT_EXPORT_SCHEMA,
  AGENT_PROMPT_VERSION,
  ERROR_CATEGORIES,
  RUBRIC_VERSION,
  type CandidateClassification,
  type CandidateJudgment,
  type EvaluationExample,
  type ExampleRunResult,
} from "./schema.ts";

export const DEFAULT_AGENT_PROVIDER = "agent";
export const DEFAULT_AGENT_MODEL = "grok-build";
export const DEFAULT_JUDGMENT_CACHE =
  ".cache/thesaurus-eval/judgments/cache.jsonl";

export type AgentEvaluatorIdentity = {
  provider: string;
  model: string;
  promptVersion: string;
  rubricVersion: string;
};

export type AgentJudgeItem = {
  itemId: string;
  exampleId: string;
  candidate: string;
  text: string;
  from: number;
  to: number;
  targetText: string;
  replacedText: string;
};

export type AgentBatchItem = {
  itemId: string;
  exampleId: string;
  originalText: string;
  target: {
    text: string;
    from: number;
    to: number;
  };
  candidate: string;
  replacedText: string;
};

export type AgentBatch = {
  schema: typeof AGENT_BATCH_SCHEMA;
  batchId: string;
  rubricVersion: string;
  promptVersion: string;
  evaluator: AgentEvaluatorIdentity;
  instructions: string;
  outputSchema: typeof AGENT_OUTPUT_SCHEMA;
  items: AgentBatchItem[];
};

export type AgentExportManifest = {
  schema: typeof AGENT_EXPORT_SCHEMA;
  createdAt: string;
  updatedAt: string;
  runDir: string;
  datasetVersion: string;
  partition: string;
  exampleIds: string[];
  batchSize: number;
  seed: number;
  exhaustive: boolean;
  evaluator: AgentEvaluatorIdentity;
  itemCount: number;
  pendingCount: number;
  completedCount: number;
  batches: Array<{
    batchId: string;
    path: string;
    judgmentPath: string;
    itemIds: string[];
  }>;
};

export type AgentJudgmentInput = {
  itemId?: string;
  exampleId?: string;
  candidate: string;
  scores: {
    semanticEquivalence: number;
    grammaticalCorrectness: number;
    contextualNaturalness: number;
    registerCompatibility: number;
  };
  classification: CandidateClassification;
  errorCategories: string[];
  explanation: string;
  uncertain: boolean;
};

export const AGENT_OUTPUT_SCHEMA = {
  type: "jsonl",
  description:
    "Write one JSON object per line. Include every itemId from the batch exactly once.",
  required: [
    "itemId",
    "candidate",
    "scores",
    "classification",
    "errorCategories",
    "explanation",
    "uncertain",
  ],
  properties: {
    itemId: "Opaque item identifier from the batch. Required.",
    exampleId: "Optional echo of the example id.",
    candidate: "Must match the batch candidate exactly.",
    scores: {
      semanticEquivalence: "integer 0-4",
      grammaticalCorrectness: "integer 0-4",
      contextualNaturalness: "integer 0-4",
      registerCompatibility: "integer 0-4",
    },
    classification: ["excellent", "acceptable", "marginal", "incorrect"],
    errorCategories: ERROR_CATEGORIES,
    explanation: "Concise linguistic justification.",
    uncertain: "boolean",
  },
} as const;

const scoreSchema = z.number().int().min(0).max(4);

const agentJudgmentSchema = judgmentResponseSchema.shape.judgments.element.extend(
  {
    itemId: z.string().min(1),
    exampleId: z.string().optional(),
    scores: z.object({
      semanticEquivalence: scoreSchema,
      grammaticalCorrectness: scoreSchema,
      contextualNaturalness: scoreSchema,
      registerCompatibility: scoreSchema,
    }),
  },
);

export function defaultAgentEvaluator(
  overrides: Partial<AgentEvaluatorIdentity> = {},
): AgentEvaluatorIdentity {
  return {
    provider: overrides.provider ?? DEFAULT_AGENT_PROVIDER,
    model: overrides.model ?? DEFAULT_AGENT_MODEL,
    promptVersion: overrides.promptVersion ?? AGENT_PROMPT_VERSION,
    rubricVersion: overrides.rubricVersion ?? RUBRIC_VERSION,
  };
}

export function agentJudgeInstructions(): string {
  return `You are evaluating lexical substitutions for a writing thesaurus.
Judge each candidate independently. Do not compare candidates with each other.
Do not assume any candidate is a gold answer.
Do not use originating strategy, model, ranking position, ranking scores, or reference-list status. Those fields are withheld on purpose.

For every item, read the original text, the exact target span, the candidate replacement, and the replaced sentence.

Rubric ${RUBRIC_VERSION}. Score each dimension from 0 to 4.

Semantic equivalence: does the replacement preserve the intended meaning of the target in this context?
4 preserves intended meaning; 3 minor acceptable nuance; 2 related but noticeable change; 1 weakly related or substantially different; 0 unrelated, contradictory, or opposite.

Grammatical correctness: is the replaced sentence grammatical without changing surrounding words?
4 fully grammatical; 3 acceptable but slightly awkward; 2 questionable; 1 clear problem; 0 invalid.

Contextual naturalness: would a fluent writer naturally use this replacement here?
4 highly natural; 3 natural and acceptable; 2 understandable but awkward; 1 highly unnatural; 0 nonsensical.

Register compatibility: does the replacement preserve tone, formality, and stylistic intent?
4 fully compatible; 3 minor stylistic difference; 2 noticeable shift; 1 inappropriate; 0 fundamentally incompatible.

A grammatically natural antonym is incorrect. Semantic equivalence and grammatical correctness are hard requirements.

Overall classification:
- excellent: natural, grammatical, and meaning-preserving
- acceptable: useful with minor stylistic or semantic differences
- marginal: related but unlikely to be a useful suggestion
- incorrect: changes meaning substantially, introduces grammatical errors, or is unnatural

If the candidate is marginal or incorrect, include applicable error categories from:
${ERROR_CATEGORIES.join(", ")}

Keep explanations concise and based on the sentence, not on whether the word appears in a synonym list.

Write one JSON object per line to the matching judgments JSONL file. Include every itemId exactly once. If a judgments file already contains an itemId, leave that row unchanged and judge only the remaining items.`;
}

export function agentItemId(
  example: EvaluationExample,
  candidate: string,
  evaluator: AgentEvaluatorIdentity,
): string {
  return stableId(
    "item",
    [
      example.id,
      example.text,
      String(example.target.from),
      String(example.target.to),
      candidate,
      evaluator.provider,
      evaluator.model,
      evaluator.promptVersion,
      evaluator.rubricVersion,
    ].join("\n"),
  );
}

export function collectJudgeItems(options: {
  examples: EvaluationExample[];
  results: ExampleRunResult[];
  evaluator: AgentEvaluatorIdentity;
  exhaustive?: boolean;
  eligiblePool?: boolean;
  seed?: number;
}): AgentJudgeItem[] {
  const items: AgentJudgeItem[] = [];
  for (const example of options.examples) {
    const strategyResults = options.results.filter(
      (row) => row.exampleId === example.id,
    );
    const candidates = options.eligiblePool
      ? selectEligiblePoolCandidates(example, strategyResults)
      : selectCandidatesForJudging({
          example,
          strategyResults,
          exhaustive: options.exhaustive,
          seed: options.seed,
        });
    const random = mulberry32(
      (options.seed ?? 20261223) + example.id.length + candidates.length,
    );
    for (const candidate of shuffleInPlace([...candidates], random)) {
      items.push({
        itemId: agentItemId(example, candidate, options.evaluator),
        exampleId: example.id,
        candidate,
        text: example.text,
        from: example.target.from,
        to: example.target.to,
        targetText: example.target.text,
        replacedText: replacementSentence(example, candidate),
      });
    }
  }
  return items;
}

export function selectEligiblePoolCandidates(
  example: EvaluationExample,
  strategyResults: ExampleRunResult[],
): string[] {
  const selected = new Set<string>();
  const original = example.target.text.toLowerCase();
  for (const result of strategyResults) {
    for (const candidate of eligibleCandidates(result)) {
      const trimmed = candidate.surface.trim();
      if (!trimmed || trimmed.toLowerCase() === original) continue;
      selected.add(trimmed);
    }
  }
  return [...selected];
}

export function judgmentCacheLookupKey(
  item: Pick<AgentJudgeItem, "text" | "from" | "to" | "candidate">,
  evaluator: AgentEvaluatorIdentity,
): string {
  return judgmentCacheKey({
    text: item.text,
    from: item.from,
    to: item.to,
    candidate: item.candidate,
    ...evaluator,
  });
}

export function loadJudgmentCache(cachePath = DEFAULT_JUDGMENT_CACHE) {
  const rows = readJsonl<{ key: string; judgment: CandidateJudgment }>(
    cachePath,
    { optional: true },
  );
  return new Map(rows.map((row) => [row.key, row.judgment]));
}

export function pendingJudgeItems(options: {
  items: AgentJudgeItem[];
  evaluator: AgentEvaluatorIdentity;
  cache: Map<string, CandidateJudgment>;
  completedItemIds?: Iterable<string>;
}): AgentJudgeItem[] {
  const completed = new Set(options.completedItemIds ?? []);
  return options.items.filter((item) => {
    if (completed.has(item.itemId)) return false;
    return !options.cache.has(judgmentCacheLookupKey(item, options.evaluator));
  });
}

export function batchJudgeItems(
  items: AgentJudgeItem[],
  batchSize: number,
): AgentJudgeItem[][] {
  const size = assertBatchSize(batchSize);
  const batches: AgentJudgeItem[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

export function toBlindBatchItem(item: AgentJudgeItem): AgentBatchItem {
  return {
    itemId: item.itemId,
    exampleId: item.exampleId,
    originalText: item.text,
    target: {
      text: item.targetText,
      from: item.from,
      to: item.to,
    },
    candidate: item.candidate,
    replacedText: item.replacedText,
  };
}

export function buildAgentBatch(options: {
  batchId: string;
  items: AgentJudgeItem[];
  evaluator: AgentEvaluatorIdentity;
}): AgentBatch {
  return {
    schema: AGENT_BATCH_SCHEMA,
    batchId: options.batchId,
    rubricVersion: options.evaluator.rubricVersion,
    promptVersion: options.evaluator.promptVersion,
    evaluator: options.evaluator,
    instructions: agentJudgeInstructions(),
    outputSchema: AGENT_OUTPUT_SCHEMA,
    items: options.items.map(toBlindBatchItem),
  };
}

export function assertBlindBatch(batch: AgentBatch) {
  const allowed = new Set([
    "itemId",
    "exampleId",
    "originalText",
    "target",
    "candidate",
    "replacedText",
  ]);
  for (const item of batch.items) {
    for (const key of Object.keys(item)) {
      if (!allowed.has(key)) {
        throw new Error(`Blind batch leaked ${key}`);
      }
    }
    const targetKeys = Object.keys(item.target);
    if (targetKeys.some((key) => !["text", "from", "to"].includes(key))) {
      throw new Error("Blind batch leaked target metadata");
    }
  }
}

export function parseAgentJudgment(value: unknown): AgentJudgmentInput {
  const parsed = agentJudgmentSchema.parse(value);
  return {
    itemId: parsed.itemId,
    exampleId: parsed.exampleId,
    candidate: parsed.candidate,
    scores: parsed.scores,
    classification: parsed.classification,
    errorCategories: parsed.errorCategories.filter((category) =>
      (ERROR_CATEGORIES as readonly string[]).includes(category),
    ),
    explanation: parsed.explanation.trim(),
    uncertain: parsed.uncertain,
  };
}

export function matchJudgmentToItem(
  judgment: AgentJudgmentInput,
  items: Map<string, AgentJudgeItem>,
  byExampleCandidate: Map<string, AgentJudgeItem>,
): AgentJudgeItem {
  if (!judgment.itemId) {
    throw new Error("Judgment requires itemId");
  }
  const item = items.get(judgment.itemId);
  if (!item) {
    throw new Error(`Unknown itemId ${judgment.itemId}`);
  }
  if (item.candidate !== judgment.candidate) {
    throw new Error(
      `Candidate mismatch for ${judgment.itemId}: expected ${item.candidate}, got ${judgment.candidate}`,
    );
  }
  void byExampleCandidate;
  return item;
}

export function validateAgentJudgment(judgment: AgentJudgmentInput) {
  if (!judgment.explanation) {
    throw new Error(`Missing explanation for ${judgment.candidate}`);
  }
  for (const [dimension, score] of Object.entries(judgment.scores)) {
    if (!Number.isInteger(score) || score < 0 || score > 4) {
      throw new Error(`Invalid ${dimension} score for ${judgment.candidate}`);
    }
  }
}

export function readAgentJudgmentFiles(dir: string): AgentJudgmentInput[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".judgments.jsonl") || name === "judgments.jsonl")
    .sort();
  const rows: AgentJudgmentInput[] = [];
  for (const file of files) {
    for (const row of readJsonl<unknown>(join(dir, file))) {
      rows.push(parseAgentJudgment(row));
    }
  }
  const nested = join(dir, "batches");
  if (existsSync(nested)) {
    for (const file of readdirSync(nested)
      .filter((name) => name.endsWith(".judgments.jsonl"))
      .sort()) {
      for (const row of readJsonl<unknown>(join(nested, file))) {
        rows.push(parseAgentJudgment(row));
      }
    }
  }
  return rows;
}

export function storedJudgmentFromAgent(options: {
  item: AgentJudgeItem;
  judgment: AgentJudgmentInput;
  evaluator: AgentEvaluatorIdentity;
}): CandidateJudgment {
  return toStoredJudgment({
    exampleId: options.item.exampleId,
    candidate: options.item.candidate,
    raw: {
      candidate: options.item.candidate,
      scores: options.judgment.scores,
      classification: options.judgment.classification,
      errorCategories: options.judgment.errorCategories,
      explanation: options.judgment.explanation,
      uncertain: options.judgment.uncertain,
    },
    provider: options.evaluator.provider,
    model: options.evaluator.model,
    promptVersion: options.evaluator.promptVersion,
    rubricVersion: options.evaluator.rubricVersion,
  });
}

export function renderJudgmentReview(options: {
  examples: EvaluationExample[];
  judgments: CandidateJudgment[];
  evaluator: AgentEvaluatorIdentity;
}): string {
  const byExample = new Map<string, CandidateJudgment[]>();
  for (const judgment of options.judgments) {
    byExample.set(judgment.exampleId, [
      ...(byExample.get(judgment.exampleId) ?? []),
      judgment,
    ]);
  }
  const lines = [
    `# Candidate judgment review`,
    ``,
    `Evaluator: \`${options.evaluator.provider}/${options.evaluator.model}\``,
    `Prompt: \`${options.evaluator.promptVersion}\``,
    `Rubric: \`${options.evaluator.rubricVersion}\``,
    ``,
    `These labels are provisional linguistic judgments. They are not exhaustive gold annotations.`,
    ``,
  ];
  for (const example of options.examples) {
    const rows = (byExample.get(example.id) ?? []).sort((a, b) =>
      a.candidate.localeCompare(b.candidate),
    );
    lines.push(`## ${example.id}`);
    lines.push(``);
    lines.push(example.text);
    lines.push(``);
    lines.push(
      `Target: \`${example.target.text}\` [${example.target.from}, ${example.target.to})`,
    );
    lines.push(``);
    if (!rows.length) {
      lines.push(`No judgments imported for this example.`);
      lines.push(``);
      continue;
    }
    lines.push(
      `| Candidate | Class | Derived | Sem | Gram | Nat | Reg | Uncertain | Explanation |`,
    );
    lines.push(`|---|---|---|---:|---:|---:|---:|---|---|`);
    for (const row of rows) {
      const explanation = row.explanation.replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(
        `| ${row.candidate} | ${row.classification} | ${row.derivedClassification} | ${row.scores.semanticEquivalence} | ${row.scores.grammaticalCorrectness} | ${row.scores.contextualNaturalness} | ${row.scores.registerCompatibility} | ${row.uncertain ? "yes" : "no"} | ${explanation} |`,
      );
    }
    lines.push(``);
  }
  return `${lines.join("\n")}\n`;
}

function pendingCoveredByBatches(
  manifest: AgentExportManifest,
  pending: AgentJudgeItem[],
): boolean {
  const batched = new Set(
    (manifest.batches ?? []).flatMap((batch) => batch.itemIds ?? []),
  );
  return pending.every((item) => batched.has(item.itemId));
}

export function writeAgentExport(options: {
  outDir: string;
  runDir: string;
  datasetVersion: string;
  partition: string;
  examples: EvaluationExample[];
  items: AgentJudgeItem[];
  pending: AgentJudgeItem[];
  evaluator: AgentEvaluatorIdentity;
  batchSize: number;
  seed: number;
  exhaustive: boolean;
  resume?: boolean;
}): AgentExportManifest {
  const manifestPath = join(options.outDir, "manifest.json");
  if (options.resume && existsSync(manifestPath)) {
    const existing = readJson<AgentExportManifest>(manifestPath);
    if (
      existing.evaluator.provider === options.evaluator.provider &&
      existing.evaluator.model === options.evaluator.model &&
      existing.evaluator.promptVersion === options.evaluator.promptVersion &&
      existing.evaluator.rubricVersion === options.evaluator.rubricVersion &&
      existing.partition === options.partition &&
      existing.exampleIds.join("\n") ===
        options.examples.map((example) => example.id).join("\n") &&
      existsSync(join(options.outDir, "item-index.jsonl")) &&
      readJsonl<AgentJudgeItem>(join(options.outDir, "item-index.jsonl"))
        .map((item) => item.itemId)
        .join("\n") === options.items.map((item) => item.itemId).join("\n") &&
      pendingCoveredByBatches(existing, options.pending)
    ) {
      const completed = options.items.length - options.pending.length;
      const next = {
        ...existing,
        updatedAt: new Date().toISOString(),
        pendingCount: options.pending.length,
        completedCount: completed,
      };
      writeJson(manifestPath, next);
      writeJsonl(
        join(options.outDir, "pending.jsonl"),
        options.pending.map(toBlindBatchItem),
      );
      return next;
    }
  }

  const batches = batchJudgeItems(options.pending, options.batchSize).map(
    (items, index) => {
      const batchId = `batch-${String(index + 1).padStart(4, "0")}`;
      const batch = buildAgentBatch({
        batchId,
        items,
        evaluator: options.evaluator,
      });
      assertBlindBatch(batch);
      const path = `batches/${batchId}.json`;
      writeJson(join(options.outDir, path), batch);
      return {
        batchId,
        path,
        judgmentPath: `batches/${batchId}.judgments.jsonl`,
        itemIds: items.map((item) => item.itemId),
      };
    },
  );

  const manifest: AgentExportManifest = {
    schema: AGENT_EXPORT_SCHEMA,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    runDir: options.runDir,
    datasetVersion: options.datasetVersion,
    partition: options.partition,
    exampleIds: options.examples.map((example) => example.id),
    batchSize: options.batchSize,
    seed: options.seed,
    exhaustive: options.exhaustive,
    evaluator: options.evaluator,
    itemCount: options.items.length,
    pendingCount: options.pending.length,
    completedCount: options.items.length - options.pending.length,
    batches,
  };
  writeJsonl(join(options.outDir, "item-index.jsonl"), options.items);
  writeJson(manifestPath, manifest);
  writeJsonl(
    join(options.outDir, "pending.jsonl"),
    options.pending.map(toBlindBatchItem),
  );
  writeJson(join(options.outDir, "output-schema.json"), AGENT_OUTPUT_SCHEMA);
  writeFileSync(
    join(options.outDir, "INSTRUCTIONS.md"),
    `${agentJudgeInstructions()}\n`,
  );
  return manifest;
}

export function importAgentJudgments(options: {
  exportDir: string;
  judgments?: AgentJudgmentInput[];
  cachePath?: string;
  outPath: string;
  evaluator: AgentEvaluatorIdentity;
}): {
  imported: CandidateJudgment[];
  skipped: number;
  pending: number;
  errors: string[];
} {
  const manifestPathEarly = join(options.exportDir, "manifest.json");
  const items = readJsonl<AgentJudgeItem>(join(options.exportDir, "item-index.jsonl"));
  if (existsSync(manifestPathEarly)) {
    const manifest = readJson<AgentExportManifest>(manifestPathEarly);
    const indexed = new Set(items.map((item) => item.itemId));
    const declared = manifest.batches.flatMap((batch) => batch.itemIds);
    if (
      manifest.itemCount !== items.length ||
      declared.some((itemId) => !indexed.has(itemId)) ||
      manifest.evaluator.provider !== options.evaluator.provider ||
      manifest.evaluator.model !== options.evaluator.model ||
      manifest.evaluator.promptVersion !== options.evaluator.promptVersion ||
      manifest.evaluator.rubricVersion !== options.evaluator.rubricVersion
    ) {
      throw new Error(
        "Export manifest and item index describe different generations.",
      );
    }
  }
  const itemMap = new Map(items.map((item) => [item.itemId, item]));
  const byExampleCandidate = new Map(
    items.map((item) => [
      `${item.exampleId}::${item.candidate}`,
      item,
    ]),
  );
  const cachePath = options.cachePath ?? DEFAULT_JUDGMENT_CACHE;
  const cache = loadJudgmentCache(cachePath);
  const incoming =
    options.judgments ?? readAgentJudgmentFiles(options.exportDir);
  const imported: CandidateJudgment[] = [];
  const errors: string[] = [];
  let skipped = 0;
  const seen = new Set<string>();

  for (const raw of incoming) {
    try {
      validateAgentJudgment(raw);
      const item = matchJudgmentToItem(raw, itemMap, byExampleCandidate);
      if (seen.has(item.itemId)) {
        skipped += 1;
        continue;
      }
      seen.add(item.itemId);
      const key = judgmentCacheLookupKey(item, options.evaluator);
      const existing = cache.get(key);
      if (existing) {
        skipped += 1;
        imported.push(existing);
        continue;
      }
      const stored = storedJudgmentFromAgent({
        item,
        judgment: raw,
        evaluator: options.evaluator,
      });
      cache.set(key, stored);
      imported.push(stored);
      appendJsonl(cachePath, { key, judgment: stored });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  const exportedJudgments: CandidateJudgment[] = [];
  const exportedRows: Array<{ key: string; judgment: CandidateJudgment }> = [];
  const exportedSeen = new Set<string>();
  for (const item of items) {
    const key = judgmentCacheLookupKey(item, options.evaluator);
    const judgment = cache.get(key);
    if (!judgment || exportedSeen.has(key)) continue;
    exportedSeen.add(key);
    const rebound = { ...judgment, exampleId: item.exampleId };
    exportedJudgments.push(rebound);
    exportedRows.push({ key, judgment: rebound });
  }
  writeJsonl(options.outPath, exportedRows);

  const manifestPath = join(options.exportDir, "manifest.json");
  if (existsSync(manifestPath)) {
    const manifest = readJson<AgentExportManifest>(manifestPath);
    writeJson(manifestPath, {
      ...manifest,
      updatedAt: new Date().toISOString(),
      completedCount: exportedJudgments.length,
      pendingCount: Math.max(0, items.length - exportedJudgments.length),
    });
  }

  return {
    imported: exportedJudgments,
    skipped,
    pending: Math.max(0, items.length - exportedJudgments.length),
    errors,
  };
}