import { LINGUISTIC_CATEGORIES, WRITING_DOMAINS } from "./schema.ts";

export type GenerationBatchSpec = {
  id: string;
  count: number;
  categories: string[];
  domains: string[];
  posMix: string[];
  instructions: string;
};

export const GENERATION_TARGET = 640;

export const CONTRAST_SEEDS = [
  {
    contrastGroupId: "happy-constructions",
    lemma: "happy",
    items: [
      "I'm happy with the product.",
      "I'm happy to help.",
      "She was a happy child.",
      "It was a happy coincidence.",
    ],
  },
  {
    contrastGroupId: "bright-senses",
    lemma: "bright",
    items: [
      "A bright student entered the room.",
      "The bright room overlooked the garden.",
    ],
  },
  {
    contrastGroupId: "ran-senses",
    lemma: "run",
    items: ["He ran a successful business.", "He ran through the park."],
  },
];

export function generationBatches(
  total = GENERATION_TARGET,
): GenerationBatchSpec[] {
  const batchSize = 8;
  const batches: GenerationBatchSpec[] = [];
  const categories = [...LINGUISTIC_CATEGORIES];
  const domains = [...WRITING_DOMAINS];
  let remaining = total;
  let index = 0;
  while (remaining > 0) {
    const count = Math.min(batchSize, remaining);
    const category = categories[index % categories.length]!;
    const domain = domains[index % domains.length]!;
    const secondary = categories[(index + 7) % categories.length]!;
    batches.push({
      id: `gen-batch-${String(index + 1).padStart(3, "0")}`,
      count,
      categories: [category, secondary],
      domains: [domain, domains[(index + 3) % domains.length]!],
      posMix: ["noun", "verb", "adjective", "adverb"],
      instructions: coverageInstruction(category),
    });
    remaining -= count;
    index += 1;
  }
  return batches;
}

function coverageInstruction(category: string): string {
  switch (category) {
    case "polysemy":
      return "Use a polysemous target whose replacement depends on this sentence, not a generic synonym list.";
    case "idiom":
      return "Use an idiomatic construction. If no single-word replacement preserves the idiom, mark expectedBehavior as abstain.";
    case "no-suitable-replacement":
      return "Create a case where abstaining is better than offering a misleading synonym.";
    case "repeated-target":
      return "Repeat the target word twice with different intended meanings and generate one example per occurrence.";
    case "negation":
      return "Include negation or a downtoner that changes which replacements remain natural.";
    case "comparative":
      return "Use a comparative adjective or adverb and require replacements in the same grammatical form.";
    case "superlative":
      return "Use a superlative form and require replacements in the same grammatical form.";
    case "multi-token-candidate":
      return "Choose a target whose natural replacements often tokenize into multiple WordPiece tokens, such as satisfied, implementation, or ephemeral.";
    case "ambiguous-context":
      return "Write a sentence that supports more than one interpretation and mark expectedBehavior as ambiguous.";
    default:
      return "Write a natural sentence of realistic length. Avoid textbook-short examples.";
  }
}
