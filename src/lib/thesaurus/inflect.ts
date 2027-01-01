import nlp from "compromise";

import {
  IRREGULAR_ADJECTIVE_LEMMA,
  IRREGULAR_NOUN_LEMMA,
  IRREGULAR_NOUN_PLURAL,
  IRREGULAR_VERB_LEMMA,
} from "./irregulars.ts";
import type { PartOfSpeech, WordAnalysis, WordForm } from "./types.ts";

const POS_LEXICON: Record<PartOfSpeech, string> = {
  noun: "Noun",
  verb: "Verb",
  adjective: "Adjective",
  adverb: "Adverb",
};

const MORE_MOST_SUFFIXES = [
  "ful",
  "ous",
  "ive",
  "ing",
  "al",
  "ic",
  "ish",
  "less",
  "able",
  "ible",
  "ent",
  "ant",
];

function tagged(lemma: string, pos: PartOfSpeech) {
  // compromise's second-argument lexicon is global and permanent. A later
  // lookup of the same surface form would otherwise lose tags such as
  // Superlative or Plural and fail target analysis.
  const doc = nlp(lemma);
  doc.tag(POS_LEXICON[pos]);
  return doc;
}

function singleWord(value: string | undefined): string | null {
  const word = value?.trim() ?? "";
  if (!word || /\s/.test(word)) return null;
  return word;
}

function looksLikeMoreMostAdjective(lemma: string): boolean {
  if (lemma.length >= 8) return true;
  return MORE_MOST_SUFFIXES.some((suffix) => lemma.endsWith(suffix));
}

export function lemmaFor(
  original: string,
  pos: PartOfSpeech,
  form: WordForm,
): string {
  const lower = original.toLowerCase();
  if (form === "base") return lower;

  if (pos === "adjective") {
    const irregularAdjective = IRREGULAR_ADJECTIVE_LEMMA[lower];
    if (irregularAdjective) return irregularAdjective;
    if (form === "comparative" || form === "superlative") {
      const doc = tagged(lower, "adjective");
      doc.tag(form === "comparative" ? "Comparative" : "Superlative");
      doc.compute("root");
      const root = singleWord(
        (
          doc.json()[0] as
            | { terms?: Array<{ root?: string }> }
            | undefined
        )?.terms?.[0]?.root,
      );
      if (root) return root.toLowerCase();
    }
    const restoreStem = (stem: string) => {
      if (stem.endsWith("i")) return `${stem.slice(0, -1)}y`;
      if (
        stem.length >= 3 &&
        /([bcdfghjklmnpqrstvwxz])\1$/.test(stem) &&
        !/[lsf]$/.test(stem)
      ) {
        return stem.slice(0, -1);
      }
      return stem;
    };
    if (lower.endsWith("iest")) return `${lower.slice(0, -4)}y`;
    if (lower.endsWith("est") && lower.length > 4) {
      return restoreStem(lower.slice(0, -3));
    }
    if (lower.endsWith("ier")) return `${lower.slice(0, -3)}y`;
    if (lower.endsWith("er") && lower.length > 3) {
      return restoreStem(lower.slice(0, -2));
    }
    return lower;
  }

  if (pos === "noun" && form === "plural") {
    const irregularNoun = IRREGULAR_NOUN_LEMMA[lower];
    if (irregularNoun) return irregularNoun;
    const singular = singleWord(
      tagged(lower, "noun").nouns().toSingular().text(),
    );
    return singular && singular !== lower ? singular : lower;
  }

  if (pos === "verb") {
    const irregularVerb = IRREGULAR_VERB_LEMMA[lower];
    if (irregularVerb) return irregularVerb;
    const infinitive = singleWord(
      tagged(lower, "verb").verbs().toInfinitive().text(),
    );
    return infinitive && infinitive !== lower ? infinitive : lower;
  }

  return lower;
}

export function inflectLemma(
  lemma: string,
  analysis: WordAnalysis,
): string | null {
  const { pos, form } = analysis;
  if (form === "base") return lemma;

  if (pos === "verb") {
    const forms = tagged(lemma, "verb").verbs().conjugate()[0] as
      | {
          Infinitive?: string;
          PastTense?: string;
          PresentTense?: string;
          Gerund?: string;
          Participle?: string;
        }
      | undefined;
    if (!forms) return null;
    if (form === "past") return singleWord(forms.PastTense);
    if (form === "third-person") return singleWord(forms.PresentTense);
    if (form === "gerund") return singleWord(forms.Gerund);
    if (form === "past-participle") {
      return singleWord(forms.Participle) ?? singleWord(forms.PastTense);
    }
    return lemma;
  }

  if (pos === "noun" && form === "plural") {
    const irregularPlural = IRREGULAR_NOUN_PLURAL[lemma];
    if (irregularPlural) return irregularPlural;
    return singleWord(tagged(lemma, "noun").nouns().toPlural().text());
  }

  if (
    pos === "adjective" &&
    (form === "comparative" || form === "superlative")
  ) {
    if (
      looksLikeMoreMostAdjective(lemma) &&
      !(lemma in { good: 1, bad: 1, far: 1 })
    ) {
      return null;
    }
    const view = tagged(lemma, "adjective").adjectives();
    const inflected =
      form === "comparative"
        ? view.toComparative().text()
        : view.toSuperlative().text();
    const word = singleWord(inflected);
    if (!word) return null;
    if (word === `${lemma}er` || word === `${lemma}est`) {
      if (looksLikeMoreMostAdjective(lemma)) return null;
    }
    return word;
  }

  if (pos === "adverb") return lemma;
  return lemma;
}
