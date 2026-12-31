import { existsSync } from "node:fs";

import { parseArgs, flagBool, flagNumber, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { judgmentCacheKey } from "../../src/lib/thesaurus/eval/cache-key.ts";
import {
  parseExampleIds,
  selectExamples,
} from "../../src/lib/thesaurus/eval/dataset.ts";
import { loadLocalEnv } from "../../src/lib/thesaurus/eval/env.ts";
import { appendJsonl, readJsonl, readOptionalJsonl, writeJson, writeJsonl } from "../../src/lib/thesaurus/eval/io.ts";
import {
  buildJudgePrompt,
  chunkCandidates,
  estimateJudgeCost,
  parseJudgeResponse,
  selectCandidatesForJudging,
  toStoredJudgment,
} from "../../src/lib/thesaurus/eval/judge.ts";
import { createGeminiProvider } from "../../src/lib/thesaurus/eval/provider.ts";
import { PROMPT_VERSION, RUBRIC_VERSION } from "../../src/lib/thesaurus/eval/schema.ts";

loadLocalEnv();
const { flags } = parseArgs(process.argv.slice(2));
const runDir = flagString(flags, "run", ".cache/thesaurus-eval/runs/validation-combined-ranking");
const datasetDir = flagString(flags, "dataset", "data/thesaurus-eval/v1");
const partition = flagString(flags, "partition", "validation");
const maxExamples = flagNumber(flags, "max-examples");
const model = flagString(flags, "model", "gemini-flash-latest");
const batchSize = flagNumber(flags, "batch-size", 5) ?? 5;
const concurrency = flagNumber(flags, "concurrency", 2) ?? 2;
const maxBudget = flagNumber(flags, "max-budget");
const dryRun = flagBool(flags, "dry-run") || !flagBool(flags, "approve-paid");
const exhaustive = flagBool(flags, "exhaustive");
const cachePath = ".cache/thesaurus-eval/judgments/cache.jsonl";
const outPath = flagString(flags, "out", `${runDir}/judgments.jsonl`);

const exampleIds = parseExampleIds(flagString(flags, "example-ids"));
const dataset = selectExamples({
  dir: datasetDir,
  partition,
  maxExamples,
  exampleIds,
});
const results = readOptionalJsonl(`${runDir}/results.jsonl`);
const cacheRows = readOptionalJsonl(cachePath);
const cache = new Map(cacheRows.map((row) => [row.key, row.judgment]));

const providerMeta = {
  provider: "google",
  model,
  promptVersion: PROMPT_VERSION,
  rubricVersion: RUBRIC_VERSION,
};

let unique = 0;
let cached = 0;
const jobs = [];
for (const example of dataset.selected) {
  const strategyResults = results.filter((row) => row.exampleId === example.id);
  const candidates = selectCandidatesForJudging({
    example,
    strategyResults,
    exhaustive,
  });
  const missing = [];
  for (const candidate of candidates) {
    unique += 1;
    const key = judgmentCacheKey({
      text: example.text,
      from: example.target.from,
      to: example.target.to,
      candidate,
      ...providerMeta,
    });
    if (cache.has(key)) cached += 1;
    else missing.push(candidate);
  }
  if (missing.length) jobs.push({ example, missing });
}

const requestCount = jobs.reduce(
  (sum, job) => sum + Math.ceil(job.missing.length / batchSize),
  0,
);
const estimate = estimateJudgeCost({
  uncachedCandidates: unique - cached,
  batchSize,
  model,
  batches: requestCount,
});
console.log({
  examples: dataset.selected.length,
  uniqueCandidates: unique,
  cachedJudgments: cached,
  uncachedCandidates: unique - cached,
  ...estimate,
  dryRun,
  approvePaid: flagBool(flags, "approve-paid"),
});
writeJson(`${runDir}/judge-estimate.json`, {
  examples: dataset.selected.length,
  uniqueCandidates: unique,
  cachedJudgments: cached,
  uncachedCandidates: unique - cached,
  ...estimate,
});

if (dryRun) {
  console.log(
    "Dry run only. Re-run with --approve-paid to make paid evaluator calls. Large runs still require an explicit budget.",
  );
  process.exit(0);
}

if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
  throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is required for paid judging.");
}
if (maxBudget == null) {
  throw new Error("Paid judging requires --max-budget.");
}

