import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseArgs, flagNumber, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { readJsonl, writeJson, writeJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import { curatedExamples } from "../../src/lib/thesaurus/eval/curated.ts";
import {
  buildGroups,
  partitionExamples,
} from "../../src/lib/thesaurus/eval/partition.ts";
import { regressionExamples } from "../../src/lib/thesaurus/eval/regression.ts";
import {
  categoryCoverage,
  posCoverage,
  validateDataset,
} from "../../src/lib/thesaurus/eval/validate.ts";

const { flags } = parseArgs(process.argv.slice(2));
const version = flagString(flags, "version", "v1");
const seed = flagNumber(flags, "seed", 20261223) ?? 20261223;
const organicPath = flagString(flags, "organic");
const explicitOut = flagString(flags, "out");
const frozenDir = `data/thesaurus-eval/${version}`;
const outDir =
  explicitOut ??
  (organicPath
    ? ".cache/thesaurus-eval/datasets/organic-v1"
    : frozenDir);
const writingFrozen = resolve(outDir) === resolve(frozenDir);

const swordsPath = ".cache/thesaurus-eval/imported/swords.jsonl";
const snapshotPath = `${outDir}/examples.jsonl`;
const frozenSnapshotPath = `${frozenDir}/examples.jsonl`;
const swords = existsSync(swordsPath) ? readJsonl(swordsPath) : [];
const generated = existsSync(".cache/thesaurus-eval/generated/examples.jsonl")
  ? readJsonl(".cache/thesaurus-eval/generated/examples.jsonl")
  : [];
const organic = organicPath ? readJsonl(organicPath) : [];

function mergeById(baseline, additions) {
  const byId = new Map(baseline.map((example) => [example.id, example]));
  for (const example of additions) {
    const previous = byId.get(example.id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(example)) {
      throw new Error(`Conflicting example ${example.id}`);
    }
    byId.set(example.id, example);
  }
  return [...byId.values()];
}

function sourceCounts(examples) {
  const counts = { swords: 0, generated: 0, curated: 0, organic: 0 };
  for (const example of examples) {
    if (example.source?.type === "benchmark") counts.swords += 1;
    else if (example.source?.type === "generated") counts.generated += 1;
    else if (example.source?.type === "curated") counts.curated += 1;
    else if (example.source?.type === "organic") counts.organic += 1;
  }
  return counts;
}

function extendPartitions(examples, existing) {
  const groups = buildGroups(examples);
  const assignments = {};
  for (const example of examples) {
    const prior = existing.assignments?.[example.id];
    if (prior && prior !== "regression") assignments[example.id] = prior;
  }
  const groupIds = Object.values(groups);
  for (const ids of groupIds) {
    const known = [
      ...new Set(ids.map((id) => assignments[id]).filter(Boolean)),
    ];
    if (known.length > 1) {
      throw new Error(
        `Refusing to add examples that join partitions ${known.join(", ")}.`,
      );
    }
    if (known[0]) {
      for (const id of ids) assignments[id] = known[0];
    }
  }
  const ratios = existing.ratios ?? { train: 0.6, validation: 0.2, test: 0.2 };
  const counts = { train: 0, validation: 0, test: 0 };
  for (const partition of Object.values(assignments)) {
    if (counts[partition] != null) counts[partition] += 1;
  }
  for (const ids of groupIds) {
    if (ids.every((id) => assignments[id])) continue;
    const chosen = ["train", "validation", "test"].sort((left, right) => {
      const leftDeficit = examples.length * ratios[left] - counts[left];
      const rightDeficit = examples.length * ratios[right] - counts[right];
      return rightDeficit - leftDeficit || left.localeCompare(right);
    })[0];
    for (const id of ids) assignments[id] = chosen;
    counts[chosen] += ids.length;
  }
  return {
    schema: existing.schema ?? "chptr.thesaurus.eval.dataset.v1",
    version,
    seed: existing.seed ?? seed,
    ratios,
    assignments,
    groups,
  };
}

let examples;
let baselinePartitions = null;
if (existsSync(snapshotPath) && !swords.length) {
  examples = mergeById(readJsonl(snapshotPath), organic);
  if (existsSync(`${outDir}/partitions.json`)) {
    baselinePartitions = JSON.parse(
      readFileSync(`${outDir}/partitions.json`, "utf8"),
    );
  }
} else if (!swords.length && !writingFrozen && existsSync(frozenSnapshotPath)) {
  examples = mergeById(readJsonl(frozenSnapshotPath), organic);
  if (existsSync(`${frozenDir}/partitions.json`)) {
    baselinePartitions = JSON.parse(
      readFileSync(`${frozenDir}/partitions.json`, "utf8"),
    );
  }
} else {
  if (!swords.length && existsSync(frozenSnapshotPath) && writingFrozen) {
    throw new Error(
      "Refusing to rebuild the frozen snapshot without .cache/thesaurus-eval/imported/swords.jsonl.",
    );
  }
  examples = [...swords, ...generated, ...curatedExamples(), ...organic];
  if (existsSync(`${outDir}/partitions.json`)) {
    baselinePartitions = JSON.parse(
      readFileSync(`${outDir}/partitions.json`, "utf8"),
    );
  }
}

const validation = validateDataset(examples);
if (validation.issues.length) {
  console.error(validation.issues.slice(0, 20));
  throw new Error(`Dataset validation failed with ${validation.issues.length} issues`);
}

const partitions = baselinePartitions
  ? extendPartitions(examples, baselinePartitions)
  : partitionExamples(examples, { version, seed });
const regression = regressionExamples();
for (const example of regression) partitions.assignments[example.id] = "regression";

const counts = { train: 0, validation: 0, test: 0, regression: regression.length };
for (const example of examples) {
  counts[partitions.assignments[example.id]] += 1;
}

const sources = sourceCounts(examples);
writeJsonl(`${outDir}/examples.jsonl`, examples);
writeJsonl(`${outDir}/regression.jsonl`, regression);
writeJson(`${outDir}/partitions.json`, partitions);
writeJson(`${outDir}/manifest.json`, {
  schema: "chptr.thesaurus.eval.dataset.v1",
  version,
  createdAt: new Date().toISOString(),
  seed,
  offsetConvention: "utf16-js-half-open",
  exampleCount: examples.length,
  sources: {
    ...sources,
    regression: regression.length,
  },
  partitions: counts,
  licenses: [
    {
      dataset: "SWORDS v1.1",
      license: "CC-BY-3.0-US",
      attribution:
        "Lee et al., SWORDS: A Benchmark for Lexical Substitution with Improved Data Coverage and Quality. Contexts originate from CoInCo/MASC and remain under CC-BY-3.0-US.",
    },
  ],
  notes: [
    "Human and generated replacements are non-exhaustive.",
    "Held-out test examples must not be used to tune ranking or filtering.",
    "SemEval-2007 LS is importable locally but omitted from the committed snapshot because redistribution terms are unclear.",
    "CoInCo can be imported as an optional subset; SWORDS already reannotates a CoInCo sample with denser judgments.",
    "Organic examples stay in a private cache directory unless --out names another destination. Do not commit unpublished document sentences.",
    "Curated coverage examples fill linguistic categories that SWORDS does not label, and remain until LLM generation is available.",
    "Sparse SWORDS reference lists are not treated as contextual ambiguity.",
    "The current v1 membership keeps overlapping-context groups together. 233 examples moved into test from the previous train and validation membership (158 from train, 75 from validation). Historical v1 validation results describe the earlier membership. Refit rankers on the current train partition and reselect on the current validation partition before any held-out test run.",
  ],
});
writeJson(`${outDir}/coverage.json`, {
  categories: categoryCoverage([...examples, ...regression]),
  pos: posCoverage([...examples, ...regression]),
  duplicates: validation.duplicateTexts,
});

console.log("wrote", outDir, {
  examples: examples.length,
  regression: regression.length,
  partitions: counts,
  sources: {
    ...sources,
    regression: regression.length,
  },
});
