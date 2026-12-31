import { parseArgs, flagNumber, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import { writeJson } from "../../src/lib/thesaurus/eval/io.ts";
import { evaluationReferences } from "../../src/lib/thesaurus/eval/references.ts";
import { mulberry32, shuffleInPlace } from "../../src/lib/thesaurus/eval/rng.ts";

const { flags } = parseArgs(process.argv.slice(2));
const dataset = selectExamples({
  dir: flagString(flags, "dataset", "data/thesaurus-eval/v1"),
  partition: "all",
});
const calibrationExamples = dataset.selected.filter((example) => {
  const assignment = dataset.partitions.assignments[example.id];
  return assignment === "train" || assignment === "validation";
});
const size = flagNumber(flags, "size", 100) ?? 100;
const random = mulberry32(20261223);
const items = [];

for (const example of calibrationExamples) {
  const goods = evaluationReferences(example);
  const bads = example.misleadingReplacements ?? [];
  if (goods[0]) {
    items.push({
      exampleId: example.id,
      text: example.text,
      target: example.target,
      candidate: goods[0],
      stratum: "reference-positive",
    });
  }
  if (bads[0]) {
    items.push({
      exampleId: example.id,
      text: example.text,
      target: example.target,
      candidate: bads[0],
      stratum: "misleading",
    });
  }
}

const regression = dataset.examples.filter((example) =>
  example.id.startsWith("regression:"),
);
for (const example of regression) {
  for (const candidate of evaluationReferences(example).slice(0, 1)) {
    items.push({
      exampleId: example.id,
      text: example.text,
      target: example.target,
      candidate,
      stratum: "regression-positive",
    });
  }
  if (example.expectedBehavior === "abstain") {
    items.push({
      exampleId: example.id,
      text: example.text,
      target: example.target,
      candidate: "hit",
      stratum: "idiom-or-abstain",
    });
  }
}

const antonyms = [
  ["regression:happy-product", "unhappy"],
  ["regression:bright-room", "dark"],
  ["regression:cold-drink", "hot"],
  ["regression:difficult-decision", "easy"],
];
for (const [exampleId, candidate] of antonyms) {
  const example = dataset.examples.find((item) => item.id === exampleId);
  if (!example) continue;
  items.push({
    exampleId,
    text: example.text,
    target: example.target,
    candidate,
    stratum: "antonym",
  });
}

const selected = shuffleInPlace(items, random).slice(0, size);
writeJson("data/thesaurus-eval/v1/calibration.json", {
  schema: "chptr.thesaurus.eval.calibration.v1",
  createdAt: new Date().toISOString(),
  items: selected,
  humanJudgments: [],
  notes:
    "Review these candidates in /dev/thesaurus/calibrate or by editing humanJudgments. Keep human labels distinct from LLM judgments.",
});
console.log("calibration items", selected.length);
