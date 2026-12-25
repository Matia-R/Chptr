import { z } from "zod";

import { findTargetOccurrence, validateExample } from "./validate.ts";
import type { EvaluationExample } from "./schema.ts";
import type { GenerationBatchSpec } from "./generation-plan.ts";

export const generatedExampleSchema = z.object({
  examples: z.array(
    z.object({
      text: z.string(),
      target: z.string(),
      occurrence: z.number().int().nonnegative().optional(),
      intendedMeaning: z.string(),
      pos: z.enum(["noun", "verb", "adjective", "adverb"]),
      grammaticalForm: z.string(),
      categories: z.array(z.string()),
      domain: z.string(),
      register: z.string(),
      replacements: z.array(z.string()),
      misleadingReplacements: z.array(z.string()).optional(),
      expectedBehavior: z.enum(["suggest", "abstain", "ambiguous"]),
      contrastGroupId: z.string().optional(),
    }),
  ),
});

export function generationPrompt(spec: GenerationBatchSpec): string {
  return `Generate ${spec.count} realistic English writing examples for thesaurus evaluation.
Each example must be a natural sentence or short paragraph, not a toy phrase.
Vary length and complexity. Prefer 12-40 words unless a longer paragraph is more realistic.

Required coverage for this batch:
- linguistic categories: ${spec.categories.join(", ")}
- writing domains: ${spec.domains.join(", ")}
- parts of speech: mix of ${spec.posMix.join(", ")}
- ${spec.instructions}

For every example provide:
- text
- exact target word as it appears in the text
- occurrence index if the target appears more than once (0-based)
- intended meaning
- part of speech
- grammatical form such as base, past, plural, comparative
- categories
- domain
- register: formal, neutral, or informal
- a few appropriate single-word replacements, non-exhaustive
- misleading replacements when relevant
- expectedBehavior: suggest, abstain, or ambiguous
- contrastGroupId when the example belongs to a contrastive set

Do not invent offsets. The importer will compute JavaScript string offsets.
Return JSON only with an examples array.`;
}

export function materializeGeneratedExamples(options: {
  batchId: string;
  model: string;
  payload: z.infer<typeof generatedExampleSchema>;
}): { examples: EvaluationExample[]; rejected: string[] } {
  const examples: EvaluationExample[] = [];
  const rejected: string[] = [];
  options.payload.examples.forEach((item, index) => {
    const span = findTargetOccurrence(
      item.text,
      item.target,
      item.occurrence ?? 0,
    );
    if (!span) {
      rejected.push(`${options.batchId}:${index} missing target`);
      return;
    }
    const example: EvaluationExample = {
      id: `generated:${options.batchId}:${String(index + 1).padStart(2, "0")}`,
      text: item.text,
      target: {
        text: item.target,
        from: span.from,
        to: span.to,
        pos: item.pos,
        grammaticalForm: item.grammaticalForm,
      },
      source: {
        type: "generated",
        dataset: "chptr-generated",
        originalId: `${options.batchId}:${index + 1}`,
        generationModel: options.model,
      },
      categories: item.categories,
      domain: item.domain,
      register: item.register,
      intendedMeaning: item.intendedMeaning,
      contrastGroupId: item.contrastGroupId,
      references: {
        replacements: item.replacements,
        notes:
          "LLM-generated replacements are provisional annotations, not exhaustive ground truth.",
        provisional: true,
      },
      expectedBehavior: item.expectedBehavior,
      misleadingReplacements: item.misleadingReplacements,
    };
    const issues = validateExample(example);
    if (issues.length) {
      rejected.push(
        `${example.id}: ${issues.map((issue) => issue.code).join(",")}`,
      );
      return;
    }
    examples.push(example);
  });
  return { examples, rejected };
}
