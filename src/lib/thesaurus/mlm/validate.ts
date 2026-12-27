import nlp from "compromise";

import { lemmaFor } from "../inflect.ts";
import type { WordAnalysis } from "../types.ts";

const WORD_RE = /^[A-Za-z]+(?:['-][A-Za-z]+)?$/;

export function cleanPredictionToken(token: string): string {
  return token.replace(/^##/, "").replace(/^[Ġ▁]/, "").trim();
}

export function isLexicalWord(token: string): boolean {
  return WORD_RE.test(token) && token.length > 1;
}

export function predictionRejectionReason(
  token: string,
  original: string,
  analysis: WordAnalysis | null,
): string | null {
  if (token.trim().startsWith("##")) return "subword-fragment";
  const cleaned = cleanPredictionToken(token);
  if (!cleaned) return "empty";
  if (!isLexicalWord(cleaned)) return "non-lexical";
  if (cleaned.toLowerCase() === original.toLowerCase()) return "original";
  if (analysis && cleaned.toLowerCase() === analysis.lemma)
    return "original-lemma";
  return null;
}

export function grammaticallyCompatible(
  token: string,
  analysis: WordAnalysis | null,
): boolean {
  if (!analysis) return true;
  const tagged = nlp(token);
  if (analysis.pos === "adjective") {
    return tagged.adjectives().length > 0 || tagged.verbs().length === 0;
  }
  if (analysis.pos === "adverb") {
    return tagged.adverbs().length > 0 || tagged.adjectives().length > 0;
  }
  if (analysis.pos === "verb") {
    return tagged.verbs().length > 0 || tagged.nouns().length === 0;
  }
  if (analysis.pos === "noun") {
    return tagged.nouns().length > 0 || tagged.adjectives().length === 0;
  }
  return true;
}

export function preservesLemma(token: string, analysis: WordAnalysis | null) {
  if (!analysis) return false;
  return lemmaFor(token, analysis.pos, analysis.form) === analysis.lemma;
}
