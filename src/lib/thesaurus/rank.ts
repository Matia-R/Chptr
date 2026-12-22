import type { PackedSense, ThesaurusDictionary } from "./types.ts";

export type RankedCandidate = {
  lemma: string;
  score: number;
};

function overlapScore(context: string[], keywords: string[]): number {
  if (context.length === 0 || keywords.length === 0) return 0;
  const keys = new Set(keywords);
  let hits = 0;
  for (const word of context) {
    if (keys.has(word)) hits += 1;
  }
  return hits / Math.sqrt(context.length * keywords.length);
}

function freqScore(dictionary: ThesaurusDictionary, lemma: string): number {
  const zipf = dictionary.freq[lemma] ?? 0;
  return Math.min(1, zipf / 6);
}

export function rankCandidates(
  dictionary: ThesaurusDictionary,
  senses: PackedSense[],
  context: string[],
  originalLemma: string,
): RankedCandidate[] {
  const best = new Map<string, number>();
  const originalFreq = dictionary.freq[originalLemma] ?? 3;

  for (const [, synonyms, keywords, prior] of senses) {
    const lesk = overlapScore(context, keywords);
    for (const lemma of synonyms) {
      if (lemma === originalLemma) continue;
      const zipf = dictionary.freq[lemma] ?? 0;
      const closeness = 1 - Math.min(1, Math.abs(zipf - originalFreq) / 3);
      const genericPenalty = zipf > originalFreq + 1.1 ? 0.18 : 0;
      const score =
        0.32 * freqScore(dictionary, lemma) +
        0.22 * lesk +
        0.22 * prior +
        0.24 * closeness -
        genericPenalty;
      const previous = best.get(lemma);
      if (previous == null || score > previous) best.set(lemma, score);
    }
  }

  return [...best.entries()]
    .map(([lemma, score]) => ({ lemma, score }))
    .sort((a, b) => b.score - a.score || a.lemma.localeCompare(b.lemma));
}

/** Unordered baseline used to document ranking quality. */
export function unorderedSynonyms(
  senses: PackedSense[],
  originalLemma: string,
): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const [, synonyms] of senses) {
    for (const lemma of synonyms) {
      if (lemma === originalLemma || seen.has(lemma)) continue;
      seen.add(lemma);
      words.push(lemma);
    }
  }
  return words;
}
