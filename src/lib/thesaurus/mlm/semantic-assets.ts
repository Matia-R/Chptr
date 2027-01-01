import type { AntonymIndex } from "../antonyms.ts";
import { resolveMlmAssetUrl } from "./assets.ts";
import { floatTableFromBuffer, type EmbeddingTable } from "./embeddings.ts";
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

type NodeFsSubset = {
  existsSync: (filePath: string) => boolean;
  readFileSync: {
    (filePath: string): Uint8Array;
    (filePath: string, encoding: "utf8"): string;
  };
};

async function loadNodeFs(): Promise<NodeFsSubset> {
  const specifier = "node:fs";
  return (await import(/* webpackIgnore: true */ specifier)) as NodeFsSubset;
}

async function readNodeFile(path: string): Promise<ArrayBuffer | null> {
  try {
    const { readFileSync, existsSync } = await loadNodeFs();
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
    const { readFileSync, existsSync } = await loadNodeFs();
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
    const buffer = await fetchBuffer(resolveMlmAssetUrl("distilbert/vocab.txt"));
    return buffer ? parseVocab(new TextDecoder().decode(buffer)) : null;
  }
  const text = await readNodeText("public/mlm/distilbert/vocab.txt");
  return text ? parseVocab(text) : null;
}

async function loadEmbeddings(): Promise<EmbeddingTable | null> {
  // In browser/production, static embeddings are fetched directly from the
  // shared-weight Validator v2 ONNX graph (`runStaticEmbeddings`), avoiding
  // any separate 23.4 MB static embedding download.
  if (inBrowserLike()) return null;
  const fp32 = await readNodeFile(
    ".cache/thesaurus-eval/embeddings/distilbert-fp32.f32",
  );
  if (fp32) {
    return floatTableFromBuffer(
      fp32,
      ".cache/mlm/export/distilbert/onnx/model.onnx",
    );
  }
  return null;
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
  if (inBrowserLike()) {
    return fetchJson<LearnedRankerBundle>("/thesaurus/learned-rankers.json");
  }
  const text =
    (await readNodeText("public/thesaurus/learned-rankers.json")) ??
    (await readNodeText("src/lib/thesaurus/mlm/rankers/learned-rankers.json"));
  return text ? (JSON.parse(text) as LearnedRankerBundle) : null;
}

async function loadContextualRanker(): Promise<ContextualRankerBundle | null> {
  if (inBrowserLike()) {
    return fetchJson<ContextualRankerBundle>(
      "/thesaurus/contextual-ranker.json",
    );
  }
  const text =
    (await readNodeText("public/thesaurus/contextual-ranker.json")) ??
    (await readNodeText(
      "src/lib/thesaurus/mlm/rankers/contextual-ranker.json",
    ));
  return text ? (JSON.parse(text) as ContextualRankerBundle) : null;
}

export async function loadSemanticAssets(options?: {
  skipEmbeddings?: boolean;
}): Promise<SemanticAssets> {
  if (options?.skipEmbeddings) {
    if (cached) return cached;
    if (!cachedLight) {
      let request: Promise<SemanticAssets> | null = null;
      request = (async () => {
        const [vocab, antonyms, rankers, contextualRanker] = await Promise.all([
          loadVocab(),
          loadAntonyms(),
          loadRankers(),
          loadContextualRanker(),
        ]);
        setLearnedRankerBundle(rankers);
        setContextualRankerBundle(contextualRanker);
        const assets: SemanticAssets = {
          vocab,
          embeddings: null,
          antonyms,
          rankers,
          contextualRanker,
        };
        if (!rankers || !contextualRanker) {
          if (cachedLight === request) cachedLight = null;
        }
        return assets;
      })().catch((error) => {
        if (cachedLight === request) cachedLight = null;
        throw error;
      });
      cachedLight = request;
    }
    return cachedLight;
  }
  if (!cached) {
    let request: Promise<SemanticAssets> | null = null;
    request = (async () => {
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
      const assets: SemanticAssets = {
        vocab,
        embeddings,
        antonyms,
        rankers,
        contextualRanker,
      };
      if (!rankers || !contextualRanker) {
        if (cached === request) cached = null;
      }
      return assets;
    })().catch((error) => {
      if (cached === request) cached = null;
      throw error;
    });
    cached = request;
  }
  return cached;
}

export function resetSemanticAssetsForTests() {
  cached = null;
  cachedLight = null;
  setLearnedRankerBundle(null);
  setContextualRankerBundle(null);
}
