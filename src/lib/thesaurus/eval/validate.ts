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

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function validateExample(example: EvaluationExample): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const id = example?.id || "(missing-id)";
  if (!example || typeof example !== "object") {
    return [
      {
        exampleId: "(missing-id)",
        code: "invalid-example",
        message: "Example must be an object",
      },
    ];
  }
  if (!example.id || typeof example.id !== "string") {
    issues.push({ exampleId: id, code: "missing-id", message: "Missing id" });
  }
  if (!example.text || typeof example.text !== "string") {
    issues.push({
      exampleId: id,
      code: "missing-text",
      message: "Missing text",
    });
  }
  if (!example.target || typeof example.target !== "object") {
    issues.push({
      exampleId: id,
      code: "missing-target",
      message: "Missing target",
    });
    return issues;
  }
  const { from, to, text } = example.target;
  if (typeof text !== "string" || !text) {
    issues.push({
      exampleId: id,
      code: "missing-target-text",
      message: "Missing target text",
    });
  }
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
  } else if (typeof example.text === "string" && to > example.text.length) {
    issues.push({
      exampleId: id,
      code: "offsets-out-of-range",
      message: `Offsets [${from}, ${to}) exceed text length ${example.text.length}`,
    });
  } else if (
    typeof example.text === "string" &&
    typeof text === "string" &&
    sliceTarget(example) !== text
  ) {
    issues.push({
      exampleId: id,
      code: "offset-mismatch",
      message: `text.slice(${from}, ${to}) is ${JSON.stringify(sliceTarget(example))}, expected ${JSON.stringify(text)}`,
    });
  }
  if (typeof text !== "string" || !WORD_RE.test(text)) {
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
  if (!Array.isArray(example.categories) || !stringArray(example.categories)) {
    issues.push({
      exampleId: id,
      code: "missing-categories",
      message: "categories must be an array of strings",
    });
  }
  if (example.references != null) {
    if (typeof example.references !== "object") {
      issues.push({
        exampleId: id,
        code: "invalid-references",
        message: "references must be an object",
      });
    } else if (!stringArray(example.references.replacements)) {
      issues.push({
        exampleId: id,
        code: "invalid-references",
        message: "references.replacements must be an array of strings",
      });
    } else {
      for (const field of [
        "conceivableReplacements",
        "unsupportedReplacements",
      ] as const) {
        const value = example.references[field];
        if (value != null && !stringArray(value)) {
          issues.push({
            exampleId: id,
            code: "invalid-references",
            message: `references.${field} must be an array of strings`,
          });
        }
      }
    }
  }
  if (example.organic != null) {
    if (
      typeof example.organic !== "object" ||
      !stringArray(example.organic.suggestions) ||
      (example.organic.preferredReplacements != null &&
        !stringArray(example.organic.preferredReplacements))
    ) {
      issues.push({
        exampleId: id,
        code: "invalid-organic",
        message: "organic suggestions must be arrays of strings",
      });
    }
  }
  if (
    example.misleadingReplacements != null &&
    !stringArray(example.misleadingReplacements)
  ) {
    issues.push({
      exampleId: id,
      code: "invalid-misleading",
      message: "misleadingReplacements must be an array of strings",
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

function isWordChar(value: string | undefined): boolean {
  return Boolean(value && /[A-Za-z0-9']/.test(value));
}

export function findTargetOccurrence(
  text: string,
  word: string,
  occurrence = 0,
): { from: number; to: number } | null {
  if (!word) return null;
  let seen = -1;
  let from = 0;
  while (from <= text.length - word.length) {
    const index = text.indexOf(word, from);
    if (index < 0) return null;
    const before = index === 0 ? undefined : text[index - 1];
    const after = text[index + word.length];
    if (!isWordChar(before) && !isWordChar(after)) {
      seen += 1;
      if (seen === occurrence) {
        return { from: index, to: index + word.length };
      }
    }
    from = index + 1;
  }
  return null;
}
