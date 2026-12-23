import type { MlmModelId, MlmModelSpec } from "./types.ts";

export const MLM_MODELS: Record<MlmModelId, MlmModelSpec> = {
  "bert-tiny": {
    id: "bert-tiny",
    label: "BERT-Tiny",
    family: "BERT miniature",
    source: "google/bert_uncased_L-2_H-128_A-2",
    localId: "bert-tiny",
    parameters: "4.4M",
    architecture: "BertForMaskedLM",
    license: "Apache-2.0",
    maskToken: "[MASK]",
    quantizedBytes: 8_509_270,
    tokenizerBytes: 711_396,
    notes:
      "Smallest verified MLM. Useful as a size floor, but fill-mask quality is weak.",
  },
  "bert-mini": {
    id: "bert-mini",
    label: "BERT-Mini",
    family: "BERT miniature",
    source: "google/bert_uncased_L-4_H-256_A-4",
    localId: "bert-mini",
    parameters: "11.2M",
    architecture: "BertForMaskedLM",
    license: "Apache-2.0",
    maskToken: "[MASK]",
    quantizedBytes: 19_294_886,
    tokenizerBytes: 711_396,
    notes:
      "Smallest model that recovered pleased/satisfied on the motivating happy sentence.",
  },
  "bert-small": {
    id: "bert-small",
    label: "BERT-Small",
    family: "BERT miniature",
    source: "google/bert_uncased_L-4_H-512_A-8",
    localId: "bert-small",
    parameters: "28.8M",
    architecture: "BertForMaskedLM",
    license: "Apache-2.0",
    maskToken: "[MASK]",
    quantizedBytes: 44_745_893,
    tokenizerBytes: 711_396,
    notes: "Mid-size quality/performance tradeoff with a verified MLM head.",
  },
  distilbert: {
    id: "distilbert",
    label: "DistilBERT",
    family: "DistilBERT",
    source: "Xenova/distilbert-base-uncased",
    localId: "distilbert",
    parameters: "66M",
    architecture: "DistilBertForMaskedLM",
    license: "Apache-2.0",
    maskToken: "[MASK]",
    quantizedBytes: 67_710_626,
    tokenizerBytes: 711_396,
    notes:
      "Quality reference. Strong contextual predictions, larger download and memory cost.",
  },
};

export const DEFAULT_EXPERIMENT_MODEL: MlmModelId = "bert-mini";

export const SELECTED_EXPERIMENT_MODELS: MlmModelId[] = [
  "bert-mini",
  "bert-small",
  "distilbert",
];

export function mlmModelSpec(id: MlmModelId): MlmModelSpec {
  return MLM_MODELS[id];
}
