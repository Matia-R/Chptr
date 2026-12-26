import type { ThesaurusTarget } from "./types.ts";

const WORD_CHAR = /[\p{L}'’-]/u;
const WORD_RE = /[\p{L}]+(?:['’\-][\p{L}]+)*/gu;

function isWordChar(char: string | undefined): boolean {
  return Boolean(char && WORD_CHAR.test(char));
}

function wordAt(text: string, index: number): ThesaurusTarget | null {
  if (index < 0 || index > text.length) return null;
  let start = index;
  let end = index;
  if (start === text.length || !isWordChar(text[start])) {
    if (start > 0 && isWordChar(text[start - 1])) {
      start -= 1;
      end = start + 1;
    } else {
      return null;
    }
  }
  while (start > 0 && isWordChar(text[start - 1])) start -= 1;
  while (end < text.length && isWordChar(text[end])) end += 1;
  const word = text.slice(start, end).replace(/^['’-]+|['’-]+$/g, "");
  if (!word || !/\p{L}/u.test(word)) return null;
  const innerStart = text.indexOf(word, start);
  return { from: innerStart, to: innerStart + word.length, word };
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
