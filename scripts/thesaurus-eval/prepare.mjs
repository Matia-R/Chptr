import { existsSync, readFileSync } from "node:fs";

function awaitImport(path) {
  return readFileSync(path, "utf8");
}

import { parseArgs, flagNumber, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { readJsonl, writeJson, writeJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import { curatedExamples } from "../../src/lib/thesaurus/eval/curated.ts";
import { partitionExamples } from "../../src/lib/thesaurus/eval/partition.ts";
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
const outDir =
  explicitOut ??
  (organicPath
    ? ".cache/thesaurus-eval/datasets/organic-v1"
    : `data/thesaurus-eval/${version}`);

const swordsPath = ".cache/thesaurus-eval/imported/swords.jsonl";
const snapshotPath = `${outDir}/examples.jsonl`;
const swords = existsSync(swordsPath) ? readJsonl(swordsPath) : [];
const generated = existsSync(".cache/thesaurus-eval/generated/examples.jsonl")
  ? readJsonl(".cache/thesaurus-eval/generated/examples.jsonl")
  : [];
const organic = organicPath ? readJsonl(organicPath) : [];

let examples;
if (organicPath && !swords.length && existsSync(snapshotPath)) {
  const baseline = readJsonl(snapshotPath);
  const byId = new Map(baseline.map((example) => [example.id, example]));
  for (const example of organic) {
    const previous = byId.get(example.id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(example)) {
      throw new Error(`Conflicting organic example ${example.id}`);
    }
    byId.set(example.id, example);
  }
  examples = [...byId.values()];
} else {
  if (!swords.length && existsSync(`data/thesaurus-eval/${version}/examples.jsonl`)) {
    throw new Error(
      "Refusing to rebuild the frozen snapshot without .cache/thesaurus-eval/imported/swords.jsonl.",
    );
  }
  examples = [...swords, ...generated, ...curatedExamples(), ...organic];
}

const validation = validateDataset(examples);
if (validation.issues.length) {
  console.error(validation.issues.slice(0, 20));
  throw new Error(`Dataset validation failed with ${validation.issues.length} issues`);
}

const partitions =
  organicPath && existsSync(`${outDir}/partitions.json`) && !swords.length
    ? JSON.parse(readFileSync(`${outDir}/partitions.json`, "utf8"))
    : partitionExamples(examples, { version, seed });
if (organicPath && !swords.length) {
  for (const example of examples) {
    if (!partitions.assignments[example.id]) {
      partitions.assignments[example.id] = "train";
      partitions.groups[example.id] = [example.id];
    }
  }
}
const regression = regressionExamples();
for (const example of regression) partitions.assignments[example.id] = "regression";

const counts = { train: 0, validation: 0, test: 0, regression: regression.length };
for (const example of examples) {
  counts[partitions.assignments[example.id]] += 1;
}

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
    swords: swords.length,
    generated: generated.length,
    curated: curatedExamples().length,
    organic: organic.length,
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
    swords: swords.length,
    generated: generated.length,
    curated: curatedExamples().length,
    organic: organic.length,
  },
});
