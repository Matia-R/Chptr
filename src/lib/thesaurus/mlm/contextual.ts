export type TokenOffset = {
  start: number;
  end: number;
};

export function tokenSpan(
  offsets: TokenOffset[],
  start: number,
  end: number,
): number[] {
  const indices: number[] = [];
  for (let index = 0; index < offsets.length; index += 1) {
    const offset = offsets[index]!;
    if (offset.end <= offset.start) continue;
    if (offset.start < end && offset.end > start) indices.push(index);
  }
  return indices;
}

export function meanRows(
  hidden: ArrayLike<number>,
  dims: number[],
  batchIndex: number,
  indices: number[],
): Float32Array | null {
  if (!indices.length || dims.length !== 3) return null;
  const sequence = dims[1] ?? 0;
  const width = dims[2] ?? 0;
  if (!sequence || !width) return null;
  const out = new Float32Array(width);
  for (const tokenIndex of indices) {
    if (tokenIndex < 0 || tokenIndex >= sequence) return null;
    const offset = (batchIndex * sequence + tokenIndex) * width;
    for (let i = 0; i < width; i += 1) {
      out[i]! += Number(hidden[offset + i] ?? 0);
    }
  }
  for (let i = 0; i < width; i += 1) out[i]! /= indices.length;
  return out;
}

export function cosineSimilarity(
  left: ArrayLike<number> | null,
  right: ArrayLike<number> | null,
): number | null {
  if (!left || !right || left.length !== right.length || left.length === 0) {
    return null;
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i += 1) {
    const a = Number(left[i] ?? 0);
    const b = Number(right[i] ?? 0);
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  const denom = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  return denom === 0 ? null : dot / denom;
}

export function substituteSentence(
  sentence: string,
  from: number,
  to: number,
  candidate: string,
) {
  return {
    sentence: `${sentence.slice(0, from)}${candidate}${sentence.slice(to)}`,
    from,
    to: from + candidate.length,
  };
}

export function offsetsFromTokenizer(
  offsets: Array<[number, number] | { start: number; end: number }> | null,
): TokenOffset[] | null {
  if (!offsets?.length) return null;
  return offsets.map((offset) =>
    Array.isArray(offset)
      ? { start: offset[0], end: offset[1] }
      : { start: offset.start, end: offset.end },
  );
}
