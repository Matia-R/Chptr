#!/usr/bin/env node
/**
 * Reproducible lexical asset build for the in-editor thesaurus.
 *
 * Sources (pinned):
 * - Open English WordNet 2026 JSON: https://en-word.net/static/english-wordnet-2026-json.zip
 *   sha256 126d271824ccfb57a991bbdfdf4d73b2662bda54b461a010b1aed83eb2a04597
 * - FrequencyWords English 50k (OpenSubtitles): hermitdave/FrequencyWords
 *   sha256 5351ff405b1126ef555791dd4d9798a48e3e9a501a9fc481a9da957752cfb458
 *
 * Usage: npm run thesaurus:build
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = join(ROOT, ".cache/thesaurus");
const OUT_DIR = join(ROOT, "public/thesaurus");

const OEWN = {
  url: "https://en-word.net/static/english-wordnet-2026-json.zip",
  file: "english-wordnet-2026-json.zip",
  sha256: "126d271824ccfb57a991bbdfdf4d73b2662bda54b461a010b1aed83eb2a04597",
};
const FREQ = {
  url: "https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/en/en_50k.txt",
  file: "en_50k.txt",
  sha256: "5351ff405b1126ef555791dd4d9798a48e3e9a501a9fc481a9da957752cfb458",
};

const POS_MAP = {
  n: "noun",
  v: "verb",
  a: "adjective",
  s: "adjective",
  r: "adverb",
};

const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "if",
  "of",
  "to",
  "in",
  "on",
  "for",
  "with",
  "as",
  "by",
  "at",
  "from",
  "into",
  "about",
  "than",
  "that",
  "this",
  "these",
  "those",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "it",
  "its",
  "he",
  "she",
  "they",
  "them",
  "his",
  "her",
  "their",
  "we",
  "you",
  "i",
  "not",
  "no",
  "so",
  "such",
  "who",
  "whom",
  "which",
  "what",
  "when",
  "where",
  "how",
  "can",
  "may",
  "might",
  "must",
  "shall",
  "should",
  "will",
  "would",
  "do",
  "does",
  "did",
  "have",
  "has",
  "had",
  "having",
]);

const SINGLE_WORD = /^[A-Za-z]+(?:'[A-Za-z]+)?$/;

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function download(url, dest) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url}: ${response.status}`);
  }
  await pipeline(response.body, createWriteStream(dest));
}

async function ensurePinnedFile(spec) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const dest = join(CACHE_DIR, spec.file);
  if (!existsSync(dest) || sha256File(dest) !== spec.sha256) {
    process.stdout.write(`Downloading ${spec.file}…\n`);
    await download(spec.url, dest);
  }
  const hash = sha256File(dest);
  if (hash !== spec.sha256) {
    throw new Error(
      `${spec.file} sha256 mismatch.\n expected ${spec.sha256}\n got      ${hash}`,
    );
  }
  return dest;
}

function unzip(zipPath, dest) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const result = spawnSync("unzip", ["-qo", zipPath, "-d", dest], {
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error("unzip failed; install unzip to rebuild thesaurus assets");
  }
}

function isSingleWord(value) {
  return SINGLE_WORD.test(value);
}

function normalizeLemma(value) {
  return value.trim().toLowerCase().replaceAll("_", " ");
}

function keywordsFrom(synset) {
  const text = [...(synset.definition ?? []), ...(synset.example ?? [])].join(
    " ",
  );
  const seen = new Set();
  const keywords = [];
  for (const raw of text.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? []) {
    if (raw.length < 3 || STOPWORDS.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    keywords.push(raw);
    if (keywords.length >= 8) break;
  }
  return keywords;
}

function loadJsonDir(dir) {
  const synsets = {};
  const entries = {};
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const data = JSON.parse(readFileSync(join(dir, name), "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    if (name.startsWith("entries-")) {
      Object.assign(entries, data);
      continue;
    }
    const sample = Object.values(data)[0];
    if (sample && typeof sample === "object" && Array.isArray(sample.members)) {
      Object.assign(synsets, data);
    }
  }
  return { synsets, entries };
}

function loadFrequencies(path) {
  /** @type {Record<string, number>} */
  const freq = {};
  for (const line of readFileSync(path, "utf8").split(/\n/)) {
    const [word, countRaw] = line.trim().split(/\s+/);
    if (!word || !countRaw) continue;
    const count = Number(countRaw);
    if (!Number.isFinite(count) || count <= 0) continue;
    freq[word.toLowerCase()] = Math.round(Math.log10(count) * 100) / 100;
  }
  return freq;
}

function collectMembers(synset, original) {
  const members = [];
  for (const member of synset.members ?? []) {
    const lemma = normalizeLemma(member);
    if (!isSingleWord(lemma) || lemma === original) continue;
    members.push(lemma);
  }
  return members;
}

function unique(values) {
  return [...new Set(values)];
}

