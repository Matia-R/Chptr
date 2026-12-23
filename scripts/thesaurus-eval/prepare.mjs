import { existsSync } from "node:fs";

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
const outDir = flagString(flags, "out", `data/thesaurus-eval/${version}`);

const swords = existsSync(".cache/thesaurus-eval/imported/swords.jsonl")
  ? readJsonl(".cache/thesaurus-eval/imported/swords.jsonl")
  : [];
const generated = existsSync(".cache/thesaurus-eval/generated/examples.jsonl")
  ? readJsonl(".cache/thesaurus-eval/generated/examples.jsonl")
  : [];
const organic = flagString(flags, "organic")
  ? readJsonl(flagString(flags, "organic"))
  : existsSync("data/thesaurus-eval/organic.jsonl")
    ? readJsonl("data/thesaurus-eval/organic.jsonl")
    : [];

const curated = curatedExamples();
const examples = [...swords, ...generated, ...curated, ...organic];
const validation = validateDataset(examples);
if (validation.issues.length) {
  console.error(validation.issues.slice(0, 20));
  throw new Error(`Dataset validation failed with ${validation.issues.length} issues`);
}

const partitions = partitionExamples(examples, { version, seed });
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
    curated: curated.length,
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
    "Organic examples are added incrementally from the development inspector export.",
    "Curated coverage examples fill linguistic categories that SWORDS does not label, and remain until LLM generation is available.",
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
  sources: { swords: swords.length, generated: generated.length, curated: curated.length, organic: organic.length },
});
