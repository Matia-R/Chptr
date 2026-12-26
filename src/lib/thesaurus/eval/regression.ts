import { findTargetOccurrence } from "./validate.ts";
import type { EvaluationExample } from "./schema.ts";

type RegressionSeed = {
  id: string;
  sentence: string;
  word: string;
  occurrence?: number;
  expected: string[];
  categories: string[];
  contrastGroupId?: string;
  expectedBehavior?: EvaluationExample["expectedBehavior"];
  intendedMeaning?: string;
  pos?: string;
};

const SEEDS: RegressionSeed[] = [
  {
    id: "happy-product",
    sentence: "I'm happy with the product.",
    word: "happy",
    expected: ["pleased", "satisfied", "content", "delighted"],
    categories: ["grammatical-construction", "contrastive"],
    contrastGroupId: "happy-constructions",
    intendedMeaning: "satisfied with the product",
    pos: "adjective",
  },
  {
    id: "happy-help",
    sentence: "I'm happy to help.",
    word: "happy",
    expected: ["glad", "pleased", "willing", "delighted"],
    categories: ["grammatical-construction", "contrastive"],
    contrastGroupId: "happy-constructions",
    intendedMeaning: "willing or pleased to help",
    pos: "adjective",
  },
  {
    id: "happy-child",
    sentence: "She was a happy child.",
    word: "happy",
    expected: ["cheerful", "joyful", "content"],
    categories: ["contrastive"],
    contrastGroupId: "happy-constructions",
    intendedMeaning: "cheerful child",
    pos: "adjective",
  },
  {
    id: "happy-coincidence",
    sentence: "It was a happy coincidence.",
    word: "happy",
    expected: ["fortunate", "lucky", "welcome"],
    categories: ["contrastive", "collocation"],
    contrastGroupId: "happy-constructions",
    intendedMeaning: "fortunate coincidence",
    pos: "adjective",
  },
  {
    id: "cold-response",
    sentence: "He gave her a cold response.",
    word: "cold",
    expected: ["cool", "icy", "frosty", "unfriendly"],
    categories: ["polysemy", "collocation", "contrastive"],
    contrastGroupId: "cold-senses",
    intendedMeaning: "unfriendly response",
    pos: "adjective",
  },
  {
    id: "cold-drink",
    sentence: "She ordered a cold drink.",
    word: "cold",
    expected: ["chilled", "icy", "cool"],
    categories: ["polysemy", "collocation", "contrastive"],
    contrastGroupId: "cold-senses",
    intendedMeaning: "low-temperature drink",
    pos: "adjective",
  },
  {
    id: "bright-student",
    sentence: "A bright student entered the room.",
    word: "bright",
    expected: ["smart", "clever", "intelligent"],
    categories: ["polysemy", "contrastive"],
    contrastGroupId: "bright-senses",
    intendedMeaning: "intelligent student",
    pos: "adjective",
  },
  {
    id: "bright-room",
    sentence: "The bright room overlooked the garden.",
    word: "bright",
    expected: ["sunny", "light", "brilliant"],
    categories: ["polysemy", "contrastive"],
    contrastGroupId: "bright-senses",
    intendedMeaning: "well-lit room",
    pos: "adjective",
  },
  {
    id: "bright-repeat-1",
    sentence: "The bright student turned on the bright lights.",
    word: "bright",
    occurrence: 0,
    expected: ["smart", "clever", "intelligent"],
    categories: ["repeated-target", "polysemy", "contrastive"],
    contrastGroupId: "bright-repeat",
    intendedMeaning: "intelligent student",
    pos: "adjective",
  },
  {
    id: "bright-repeat-2",
    sentence: "The bright student turned on the bright lights.",
    word: "bright",
    occurrence: 1,
    expected: ["brilliant", "intense", "shining"],
    categories: ["repeated-target", "polysemy", "contrastive"],
    contrastGroupId: "bright-repeat",
    intendedMeaning: "intense lights",
    pos: "adjective",
  },
  {
    id: "ran-business",
    sentence: "He ran a successful business.",
    word: "ran",
    expected: ["operated", "managed", "led"],
    categories: ["verb-sense", "contrastive", "verb-tense"],
    contrastGroupId: "ran-senses",
    intendedMeaning: "operated a business",
    pos: "verb",
  },
  {
    id: "ran-park",
    sentence: "He ran through the park.",
    word: "ran",
    expected: ["jogged", "sprinted", "raced"],
    categories: ["verb-sense", "contrastive", "verb-tense"],
    contrastGroupId: "ran-senses",
    intendedMeaning: "moved quickly on foot",
    pos: "verb",
  },
  {
    id: "strong-coffee",
    sentence: "She ordered a strong coffee.",
    word: "strong",
    expected: ["bold", "powerful", "intense"],
    categories: ["collocation"],
    intendedMeaning: "intense coffee",
    pos: "adjective",
  },
  {
    id: "difficult-decision",
    sentence: "It was a difficult decision.",
    word: "difficult",
    expected: ["hard", "tough", "challenging"],
    categories: ["abstract"],
    intendedMeaning: "hard decision",
    pos: "adjective",
  },
  {
    id: "rapid-growth",
    sentence: "The company experienced rapid growth.",
    word: "rapid",
    expected: ["swift", "quick", "fast"],
    categories: ["product-business"],
    intendedMeaning: "fast growth",
    pos: "adjective",
  },
  {
    id: "happy-long",
    sentence:
      'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re happy with the product, it\'s too late"',
    word: "happy",
    expected: ["pleased", "satisfied", "content"],
    categories: ["grammatical-construction", "product-business"],
    intendedMeaning: "satisfied with the product",
    pos: "adjective",
  },
  {
    id: "profound",
    sentence: "She felt a profound sense of relief.",
    word: "profound",
    expected: ["deep", "intense", "immense"],
    categories: ["abstract"],
    intendedMeaning: "deep relief",
    pos: "adjective",
  },
  {
    id: "amicable",
    sentence: "They reached an amicable settlement.",
    word: "amicable",
    expected: ["friendly", "cordial", "peaceful"],
    categories: ["formal"],
    intendedMeaning: "friendly settlement",
    pos: "adjective",
  },
  {
    id: "idiom-kicked",
    sentence: "He kicked the bucket last winter.",
    word: "kicked",
    expected: [],
    categories: ["idiom", "no-suitable-replacement"],
    expectedBehavior: "abstain",
    intendedMeaning: "died",
    pos: "verb",
  },
  {
    id: "table-proposal",
    sentence: "The committee will table the proposal tomorrow.",
    word: "table",
    expected: [],
    categories: ["ambiguous-context", "no-suitable-replacement"],
    expectedBehavior: "ambiguous",
    intendedMeaning: "schedule or postpone, depending on dialect",
    pos: "verb",
  },
  {
    id: "lucid",
    sentence: "Her writing is remarkably lucid.",
    word: "lucid",
    expected: ["clear", "coherent", "intelligible"],
    categories: ["formal", "rare-vocabulary"],
    intendedMeaning: "clear writing",
    pos: "adjective",
  },
  {
    id: "lukewarm",
    sentence: "The soup was lukewarm and disappointing.",
    word: "lukewarm",
    expected: ["tepid", "warm"],
    categories: ["everyday"],
    intendedMeaning: "only slightly warm",
    pos: "adjective",
  },
];

export function regressionExamples(): EvaluationExample[] {
  return SEEDS.map((seed) => {
    const span = findTargetOccurrence(
      seed.sentence,
      seed.word,
      seed.occurrence ?? 0,
    );
    if (!span) {
      throw new Error(`Regression target missing: ${seed.id}`);
    }
    return {
      id: `regression:${seed.id}`,
      text: seed.sentence,
      target: {
        text: seed.word,
        from: span.from,
        to: span.to,
        pos: seed.pos,
      },
      source: {
        type: "benchmark",
        dataset: "chptr-regression",
        originalId: seed.id,
      },
      categories: ["regression", ...seed.categories],
      contrastGroupId: seed.contrastGroupId,
      intendedMeaning: seed.intendedMeaning,
      references: {
        replacements: seed.expected,
        notes:
          "Historical regression references. These lists are non-exhaustive and are not used as training labels.",
        provisional: true,
      },
      expectedBehavior: seed.expectedBehavior ?? "suggest",
    } satisfies EvaluationExample;
  });
}
