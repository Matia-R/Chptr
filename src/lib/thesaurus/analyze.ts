import nlp from "compromise";

import { proximityWeight } from "./context.ts";
import { lemmaFor } from "./inflect.ts";
import type { AnalyzeDiagnostics, ExcludedContextToken, NeighborToken } from "./trace-types.ts";
import type {
  ContextWord,
  PartOfSpeech,
  ThesaurusDictionary,
  WordAnalysis,
  WordForm,
} from "./types.ts";

export type Term = {
  text: string;
  tags?: string[];
  root?: string;
  offset?: { start: number; length: number };
};

type ParsedSentence = {
  start: number;
  end: number;
  terms: Term[];
};

const HAVE = new Set(["have", "has", "had", "having"]);
const SKIP_CONTEXT_TAGS = [
  "Pronoun",
  "Determiner",
  "Preposition",
  "Conjunction",
  "Particle",
  "Auxiliary",
  "Copula",
  "Expression",
];

function tagSet(term: Term): Set<string> {
  return new Set(term.tags ?? []);
}

export function detectPos(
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
    if (tags.has("Copula") || tags.has("Particle")) return null;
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

function parseDocument(text: string): ParsedSentence[] {
  const doc = nlp(text);
  doc.compute("root");
  const json: Array<{
    offset?: { start: number; length: number };
    terms?: Term[];
  }> = doc.json({ offset: true });
  return json.map((part) => {
    const start = part.offset?.start ?? 0;
    const length = part.offset?.length ?? 0;
    return {
      start,
      end: start + length,
      terms: part.terms ?? [],
    };
  });
}

function flattenTerms(sentences: ParsedSentence[]): Term[] {
  return sentences.flatMap((sentence) => sentence.terms);
}

function sentenceForTarget(
  sentences: ParsedSentence[],
  from: number,
  to: number,
): ParsedSentence | null {
  return (
    sentences.find(
      (sentence) => sentence.start <= from && sentence.end >= to,
    ) ??
    sentences.find((sentence) =>
      sentence.terms.some((term) => {
        const start = term.offset?.start ?? -1;
        const end = start + (term.offset?.length ?? 0);
        return start <= from && end >= to;
      }),
    ) ??
    null
  );
}

function lemmaFromTerm(term: Term, pos: PartOfSpeech, form: WordForm): string {
  const root = term.root?.trim().toLowerCase() ?? "";
  if (root && !/\s/.test(root)) return root;
  return lemmaFor(term.text, pos, form);
}

export function findTermAt(
  sentence: string,
  from: number,
  to: number,
): {
  term: Term;
  previous?: Term;
  terms: Term[];
  index: number;
  sentenceTerms: Term[];
  sentenceIndex: number;
  parsed: ParsedSentence[];
} | null {
  const parsed = parseDocument(sentence);
  const terms = flattenTerms(parsed);
  const index = terms.findIndex((term) => {
    const start = term.offset?.start;
    const length = term.offset?.length;
    if (start == null || length == null) return false;
    return start === from && start + length === to;
  });
  const resolvedIndex =
    index >= 0
      ? index
      : terms.findIndex((term) => {
          const start = term.offset?.start ?? -1;
          const end = start + (term.offset?.length ?? 0);
          return start <= from && end >= to && term.text.length > 0;
        });
  if (resolvedIndex < 0) return null;

  const containing = sentenceForTarget(parsed, from, to);
  const sentenceTerms = containing?.terms ?? terms;
  const sentenceIndex = sentenceTerms.findIndex(
    (term) => term === terms[resolvedIndex],
  );

  return {
    term: terms[resolvedIndex]!,
    previous: terms[resolvedIndex - 1],
    terms,
    index: resolvedIndex,
    sentenceTerms,
    sentenceIndex: sentenceIndex >= 0 ? sentenceIndex : resolvedIndex,
    parsed,
  };
}

function isContextTerm(term: Term): boolean {
  const tags = tagSet(term);
  return !SKIP_CONTEXT_TAGS.some((tag) => tags.has(tag));
}

function neighborLemma(term: Term | undefined): string | null {
  if (!term) return null;
  const pos = detectPos(term, undefined);
  if (!pos) {
    const root = term.root?.trim().toLowerCase() ?? "";
    return root && !/\s/.test(root) ? root : term.text.toLowerCase();
  }
  const form = detectForm(term, pos, undefined);
  return lemmaFromTerm(term, pos, form) || term.text.toLowerCase();
}

function visibleNeighbor(
  terms: Term[],
  targetIndex: number,
  direction: -1 | 1,
): Term | undefined {
  for (
    let index = targetIndex + direction;
    index >= 0 && index < terms.length;
    index += direction
  ) {
    const term = terms[index];
    if (term?.text.trim()) return term;
  }
  return undefined;
}

function collectNeighbors(terms: Term[], targetIndex: number): NeighborToken[] {
  const neighbors: NeighborToken[] = [];
  const previous = visibleNeighbor(terms, targetIndex, -1);
  const next = visibleNeighbor(terms, targetIndex, 1);
  if (previous) {
    neighbors.push({
      side: "previous",
      text: previous.text,
      tags: previous.tags ?? [],
      lemma: neighborLemma(previous),
    });
  }
  if (next) {
    neighbors.push({
      side: "next",
      text: next.text,
      tags: next.tags ?? [],
      lemma: neighborLemma(next),
    });
  }
  return neighbors;
}

function exclusionForTerm(
  term: Term,
  previous: Term | undefined,
): { included: ContextWord | null; reason: string | null; lemma: string | null } {
  if (!isContextTerm(term)) {
    const skipped = SKIP_CONTEXT_TAGS.find((tag) => tagSet(term).has(tag));
    return {
      included: null,
      reason: skipped ? `skipped-${skipped.toLowerCase()}` : "skipped-tag",
      lemma: neighborLemma(term),
    };
  }
  const pos = detectPos(term, previous);
  if (!pos) {
    return { included: null, reason: "no-pos", lemma: neighborLemma(term) };
  }
  const form = detectForm(term, pos, previous);
  const lemma = lemmaFromTerm(term, pos, form);
  if (!lemma) {
    return { included: null, reason: "empty-lemma", lemma: null };
  }
  return { included: { text: term.text, lemma, pos, distance: 0, weight: 0 }, reason: null, lemma };
}

export function extractContext(
  terms: Term[],
  targetIndex: number,
  excluded?: ExcludedContextToken[],
): ContextWord[] {
  const words: ContextWord[] = [];
  for (const [index, term] of terms.entries()) {
    if (index === targetIndex) {
      if (excluded) {
        excluded.push({
          text: term.text,
          start: term.offset?.start ?? null,
          tags: term.tags ?? [],
          reason: "target",
        });
      }
      continue;
    }
    if (excluded && !term.text.trim()) {
      excluded.push({
        text: term.text,
        start: term.offset?.start ?? null,
        tags: term.tags ?? [],
        reason: "implicit-empty-token",
      });
      continue;
    }
    if (!excluded) {
      if (!isContextTerm(term)) continue;
      const pos = detectPos(term, terms[index - 1]);
      if (!pos) continue;
      const form = detectForm(term, pos, terms[index - 1]);
      const lemma = lemmaFromTerm(term, pos, form);
      if (!lemma) continue;
      const distance = Math.abs(index - targetIndex);
      words.push({
        text: term.text,
        lemma,
        pos,
        distance,
        weight: proximityWeight(distance),
      });
      continue;
    }

    const inspected = exclusionForTerm(term, terms[index - 1]);
    if (!inspected.included) {
      excluded.push({
        text: term.text,
        start: term.offset?.start ?? null,
        tags: term.tags ?? [],
        reason: inspected.reason ?? "excluded",
      });
      continue;
    }
    const distance = Math.abs(index - targetIndex);
    words.push({
      ...inspected.included,
      distance,
      weight: proximityWeight(distance),
    });
  }
  return words;
}

export function analyzeTarget(
  sentence: string,
  from: number,
  to: number,
  dictionary: ThesaurusDictionary,
  options?: { tracing?: boolean },
): {
  analysis: WordAnalysis;
  context: ContextWord[];
  diagnostics?: AnalyzeDiagnostics;
} | null {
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

  const tracing = options?.tracing === true;
  const excluded: ExcludedContextToken[] | undefined = tracing ? [] : undefined;
  const context = extractContext(
    found.sentenceTerms,
    found.sentenceIndex,
    excluded,
  );

  const result: {
    analysis: WordAnalysis;
    context: ContextWord[];
    diagnostics?: AnalyzeDiagnostics;
  } = {
    analysis: { original, lemma, pos, form },
    context,
  };

  if (tracing && excluded) {
    result.diagnostics = {
      sentences: found.parsed.map((part, index) => ({
        index,
        start: part.start,
        end: part.end,
        text: sentence.slice(part.start, part.end),
        containsTarget: part.start <= from && part.end >= to,
      })),
      excludedContext: excluded,
      neighbors: collectNeighbors(found.sentenceTerms, found.sentenceIndex),
    };
  }

  return result;
}
