export type ContextWindowMode = "full" | "centered" | "clause";

export type ContextWindowResult = {
  sentence: string;
  from: number;
  to: number;
  truncated: boolean;
  tokenCount: number;
  mode: ContextWindowMode;
  maxTokens: number | null;
};

type Chunk = {
  start: number;
  end: number;
  tokens: number;
};

const CLAUSE_BREAK = /[;:—–()""\n]/;
const COMMA_CONJUNCTION =
  /^,\s+(?:and|but|or|nor|for|yet|so|because|although|though|while|whereas|if|unless|until|when|whenever|where|which|who|that|since|after|before)\b/i;

function splitWordChunks(
  text: string,
  baseOffset: number,
  countTokens: (piece: string) => number,
): Chunk[] {
  const chunks: Chunk[] = [];
  const regex = /\S+\s*/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const start = baseOffset + match.index;
    const end = start + match[0].length;
    chunks.push({
      start,
      end,
      tokens: Math.max(1, countTokens(match[0].trim())),
    });
  }
  return chunks;
}

function findClauseBounds(
  sentence: string,
  from: number,
  to: number,
): { start: number; end: number } {
  let start = 0;
  for (let i = from - 1; i >= 0; i -= 1) {
    if (CLAUSE_BREAK.test(sentence[i]!)) {
      start = i + 1;
      break;
    }
    if (
      sentence[i] === "," &&
      (COMMA_CONJUNCTION.test(sentence.slice(i)) ||
        (i >= 12 && sentence[i + 1] === " "))
    ) {
      start = i + 1;
      break;
    }
  }
  let end = sentence.length;
  for (let i = to; i < sentence.length; i += 1) {
    if (CLAUSE_BREAK.test(sentence[i]!)) {
      end = i;
      break;
    }
    if (
      sentence[i] === "," &&
      (COMMA_CONJUNCTION.test(sentence.slice(i)) ||
        (sentence.length - i >= 12 && sentence[i + 1] === " "))
    ) {
      end = i;
      break;
    }
  }
  while (start < from && /\s/.test(sentence[start]!)) start += 1;
  while (end > to && /\s/.test(sentence[end - 1]!)) end -= 1;
  return { start, end };
}

