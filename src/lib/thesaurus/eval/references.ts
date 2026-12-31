import nlp from "compromise";

import { preserveCase } from "../case.ts";
import { inflectLemma, lemmaFor } from "../inflect.ts";
import type { PartOfSpeech, WordAnalysis, WordForm } from "../types.ts";
import type { EvaluationExample } from "./schema.ts";

const WORD_FORMS = new Set<WordForm>([
  "base",
  "past",
  "third-person",
  "gerund",
  "past-participle",
  "plural",
  "comparative",
  "superlative",
]);

const POS = new Set<PartOfSpeech>(["noun", "verb", "adjective", "adverb"]);

const FORMS: Record<PartOfSpeech, WordForm[]> = {
  noun: ["base", "plural"],
  verb: ["base", "past", "third-person", "gerund", "past-participle"],
  adjective: ["base", "comparative", "superlative"],
  adverb: ["base"],
};

function asPos(value: string | undefined): PartOfSpeech | null {
  return value && POS.has(value as PartOfSpeech) ? (value as PartOfSpeech) : null;
}

function adjectiveDegreeTag(
  surface: string,
  form: "comparative" | "superlative",
): boolean {
  const tags =
    (
      nlp(surface).json()[0] as
        | { terms?: Array<{ tags?: string[] }> }
        | undefined
    )?.terms?.[0]?.tags ?? [];
  return tags.includes(form === "comparative" ? "Comparative" : "Superlative");
}

function asForm(value: string | undefined): WordForm | null {
  return value && WORD_FORMS.has(value as WordForm) ? (value as WordForm) : null;
}

function analysisFor(
  surface: string,
  pos: PartOfSpeech,
  preferredForm?: WordForm | null,
): WordAnalysis {
  if (preferredForm) {
    return {
      original: surface,
      lemma: lemmaFor(surface, pos, preferredForm),
      pos,
      form: preferredForm,
    };
  }
  const lower = surface.toLowerCase();
  // Base lemmatization is the identity, so it always "reconstructs". Accept an
  // inflected form only when lemmatization changes the surface and rebuilds it.
  for (const form of FORMS[pos].filter((item) => item !== "base")) {
    if (
      pos === "adjective" &&
      (form === "comparative" || form === "superlative") &&
      !adjectiveDegreeTag(surface, form)
    ) {
      continue;
    }
    const lemma = lemmaFor(surface, pos, form);
    if (lemma === lower) continue;
    const rebuilt = inflectLemma(lemma, {
      original: surface,
      lemma,
      pos,
      form,
    });
    if (rebuilt && rebuilt.toLowerCase() === lower) {
      return { original: surface, lemma, pos, form };
    }
  }
  const lemma = lemmaFor(surface, pos, "base");
  return { original: surface, lemma, pos, form: "base" };
}

/** Inflect a stored reference into the target's grammatical form and case. */
export function contextReadyReplacement(
  example: EvaluationExample,
  replacement: string,
): string {
  const pos = asPos(example.target.pos);
  if (!pos) return preserveCase(example.target.text, replacement);
  const target = analysisFor(
    example.target.text,
    pos,
    asForm(example.target.grammaticalForm),
  );
  const reference = analysisFor(replacement, pos);
  const inflected =
    inflectLemma(reference.lemma, target) ?? replacement.toLowerCase();
  return preserveCase(example.target.text, inflected);
}

function sameReplacementIdentity(
  example: EvaluationExample,
  replacement: string,
): boolean {
  const target = example.target.text;
  if (replacement.toLowerCase() === target.toLowerCase()) return true;
  const pos = asPos(example.target.pos);
  if (!pos) return false;
  return analysisFor(replacement, pos).lemma === analysisFor(target, pos).lemma;
}

/**
 * References that evaluation and judging may score. Source votes stay on the
 * example; identity and same-lemma entries are omitted because the engine
 * never suggests them.
 */
export function evaluationReferences(example: EvaluationExample): string[] {
  const seen = new Set<string>();
  const ready: string[] = [];
  for (const replacement of example.references?.replacements ?? []) {
    if (sameReplacementIdentity(example, replacement)) continue;
    const surface = contextReadyReplacement(example, replacement);
    if (seen.has(surface)) continue;
    seen.add(surface);
    ready.push(surface);
  }
  return ready;
}
