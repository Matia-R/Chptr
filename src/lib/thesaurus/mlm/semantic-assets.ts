import type { AntonymIndex } from "../antonyms.ts";
import {
  floatTableFromBuffer,
  q8TableFromBuffer,
  type EmbeddingTable,
} from "./embeddings.ts";
import {
  setContextualRankerBundle,
  setLearnedRankerBundle,
  type ContextualRankerBundle,
  type LearnedRankerBundle,
} from "./learned-rankers.ts";
import { parseVocab, type WordPieceVocab } from "./wordpiece.ts";

export type SemanticAssets = {
  vocab: WordPieceVocab | null;
  embeddings: EmbeddingTable | null;
  antonyms: AntonymIndex | null;
  rankers: LearnedRankerBundle | null;
  contextualRanker: ContextualRankerBundle | null;
};

let cached: Promise<SemanticAssets> | null = null;
let cachedLight: Promise<SemanticAssets> | null = null;

function inBrowserLike() {
  return (
    typeof self !== "undefined" &&
    typeof (self as { location?: unknown }).location !== "undefined" &&
    typeof (globalThis as { window?: unknown }).window !== "undefined"
  );
}

async function readNodeFile(path: string): Promise<ArrayBuffer | null> {
  try {
    const { readFileSync, existsSync } = await import("node:fs");
    if (!existsSync(path)) return null;
    const buffer = readFileSync(path);
    return buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength,
    );
  } catch {
    return null;
  }
}

async function readNodeText(path: string): Promise<string | null> {
  try {
    const { readFileSync, existsSync } = await import("node:fs");
    if (!existsSync(path)) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

async function fetchBuffer(url: string): Promise<ArrayBuffer | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return await response.arrayBuffer();
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

async function loadVocab(): Promise<WordPieceVocab | null> {
  if (inBrowserLike()) {
    const buffer = await fetchBuffer("/mlm/distilbert/vocab.txt");
    return buffer ? parseVocab(new TextDecoder().decode(buffer)) : null;
  }
  const text = await readNodeText("public/mlm/distilbert/vocab.txt");
  return text ? parseVocab(text) : null;
}

async function loadEmbeddings(): Promise<EmbeddingTable | null> {
  if (!inBrowserLike()) {
    const fp32 = await readNodeFile(
      ".cache/thesaurus-eval/embeddings/distilbert-fp32.f32",
    );
    if (fp32) {
      return floatTableFromBuffer(
        fp32,
        ".cache/mlm/export/distilbert/onnx/model.onnx",
      );
    }
  }
  const metadata = inBrowserLike()
    ? await fetchJson<{ scale: number; zeroPoint: number }>(
        "/mlm/distilbert/embeddings.q8.json",
      )
    : JSON.parse(
        (await readNodeText("public/mlm/distilbert/embeddings.q8.json")) ?? "null",
      );
  const buffer = inBrowserLike()
    ? await fetchBuffer("/mlm/distilbert/embeddings.q8.bin")
    : await readNodeFile("public/mlm/distilbert/embeddings.q8.bin");
  if (!metadata || !buffer) return null;
  return q8TableFromBuffer(
    buffer,
    metadata.scale,
    metadata.zeroPoint,
    "public/mlm/distilbert/onnx/model_quantized.onnx",
  );
}

async function loadAntonyms(): Promise<AntonymIndex | null> {
  if (inBrowserLike()) {
    return fetchJson<AntonymIndex>("/thesaurus/antonyms-oewn-2026.json");
  }
  const text =
    (await readNodeText("public/thesaurus/antonyms-oewn-2026.json")) ??
    (await readNodeText(".cache/thesaurus-eval/antonyms/oewn-2026.json"));
  return text ? (JSON.parse(text) as AntonymIndex) : null;
}

async function loadRankers(): Promise<LearnedRankerBundle | null> {
  const text = inBrowserLike()
    ? null
    : await readNodeText("src/lib/thesaurus/mlm/rankers/learned-rankers.json");
  if (text) return JSON.parse(text) as LearnedRankerBundle;
  if (inBrowserLike()) {
    return fetchJson<LearnedRankerBundle>(
      "/thesaurus/learned-rankers.json",
    );
  }
  return null;
}

async function loadContextualRanker(): Promise<ContextualRankerBundle | null> {
  const text = inBrowserLike()
    ? null
    : await readNodeText("src/lib/thesaurus/mlm/rankers/contextual-ranker.json");
  if (text) return JSON.parse(text) as ContextualRankerBundle;
  if (inBrowserLike()) {
    return fetchJson<ContextualRankerBundle>(
      "/thesaurus/contextual-ranker.json",
    );
  }
  return null;
}

export async function loadSemanticAssets(options?: {
  skipEmbeddings?: boolean;
}): Promise<SemanticAssets> {
  if (options?.skipEmbeddings) {
    if (cached) return cached;
    cachedLight ??= (async () => {
      const [vocab, antonyms, rankers, contextualRanker] = await Promise.all([
        loadVocab(),
        loadAntonyms(),
        loadRankers(),
        loadContextualRanker(),
      ]);
      setLearnedRankerBundle(rankers);
      setContextualRankerBundle(contextualRanker);
      return {
        vocab,
        embeddings: null,
        antonyms,
        rankers,
        contextualRanker,
      };
    })();
    return cachedLight;
  }
  cached ??= (async () => {
    const [vocab, embeddings, antonyms, rankers, contextualRanker] =
      await Promise.all([
        loadVocab(),
        loadEmbeddings(),
        loadAntonyms(),
        loadRankers(),
        loadContextualRanker(),
      ]);
    setLearnedRankerBundle(rankers);
    setContextualRankerBundle(contextualRanker);
    return { vocab, embeddings, antonyms, rankers, contextualRanker };
  })();
  return cached;
}

export function resetSemanticAssetsForTests() {
  cached = null;
  cachedLight = null;
  setLearnedRankerBundle(null);
  setContextualRankerBundle(null);
}
