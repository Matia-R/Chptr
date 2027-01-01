import type { MlmBackend, ThesaurusRuntimeConfig } from "./types.ts";

/**
 * Default production operating configuration established in Experiment 6:
 * - DistilBERT Validator v2 (single tied-weight ONNX graph)
 * - WebGPU Q4-FP16 primary (K=8 shortlist), per-channel q8 WASM fallback (K=5)
 * - Target-centered 32-token bounded context window (<= 67 ConCat tokens)
 * - Conservative Capped-3 adaptive policy (max 3 suggestions, score cutoff 0.286,
 *   zero-suggestion abstention allowed)
 */
export const PRODUCTION_THESAURUS_CONFIG: Readonly<ThesaurusRuntimeConfig> =
  Object.freeze({
    strategy: "combined",
    modelId: "distilbert",
    backend: "webgpu",
    dtype: "q8",
    contextWindowTokens: 32,
    inputStrategy: "concat",
    rankingMethod: "lr-target",
    suggestionThreshold: 0.286,
    suggestionLimit: 3,
    contextualValidation: true,
    shortlistSize: 8,
    webgpuShortlistSize: 8,
    wasmShortlistSize: 5,
  });

const listeners = new Set<() => void>();
let overrideConfig: Partial<ThesaurusRuntimeConfig> | null = null;

/**
 * Returns the active production configuration merged with any optional runtime
 * override (used by development tooling and tests).
 */
export function getThesaurusConfig(): ThesaurusRuntimeConfig {
  if (!overrideConfig) {
    return { ...PRODUCTION_THESAURUS_CONFIG };
  }
  return {
    ...PRODUCTION_THESAURUS_CONFIG,
    ...overrideConfig,
  };
}

/**
 * Applies a partial runtime configuration override (for development tools or
 * tests) without mutating the immutable production defaults.
 */
export function setThesaurusConfigOverride(
  patch: Partial<ThesaurusRuntimeConfig> | null,
): ThesaurusRuntimeConfig {
  if (patch === null) {
    overrideConfig = null;
  } else {
    overrideConfig = { ...(overrideConfig ?? {}), ...patch };
  }
  for (const listener of listeners) listener();
  return getThesaurusConfig();
}

export function subscribeThesaurusConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetThesaurusConfigForTests(): void {
  overrideConfig = null;
}

/**
 * Resolves the effective validation shortlist size for the active backend.
 * When `overrideShortlistSize` is explicitly set (e.g. from dev tooling or
 * evaluation), that explicit value takes precedence; otherwise WebGPU uses
 * `webgpuShortlistSize` (default 8) and WASM uses `wasmShortlistSize` (default 5).
 */
export function resolveShortlistSizeForBackend(
  config: ThesaurusRuntimeConfig,
  activeBackend: MlmBackend | null | undefined,
): number {
  if (
    overrideConfig?.shortlistSize !== undefined &&
    Number.isFinite(overrideConfig.shortlistSize)
  ) {
    return config.shortlistSize;
  }
  if (activeBackend === "wasm") {
    return config.wasmShortlistSize ?? config.shortlistSize;
  }
  if (activeBackend === "webgpu") {
    return config.webgpuShortlistSize ?? config.shortlistSize;
  }
  return config.backend === "wasm"
    ? (config.wasmShortlistSize ?? config.shortlistSize)
    : (config.webgpuShortlistSize ?? config.shortlistSize);
}
