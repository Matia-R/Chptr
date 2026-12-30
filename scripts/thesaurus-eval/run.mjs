import { parseArgs, flagBool, flagNumber, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { assertTuningSelection, selectExamples } from "../../src/lib/thesaurus/eval/dataset.ts";
import {
  defaultStrategies,
  loadDictionary,
  runEvaluation,
  parseInputStrategyId,
} from "../../src/lib/thesaurus/eval/runner.ts";

const { flags } = parseArgs(process.argv.slice(2));
const datasetDir = flagString(flags, "dataset", "data/thesaurus-eval/v1");
const partition = flagString(flags, "partition", "validation");
const maxExamples = flagNumber(flags, "max-examples");
const categories = flagString(flags, "categories")
  ?.split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const selected = selectExamples({
  dir: datasetDir,
  partition,
  categories,
  maxExamples,
});
assertTuningSelection({
  partition,
  selected: selected.selected,
  assignments: selected.partitions.assignments,
  allowHeldOut: flagBool(flags, "allow-held-out"),
});
const strategyFilter = flagString(flags, "strategies");
const model = flagString(flags, "model");
const dtype = flagString(flags, "dtype", "q8");
let strategies = defaultStrategies();
if (strategyFilter) {
  const wanted = strategyFilter.split(",").map((item) => item.trim()).filter(Boolean);
  const defaults = new Map(strategies.map((item) => [item.id, item]));
  strategies = wanted.map((id) => {
    const known = defaults.get(id) ?? strategies.find((item) => item.strategy === id);
    if (known) return known;
    const parsed = parseInputStrategyId(id);
    if (!parsed) throw new Error(`Unknown strategy ${id}`);
    return parsed;
  });
}
strategies = strategies.map((item) =>
  item.strategy === "baseline"
    ? item
    : { ...item, ...(model ? { modelId: model } : {}), dtype },
);
const runId =
  flagString(flags, "run-id") ??
  `${partition}-${strategies.map((item) => item.id).join("_")}`;
const outDir = flagString(flags, "out", `.cache/thesaurus-eval/runs/${runId}`);
const contextWindow = flagString(flags, "context-window");
const weights = flagString(flags, "weights");

console.log(
  `running ${selected.selected.length} examples partition=${partition} strategies=${strategies.map((item) => item.id).join(",")}`,
);

await runEvaluation({
  dictionary: loadDictionary(),
  examples: selected.selected,
  strategies,
  datasetVersion: selected.manifest.version,
  partition,
  outDir,
  contextWindowTokens: contextWindow ? Number(contextWindow) : null,
  weights: weights
    ? Object.fromEntries(
        weights.split(",").map((part) => {
          const [key, value] = part.split("=");
          return [key, Number(value)];
        }),
      )
    : undefined,
  suggestionLimit: flagNumber(flags, "suggestion-limit"),
  resume: !flagBool(flags, "no-resume"),
  maxExamples,
});
console.log("wrote", outDir);
