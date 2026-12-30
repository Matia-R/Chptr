import { z } from "zod";

import { deriveClassification, normalizeScores } from "./classify.ts";
import {
  ERROR_CATEGORIES,
  JUDGMENT_SCHEMA,
  PROMPT_VERSION,
  RUBRIC_VERSION,
  type CandidateJudgment,
  type EvaluationExample,
} from "./schema.ts";
import { evaluationReferences } from "./references.ts";
import { mulberry32, shuffleInPlace } from "./rng.ts";

export const EVALUATOR_PRICING: Record<
  string,
  { inputPerMillion: number; outputPerMillion: number }
> = {
  "gemini-flash-latest": { inputPerMillion: 0.1, outputPerMillion: 0.4 },
  "gemini-2.0-flash": { inputPerMillion: 0.1, outputPerMillion: 0.4 },
  "gemini-2.5-flash": { inputPerMillion: 0.15, outputPerMillion: 0.6 },
};

export const judgmentResponseSchema = z.object({
  judgments: z.array(
    z.object({
      candidate: z.string(),
      scores: z.object({
        semanticEquivalence: z.number(),
        grammaticalCorrectness: z.number(),
        contextualNaturalness: z.number(),
        registerCompatibility: z.number(),
      }),
      classification: z.enum([
        "excellent",
        "acceptable",
        "marginal",
        "incorrect",
      ]),
      errorCategories: z.array(z.string()),
      explanation: z.string(),
      uncertain: z.boolean(),
    }),
  ),
});

export type JudgeProvider = {
  id: string;
  model: string;
  completeJson: (prompt: string) => Promise<{
    text: string;
    inputTokens: number;
    outputTokens: number;
  }>;
};

export function replacementSentence(
  example: EvaluationExample,
  candidate: string,
) {
  return (
    example.text.slice(0, example.target.from) +
    candidate +
    example.text.slice(example.target.to)
  );
}

export function selectCandidatesForJudging(options: {
  example: EvaluationExample;
  strategyResults: Array<{
    suggestions: string[];
    candidates: Array<{ surface: string; finalRank: number | null }>;
  }>;
  exhaustive?: boolean;
  extraTopK?: number;
  lowerRankSample?: number;
  seed?: number;
}): string[] {
  const selected = new Set<string>();
  const original = options.example.target.text.toLowerCase();
  const add = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === original) return;
    selected.add(trimmed);
  };
  for (const result of options.strategyResults) {
    for (const suggestion of result.suggestions) add(suggestion);
    const ranked = [...result.candidates].sort(
      (a, b) => (a.finalRank ?? 999) - (b.finalRank ?? 999),
    );
    for (const candidate of ranked.slice(0, options.extraTopK ?? 12)) {
      add(candidate.surface);
    }
    if (options.exhaustive) {
      for (const candidate of result.candidates) add(candidate.surface);
    } else {
      const lower = ranked.slice(options.extraTopK ?? 12);
      const random = mulberry32(
        (options.seed ?? 20261223) + options.example.id.length,
      );
      const sample = shuffleInPlace([...lower], random).slice(
        0,
        options.lowerRankSample ?? 3,
      );
      for (const candidate of sample) add(candidate.surface);
    }
  }
  for (const replacement of evaluationReferences(options.example)) {
    add(replacement);
  }
  return [...selected];
}

export function buildJudgePrompt(options: {
  example: EvaluationExample;
  candidates: string[];
  seed: number;
}): { prompt: string; order: string[] } {
  const random = mulberry32(options.seed);
  const order = shuffleInPlace([...options.candidates], random);
  const items = order.map((candidate, index) => ({
    index: index + 1,
    candidate,
    replaced: replacementSentence(options.example, candidate),
  }));
  const prompt = `You are evaluating lexical substitutions for a writing thesaurus.
Judge each candidate independently. Do not compare candidates with each other.
Do not assume any candidate is a gold answer.

Original text:
${options.example.text}

Target span: [${options.example.target.from}, ${options.example.target.to})
Target word: ${options.example.target.text}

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

Keep explanations concise.

Candidates, in randomized order:
${items
  .map(
    (item) =>
      `${item.index}. candidate: ${item.candidate}\n   replaced text: ${item.replaced}`,
  )
  .join("\n")}

Return JSON only:
{"judgments":[{"candidate":"...","scores":{"semanticEquivalence":0,"grammaticalCorrectness":0,"contextualNaturalness":0,"registerCompatibility":0},"classification":"incorrect","errorCategories":[],"explanation":"...","uncertain":false}]}
Include every candidate exactly once.`;
  return { prompt, order };
}

export function parseJudgeResponse(text: string) {
  const trimmed = text
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/```$/, "");
  const parsed = judgmentResponseSchema.parse(JSON.parse(trimmed));
  return parsed.judgments.map((item) => ({
    ...item,
    scores: normalizeScores(item.scores),
    errorCategories: item.errorCategories.filter((category) =>
      (ERROR_CATEGORIES as readonly string[]).includes(category),
    ),
  }));
}

export function toStoredJudgment(options: {
  exampleId: string;
  candidate: string;
  raw: ReturnType<typeof parseJudgeResponse>[number];
  provider: string;
  model: string;
  promptVersion?: string;
  rubricVersion?: string;
  cached?: boolean;
}): CandidateJudgment {
  const derived = deriveClassification(options.raw.scores);
  return {
    schema: JUDGMENT_SCHEMA,
    exampleId: options.exampleId,
    candidate: options.candidate,
    scores: options.raw.scores,
    classification: options.raw.classification,
    derivedClassification: derived,
    classificationDisagreement: options.raw.classification !== derived,
    errorCategories: options.raw.errorCategories,
    explanation: options.raw.explanation,
    uncertain: options.raw.uncertain,
    evaluator: {
      provider: options.provider,
      model: options.model,
      promptVersion: options.promptVersion ?? PROMPT_VERSION,
      rubricVersion: options.rubricVersion ?? RUBRIC_VERSION,
    },
    cached: options.cached ?? false,
    judgedAt: new Date().toISOString(),
  };
}

export function estimateJudgeCost(options: {
  uncachedCandidates: number;
  batchSize: number;
  model: string;
  averageInputTokens?: number;
  averageOutputTokens?: number;
  batches?: number;
}) {
  const batchSize = assertBatchSize(options.batchSize);
  const batches =
    options.batches ?? Math.ceil(options.uncachedCandidates / batchSize);
  const inputTokens = batches * (options.averageInputTokens ?? 900);
  const outputTokens = batches * (options.averageOutputTokens ?? 280);
  const price = EVALUATOR_PRICING[options.model] ?? {
    inputPerMillion: 0.15,
    outputPerMillion: 0.6,
  };
  const cost =
    (inputTokens / 1_000_000) * price.inputPerMillion +
    (outputTokens / 1_000_000) * price.outputPerMillion;
  return { batches, inputTokens, outputTokens, estimatedCostUsd: cost, price };
}

export function assertBatchSize(batchSize: number): number {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("batchSize must be a positive integer");
  }
  return batchSize;
}

export function chunkCandidates(candidates: string[], batchSize: number) {
  const size = assertBatchSize(batchSize);
  const chunks: string[][] = [];
  for (let i = 0; i < candidates.length; i += size) {
    chunks.push(candidates.slice(i, i + size));
  }
  return chunks;
}
