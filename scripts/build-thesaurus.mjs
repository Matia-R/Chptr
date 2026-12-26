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
import nlp from "compromise";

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

const RELATION_CONFIDENCE = {
  synonym: 1,
  similar: 0.85,
  also: 0.65,
  "reverse-also": 0.6,
  hyponym: 0.35,
};

const EXISTING_CANDIDATE_LIMIT = 16;
const EXPANSION_CANDIDATE_LIMIT = 14;
const TOTAL_CANDIDATE_LIMIT = 26;
const MAX_GRAPH_EDGES = 2;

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
  "one",
  "some",
  "etc",
  "many",
  "more",
  "most",
  "other",
  "another",
  "only",
  "own",
  "same",
  "too",
  "very",
  "just",
  "also",
]);
const WEAK_KEYWORDS = new Set([
  "give",
  "make",
  "use",
  "take",
  "get",
  "come",
  "go",
  "become",
  "keep",
  "put",
  "seem",
  "let",
  "say",
  "see",
  "look",
]);

const SINGLE_WORD = /^[A-Za-z]+(?:'[A-Za-z]+)?$/;
const KEYWORD_LIMIT = 8;
const SKIP_KEYWORD_TAGS = new Set([
  "Pronoun",
  "Determiner",
  "Preposition",
  "Conjunction",
  "Particle",
  "Auxiliary",
  "Copula",
  "Expression",
]);
const lemmaCache = new Map();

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

function exampleText(example) {
  if (!example) return "";
  if (typeof example === "string") return example;
  if (typeof example === "object" && typeof example.text === "string") {
    return example.text;
  }
  return "";
}

function lemmaKeyword(raw) {
  const key = raw.toLowerCase();
  if (lemmaCache.has(key)) return lemmaCache.get(key);
  const doc = nlp(key);
  doc.compute("root");
  const term = doc.json()[0]?.terms?.[0];
  const tags = new Set(term?.tags ?? []);
  if (
    tags.has("Adverb") ||
    [...SKIP_KEYWORD_TAGS].some((tag) => tags.has(tag))
  ) {
    lemmaCache.set(key, "");
    return "";
  }
  const root = typeof term?.root === "string" ? term.root.toLowerCase() : key;
  const lemma = SINGLE_WORD.test(root) ? root : key;
  lemmaCache.set(key, lemma);
  return lemma;
}

function collectKeywords(text, original, seen, keywords) {
  for (const raw of text.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? []) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    const lemma = lemmaKeyword(raw);
    if (
      !lemma ||
      lemma === original ||
      lemma.length < 3 ||
      STOPWORDS.has(lemma) ||
      WEAK_KEYWORDS.has(lemma) ||
      seen.has(lemma)
    ) {
      continue;
    }
    seen.add(lemma);
    keywords.push(lemma);
    if (keywords.length >= KEYWORD_LIMIT) return;
  }
}

