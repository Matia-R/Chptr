import {
  DATASET_SCHEMA,
  LINGUISTIC_CATEGORIES,
  type EvaluationExample,
} from "./schema.ts";

export type ValidationIssue = {
  exampleId: string;
  code: string;
  message: string;
};

const WORD_RE = /^[A-Za-z]+(?:'[A-Za-z]+)?$/;

export function sliceTarget(example: EvaluationExample): string {
  return example.text.slice(example.target.from, example.target.to);
}

export function normalizeForDup(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function validateExample(example: EvaluationExample): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const id = example.id || "(missing-id)";
  if (!example.id) {
    issues.push({ exampleId: id, code: "missing-id", message: "Missing id" });
  }
  if (!example.text) {
    issues.push({
      exampleId: id,
      code: "missing-text",
      message: "Missing text",
    });
  }
  const { from, to, text } = example.target;
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to <= from
  ) {
    issues.push({
      exampleId: id,
      code: "invalid-offsets",
      message: `Invalid offsets [${from}, ${to})`,
    });
  } else if (to > example.text.length) {
    issues.push({
      exampleId: id,
      code: "offsets-out-of-range",
      message: `Offsets [${from}, ${to}) exceed text length ${example.text.length}`,
    });
  } else if (sliceTarget(example) !== text) {
    issues.push({
      exampleId: id,
      code: "offset-mismatch",
      message: `text.slice(${from}, ${to}) is ${JSON.stringify(sliceTarget(example))}, expected ${JSON.stringify(text)}`,
    });
  }
  if (!WORD_RE.test(text)) {
    issues.push({
      exampleId: id,
      code: "unsupported-target",
      message: `Target ${JSON.stringify(text)} is outside the current single-word workflow`,
    });
  }
  if (!example.source?.type) {
    issues.push({
      exampleId: id,
      code: "missing-source",
      message: "Missing source.type",
    });
  }
  if (!Array.isArray(example.categories)) {
    issues.push({
      exampleId: id,
      code: "missing-categories",
      message: "categories must be an array",
    });
  }
  if (example.source.type === "generated") {
    if (!example.intendedMeaning) {
      issues.push({
        exampleId: id,
        code: "missing-intended-meaning",
        message: "Generated examples require intendedMeaning",
      });
    }
    if (!example.target.pos) {
      issues.push({
        exampleId: id,
        code: "missing-pos",
        message: "Generated examples require target.pos",
      });
    }
  }
  return issues;
}

export function validateDataset(examples: EvaluationExample[]): {
  schema: typeof DATASET_SCHEMA;
  issues: ValidationIssue[];
  duplicateIds: string[];
  duplicateTexts: string[];
} {
  const issues = examples.flatMap(validateExample);
  const ids = new Map<string, number>();
  const texts = new Map<string, string[]>();
  for (const example of examples) {
    ids.set(example.id, (ids.get(example.id) ?? 0) + 1);
    const key = `${normalizeForDup(example.text)}::${example.target.from}:${example.target.to}`;
    const list = texts.get(key) ?? [];
    list.push(example.id);
    texts.set(key, list);
  }
  const duplicateIds = [...ids.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id);
  const duplicateTexts = [...texts.values()]
    .filter((group) => group.length > 1)
    .map((group) => group.join(","));
  for (const id of duplicateIds) {
    issues.push({
      exampleId: id,
      code: "duplicate-id",
      message: "Duplicate example id",
    });
  }
  return { schema: DATASET_SCHEMA, issues, duplicateIds, duplicateTexts };
}

export function categoryCoverage(examples: EvaluationExample[]) {
  const counts: Record<string, number> = {};
  for (const category of LINGUISTIC_CATEGORIES) counts[category] = 0;
  for (const example of examples) {
    for (const category of example.categories) {
      counts[category] = (counts[category] ?? 0) + 1;
    }
  }
  return counts;
}

export function posCoverage(examples: EvaluationExample[]) {
  const counts: Record<string, number> = {};
  for (const example of examples) {
    const pos = example.target.pos ?? "unknown";
    counts[pos] = (counts[pos] ?? 0) + 1;
  }
  return counts;
}

export function isSingleWordReplacement(value: string): boolean {
  return WORD_RE.test(value.trim());
}

export function findTargetOccurrence(
  text: string,
  word: string,
  occurrence = 0,
): { from: number; to: number } | null {
  let from = -1;
  for (let i = 0; i <= occurrence; i += 1) {
    from = text.indexOf(word, from + 1);
    if (from < 0) return null;
  }
  return { from, to: from + word.length };
}
