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
import { readOptionalJsonl, writeJson, writeJsonl } from "../../src/lib/thesaurus/eval/io.ts";

loadLocalEnv();
const { flags } = parseArgs(process.argv.slice(2));
const model = flagString(flags, "model", "gemini-flash-latest");
const total = flagNumber(flags, "count", 640) ?? 640;
const maxBatches = flagNumber(flags, "max-batches");
const dryRun = flagBool(flags, "dry-run");
const out = flagString(flags, "out", ".cache/thesaurus-eval/generated/examples.jsonl");
const checkpoint = `${out}.checkpoint.json`;

if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY && !dryRun) {
  throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is required unless --dry-run is set.");
}

const batches = generationBatches(total).slice(0, maxBatches ?? undefined);
const generationId = JSON.stringify({ out, model, total, prompt: "generate-prompt.v1" });
const saved = existsSync(checkpoint)
  ? JSON.parse(await import("node:fs").then((fs) => fs.readFileSync(checkpoint, "utf8")))
  : null;
if (saved && saved.generationId !== generationId) {
  throw new Error(
    "Generation checkpoint belongs to a different output path or configuration.",
  );
}
if (!saved && existsSync(out)) {
  throw new Error(
    "Existing generation output has no matching checkpoint for this path and configuration.",
  );
}
const done = new Set(saved?.done ?? []);
let existing = readOptionalJsonl(out);
for (const row of existing) {
  const batchId = String(row.id ?? "").split(":")[1];
  if (batchId) done.add(batchId);
}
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
      if (!materialized.examples.length) {
        throw new Error(`${batch.id} produced no usable examples`);
      }
      const seen = new Set(existing.map((row) => row.id));
      existing = [
        ...existing,
        ...materialized.examples.filter((example) => !seen.has(example.id)),
      ];
      writeJsonl(out, existing);
      accepted = existing.length;
      rejected.push(...materialized.rejected);
      done.add(batch.id);
      writeJson(checkpoint, {
        generationId,
        done: [...done],
        accepted,
        rejected,
      });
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