function buildDictionary(synsets, entries, freq) {
  /** @type {Record<string, string[]>} */
  const hyponyms = {};
  for (const [sid, synset] of Object.entries(synsets)) {
    for (const hypernym of synset.hypernym ?? []) {
      (hyponyms[hypernym] ??= []).push(sid);
    }
  }

  /** @type {Record<string, Partial<Record<string, unknown[]>>>} */
  const lemmas = {};
  let senseCount = 0;

  for (const [rawLemma, entry] of Object.entries(entries)) {
    const lemma = normalizeLemma(rawLemma);
    if (!isSingleWord(lemma)) continue;
    if (!(lemma in freq)) continue;

    for (const [shortPos, posEntry] of Object.entries(entry)) {
      const pos = POS_MAP[shortPos];
      if (!pos || !posEntry || typeof posEntry !== "object") continue;
      const senses = [];

      for (const [index, sense] of (posEntry.sense ?? []).entries()) {
        const synset = synsets[sense.synset];
        if (!synset) continue;

        const synonyms = collectMembers(synset, lemma);

        for (const similarId of synset.similar ?? []) {
          const similar = synsets[similarId];
          if (similar) synonyms.push(...collectMembers(similar, lemma));
        }

        if (synonyms.length < 3) {
          const children = hyponyms[sense.synset] ?? [];
          const rankedChildren = children
            .filter((childId) => {
              const gloss = (synsets[childId]?.definition ?? [])
                .join(" ")
                .toLowerCase();
              return gloss.includes(lemma);
            })
            .flatMap((childId) => collectMembers(synsets[childId] ?? {}, lemma))
            .filter((child) => (freq[child] ?? 0) >= 3 && child.length >= 5)
            .sort((a, b) => {
              const origin = freq[lemma] ?? 3;
              const closeA = Math.abs((freq[a] ?? 0) - origin);
              const closeB = Math.abs((freq[b] ?? 0) - origin);
              return closeA - closeB || a.localeCompare(b);
            });
          synonyms.push(...rankedChildren.slice(0, 10));
        }

        const uniqueSynonyms = unique(synonyms)
          .filter((word) => (freq[word] ?? 0) >= 2.5)
          .slice(0, 16);
        if (uniqueSynonyms.length === 0) continue;

        const prior = Math.round((1 / (1 + index)) * 100) / 100;
        senses.push([
          sense.synset,
          uniqueSynonyms,
          keywordsFrom(synset),
          prior,
        ]);
        senseCount += 1;
      }

      if (senses.length > 0) {
        lemmas[lemma] ??= {};
        lemmas[lemma][pos] = senses;
      }
    }
  }

  return { lemmas, senseCount };
}

function writeAttribution() {
  writeFileSync(
    join(OUT_DIR, "ATTRIBUTION.txt"),
    `Chptr thesaurus lexical assets
================================

These files are adapted from:

1. Open English WordNet 2026
   https://en-word.net/
   Copyright (c) 2019-present, The Open English WordNet Team.
   Licensed under Creative Commons Attribution 4.0 International (CC BY 4.0).
   https://creativecommons.org/licenses/by/4.0/
   Modifications: filtered to single-word English lemmas, grouped by sense,
   expanded with adjective "similar" links and, when a sense has few synonyms,
   immediate hyponyms, then ranked with a separate frequency list.

2. Princeton WordNet 3.1
   WordNet 3.1 Copyright 2011 by Princeton University. All rights reserved.
   See WNDB_License.txt in this directory. The Princeton name is not used
   to advertise this product.

3. FrequencyWords English list (OpenSubtitles 2018, 50k)
   https://github.com/hermitdave/FrequencyWords
   Copyright (c) Hermit Dave
   MIT License

Rebuild with: npm run thesaurus:build
`,
  );
  writeFileSync(
    join(OUT_DIR, "WNDB_License.txt"),
    readFileSync(join(CACHE_DIR, "WNDB_License.txt"), "utf8"),
  );
}

async function ensureLicense() {
  mkdirSync(CACHE_DIR, { recursive: true });
  const dest = join(CACHE_DIR, "WNDB_License.txt");
  if (!existsSync(dest)) {
    await download(
      "https://raw.githubusercontent.com/globalwordnet/english-wordnet/2026-edition/WNDB_License.txt",
      dest,
    ).catch(async () => {
      await download(
        "https://raw.githubusercontent.com/globalwordnet/english-wordnet/main/WNDB_License.txt",
        dest,
      );
    });
  }
}

async function main() {
  const zipPath = await ensurePinnedFile(OEWN);
  const freqPath = await ensurePinnedFile(FREQ);
  await ensureLicense();

  const extractDir = join(CACHE_DIR, "oewn-2026");
  unzip(zipPath, extractDir);
  const yamlDir = join(extractDir, "src/yaml");
  const { synsets, entries } = loadJsonDir(yamlDir);
  const freq = loadFrequencies(freqPath);
  const { lemmas, senseCount } = buildDictionary(synsets, entries, freq);
  const used = new Set(Object.keys(lemmas));
  for (const sensesByPos of Object.values(lemmas)) {
    for (const senses of Object.values(sensesByPos)) {
      for (const sense of senses) {
        for (const synonym of sense[1]) used.add(synonym);
      }
    }
  }
  /** @type {Record<string, number>} */
  const compactFreq = {};
  for (const word of used) {
    if (word in freq) compactFreq[word] = freq[word];
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const asset = {
    version: 1,
    source: "oewn-2026",
    generatedAt: new Date().toISOString().slice(0, 10),
    lemmas,
    freq: compactFreq,
  };
  const outFile = join(OUT_DIR, "oewn-2026.json");
  writeFileSync(outFile, JSON.stringify(asset));
  writeAttribution();

  const bytes = readFileSync(outFile).byteLength;
  process.stdout.write(
    `Wrote ${outFile}\n` +
      `  lemmas: ${Object.keys(lemmas).length}\n` +
      `  senses: ${senseCount}\n` +
      `  bytes:  ${bytes} (${(bytes / 1024 / 1024).toFixed(2)} MB)\n`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
