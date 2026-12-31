import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";

import { isSingleWordReplacement } from "./validate.ts";
import type { EvaluationExample } from "./schema.ts";

type SwordsDump = {
  contexts: Record<string, { context: string; extra?: unknown }>;
  targets: Record<
    string,
    {
      context_id: string;
      target: string;
      offset: number;
      pos: string;
      extra?: { coinco_lemma?: string; coinco_ids?: string[] };
    }
  >;
  substitutes: Record<string, { target_id: string; substitute: string }>;
  substitute_labels: Record<string, string[]>;
};

/** SWORDS POS tags that contradict the target's use in its sentence. */
const SWORDS_POS_OVERRIDES: Record<string, string> = {
  "t:4254b25b0e6ef4576fe76c36f68aa9122f340c32": "verb",
  "t:931be7b0a20eb2852c7b412194c62b4dd132f6b9": "adjective",
  "t:dd4c87ea2cdf011db21f08f098d907ccebb32d8e": "verb",
  "t:0f6b3c99780c2296ca8d0bf1d9c5ebe4ff0c9719": "noun",
  "t:382d7401bb24ef84e68f99490fc1166c1edece3f": "noun",
  "t:544663b4fb6e314a54e2dae610ca5c17528fd404": "noun",
  "t:72457693750e698c03e6157252f0e616e9109e82": "verb",
  "t:8b0e3c6a3e7ff83a13acd2c5645781600449a80f": "noun",
  "t:a215b39f9a665860495e91d2bd735c47066fb12b": "verb",
  "t:ca0aa835031a688a1fbd5a3fc18eea80021d1974": "noun",
  "t:cb7c73eb5764c51e4668f80bd1ee9fd0484fa732": "noun",
  "t:2895eaaf6c24a5c87b61bc8b3949d8f34559df96": "adjective",
  "t:34dd9de87d96f739ab5822007e7e8ac6fc1e64b9": "noun",
};

const POS_MAP: Record<string, string> = {
  NOUN: "noun",
  VERB: "verb",
  ADJ: "adjective",
  ADV: "adverb",
  n: "noun",
  v: "verb",
  a: "adjective",
  r: "adverb",
};

export function readMaybeGzip(path: string): string {
  const buffer = readFileSync(path);
  if (path.endsWith(".gz")) return gunzipSync(buffer).toString("utf8");
  return buffer.toString("utf8");
}

function voteCounts(labels: string[]) {
  let yes = 0;
  let no = 0;
  let unsure = 0;
  for (const label of labels) {
    if (label === "TRUE" || label === "TRUE_IMPLICIT") yes += 1;
    else if (label === "UNSURE") unsure += 1;
    else no += 1;
  }
  return { yes, no, unsure, total: labels.length };
}

function indexSubstitutes(dump: SwordsDump) {
  const byTarget = new Map<string, Array<{ id: string; substitute: string }>>();
  for (const [id, substitute] of Object.entries(dump.substitutes)) {
    const list = byTarget.get(substitute.target_id) ?? [];
    list.push({ id, substitute: substitute.substitute });
    byTarget.set(substitute.target_id, list);
  }
  return byTarget;
}

