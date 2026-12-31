import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("usage: validate-judgments.mjs <batches-dir>");

const files = readdirSync(dir)
  .filter((name) => name.endsWith(".judgments.jsonl"))
  .sort();
let rows = 0;
const errors = [];
for (const file of files) {
  const batchId = file.replace(".judgments.jsonl", "");
  const batch = JSON.parse(readFileSync(join(dir, `${batchId}.json`), "utf8"));
  const expected = new Set(batch.items.map((item) => item.itemId));
  const candidates = new Map(batch.items.map((item) => [item.itemId, item.candidate]));
  const seen = new Set();
  const lines = readFileSync(join(dir, file), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    rows += 1;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      errors.push(`${file}: invalid json`);
      continue;
    }
    if (!expected.has(row.itemId)) errors.push(`${file}: unexpected ${row.itemId}`);
    else if (row.candidate !== candidates.get(row.itemId)) {
      errors.push(`${file}: candidate mismatch ${row.itemId}`);
    }
    if (seen.has(row.itemId)) errors.push(`${file}: duplicate ${row.itemId}`);
    seen.add(row.itemId);
    const scores = row.scores ?? {};
    for (const key of [
      "semanticEquivalence",
      "grammaticalCorrectness",
      "contextualNaturalness",
      "registerCompatibility",
    ]) {
      if (!Number.isInteger(scores[key]) || scores[key] < 0 || scores[key] > 4) {
        errors.push(`${file}: bad ${key} on ${row.itemId}`);
      }
    }
    if (
      !["excellent", "acceptable", "marginal", "incorrect"].includes(
        row.classification,
      )
    ) {
      errors.push(`${file}: bad classification on ${row.itemId}`);
    }
    if (typeof row.explanation !== "string" || !row.explanation.trim()) {
      errors.push(`${file}: missing explanation on ${row.itemId}`);
    }
    if (!Array.isArray(row.errorCategories)) {
      errors.push(`${file}: bad errorCategories on ${row.itemId}`);
    }
    if (typeof row.uncertain !== "boolean") {
      errors.push(`${file}: bad uncertain on ${row.itemId}`);
    }
  }
  for (const itemId of expected) {
    if (!seen.has(itemId)) errors.push(`${file}: missing ${itemId}`);
  }
}
console.log({ files: files.length, rows, errors: errors.length });
if (errors.length) {
  console.log(errors.slice(0, 20).join("\n"));
  process.exit(1);
}