function trimToTokenBudget(options: {
  sentence: string;
  from: number;
  to: number;
  maxTokens: number;
  countTokens: (text: string) => number;
  mode: ContextWindowMode;
}): ContextWindowResult {
  const { sentence, from, to, maxTokens, countTokens, mode } = options;
  const fullTokens = countTokens(sentence);
  if (fullTokens <= maxTokens) {
    return {
      sentence,
      from,
      to,
      truncated: false,
      tokenCount: fullTokens,
      mode,
      maxTokens,
    };
  }

  const targetText = sentence.slice(from, to);
  const targetTokens = Math.max(1, countTokens(targetText));
  const leftText = sentence.slice(0, from);
  const rightText = sentence.slice(to);
  const leftChunks = splitWordChunks(leftText, 0, countTokens);
  const rightChunks = splitWordChunks(rightText, to, countTokens);

  let leftIdx = leftChunks.length;
  let rightIdx = 0;
  let usedTokens = targetTokens;
  let leftUsed = 0;
  let rightUsed = 0;

  // Greedily alternate outward from target, balancing left and right token
  // counts while letting the other side absorb unused budget near boundaries.
  while (leftIdx > 0 || rightIdx < rightChunks.length) {
    const canLeft =
      leftIdx > 0 &&
      usedTokens + leftChunks[leftIdx - 1]!.tokens <= maxTokens;
    const canRight =
      rightIdx < rightChunks.length &&
      usedTokens + rightChunks[rightIdx]!.tokens <= maxTokens;
    if (!canLeft && !canRight) break;
    if (canLeft && (!canRight || leftUsed <= rightUsed)) {
      leftIdx -= 1;
      const t = leftChunks[leftIdx]!.tokens;
      usedTokens += t;
      leftUsed += t;
    } else {
      const t = rightChunks[rightIdx]!.tokens;
      rightIdx += 1;
      usedTokens += t;
      rightUsed += t;
    }
  }

  let winStart = leftIdx < leftChunks.length ? leftChunks[leftIdx]!.start : from;
  let winEnd = rightIdx > 0 ? rightChunks[rightIdx - 1]!.end : to;
  while (winStart < from && /\s/.test(sentence[winStart]!)) winStart += 1;
  while (winEnd > to && /\s/.test(sentence[winEnd - 1]!)) winEnd -= 1;

  // Verify actual tokenized count (punctuation/WordPiece merges can shift by 1-2).
  let windowText = sentence.slice(winStart, winEnd);
  let actualTokens = countTokens(windowText);
  while (actualTokens > maxTokens && (leftIdx < leftChunks.length || rightIdx > 0)) {
    if (leftIdx < leftChunks.length && leftUsed >= rightUsed) {
      leftUsed -= leftChunks[leftIdx]!.tokens;
      leftIdx += 1;
    } else if (rightIdx > 0) {
      rightIdx -= 1;
      rightUsed -= rightChunks[rightIdx]!.tokens;
    } else {
      break;
    }
    winStart = leftIdx < leftChunks.length ? leftChunks[leftIdx]!.start : from;
    winEnd = rightIdx > 0 ? rightChunks[rightIdx - 1]!.end : to;
    while (winStart < from && /\s/.test(sentence[winStart]!)) winStart += 1;
    while (winEnd > to && /\s/.test(sentence[winEnd - 1]!)) winEnd -= 1;
    windowText = sentence.slice(winStart, winEnd);
    actualTokens = countTokens(windowText);
  }

  return {
    sentence: windowText,
    from: from - winStart,
    to: to - winStart,
    truncated: winStart > 0 || winEnd < sentence.length,
    tokenCount: actualTokens,
    mode,
    maxTokens,
  };
}

/**
 * Bound the context passed to ConCat generation and contextual validation while
 * preserving the full target span and remapping character offsets exactly.
 */
export function buildBoundedContext(options: {
  sentence: string;
  from: number;
  to: number;
  maxTokens: number | null;
  mode?: ContextWindowMode;
  countTokens: (text: string) => number;
}): ContextWindowResult {
  const { sentence, from, to, maxTokens, countTokens } = options;
  const mode = options.mode ?? (maxTokens ? "centered" : "full");
  if (mode === "full" || maxTokens == null || maxTokens <= 0) {
    return {
      sentence,
      from,
      to,
      truncated: false,
      tokenCount: countTokens(sentence),
      mode: "full",
      maxTokens: null,
    };
  }

  const fullTokens = countTokens(sentence);
  if (fullTokens <= maxTokens) {
    return {
      sentence,
      from,
      to,
      truncated: false,
      tokenCount: fullTokens,
      mode,
      maxTokens,
    };
  }

  if (mode === "clause") {
    const clause = findClauseBounds(sentence, from, to);
    const clauseText = sentence.slice(clause.start, clause.end);
    const clauseTokens = countTokens(clauseText);
    const minClauseTokens = Math.min(12, Math.floor(maxTokens * 0.5));
    if (clauseTokens >= minClauseTokens && clauseTokens <= maxTokens) {
      return {
        sentence: clauseText,
        from: from - clause.start,
        to: to - clause.start,
        truncated: clause.start > 0 || clause.end < sentence.length,
        tokenCount: clauseTokens,
        mode: "clause",
        maxTokens,
      };
    }
    if (clauseTokens > maxTokens) {
      const trimmed = trimToTokenBudget({
        sentence: clauseText,
        from: from - clause.start,
        to: to - clause.start,
        maxTokens,
        countTokens,
        mode: "clause",
      });
      return {
        ...trimmed,
        truncated: true,
      };
    }
    // Clause was very short (< minClauseTokens): fall back to centered window
    // around the target so adjacent clauses still provide disambiguating context.
  }

  return trimToTokenBudget({
    sentence,
    from,
    to,
    maxTokens,
    countTokens,
    mode,
  });
}
