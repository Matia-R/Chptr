import { analyzeTarget } from "./analyze.ts";
import { preserveCase } from "./case.ts";
import { inflectLemma } from "./inflect.ts";
import { rankCandidates } from "./rank.ts";
import type {
  ThesaurusDictionary,
  ThesaurusInput,
  ThesaurusLookup,
} from "./types.ts";

const MAX_SYNONYMS = 8;
const UNSUITABLE = new Set(["cock", "cocks", "cocked", "cocking"]);

export function lookupSynonyms(
  dictionary: ThesaurusDictionary,
  input: ThesaurusInput,
): ThesaurusLookup {
  const analyzed = analyzeTarget(
    input.sentence,
    input.from,
    input.to,
    dictionary,
  );
  if (!analyzed) {
    return { analysis: null, synonyms: [], context: [] };
  }

  const { analysis, context } = analyzed;
  const senses = dictionary.lemmas[analysis.lemma]?.[analysis.pos] ?? [];
  if (senses.length === 0) {
    return { analysis, synonyms: [], context };
  }

  const ranked = rankCandidates(dictionary, senses, context, analysis.lemma);

  const synonyms: string[] = [];
  const seen = new Set<string>([
    analysis.original.toLowerCase(),
    analysis.lemma,
  ]);

  for (const candidate of ranked) {
    const inflected = inflectLemma(candidate.lemma, analysis);
    if (!inflected) continue;
    const cased = preserveCase(analysis.original, inflected);
    const key = cased.toLowerCase();
    if (seen.has(key) || /\s/.test(cased) || UNSUITABLE.has(key)) continue;
    seen.add(key);
    synonyms.push(cased);
    if (synonyms.length >= MAX_SYNONYMS) break;
  }

  return { analysis, synonyms, context };
}

export function getSynonyms(
  dictionary: ThesaurusDictionary,
  input: ThesaurusInput,
): string[] {
  return lookupSynonyms(dictionary, input).synonyms;
}

/** Stable cycle list: alternatives first, original last. */
export function cycleList(original: string, synonyms: string[]): string[] {
  if (synonyms.length === 0) return [];
  return [...synonyms, original];
}
