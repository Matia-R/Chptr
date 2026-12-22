import nlp from "compromise";

import { lemmaFor } from "./inflect.ts";
import type {
  PartOfSpeech,
  ThesaurusDictionary,
  WordAnalysis,
  WordForm,
} from "./types.ts";

type Term = {
  text: string;
  tags?: string[];
  offset?: { start: number; length: number };
};

const HAVE = new Set(["have", "has", "had", "having"]);

function tagSet(term: Term): Set<string> {
  return new Set(term.tags ?? []);
}

function detectPos(
  term: Term,
  previous: Term | undefined,
): PartOfSpeech | null {
  const tags = tagSet(term);
  if (
    tags.has("Pronoun") ||
    tags.has("Determiner") ||
    tags.has("Preposition")
  ) {
    return null;
  }
  if (tags.has("Verb") || tags.has("Gerund") || tags.has("PastTense")) {
    if (tags.has("Auxiliary") && !tags.has("Gerund")) return null;
    return "verb";
  }
  if (
    tags.has("Adjective") ||
    tags.has("Comparative") ||
    tags.has("Superlative")
  ) {
    return "adjective";
  }
  if (tags.has("Adverb")) return "adverb";
  if (tags.has("Noun") || tags.has("Plural") || tags.has("Singular")) {
    return "noun";
  }
  if (previous && tagSet(previous).has("Determiner")) return "noun";
  return null;
}

function detectForm(
  term: Term,
  pos: PartOfSpeech,
  previous: Term | undefined,
): WordForm {
  const tags = tagSet(term);
  const prev = previous?.text.toLowerCase() ?? "";

  if (pos === "verb") {
    if (tags.has("Gerund")) return "gerund";
    if (tags.has("Participle") || HAVE.has(prev) || prev === "been") {
      return "past-participle";
    }
    if (tags.has("PastTense")) return "past";
    if (
      tags.has("PresentTense") &&
      /s$/i.test(term.text) &&
      !/ss$/i.test(term.text)
    ) {
      return "third-person";
    }
    return "base";
  }

  if (pos === "noun" && (tags.has("Plural") || /s$/i.test(term.text))) {
    return tags.has("Plural") ? "plural" : "base";
  }
  if (pos === "adjective") {
    if (tags.has("Comparative")) return "comparative";
    if (tags.has("Superlative")) return "superlative";
  }
  return "base";
}

function flattenTerms(sentence: string): Term[] {
  const json = nlp(sentence).json({ offset: true });
  return json.flatMap((part) => part.terms as Term[]);
}

export function findTermAt(
  sentence: string,
  from: number,
  to: number,
): { term: Term; previous?: Term; terms: Term[]; index: number } | null {
  const terms = flattenTerms(sentence);
  const index = terms.findIndex((term) => {
    const start = term.offset?.start;
    const length = term.offset?.length;
    if (start == null || length == null) return false;
    return start === from && start + length === to;
  });
  if (index < 0) {
    const overlapping = terms.findIndex((term) => {
      const start = term.offset?.start ?? -1;
      const end = start + (term.offset?.length ?? 0);
      return start <= from && end >= to && term.text.length > 0;
    });
    if (overlapping < 0) return null;
    return {
      term: terms[overlapping]!,
      previous: terms[overlapping - 1],
      terms,
      index: overlapping,
    };
  }
  return {
    term: terms[index]!,
    previous: terms[index - 1],
    terms,
    index,
  };
}

export function extractContext(terms: Term[], targetIndex: number): string[] {
  const words: string[] = [];
  for (const [index, term] of terms.entries()) {
    if (index === targetIndex) continue;
    const tags = tagSet(term);
    if (
      tags.has("Noun") ||
      tags.has("Verb") ||
      tags.has("Adjective") ||
      tags.has("Adverb")
    ) {
      const normal = term.text.toLowerCase();
      if (normal) words.push(normal);
    }
  }
  return words;
}

export function analyzeTarget(
  sentence: string,
  from: number,
  to: number,
  dictionary: ThesaurusDictionary,
): { analysis: WordAnalysis; context: string[] } | null {
  const found = findTermAt(sentence, from, to);
  if (!found) return null;
  const original = sentence.slice(from, to);
  if (!original.trim()) return null;

  let pos = detectPos(found.term, found.previous);
  const lemmaGuess = original.toLowerCase();
  const dictEntry = dictionary.lemmas[lemmaGuess];

  if (!pos && dictEntry) {
    const keys = Object.keys(dictEntry) as PartOfSpeech[];
    if (keys.length === 1) pos = keys[0]!;
  }
  if (!pos) return null;

  const form = detectForm(found.term, pos, found.previous);
  let lemma = lemmaFor(original, pos, form);

  if (!dictionary.lemmas[lemma]?.[pos]) {
    if (dictionary.lemmas[lemmaGuess]?.[pos]) {
      lemma = lemmaGuess;
    } else if (!dictionary.lemmas[lemma]) {
      return null;
    } else {
      const available = Object.keys(
        dictionary.lemmas[lemma] ?? {},
      ) as PartOfSpeech[];
      if (available.length === 1) pos = available[0]!;
      else return null;
    }
  }

  return {
    analysis: { original, lemma, pos, form },
    context: extractContext(found.terms, found.index),
  };
}
