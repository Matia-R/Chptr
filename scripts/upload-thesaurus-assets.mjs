#!/usr/bin/env node
/**
 * Publishes versioned production thesaurus model assets to a public Supabase
 * Storage bucket so production deployments do not depend on gitignored files.
 *
 * Required environment variables (unless --dry-run is passed):
 *   NEXT_PUBLIC_SUPABASE_URL   Supabase project URL
 *   SUPABASE_SERVICE_ROLE_KEY  Service role key with storage upload permissions
 *
 * Optional flags:
 *   --bucket <name>   Target bucket name (default: thesaurus-assets)
 *   --prefix <path>   Versioned prefix inside bucket (default: validator-v2)
 *   --dry-run         Validate local files & checksums without uploading
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";

const ROOT = process.cwd();
const MLM_DIR = path.join(ROOT, "public/mlm");

function parseArgs(argv) {
  const args = {
    bucket: "thesaurus-assets",
    prefix: "validator-v2",
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--dry-run") args.dryRun = true;
    else if (token === "--bucket" && argv[i + 1]) args.bucket = argv[++i];
    else if (token === "--prefix" && argv[i + 1]) args.prefix = argv[++i];
  }
  return args;
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function contentTypeFor(filePath) {
  if (filePath.endsWith(".onnx")) return "application/octet-stream";
  if (filePath.endsWith(".wasm")) return "application/wasm";
  if (filePath.endsWith(".mjs")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

function collectFiles() {
  const required = [
    "distilbert-validator-v2/onnx/model_q4_fp16.onnx",
    "distilbert-validator-v2/onnx/model_quantized.onnx",
    "distilbert-validator-v2/manifest.json",
    "distilbert/tokenizer.json",
    "distilbert/tokenizer_config.json",
    "distilbert/vocab.txt",
    "ATTRIBUTION.txt",
  ];

  const missing = required.filter((rel) => !existsSync(path.join(MLM_DIR, rel)));
  if (missing.length > 0) {
    throw new Error(
      `Missing required model assets under public/mlm/: ${missing.join(", ")}`,
    );
  }

  const wasmDir = path.join(MLM_DIR, "wasm");
  if (!existsSync(wasmDir)) {
    throw new Error(
      "Missing public/mlm/wasm/. Run `npm run thesaurus:mlm:wasm` first.",
    );
  }
  const wasmFiles = readdirSync(wasmDir)
    .filter((name) => name.endsWith(".wasm") || name.endsWith(".mjs"))
    .map((name) => `wasm/${name}`);

  return [...required, ...wasmFiles];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const files = collectFiles();

  let totalBytes = 0;
  for (const rel of files) {
    const abs = path.join(MLM_DIR, rel);
    const bytes = statSync(abs).size;
    totalBytes += bytes;
    const digest = sha256(readFileSync(abs));
    console.log(
      `${rel.padEnd(54)} ${(bytes / (1024 * 1024)).toFixed(2).padStart(7)} MB  sha256:${digest.slice(0, 12)}`,
    );
  }
  console.log(
    `\nTotal: ${files.length} files (${(totalBytes / (1024 * 1024)).toFixed(2)} MB)`,
  );

  if (args.dryRun) {
    console.log("\nDry run complete; no files uploaded.");
    return;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required to upload assets.",
    );
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });

  for (const rel of files) {
    const abs = path.join(MLM_DIR, rel);
    const body = readFileSync(abs);
    const objectPath = `${args.prefix.replace(/\/+$/, "")}/${rel}`;
    const { error } = await supabase.storage
      .from(args.bucket)
      .upload(objectPath, body, {
        contentType: contentTypeFor(rel),
        cacheControl: "31536000",
        upsert: true,
      });
    if (error) {
      throw new Error(`Upload failed for ${objectPath}: ${error.message}`);
    }
    console.log(`Uploaded ${args.bucket}/${objectPath}`);
  }

  const publicBaseUrl = `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${args.bucket}/${args.prefix.replace(/\/+$/, "")}`;
  console.log(
    `\nDone. Set NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL=${publicBaseUrl}`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
