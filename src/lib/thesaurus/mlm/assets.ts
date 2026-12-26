/**
 * Versioned production model asset manifest and URL resolver.
 *
 * Large ONNX model weights and ORT WebAssembly binaries are not committed to
 * Git. In local development, assets resolve under `/mlm/...`. In production,
 * set `NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL` to the versioned public object
 * storage / CDN prefix (e.g., Supabase Storage public bucket `thesaurus-assets/v2`).
 */
export const THESAURUS_ASSET_VERSION = "validator-v2";
export const THESAURUS_MODEL_CACHE_NAME = "chptr-thesaurus-mlm-v2";

export const THESAURUS_UPSTREAM_MODEL = {
  id: "distilbert-base-uncased",
  revision: "12040accade4e8a0f71eabdb258fecc2e7e948be",
  architecture: "DistilBertForMaskedLM",
  license: "Apache-2.0",
  tokenizerId: "distilbert",
  tokenizerSha256:
    "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
  tokenizerBytes: 711_396,
} as const;

export const THESAURUS_MODEL_ARTIFACTS = {
  q4fp16: {
    relativePath: "distilbert-validator-v2/onnx/model_q4_fp16.onnx",
    bytes: 73_045_877,
    sha256:
      "b0fde68588c278183c55fb505de29ce9d0668fca7c4d14dac660721bf017fd42",
    backend: "webgpu" as const,
  },
  q8: {
    relativePath: "distilbert-validator-v2/onnx/model_quantized.onnx",
    bytes: 67_648_164,
    sha256:
      "f5d1ec41bfe6e4a31cdbb9b88ac656b6469756cd7aaaed1b1a9f61d8babd6b52",
    backend: "wasm" as const,
  },
} as const;

export const THESAURUS_LEXICAL_ARTIFACTS = {
  dictionary: {
    path: "/thesaurus/oewn-2026.json",
    sha256:
      "035698b0d7fb41090651b66c45a4671c6b69fdf1d58335654fce9a353068a3f7",
  },
  antonyms: {
    path: "/thesaurus/antonyms-oewn-2026.json",
    sha256:
      "123feac17f5133f6029bf2b58c5b28f36d131ac316936a9fef149b6669eac49c",
  },
  initialRanker: {
    path: "/thesaurus/learned-rankers.json",
  },
  contextualRanker: {
    path: "/thesaurus/contextual-ranker.json",
  },
} as const;

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

function stripLeadingSlashes(path: string): string {
  return path.replace(/^\/+/, "");
}

/**
 * Returns the configured remote CDN/object-storage base URL for MLM assets,
 * or `null` when serving locally from `/mlm`.
 */
export function getConfiguredAssetBaseUrl(
  override?: string | null,
): string | null {
  const candidate =
    override !== undefined
      ? override
      : typeof process !== "undefined"
        ? process.env.NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL
        : undefined;
  const trimmed = candidate?.trim();
  return trimmed ? stripTrailingSlashes(trimmed) : null;
}

/**
 * Resolves the browser/worker URL for a relative MLM asset path (such as
 * `distilbert-validator-v2/onnx/model_q4_fp16.onnx` or `wasm/`).
 */
export function resolveMlmAssetUrl(
  relativePath: string,
  options?: {
    origin?: string;
    assetBaseUrl?: string | null;
  },
): string {
  const rel = stripLeadingSlashes(relativePath);
  const remoteBase = getConfiguredAssetBaseUrl(options?.assetBaseUrl);
  if (remoteBase) {
    return `${remoteBase}/${rel}`;
  }
  const origin = options?.origin ? stripTrailingSlashes(options.origin) : "";
  if (origin) {
    return `${origin}/mlm/${rel}`;
  }
  return `/mlm/${rel}`;
}

/**
 * Returns the base path (with trailing slash) for `@huggingface/transformers`
 * local tokenizer loading.
 */
export function resolveTokenizerBasePath(options?: {
  origin?: string;
  assetBaseUrl?: string | null;
}): string {
  const remoteBase = getConfiguredAssetBaseUrl(options?.assetBaseUrl);
  if (remoteBase) {
    return `${remoteBase}/`;
  }
  const origin = options?.origin ? stripTrailingSlashes(options.origin) : "";
  return origin ? `${origin}/mlm/` : "/mlm/";
}

/**
 * Returns the base path (with trailing slash) for ONNX Runtime Web WASM
 * binaries (`ort-wasm-simd-threaded*.wasm` / `.mjs`).
 */
export function resolveWasmBasePath(options?: {
  origin?: string;
  assetBaseUrl?: string | null;
}): string {
  return `${resolveMlmAssetUrl("wasm", options)}/`;
}
