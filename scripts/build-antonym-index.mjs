#!/usr/bin/env node
/**
 * Extract sense-level antonym relationships from Open English WordNet 2026.
 *
 * Antonymy in OEWN is recorded on senses, not as a universal lemma relation.
 * Absence of an antonym link is not treated as evidence of compatibility.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const YAML_DIR = join(ROOT, ".cache/thesaurus/oewn-2026/src/yaml");
const OUT_CACHE = join(ROOT, ".cache/thesaurus-eval/antonyms/oewn-2026.json");
const OUT_PUBLIC = join(ROOT, "public/thesaurus/antonyms-oewn-2026.json");

function normalizeLemma(value) {
  return value.trim().toLowerCase().replaceAll("_", " ");
}

function loadEntries(dir) {
  const entries = {};
  for (const name of readdirSync(dir)) {
    if (!name.startsWith("entries-") || !name.endsWith(".json")) continue;
    Object.assign(entries, JSON.parse(readFileSync(join(dir, name), "utf8")));
  }
  return entries;
}

const POS_MAP = { n: "noun", v: "verb", a: "adjective", s: "adjective", r: "adverb" };

const entries = loadEntries(YAML_DIR);
const lemmaBySense = {};
const synsetBySense = {};
const antonymSenseIds = {};
const lemmaPosSynsets = {};

for (const [rawLemma, posMap] of Object.entries(entries)) {
  const lemma = normalizeLemma(rawLemma);
  for (const [posCode, entry] of Object.entries(posMap ?? {})) {
    const pos = POS_MAP[posCode];
    if (!pos) continue;
    const key = `${lemma}|${pos}`;
    lemmaPosSynsets[key] ??= [];
    for (const sense of entry.sense ?? []) {
      if (!sense?.id || !sense?.synset) continue;
      lemmaBySense[sense.id] = lemma;
      synsetBySense[sense.id] = sense.synset;
      lemmaPosSynsets[key].push(sense.synset);
      if (Array.isArray(sense.antonym) && sense.antonym.length) {
        antonymSenseIds[sense.id] = [...new Set(sense.antonym)];
      }
    }
  }
}

const antonymSenses = {};
const antonymLemmasBySense = {};
for (const [senseId, destIds] of Object.entries(antonymSenseIds)) {
  const synset = synsetBySense[senseId];
  if (!synset) continue;
  const destSynsets = [
    ...new Set(destIds.map((id) => synsetBySense[id]).filter(Boolean)),
  ].sort();
  const lemmas = [
    ...new Set(
      destIds
        .map((id) => lemmaBySense[id])
        .filter((lemma) => typeof lemma === "string" && lemma.length > 0),
    ),
  ].sort();
  if (destSynsets.length) {
    antonymSenses[synset] = [
      ...new Set([...(antonymSenses[synset] ?? []), ...destSynsets]),
    ].sort();
  }
  if (lemmas.length) {
    antonymLemmasBySense[synset] = [
      ...new Set([...(antonymLemmasBySense[synset] ?? []), ...lemmas]),
    ].sort();
  }
}

const antonymLemmasByLemmaPos = {};
for (const [key, synsets] of Object.entries(lemmaPosSynsets)) {
  const lemmas = new Set();
  for (const synset of synsets) {
    for (const lemma of antonymLemmasBySense[synset] ?? []) lemmas.add(lemma);
  }
  if (lemmas.size) antonymLemmasByLemmaPos[key] = [...lemmas].sort();
}

const index = {
  version: 1,
  source: "Open English WordNet 2026",
  notes: [
    "Antonym links are sense-level.",
    "Lemma-level unions are weaker fallbacks when the selected sense is unknown.",
    "A missing antonym link is not evidence that two words are compatible.",
  ],
  senseCount: Object.keys(synsetBySense).length,
  antonymSenseCount: Object.keys(antonymLemmasBySense).length,
  idScheme: "synset",
  antonymSenses,
  antonymLemmasBySense,
  antonymLemmasByLemmaPos,
};

const json = `${JSON.stringify(index)}\n`;
mkdirSync(dirname(OUT_CACHE), { recursive: true });
writeFileSync(OUT_CACHE, json);
writeFileSync(OUT_PUBLIC, json);
console.log(
  JSON.stringify(
    {
      senses: index.senseCount,
      antonymSenses: index.antonymSenseCount,
      lemmaPosKeys: Object.keys(antonymLemmasByLemmaPos).length,
      bytes: json.length,
      cache: OUT_CACHE,
      public: OUT_PUBLIC,
    },
    null,
    2,
  ),
);
