import { existsSync } from "node:fs";

import { readJson, readJsonl } from "./io.ts";
import { examplesForPartition } from "./partition.ts";
import type {
  DatasetManifest,
  DatasetPartitions,
  EvaluationExample,
} from "./schema.ts";


export const DEFAULT_DATASET_DIR = "data/thesaurus-eval/v1";

export function loadDataset(dir = DEFAULT_DATASET_DIR) {
  const examples = [
    ...readJsonl<EvaluationExample>(`${dir}/examples.jsonl`),
    ...readJsonl<EvaluationExample>(`${dir}/regression.jsonl`),
  ];
  const organicPath = `${dir}/organic.jsonl`;
  if (existsSync(organicPath)) {
    const seen = new Map(examples.map((example) => [example.id, example]));
    for (const example of readJsonl<EvaluationExample>(organicPath)) {
      const existing = seen.get(example.id);
      if (!existing) {
        examples.push(example);
        seen.set(example.id, example);
        continue;
      }
      if (JSON.stringify(existing) !== JSON.stringify(example)) {
        throw new Error(`Conflicting organic example ${example.id}`);
      }
    }
  }
  const partitions = readJson<DatasetPartitions>(`${dir}/partitions.json`);
  const manifest = readJson<DatasetManifest>(`${dir}/manifest.json`);
  return { examples, partitions, manifest, dir };
}

export function parseExampleIds(value?: string): string[] | undefined {
  if (!value?.trim()) return undefined;
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function selectExamples(options: {
  dir?: string;
  partition?: string;
  categories?: string[];
  exampleIds?: string[];
  maxExamples?: number;
}) {
  const dataset = loadDataset(options.dir);
  let examples =
    options.partition === "regression"
      ? dataset.examples.filter((example) =>
          example.id.startsWith("regression:"),
        )
      : examplesForPartition(
          dataset.examples.filter(
            (example) => !example.id.startsWith("regression:"),
          ),
          dataset.partitions,
          options.partition ?? "validation",
        );
  if (options.partition === "all") {
    examples = dataset.examples
      .filter((example) => !example.id.startsWith("regression:"))
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  if (options.categories?.length) {
    examples = examples.filter((example) =>
      options.categories!.some((category) =>
        example.categories.includes(category),
      ),
    );
  }
  if (options.exampleIds?.length) {
    const wanted = new Set(options.exampleIds);
    const found = new Set(examples.map((example) => example.id));
    const missing = options.exampleIds.filter((id) => !found.has(id));
    if (missing.length) {
      throw new Error(
        `Unknown example ids for this partition: ${missing.join(", ")}`,
      );
    }
    examples = options.exampleIds
      .map((id) => examples.find((example) => example.id === id))
      .filter((example): example is EvaluationExample => Boolean(example));
    if (examples.length !== wanted.size) {
      throw new Error("Duplicate example ids are not allowed.");
    }
  }
  if (options.maxExamples != null)
    examples = examples.slice(0, options.maxExamples);
  return { ...dataset, selected: examples };
}

export function assertTuningSelection(options: {
  partition?: string;
  selected: EvaluationExample[];
  assignments: DatasetPartitions["assignments"];
  allowHeldOut?: boolean;
}) {
  if (options.allowHeldOut) return;
  if (options.partition === "test" || options.partition === "all") {
    throw new Error(
      `Refusing partition ${options.partition}: held-out test examples require --allow-held-out.`,
    );
  }
  const leaked = options.selected.filter(
    (example) => options.assignments[example.id] === "test",
  );
  if (leaked.length) {
    throw new Error(
      `Selection includes ${leaked.length} held-out test examples.`,
    );
  }
}