function swordsExample(
  dump: SwordsDump,
  targetId: string,
  dataset: string,
  split: string,
  substitutesByTarget: Map<string, Array<{ id: string; substitute: string }>>,
): EvaluationExample | null {
  const target = dump.targets[targetId];
  if (!target) return null;
  const context = dump.contexts[target.context_id];
  if (!context) return null;
  const text = context.context;
  const from = target.offset;
  const to = from + target.target.length;
  if (text.slice(from, to) !== target.target) return null;

  const replacements: string[] = [];
  const conceivable: string[] = [];
  const unsupported: string[] = [];
  const annotationCounts: Record<string, number> = {};

  for (const substitute of substitutesByTarget.get(targetId) ?? []) {
    const votes = voteCounts(dump.substitute_labels[substitute.id] ?? []);
    const surface = substitute.substitute.trim();
    if (!surface) continue;
    annotationCounts[surface] = votes.yes;
    const majority = votes.yes > votes.no;
    if (!isSingleWordReplacement(surface)) {
      if (majority || votes.yes > 0) unsupported.push(surface);
      continue;
    }
    if (majority) replacements.push(surface);
    else if (votes.yes > 0) conceivable.push(surface);
  }

  replacements.sort(
    (a, b) =>
      (annotationCounts[b] ?? 0) - (annotationCounts[a] ?? 0) ||
      a.localeCompare(b),
  );
  conceivable.sort();
  unsupported.sort();

  const pos =
    SWORDS_POS_OVERRIDES[targetId] ??
    POS_MAP[target.pos] ??
    target.pos.toLowerCase();
  const categories = ["benchmark"];
  if (unsupported.length) categories.push("has-multiword-reference");
  if (replacements.length === 0) categories.push("sparse-human-references");

  return applySwordsCorrections({
    id: `${dataset}:${split}:${targetId}`,
    text,
    target: {
      text: target.target,
      from,
      to,
      lemma: target.extra?.coinco_lemma,
      pos,
    },
    source: {
      type: "benchmark",
      dataset,
      originalId: targetId,
      originalSplit: split,
    },
    categories,
    references: {
      replacements,
      annotationCounts,
      conceivableReplacements: conceivable,
      unsupportedReplacements: unsupported,
      notes:
        "Human substitutes are non-exhaustive. Majority-TRUE single-word items are listed as references; multi-word items are retained separately.",
      provisional: false,
    },
    expectedBehavior: "suggest",
  });
}

function applySwordsCorrections(example: EvaluationExample): EvaluationExample {
  if (example.source.originalId !== "t:229e76042fa3479afca2cc4b824a0c4deb52173d") {
    return example;
  }
  const replacements = (example.references?.replacements ?? []).filter(
    (item) => item !== "contest" && item !== "event",
  );
  const categories = [...example.categories];
  if (!replacements.length && !categories.includes("sparse-human-references")) {
    categories.push("sparse-human-references");
  }
  return {
    ...example,
    categories,
    references: {
      ...example.references,
      replacements,
      notes:
        "In this context race refers to a population, not a competition. Contest and event remain in the source vote counts but are excluded from replacement references.",
    },
    expectedBehavior: "suggest",
  };
}

export function importSwordsDump(
  path: string,
  options: { dataset: string; split: string; limit?: number },
): EvaluationExample[] {
  const dump = JSON.parse(readMaybeGzip(path)) as SwordsDump;
  return importSwordsDumpFromObject(dump, options);
}

type CoincoDump = SwordsDump & {
  targets: Record<
    string,
    {
      context_id: string;
      target: string;
      offset: number;
      pos: string;
      extra?: Array<{
        coinco?: { xml_attrs?: { lemma?: string } };
      }>;
    }
  >;
};

export function importCoincoDump(
  path: string,
  options: { split: string; limit?: number },
): EvaluationExample[] {
  const dump = JSON.parse(readMaybeGzip(path)) as CoincoDump;
  const rewritten: SwordsDump = {
    ...dump,
    targets: Object.fromEntries(
      Object.entries(dump.targets).map(([id, target]) => [
        id,
        {
          ...target,
          extra: {
            coinco_lemma: target.extra?.[0]?.coinco?.xml_attrs?.lemma,
          },
        },
      ]),
    ),
  };
  return importSwordsDumpFromObject(rewritten, {
    dataset: "coinco",
    split: options.split,
    limit: options.limit,
  });
}

function importSwordsDumpFromObject(
  dump: SwordsDump,
  options: { dataset: string; split: string; limit?: number },
): EvaluationExample[] {
  if (options.limit != null && options.limit <= 0) return [];
  const ids = Object.keys(dump.targets).sort();
  const substitutesByTarget = indexSubstitutes(dump);
  const examples: EvaluationExample[] = [];
  for (const id of ids) {
    const example = swordsExample(
      dump,
      id,
      options.dataset,
      options.split,
      substitutesByTarget,
    );
    if (example) examples.push(example);
    if (options.limit != null && examples.length >= options.limit) break;
  }
  return examples;
}

