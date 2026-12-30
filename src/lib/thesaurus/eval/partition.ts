import { mulberry32, shuffleInPlace } from "./rng.ts";
import { normalizeForDup } from "./validate.ts";
import type { DatasetPartitions, EvaluationExample } from "./schema.ts";

export type PartitionName = "train" | "validation" | "test";

export type PartitionOptions = {
  version: string;
  seed: number;
  ratios?: { train: number; validation: number; test: number };
};

function tokens(text: string): string[] {
  return normalizeForDup(text).split(" ").filter(Boolean);
}

function groupKeys(example: EvaluationExample): string[] {
  const keys = [`text:${normalizeForDup(example.text)}`];
  if (example.contrastGroupId) keys.push(`contrast:${example.contrastGroupId}`);
  if (example.source.originalId) {
    keys.push(`source:${example.source.dataset ?? ""}:${example.source.originalId}`);
  }
  const words = tokens(example.text);
  for (let index = 0; index + 12 <= words.length; index += 1) {
    keys.push(`window:${words.slice(index, index + 12).join(" ")}`);
  }
  return keys;
}

function nearDuplicateText(left: EvaluationExample, right: EvaluationExample): boolean {
  const a = new Set(tokens(left.text));
  const b = new Set(tokens(right.text));
  if (!a.size || !b.size) return false;
  let overlap = 0;
  for (const token of a) if (b.has(token)) overlap += 1;
  const union = a.size + b.size - overlap;
  return overlap / union >= 0.72;
}

function nearDuplicateKey(example: EvaluationExample): string {
  return `${normalizeForDup(example.text)}::${example.target.text.toLowerCase()}`;
}

export function buildGroups(
  examples: EvaluationExample[],
): Record<string, string[]> {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const current = parent.get(id) ?? id;
    if (current !== id) {
      const root = find(current);
      parent.set(id, root);
      return root;
    }
    return id;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  const byGroup = new Map<string, string[]>();
  for (const example of examples) {
    parent.set(example.id, example.id);
    for (const key of [...groupKeys(example), nearDuplicateKey(example)]) {
      byGroup.set(key, [...(byGroup.get(key) ?? []), example.id]);
    }
  }
  for (const ids of byGroup.values()) {
    for (let i = 1; i < ids.length; i += 1) union(ids[0]!, ids[i]!);
  }
  for (let i = 0; i < examples.length; i += 1) {
    for (let j = i + 1; j < examples.length; j += 1) {
      if (nearDuplicateText(examples[i]!, examples[j]!)) {
        union(examples[i]!.id, examples[j]!.id);
      }
    }
  }

  const groups: Record<string, string[]> = {};
  for (const example of examples) {
    const root = find(example.id);
    groups[root] = [...(groups[root] ?? []), example.id];
  }
  for (const ids of Object.values(groups)) ids.sort();
  return groups;
}

function posOf(example: EvaluationExample | undefined): string {
  return example?.target.pos ?? "unknown";
}

export function partitionExamples(
  examples: EvaluationExample[],
  options: PartitionOptions,
): DatasetPartitions {
  const ratios = options.ratios ?? { train: 0.6, validation: 0.2, test: 0.2 };
  const groups = buildGroups(examples);
  const byId = new Map(examples.map((example) => [example.id, example]));
  const random = mulberry32(options.seed);
  const shuffled = shuffleInPlace(Object.keys(groups).sort(), random);
  const isContrastGroup = (groupId: string) =>
    (groups[groupId] ?? []).some((id) => Boolean(byId.get(id)?.contrastGroupId));
  const contrastIds = shuffled.filter(isContrastGroup);
  const otherIds = shuffled
    .filter((id) => !isContrastGroup(id))
    .sort((a, b) => (groups[b]?.length ?? 0) - (groups[a]?.length ?? 0));

  const targets = {
    train: examples.length * ratios.train,
    validation: examples.length * ratios.validation,
    test: examples.length * ratios.test,
  };
  const counts = { train: 0, validation: 0, test: 0 };
  const posCounts: Record<PartitionName, Record<string, number>> = {
    train: {},
    validation: {},
    test: {},
  };
  const assignments: DatasetPartitions["assignments"] = {};

  const deficit = (name: PartitionName) => targets[name] - counts[name];
  const assignGroup = (groupId: string, chosen: PartitionName) => {
    const ids = groups[groupId] ?? [];
    for (const id of ids) {
      assignments[id] = chosen;
      const pos = posOf(byId.get(id));
      posCounts[chosen][pos] = (posCounts[chosen][pos] ?? 0) + 1;
    }
    counts[chosen] += ids.length;
  };

  const contrastOrder: PartitionName[] = ["validation", "test", "train"];
  contrastIds.forEach((groupId, index) => {
    assignGroup(groupId, contrastOrder[index % contrastOrder.length]!);
  });

  for (const groupId of otherIds) {
    const ids = groups[groupId] ?? [];
    const ranked = (["train", "validation", "test"] as PartitionName[])
      .map((name) => {
        const posPenalty = ids.reduce((sum, id) => {
          const pos = posOf(byId.get(id));
          const share =
            (posCounts[name][pos] ?? 0) / Math.max(1, counts[name] || 1);
          return sum + share;
        }, 0);
        return { name, score: deficit(name) - posPenalty };
      })
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    assignGroup(groupId, ranked[0]!.name);
  }

  return {
    schema: "chptr.thesaurus.eval.dataset.v1",
    version: options.version,
    seed: options.seed,
    ratios,
    assignments,
    groups,
  };
}

export function examplesForPartition(
  examples: EvaluationExample[],
  partitions: DatasetPartitions,
  partition: string,
): EvaluationExample[] {
  if (partition === "all")
    return [...examples].sort((a, b) => a.id.localeCompare(b.id));
  if (partition === "regression") {
    return examples
      .filter((example) => partitions.assignments[example.id] === "regression")
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  return examples
    .filter((example) => partitions.assignments[example.id] === partition)
    .sort((a, b) => a.id.localeCompare(b.id));
}
