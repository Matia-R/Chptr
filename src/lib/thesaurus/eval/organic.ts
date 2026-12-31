import type { LookupTrace } from "../trace-types.ts";
import { DATASET_SCHEMA, type EvaluationExample } from "./schema.ts";
import { hashString } from "./rng.ts";

export type OrganicCaptureInput = {
  trace: LookupTrace;
  preferredReplacements?: string[];
  notes?: string;
  categories?: string[];
};

export function organicExampleFromTrace(
  input: OrganicCaptureInput,
): EvaluationExample {
  const { trace } = input;
  const id = `organic:${hashString(
    `${trace.input.sentence}:${trace.input.from}:${trace.input.to}:${trace.lookupId}`,
  )}`;
  return {
    id,
    text: trace.input.sentence,
    target: {
      text: trace.input.original,
      from: trace.input.from,
      to: trace.input.to,
      lemma: trace.analysis?.lemma,
      pos: trace.analysis?.pos,
      grammaticalForm: trace.analysis?.form,
    },
    source: {
      type: "organic",
      dataset: "chptr-organic",
      originalId: trace.lookupId,
    },
    categories: input.categories?.length ? input.categories : ["organic"],
    intendedMeaning: undefined,
    references: {
      replacements: input.preferredReplacements ?? [],
      notes: input.notes,
      provisional: true,
    },
    expectedBehavior: "suggest",
    organic: {
      suggestions: trace.suggestions,
      preferredReplacements: input.preferredReplacements,
      notes: input.notes,
      diagnostics: {
        lookupId: trace.lookupId,
        dictionaryVersion: trace.dictionaryVersion,
        durationMs: trace.durationMs,
        warnings: trace.warnings,
        extra: trace.extra,
        schema: DATASET_SCHEMA,
      },
    },
  };
}

export function organicExampleToJsonl(example: EvaluationExample): string {
  return `${JSON.stringify(example)}\n`;
}
