import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

import {
  resetExperimentConfigForTests,
  setExperimentConfig,
} from "../src/lib/thesaurus/mlm/experiment.ts";
import {
  compareStrategies,
  createNodeInferenceAdapter,
  lookupThesaurus,
} from "../src/lib/thesaurus/mlm/lookup.ts";

const dictionary = JSON.parse(
  readFileSync("public/thesaurus/oewn-2026.json", "utf8"),
);

const EXAMPLES = [
  {
    id: "happy-product",
    sentence: "I'm happy with the product.",
    word: "happy",
    expected: ["pleased", "satisfied", "content", "delighted"],
  },
  {
    id: "happy-help",
    sentence: "I'm happy to help.",
    word: "happy",
    expected: ["glad", "pleased", "willing", "delighted"],
  },
  {
    id: "happy-child",
    sentence: "She was a happy child.",
    word: "happy",
    expected: ["cheerful", "joyful", "content"],
  },
  {
    id: "happy-coincidence",
    sentence: "It was a happy coincidence.",
    word: "happy",
    expected: ["fortunate", "lucky", "welcome"],
  },
  {
    id: "cold-response",
    sentence: "He gave her a cold response.",
    word: "cold",
    expected: ["cool", "icy", "frosty", "unfriendly"],
  },
  {
    id: "cold-drink",
    sentence: "She ordered a cold drink.",
    word: "cold",
    expected: ["chilled", "icy", "cool"],
  },
  {
    id: "bright-student",
    sentence: "A bright student entered the room.",
    word: "bright",
    expected: ["smart", "clever", "intelligent"],
  },
  {
    id: "bright-room",
    sentence: "The bright room overlooked the garden.",
    word: "bright",
    expected: ["sunny", "light", "brilliant"],
  },
  {
    id: "bright-repeat-1",
    sentence: "The bright student turned on the bright lights.",
    word: "bright",
    occurrence: 0,
    expected: ["smart", "clever", "intelligent"],
  },
  {
    id: "bright-repeat-2",
    sentence: "The bright student turned on the bright lights.",
    word: "bright",
    occurrence: 1,
    expected: ["brilliant", "intense", "shining"],
  },
  {
    id: "ran-business",
    sentence: "He ran a successful business.",
    word: "ran",
    expected: ["operated", "managed", "led"],
  },
  {
    id: "ran-park",
    sentence: "He ran through the park.",
    word: "ran",
    expected: ["jogged", "sprinted", "raced"],
  },
  {
    id: "strong-coffee",
    sentence: "She ordered a strong coffee.",
    word: "strong",
    expected: ["bold", "powerful", "intense"],
  },
  {
    id: "difficult-decision",
    sentence: "It was a difficult decision.",
    word: "difficult",
    expected: ["hard", "tough", "challenging"],
  },
  {
    id: "rapid-growth",
    sentence: "The company experienced rapid growth.",
    word: "rapid",
    expected: ["swift", "quick", "fast"],
  },
  {
    id: "happy-long",
    sentence:
      'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re happy with the product, it\'s too late"',
    word: "happy",
    expected: ["pleased", "satisfied", "content"],
  },
  {
    id: "profound",
    sentence: "She felt a profound sense of relief.",
    word: "profound",
    expected: ["deep", "intense", "immense"],
  },
  {
    id: "amicable",
    sentence: "They reached an amicable settlement.",
    word: "amicable",
    expected: ["friendly", "cordial", "peaceful"],
  },
  {
    id: "idiom-kicked",
    sentence: "He kicked the bucket last winter.",
    word: "kicked",
    expected: [],
  },
  {
    id: "table-proposal",
    sentence: "The committee will table the proposal tomorrow.",
    word: "table",
    expected: [],
  },
  {
    id: "lucid",
    sentence: "Her writing is remarkably lucid.",
    word: "lucid",
    expected: ["clear", "coherent", "intelligible"],
  },
  {
    id: "lukewarm",
    sentence: "The soup was lukewarm and disappointing.",
    word: "lukewarm",
    expected: ["tepid", "warm"],
  },
];

function locate(example) {
  let from = -1;
  const occurrence = example.occurrence ?? 0;
  for (let i = 0; i <= occurrence; i += 1) {
    from = example.sentence.indexOf(example.word, from + 1);
  }
  return { from, to: from + example.word.length };
}

function hits(suggestions, expected) {
  const lower = suggestions.map((item) => item.toLowerCase());
  return {
    top1: expected.some((item) => lower[0] === item),
    top3: expected.some((item) => lower.slice(0, 3).includes(item)),
    any: expected.some((item) => lower.includes(item)),
  };
}

const models = ["bert-mini", "bert-small", "distilbert"];
const adapter = createNodeInferenceAdapter();
const report = { capturedAt: new Date().toISOString(), models: {} };

for (const modelId of models) {
  resetExperimentConfigForTests();
  setExperimentConfig({
    strategy: "hybrid",
    modelId,
    backend: "wasm",
    dtype: "q8",
  });
  const rows = [];
  for (const example of EXAMPLES) {
    const span = locate(example);
    const comparison = await compareStrategies(
      dictionary,
      { sentence: example.sentence, from: span.from, to: span.to },
      adapter,
    );
    const baseline = comparison.rows.find((row) => row.strategy === "baseline");
    const modelOnly = comparison.rows.find(
      (row) => row.strategy === "model-only",
    );
    const hybrid = comparison.rows.find((row) => row.strategy === "hybrid");
    rows.push({
      id: example.id,
      expected: example.expected,
      baseline: {
        suggestions: baseline?.suggestions ?? [],
        ...hits(baseline?.suggestions ?? [], example.expected),
        durationMs: baseline?.durationMs ?? null,
      },
      modelOnly: {
        suggestions: modelOnly?.suggestions ?? [],
        ...hits(modelOnly?.suggestions ?? [], example.expected),
        durationMs: modelOnly?.durationMs ?? null,
        fallback: modelOnly?.fallback ?? false,
      },
      hybrid: {
        suggestions: hybrid?.suggestions ?? [],
        ...hits(hybrid?.suggestions ?? [], example.expected),
        durationMs: hybrid?.durationMs ?? null,
        fallback: hybrid?.fallback ?? false,
      },
    });
  }
  report.models[modelId] = {
    rows,
    summary: {
      baselineTop3: rows.filter((row) => row.baseline.top3).length,
      modelOnlyTop3: rows.filter((row) => row.modelOnly.top3).length,
      hybridTop3: rows.filter((row) => row.hybrid.top3).length,
      examples: rows.length,
    },
  };
  console.log(modelId, report.models[modelId].summary);
}

mkdirSync(".cache/mlm", { recursive: true });
writeFileSync(
  ".cache/mlm/quality-report.json",
  JSON.stringify(report, null, 2),
);
console.log("wrote .cache/mlm/quality-report.json");
void lookupThesaurus;
