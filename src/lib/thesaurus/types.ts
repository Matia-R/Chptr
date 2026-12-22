export type PartOfSpeech = "noun" | "verb" | "adjective" | "adverb";

export type WordForm =
  | "base"
  | "past"
  | "third-person"
  | "gerund"
  | "past-participle"
  | "plural"
  | "comparative"
  | "superlative";

export type WordAnalysis = {
  original: string;
  lemma: string;
  pos: PartOfSpeech;
  form: WordForm;
};

/** Compact sense: [id, synonyms, keywords, prior]. */
export type PackedSense = [
  id: string,
  synonyms: string[],
  keywords: string[],
  prior: number,
];

export type ThesaurusDictionary = {
  version: number;
  source: string;
  lemmas: Record<string, Partial<Record<PartOfSpeech, PackedSense[]>>>;
  freq: Record<string, number>;
};

export type ThesaurusInput = {
  sentence: string;
  from: number;
  to: number;
};

export type ThesaurusTarget = {
  from: number;
  to: number;
  word: string;
};

export type ThesaurusLookup = {
  analysis: WordAnalysis | null;
  synonyms: string[];
  context: string[];
};