const provider = createGeminiProvider(model);
let spent = 0;
let reserved = 0;
let inputTokens = 0;
let outputTokens = 0;
const price = estimate.price;
const requestEstimate =
  (900 / 1_000_000) * price.inputPerMillion +
  (280 / 1_000_000) * price.outputPerMillion;

function addUsage(usage) {
  inputTokens += usage.inputTokens ?? 0;
  outputTokens += usage.outputTokens ?? 0;
  spent =
    (inputTokens / 1_000_000) * price.inputPerMillion +
    (outputTokens / 1_000_000) * price.outputPerMillion;
}

async function judgeJob(job) {
  for (const chunk of chunkCandidates(job.missing, batchSize)) {
    if (spent + reserved + requestEstimate > maxBudget) {
      console.log("budget reached; stopping safely");
      return false;
    }
    reserved += requestEstimate;
    const { prompt } = buildJudgePrompt({
      example: job.example,
      candidates: chunk,
      seed: 20261223 + job.example.id.length,
    });
    let parsed = null;
    try {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        if (attempt > 1 && spent + reserved > maxBudget) {
          console.log("budget reached; stopping safely");
          return false;
        }
        try {
          const response = await provider.completeJson(prompt);
          addUsage(response);
          parsed = parseJudgeResponse(response.text);
          const returned = parsed.map((item) => item.candidate);
          const expected = new Set(chunk);
          if (
            returned.length !== chunk.length ||
            new Set(returned).size !== returned.length ||
            returned.some((candidate) => !expected.has(candidate))
          ) {
            throw new Error("Evaluator candidates must match the requested surface forms exactly");
          }
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(job.example.id, "attempt", attempt, message);
          if (attempt === 3) throw error;
          const delayMs = /429|rate.?limit|RESOURCE_EXHAUSTED/i.test(message)
            ? 2000 * attempt
            : 500 * attempt;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    } finally {
      reserved -= requestEstimate;
    }
    for (const raw of parsed) {
      const candidate = raw.candidate;
      const judgment = toStoredJudgment({
        exampleId: job.example.id,
        candidate,
        raw,
        provider: provider.id,
        model: provider.model,
      });
      const key = judgmentCacheKey({
        text: job.example.text,
        from: job.example.target.from,
        to: job.example.target.to,
        candidate,
        ...providerMeta,
      });
      cache.set(key, judgment);
      appendJsonl(cachePath, { key, judgment });
      appendJsonl(outPath, { key, judgment });
    }
  }
  return true;
}

let index = 0;
async function worker() {
  while (index < jobs.length) {
    const current = jobs[index];
    index += 1;
    const ok = await judgeJob(current);
    if (!ok) return;
  }
}
await Promise.all(Array.from({ length: concurrency }, () => worker()));

const exported = [];
const seen = new Set();
for (const example of dataset.selected) {
  const strategyResults = results.filter((row) => row.exampleId === example.id);
  for (const candidate of selectCandidatesForJudging({ example, strategyResults, exhaustive })) {
    const key = judgmentCacheKey({
      text: example.text,
      from: example.target.from,
      to: example.target.to,
      candidate,
      ...providerMeta,
    });
    const judgment = cache.get(key);
    if (!judgment || seen.has(key)) continue;
    seen.add(key);
    exported.push({
      key,
      judgment: { ...judgment, exampleId: example.id },
    });
  }
}
writeJsonl(outPath, exported);

writeJson(`${runDir}/judge-cost.json`, {
  inputTokens,
  outputTokens,
  actualCostUsd: spent,
  maxBudget,
});
console.log("judging complete", { inputTokens, outputTokens, spent });