function decodeXml(value: string): string {
  return value
    .replace(/&#8211;/g, "–")
    .replace(/&#8212;/g, "—")
    .replace(/&#8216;/g, "‘")
    .replace(/&#8217;/g, "’")
    .replace(/&#8220;/g, "“")
    .replace(/&#8221;/g, "”")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseSemevalGold(goldText: string) {
  const gold = new Map<
    string,
    {
      replacements: string[];
      unsupported: string[];
      counts: Record<string, number>;
    }
  >();
  for (const line of goldText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\S+)\s+(\d+)\s+::\s+(.*)$/.exec(trimmed);
    if (!match) continue;
    const key = `${match[1]}:${match[2]}`;
    const replacements: string[] = [];
    const unsupported: string[] = [];
    const counts: Record<string, number> = {};
    for (const part of match[3]!.split(";")) {
      const item = part.trim();
      if (!item) continue;
      const piece = /^(.*)\s+(\d+)$/.exec(item);
      if (!piece) continue;
      const substitute = piece[1]!.trim();
      const count = Number(piece[2]);
      counts[substitute] = count;
      if (isSingleWordReplacement(substitute)) replacements.push(substitute);
      else unsupported.push(substitute);
    }
    replacements.sort(
      (a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || a.localeCompare(b),
    );
    gold.set(key, { replacements, unsupported, counts });
  }
  return gold;
}

export function importSemeval(
  xmlPath: string,
  goldPath: string,
  options?: { split?: string; limit?: number },
): EvaluationExample[] {
  if (options?.limit != null && options.limit <= 0) return [];
  const xml = readFileSync(xmlPath, "utf8");
  const gold = parseSemevalGold(readFileSync(goldPath, "utf8"));
  const examples: EvaluationExample[] = [];
  const lexeltRe = /<lexelt item="([^"]+)">([\s\S]*?)<\/lexelt>/g;
  let lexeltMatch: RegExpExecArray | null;
  while ((lexeltMatch = lexeltRe.exec(xml))) {
    const item = lexeltMatch[1]!;
    const body = lexeltMatch[2]!;
    const [lemma, posCode] = item.split(".");
    const instanceRe =
      /<instance id="(\d+)">\s*<context>([\s\S]*?)<\/context>\s*<\/instance>/g;
    let instanceMatch: RegExpExecArray | null;
    while ((instanceMatch = instanceRe.exec(body))) {
      const originalId = instanceMatch[1]!;
      const rawContext = instanceMatch[2]!;
      const head = /<head>([\s\S]*?)<\/head>/.exec(rawContext);
      if (!head) continue;
      const before = decodeXml(rawContext.slice(0, head.index));
      const targetText = decodeXml(head[1]!);
      const after = decodeXml(
        rawContext.slice((head.index ?? 0) + head[0].length),
      );
      const text = `${before}${targetText}${after}`;
      const from = before.length;
      const to = from + targetText.length;
      const goldRow = gold.get(`${item}:${originalId}`);
      examples.push({
        id: `semeval2007:${options?.split ?? "test"}:${item}:${originalId}`,
        text,
        target: {
          text: targetText,
          from,
          to,
          lemma,
          pos: POS_MAP[posCode ?? ""] ?? posCode,
        },
        source: {
          type: "benchmark",
          dataset: "semeval2007-ls",
          originalId: `${item}:${originalId}`,
          originalSplit: options?.split ?? "test",
        },
        categories: [
          "benchmark",
          ...(goldRow?.unsupported.length ? ["has-multiword-reference"] : []),
        ],
        references: {
          replacements: goldRow?.replacements ?? [],
          annotationCounts: goldRow?.counts,
          unsupportedReplacements: goldRow?.unsupported ?? [],
          notes:
            "SemEval-2007 Task 10 gold substitutes. Redistribution of the raw corpus is restricted; keep imported examples local unless a license is confirmed.",
          provisional: false,
        },
        expectedBehavior: goldRow?.replacements.length
          ? "suggest"
          : "ambiguous",
      });
      if (options?.limit != null && examples.length >= options.limit) {
        return examples;
      }
    }
  }
  return examples;
}
