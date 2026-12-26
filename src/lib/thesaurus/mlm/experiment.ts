import { DEFAULT_EXPERIMENT_MODEL } from "./catalog.ts";
import type { ExperimentConfig, ThesaurusStrategy } from "./types.ts";

const listeners = new Set<() => void>();

let config: ExperimentConfig = {
  strategy: "baseline",
  modelId: DEFAULT_EXPERIMENT_MODEL,
  backend: "wasm",
  dtype: "q8",
  contextWindowTokens: null,
  inputStrategy: "mask",
  rankingMethod: "concat-logprob",
  suggestionThreshold: null,
  suggestionLimit: 8,
  contextualValidation: false,
  shortlistSize: 10,
};

export function experimentalThesaurusEnabled() {
  return process.env.NODE_ENV !== "production";
}

export function getExperimentConfig(): ExperimentConfig {
  if (!experimentalThesaurusEnabled()) {
    return { ...config, strategy: "baseline" };
  }
  return { ...config };
}

export function getActiveStrategy(): ThesaurusStrategy {
  return getExperimentConfig().strategy;
}

export function setExperimentConfig(patch: Partial<ExperimentConfig>) {
  if (!experimentalThesaurusEnabled()) return getExperimentConfig();
  config = { ...config, ...patch };
  for (const listener of listeners) listener();
  return getExperimentConfig();
}

export function subscribeExperimentConfig(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetExperimentConfigForTests() {
  config = {
    strategy: "baseline",
    modelId: DEFAULT_EXPERIMENT_MODEL,
    backend: "wasm",
    dtype: "q8",
    contextWindowTokens: null,
    inputStrategy: "mask",
    rankingMethod: "concat-logprob",
    suggestionThreshold: null,
    suggestionLimit: 8,
    contextualValidation: false,
    shortlistSize: 10,
  };
}