function keywordsFrom(synset, original) {
  const seen = new Set();
  const keywords = [];
  collectKeywords(
    (synset.definition ?? []).join(" "),
    original,
    seen,
    keywords,
  );
  if (keywords.length < KEYWORD_LIMIT) {
    collectKeywords(
      (synset.example ?? []).map(exampleText).join(" "),
      original,
      seen,
      keywords,
    );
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

function uniqueCandidates(candidates) {
  const seen = new Set();
  const unique = [];
  for (const candidate of candidates) {
    if (seen.has(candidate[0])) continue;
    seen.add(candidate[0]);
    unique.push(candidate);
  }
  return unique;
}

function taggedMembers(synset, original, source) {
  return collectMembers(synset, original).map((lemma) => [lemma, source]);
}

function synsetPos(synsetId) {
  const short = synsetId.slice(-1);
  return POS_MAP[short] ?? null;
}

function compatiblePos(originId, destId) {
  return synsetPos(originId) != null && synsetPos(originId) === synsetPos(destId);
}

function sortedIds(ids) {
  return [...(ids ?? [])].sort((a, b) => a.localeCompare(b));
}

function pathConfidence(path) {
  return path.reduce(
    (product, step) => product * (RELATION_CONFIDENCE[step] ?? 1),
    1,
  );
}

function packCandidate(lemma, source, originId, destSenseId, path) {
  if (destSenseId === originId && path.length === 1 && path[0] === source) {
    return [lemma, source];
  }
  return [lemma, source, destSenseId, path];
}

function candidateConfidence(candidate) {
  const path = candidate.length >= 4 ? candidate[3] : [candidate[1]];
  return pathConfidence(path);
}

function considerCandidate(best, candidate) {
  const previous = best.get(candidate[0]);
  if (!previous) {
    best.set(candidate[0], candidate);
    return;
  }
  const nextConfidence = candidateConfidence(candidate);
  const previousConfidence = candidateConfidence(previous);
  if (nextConfidence > previousConfidence) {
    best.set(candidate[0], candidate);
    return;
  }
  const nextPath = candidate.length >= 4 ? candidate[3] : [candidate[1]];
  const previousPath = previous.length >= 4 ? previous[3] : [previous[1]];
  if (
    nextConfidence === previousConfidence &&
    nextPath.length < previousPath.length
  ) {
    best.set(candidate[0], candidate);
  }
}

function expandAdjectiveGraph(
  originId,
  originLemma,
  synsets,
  reverseAlso,
  freq,
) {
  /** @type {Map<string, unknown[]>} */
  const best = new Map();
  const origin = synsets[originId];
  if (!origin || synsetPos(originId) !== "adjective") return [];

  /**
   * @param {string} destId
   * @param {string} source
   * @param {string[]} path
   * @param {boolean} attachDestination
   */
  function addMembers(destId, source, path, attachDestination) {
    const dest = synsets[destId];
    if (!dest || !compatiblePos(originId, destId)) return;
    const destSenseId = attachDestination ? destId : originId;
    for (const member of collectMembers(dest, originLemma)) {
      if ((freq[member] ?? 0) < 2.5) continue;
      considerCandidate(
        best,
        packCandidate(member, source, originId, destSenseId, path),
      );
    }
  }

  const alsoIds = sortedIds(origin.also).filter((id) =>
    compatiblePos(originId, id),
  );
  const reverseIds = sortedIds(reverseAlso[originId]).filter((id) =>
    compatiblePos(originId, id),
  );

  for (const destId of alsoIds) {
    addMembers(destId, "also", ["also"], true);
  }
  for (const destId of reverseIds) {
    if (alsoIds.includes(destId)) continue;
    addMembers(destId, "reverse-also", ["reverse-also"], true);
  }

  if (MAX_GRAPH_EDGES < 2) return [...best.values()];

  for (const destId of alsoIds) {
    const dest = synsets[destId];
    if (!dest) continue;
    for (const similarId of sortedIds(dest.similar)) {
      if (similarId === originId || !compatiblePos(originId, similarId)) continue;
      addMembers(similarId, "also", ["also", "similar"], true);
    }
    for (const reverseId of sortedIds(reverseAlso[destId])) {
      if (
        reverseId === originId ||
        alsoIds.includes(reverseId) ||
        !compatiblePos(originId, reverseId)
      ) {
        continue;
      }
      addMembers(reverseId, "also", ["also", "reverse-also"], true);
    }
  }

  const ranked = [...best.values()].sort((a, b) => {
    const confidenceDelta = candidateConfidence(b) - candidateConfidence(a);
    if (confidenceDelta !== 0) return confidenceDelta;
    const originFreq = freq[originLemma] ?? 3;
    const closeA = Math.abs((freq[a[0]] ?? 0) - originFreq);
    const closeB = Math.abs((freq[b[0]] ?? 0) - originFreq);
    return closeA - closeB || a[0].localeCompare(b[0]);
  });

  const selected = [];
  const perDest = new Map();
  const take = (pool, destCap) => {
    for (const candidate of pool) {
      const dest = candidate.length >= 3 ? candidate[2] : originId;
      const path = candidate.length >= 4 ? candidate[3] : [candidate[1]];
      if (path.length === 1 && selected.includes(candidate)) continue;
      const count = perDest.get(dest) ?? 0;
      if (count >= destCap) continue;
      selected.push(candidate);
      perDest.set(dest, count + 1);
      if (selected.length >= EXPANSION_CANDIDATE_LIMIT) return;
    }
  };
  take(
    ranked.filter((candidate) => {
      const path = candidate.length >= 4 ? candidate[3] : [candidate[1]];
      return path.length === 1;
    }),
    3,
  );
  if (selected.length < EXPANSION_CANDIDATE_LIMIT) {
    const twoHop = ranked.filter((candidate) => {
      const path = candidate.length >= 4 ? candidate[3] : [candidate[1]];
      return path.length === 2;
    });
    const similarHops = twoHop.filter((candidate) => {
      const path = candidate.length >= 4 ? candidate[3] : [candidate[1]];
      return path[path.length - 1] === "similar";
    });
    const reverseHops = twoHop.filter((candidate) => {
      const path = candidate.length >= 4 ? candidate[3] : [candidate[1]];
      return path[path.length - 1] === "reverse-also";
    });
    let similarIndex = 0;
    let reverseIndex = 0;
    let preferSimilar = true;
    while (
      selected.length < EXPANSION_CANDIDATE_LIMIT &&
      (similarIndex < similarHops.length || reverseIndex < reverseHops.length)
    ) {
      const pool = preferSimilar ? similarHops : reverseHops;
      let index = preferSimilar ? similarIndex : reverseIndex;
      let advanced = false;
      while (index < pool.length) {
        const candidate = pool[index];
        index += 1;
        const dest = candidate.length >= 3 ? candidate[2] : originId;
        const count = perDest.get(dest) ?? 0;
        if (count >= 2 || selected.some((item) => item[0] === candidate[0])) {
          continue;
        }
        selected.push(candidate);
        perDest.set(dest, count + 1);
        advanced = true;
        break;
      }
      if (preferSimilar) similarIndex = index;
      else reverseIndex = index;
      if (!advanced) {
        if (preferSimilar) similarIndex = similarHops.length;
        else reverseIndex = reverseHops.length;
      }
      preferSimilar = !preferSimilar;
    }
  }
  return selected;
}

function rememberSense(senseMeta, synsetId, synset, original, includeKeywords) {
  const existing = senseMeta[synsetId];
  if (existing && (!includeKeywords || existing.keywords)) return;
  senseMeta[synsetId] = {
    definition: existing?.definition ?? (synset.definition ?? []).join(" ").trim(),
    ...(includeKeywords
      ? { keywords: existing?.keywords ?? keywordsFrom(synset, original) }
      : existing?.keywords
        ? { keywords: existing.keywords }
        : {}),
  };
}

function buildDictionary(synsets, entries, freq) {
  /** @type {Record<string, string[]>} */
  const hyponyms = {};
  /** @type {Record<string, string[]>} */
  const reverseAlso = {};
  for (const [sid, synset] of Object.entries(synsets)) {
    for (const hypernym of synset.hypernym ?? []) {
      (hyponyms[hypernym] ??= []).push(sid);
    }
    for (const dest of synset.also ?? []) {
      (reverseAlso[dest] ??= []).push(sid);
    }
  }

  /** @type {Record<string, Partial<Record<string, unknown[]>>>} */
  const lemmas = {};
  /** @type {Record<string, {definition: string, keywords: string[], pos: string}>} */
  const senseMeta = {};
  let senseCount = 0;
  let expandedSenses = 0;
  let expandedCandidates = 0;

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

        const synonyms = taggedMembers(synset, lemma, "synonym").map(
          ([word, source]) =>
            packCandidate(word, source, sense.synset, sense.synset, ["synonym"]),
        );

        for (const similarId of sortedIds(synset.similar)) {
          const similar = synsets[similarId];
          if (!similar || !compatiblePos(sense.synset, similarId)) continue;
          synonyms.push(
            ...taggedMembers(similar, lemma, "similar").map(([word, source]) =>
              packCandidate(word, source, sense.synset, sense.synset, [
                "similar",
              ]),
            ),
          );
        }

        const direct = uniqueCandidates(synonyms);
        if (direct.length < 3) {
          const children = hyponyms[sense.synset] ?? [];
          const rankedChildren = children
            .filter((childId) => {
              const gloss = (synsets[childId]?.definition ?? [])
                .join(" ")
                .toLowerCase();
              return gloss.includes(lemma);
            })
            .flatMap((childId) =>
              taggedMembers(synsets[childId] ?? {}, lemma, "hyponym").map(
                ([word, source]) =>
                  packCandidate(word, source, sense.synset, sense.synset, [
                    "hyponym",
                  ]),
              ),
            )
            .filter(([child]) => (freq[child] ?? 0) >= 3 && child.length >= 5)
            .sort((a, b) => {
              const origin = freq[lemma] ?? 3;
              const closeA = Math.abs((freq[a[0]] ?? 0) - origin);
              const closeB = Math.abs((freq[b[0]] ?? 0) - origin);
              return closeA - closeB || a[0].localeCompare(b[0]);
            });
          synonyms.push(...rankedChildren.slice(0, 10));
        }

        const existing = uniqueCandidates(synonyms)
          .filter(([word]) => (freq[word] ?? 0) >= 2.5)
          .slice(0, EXISTING_CANDIDATE_LIMIT);

        const seen = new Set(existing.map((candidate) => candidate[0]));
        const expansion = [];
        if (pos === "adjective") {
          for (const candidate of expandAdjectiveGraph(
            sense.synset,
            lemma,
            synsets,
            reverseAlso,
            freq,
          )) {
            if (seen.has(candidate[0])) continue;
            expansion.push(candidate);
            seen.add(candidate[0]);
            const destSenseId =
              candidate.length >= 3 ? candidate[2] : sense.synset;
            if (destSenseId !== sense.synset && synsets[destSenseId]) {
              rememberSense(
                senseMeta,
                destSenseId,
                synsets[destSenseId],
                candidate[0],
                true,
              );
            }
            if (expansion.length >= EXPANSION_CANDIDATE_LIMIT) break;
          }
        }

        const uniqueSynonyms = [...existing, ...expansion].slice(
          0,
          TOTAL_CANDIDATE_LIMIT,
        );
        if (uniqueSynonyms.length === 0) continue;
        if (expansion.length > 0) {
          expandedSenses += 1;
          expandedCandidates += expansion.length;
        }

        const prior = Math.round((1 / (1 + index)) * 100) / 100;
        const keywords = keywordsFrom(synset, lemma);
        rememberSense(senseMeta, sense.synset, synset, lemma, false);
        senses.push([sense.synset, uniqueSynonyms, keywords, prior]);
        senseCount += 1;
      }

      if (senses.length > 0) {
        lemmas[lemma] ??= {};
        lemmas[lemma][pos] = senses;
      }
    }
  }

  return {
    lemmas,
    senseCount,
    senseMeta,
    expandedSenses,
    expandedCandidates,
  };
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
   expanded with adjective "similar" links, controlled also-see / reverse
   also-see traversal of at most two edges, and, when a sense has few synonyms,
   immediate hyponyms as a penalized fallback, lemmatized gloss keywords, then
   ranked with a separate frequency list.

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
  const {
    lemmas,
    senseCount,
    senseMeta,
    expandedSenses,
    expandedCandidates,
  } = buildDictionary(synsets, entries, freq);
  const used = new Set(Object.keys(lemmas));
  for (const sensesByPos of Object.values(lemmas)) {
    for (const senses of Object.values(sensesByPos)) {
      for (const sense of senses) {
        for (const synonym of sense[1]) used.add(synonym[0]);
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
    version: 3,
    source: "oewn-2026",
    generatedAt: new Date().toISOString().slice(0, 10),
    lemmas,
    freq: compactFreq,
    senses: senseMeta,
    preprocess: {
      notes: [
        "Adjective also-see and reverse also-see traversal is limited to two edges.",
        "Expanded candidates keep destination synset metadata and multiplied relationship confidence.",
        "Existing per-sense candidates are retained before expansion slots are filled.",
        `Expanded senses: ${expandedSenses}; expanded candidates added: ${expandedCandidates}.`,
      ],
    },
  };
  const outFile = join(OUT_DIR, "oewn-2026.json");
  writeFileSync(outFile, JSON.stringify(asset));
  writeAttribution();

  const bytes = readFileSync(outFile).byteLength;
  process.stdout.write(
    `Wrote ${outFile}\n` +
      `  lemmas: ${Object.keys(lemmas).length}\n` +
      `  senses: ${senseCount}\n` +
      `  expanded senses: ${expandedSenses}\n` +
      `  expanded candidates: ${expandedCandidates}\n` +
      `  bytes:  ${bytes} (${(bytes / 1024 / 1024).toFixed(2)} MB)\n`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
