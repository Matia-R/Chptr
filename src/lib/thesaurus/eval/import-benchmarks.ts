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

  const pos = POS_MAP[target.pos] ?? target.pos.toLowerCase();
  const categories = ["benchmark"];
  if (unsupported.length) categories.push("has-multiword-reference");
  if (replacements.length === 0) categories.push("sparse-human-references");

  return {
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
    expectedBehavior: replacements.length ? "suggest" : "ambiguous",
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
    if (options.limit && examples.length >= options.limit) break;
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
    const match = trimmed.match(/^(\S+)\s+(\d+)\s+::\s+(.*)$/);
    if (!match) continue;
    const key = `${match[1]}:${match[2]}`;
    const replacements: string[] = [];
    const unsupported: string[] = [];
    const counts: Record<string, number> = {};
    for (const part of match[3]!.split(";")) {
      const item = part.trim();
      if (!item) continue;
      const piece = item.match(/^(.*)\s+(\d+)$/);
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
      const head = rawContext.match(/<head>([\s\S]*?)<\/head>/);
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
      if (options?.limit && examples.length >= options.limit) return examples;
    }
  }
  return examples;
}
