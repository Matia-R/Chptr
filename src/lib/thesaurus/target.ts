import type { ThesaurusTarget } from "./types.ts";

const WORD_RE = /[\p{L}]+(?:['’\-][\p{L}]+)*/gu;

function wordAt(text: string, index: number): ThesaurusTarget | null {
  if (index < 0 || index > text.length) return null;
  WORD_RE.lastIndex = 0;
  for (const found of text.matchAll(WORD_RE)) {
    if (found.index == null) continue;
    const start = found.index;
    const end = start + found[0].length;
    if (start <= index && index <= end) {
      return { from: start, to: end, word: found[0] };
    }
    if (start > index) break;
  }
  return null;
}

function lastWordBefore(text: string, caret: number): ThesaurusTarget | null {
  const slice = text.slice(0, caret);
  let match: RegExpExecArray | null = null;
  WORD_RE.lastIndex = 0;
  for (const found of slice.matchAll(WORD_RE)) {
    match = found;
  }
  if (match?.index == null) return null;
  const word = match[0];
  return { from: match.index, to: match.index + word.length, word };
}

function isSingleWordSelection(text: string): boolean {
  WORD_RE.lastIndex = 0;
  const match = WORD_RE.exec(text);
  return Boolean(match && match[0] === text);
}

/**
 * Resolve the word a thesaurus session should target.
 * Offsets are UTF-16 indices into `text`.
 */
export function resolveThesaurusTarget(
  text: string,
  from: number,
  to: number,
): ThesaurusTarget | null {
  const start = Math.max(0, Math.min(from, to, text.length));
  const end = Math.max(0, Math.min(Math.max(from, to), text.length));

  if (start !== end) {
    const selected = text.slice(start, end).trim();
    if (!isSingleWordSelection(selected)) return null;
    const innerFrom = text.indexOf(selected, start);
    return {
      from: innerFrom,
      to: innerFrom + selected.length,
      word: selected,
    };
  }

  return wordAt(text, start) ?? lastWordBefore(text, start);
}
