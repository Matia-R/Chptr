import { wordPieceSurface, type WordPieceVocab } from "./wordpiece.ts";

export type EmbeddingTable = {
  vocabSize: number;
  hiddenSize: number;
  dtype: "float32" | "uint8" | "sparse-float32";
  scale: number;
  zeroPoint: number;
  values: Float32Array | Uint8Array;
  sparseRows?: Map<number, Float32Array>;
  source: string;
};

export type SurfaceEmbedding = {
  surface: string;
  tokens: string[];
  ids: number[];
  tokenCount: number;
  aggregation: "single" | "mean-wordpiece" | "missing";
  unknown: boolean;
  vector: Float32Array | null;
};

export type EmbeddingSimilarity = {
  cosine: number | null;
  target: Omit<SurfaceEmbedding, "vector">;
  candidate: Omit<SurfaceEmbedding, "vector">;
};

function row(table: EmbeddingTable, id: number): Float32Array {
  if (table.dtype === "sparse-float32") {
    return table.sparseRows?.get(id) ?? new Float32Array(table.hiddenSize);
  }
  const start = id * table.hiddenSize;
  const out = new Float32Array(table.hiddenSize);
  if (table.dtype === "float32") {
    const values = table.values as Float32Array;
    out.set(values.subarray(start, start + table.hiddenSize));
    return out;
  }
  const values = table.values as Uint8Array;
  for (let i = 0; i < table.hiddenSize; i += 1) {
    out[i] = ((values[start + i] ?? 0) - table.zeroPoint) * table.scale;
  }
  return out;
}

function meanRows(table: EmbeddingTable, ids: number[]): Float32Array | null {
  if (!ids.length) return null;
  const acc = new Float32Array(table.hiddenSize);
  for (const id of ids) {
    const current = row(table, Math.max(0, Math.min(table.vocabSize - 1, id)));
    for (let i = 0; i < table.hiddenSize; i += 1) {
      acc[i] = (acc[i] ?? 0) + (current[i] ?? 0);
    }
  }
  for (let i = 0; i < table.hiddenSize; i += 1) {
    acc[i] = (acc[i] ?? 0) / ids.length;
  }
  return acc;
}

export function embedSurface(
  surface: string,
  vocab: WordPieceVocab,
  table: EmbeddingTable,
): SurfaceEmbedding {
  const encoded = wordPieceSurface(surface, vocab);
  const vector = encoded.unknown ? null : meanRows(table, encoded.ids);
  return {
    surface,
    tokens: encoded.tokens,
    ids: encoded.ids,
    tokenCount: encoded.tokens.length,
    aggregation:
      encoded.tokens.length === 0 || encoded.unknown
        ? "missing"
        : encoded.tokens.length === 1
          ? "single"
          : "mean-wordpiece",
    unknown: encoded.unknown,
    vector,
  };
}

export function cosineSimilarity(
  left: Float32Array | null,
  right: Float32Array | null,
): number | null {
  if (!left || !right || left.length !== right.length) return null;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return null;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

export function surfaceSimilarity(
  target: string,
  candidate: string,
  vocab: WordPieceVocab,
  table: EmbeddingTable,
): EmbeddingSimilarity {
  const targetEmbedding = embedSurface(target, vocab, table);
  const candidateEmbedding = embedSurface(candidate, vocab, table);
  return {
    cosine: cosineSimilarity(targetEmbedding.vector, candidateEmbedding.vector),
    target: {
      surface: targetEmbedding.surface,
      tokens: targetEmbedding.tokens,
      ids: targetEmbedding.ids,
      tokenCount: targetEmbedding.tokenCount,
      aggregation: targetEmbedding.aggregation,
      unknown: targetEmbedding.unknown,
    },
    candidate: {
      surface: candidateEmbedding.surface,
      tokens: candidateEmbedding.tokens,
      ids: candidateEmbedding.ids,
      tokenCount: candidateEmbedding.tokenCount,
      aggregation: candidateEmbedding.aggregation,
      unknown: candidateEmbedding.unknown,
    },
  };
}

export function floatTableFromBuffer(
  buffer: ArrayBuffer,
  source: string,
): EmbeddingTable {
  return {
    vocabSize: 30522,
    hiddenSize: 768,
    dtype: "float32",
    scale: 1,
    zeroPoint: 0,
    values: new Float32Array(buffer),
    source,
  };
}

export function q8TableFromBuffer(
  buffer: ArrayBuffer,
  scale: number,
  zeroPoint: number,
  source: string,
): EmbeddingTable {
  return {
    vocabSize: 30522,
    hiddenSize: 768,
    dtype: "uint8",
    scale,
    zeroPoint,
    values: new Uint8Array(buffer),
    source,
  };
}

export function sparseTableFromVectors(
  ids: number[],
  values: Float32Array,
  hiddenSize = 768,
  source = "validator-graph-embeddings",
): EmbeddingTable {
  const sparseRows = new Map<number, Float32Array>();
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index]!;
    const offset = index * hiddenSize;
    sparseRows.set(id, values.slice(offset, offset + hiddenSize));
  }
  return {
    vocabSize: 30522,
    hiddenSize,
    dtype: "sparse-float32",
    scale: 1,
    zeroPoint: 0,
    values: new Float32Array(0),
    sparseRows,
    source,
  };
}
