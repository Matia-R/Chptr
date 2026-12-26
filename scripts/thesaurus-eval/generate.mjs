import { existsSync } from "node:fs";

import { parseArgs, flagBool, flagNumber, flagString } from "../../src/lib/thesaurus/eval/cli.ts";
import { loadLocalEnv } from "../../src/lib/thesaurus/eval/env.ts";
import { generateStructured } from "../../src/lib/thesaurus/eval/provider.ts";
import {
  generatedExampleSchema,
  generationPrompt,
  materializeGeneratedExamples,
} from "../../src/lib/thesaurus/eval/generate.ts";
import { generationBatches } from "../../src/lib/thesaurus/eval/generation-plan.ts";
import { appendJsonl, readJsonl, writeJson } from "../../src/lib/thesaurus/eval/io.ts";

loadLocalEnv();
const { flags } = parseArgs(process.argv.slice(2));
const model = flagString(flags, "model", "gemini-flash-latest");
const total = flagNumber(flags, "count", 640) ?? 640;
const maxBatches = flagNumber(flags, "max-batches");
const dryRun = flagBool(flags, "dry-run");
const out = flagString(flags, "out", ".cache/thesaurus-eval/generated/examples.jsonl");
const checkpoint = ".cache/thesaurus-eval/generated/checkpoint.json";

if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY && !dryRun) {
  throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is required unless --dry-run is set.");
}

const batches = generationBatches(total).slice(0, maxBatches ?? undefined);
const done = new Set(
  existsSync(checkpoint)
    ? JSON.parse(await import("node:fs").then((fs) => fs.readFileSync(checkpoint, "utf8"))).done
    : [],
);
const existing = readJsonl(out);
console.log(`generation batches=${batches.length} existing=${existing.length} dryRun=${dryRun}`);

let accepted = existing.length;
const rejected = [];
for (const batch of batches) {
  if (done.has(batch.id)) continue;
  if (dryRun) {
    console.log("dry-run", batch.id, batch.categories.join(","), batch.count);
    continue;
  }
  let attempt = 0;
  while (attempt < 3) {
    attempt += 1;
    try {
      const generated = await generateStructured({
        model,
        schema: generatedExampleSchema,
        prompt: generationPrompt(batch),
      });
      const materialized = materializeGeneratedExamples({
        batchId: batch.id,
        model,
        payload: generated.value,
      });
      for (const example of materialized.examples) appendJsonl(out, example);
      accepted += materialized.examples.length;
      rejected.push(...materialized.rejected);
      done.add(batch.id);
      writeJson(checkpoint, { done: [...done], accepted, rejected });
      console.log(
        batch.id,
        `accepted ${materialized.examples.length}/${batch.count}`,
        `tokens ${generated.inputTokens}+${generated.outputTokens}`,
      );
      break;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(batch.id, "attempt", attempt, message);
      if (/credits are depleted|RESOURCE_EXHAUSTED|401|403/.test(message) || attempt >= 3) {
        throw error;
      }
    }
  }
}

console.log("generated accepted", accepted, "rejected", rejected.length);
