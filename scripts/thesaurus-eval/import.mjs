import { existsSync, renameSync, unlinkSync } from "node:fs";
import { mkdirSync, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

import { parseArgs, flagBool, flagNumber, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import {
  importCoincoDump,
  importSemeval,
  importSwordsDump,
} from "../../src/lib/thesaurus/eval/import-benchmarks.ts";
import { writeJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import { validateDataset } from "../../src/lib/thesaurus/eval/validate.ts";

const RAW = ".cache/thesaurus-eval/raw";
const OUT = ".cache/thesaurus-eval/imported";

const DOWNLOADS = [
  [
    "swords-v1.1_dev.json.gz",
    "https://raw.githubusercontent.com/p-lambda/swords/main/assets/parsed/swords-v1.1_dev.json.gz",
  ],
  [
    "swords-v1.1_test.json.gz",
    "https://raw.githubusercontent.com/p-lambda/swords/main/assets/parsed/swords-v1.1_test.json.gz",
  ],
  [
    "coinco_dev.json.gz",
    "https://raw.githubusercontent.com/p-lambda/swords/main/assets/parsed/coinco_dev.json.gz",
  ],
  [
    "coinco_test.json.gz",
    "https://raw.githubusercontent.com/p-lambda/swords/main/assets/parsed/coinco_test.json.gz",
  ],
];

async function download(url, dest) {
  if (existsSync(dest)) return;
  console.log("downloading", url);
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url}: ${response.status}`);
  }
  const partial = `${dest}.partial`;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
    renameSync(partial, dest);
  } catch (error) {
    if (existsSync(partial)) unlinkSync(partial);
    throw error;
  }
}

const { flags } = parseArgs(process.argv.slice(2));
mkdirSync(RAW, { recursive: true });
mkdirSync(OUT, { recursive: true });

if (!flagBool(flags, "skip-download")) {
  for (const [name, url] of DOWNLOADS) {
    await download(url, `${RAW}/${name}`);
  }
}

const swords = [
  ...importSwordsDump(`${RAW}/swords-v1.1_dev.json.gz`, {
    dataset: "swords-v1.1",
    split: "dev",
  }),
  ...importSwordsDump(`${RAW}/swords-v1.1_test.json.gz`, {
    dataset: "swords-v1.1",
    split: "test",
  }),
];
writeJsonl(`${OUT}/swords.jsonl`, swords);
console.log("SWORDS examples", swords.length, validateDataset(swords).issues.length, "issues");

if (flagBool(flags, "coinco")) {
  const limit = flagNumber(flags, "coinco-limit", 400);
  const coinco = [
    ...importCoincoDump(`${RAW}/coinco_dev.json.gz`, { split: "dev", limit }),
    ...importCoincoDump(`${RAW}/coinco_test.json.gz`, {
      split: "test",
      limit: Math.floor((limit ?? 400) / 2),
    }),
  ];
  writeJsonl(`${OUT}/coinco.jsonl`, coinco);
  console.log("CoInCo examples", coinco.length);
}

const semevalXml =
  flagString(flags, "semeval-xml") ??
  `${RAW}/semeval/test/lexsub_test.xml`;
const semevalGold =
  flagString(flags, "semeval-gold") ?? `${RAW}/semeval/scoring/gold`;
if (existsSync(semevalXml) && existsSync(semevalGold)) {
  const semeval = importSemeval(semevalXml, semevalGold, { split: "test" });
  writeJsonl(`${OUT}/semeval.jsonl`, semeval);
  console.log(
    "SemEval examples",
    semeval.length,
    "(kept in .cache; raw corpus is not committed)",
  );
} else {
  console.log(
    "SemEval files not found. Download task10data.tar.gz locally and rerun, or pass --semeval-xml/--semeval-gold.",
  );
}
