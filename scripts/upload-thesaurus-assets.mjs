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

function verifyManifestFile(manifest, label, relPath, expectedBytes, expectedSha256) {
  if (typeof expectedBytes !== "number" || typeof expectedSha256 !== "string" || !expectedSha256) {
    throw new Error(
      `manifest.json is missing ${label} size/checksum metadata; re-run export with --publish before uploading.`,
    );
  }
  const abs = path.join(MLM_DIR, relPath);
  const body = readFileSync(abs);
  const actualBytes = body.byteLength;
  const actualSha256 = sha256(body);
  if (actualBytes !== expectedBytes) {
    throw new Error(
      `Size mismatch for ${relPath}: local file is ${actualBytes} bytes, manifest expects ${expectedBytes} bytes.`,
    );
  }
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `SHA-256 mismatch for ${relPath}: local=${actualSha256}, manifest=${expectedSha256}.`,
    );
  }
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
    .filter(
      (name) =>
        name.startsWith("ort-wasm") &&
        (name.endsWith(".wasm") || name.endsWith(".mjs")),
    )
    .map((name) => `wasm/${name}`);
  const hasWasmBinary = wasmFiles.some((rel) => rel.endsWith(".wasm"));
  const hasWasmLoader = wasmFiles.some((rel) => rel.endsWith(".mjs"));
  if (!hasWasmBinary || !hasWasmLoader) {
    throw new Error(
      "Incomplete public/mlm/wasm/ (expected ort-wasm*.wasm and ort-wasm*.mjs). Run `npm run thesaurus:mlm:wasm` first.",
    );
  }

  const manifestAbs = path.join(MLM_DIR, "distilbert-validator-v2/manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestAbs, "utf8"));
  } catch (error) {
    throw new Error(
      `Could not parse distilbert-validator-v2/manifest.json: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  verifyManifestFile(
    manifest,
    "q4Fp16",
    "distilbert-validator-v2/onnx/model_q4_fp16.onnx",
    manifest.q4Fp16Bytes,
    manifest.q4Fp16Sha256,
  );
  verifyManifestFile(
    manifest,
    "q8",
    "distilbert-validator-v2/onnx/model_quantized.onnx",
    manifest.q8Bytes,
    manifest.q8Sha256,
  );
  verifyManifestFile(
    manifest,
    "tokenizer",
    manifest.tokenizer?.path ?? "distilbert/tokenizer.json",
    manifest.tokenizer?.bytes,
    manifest.tokenizer?.sha256,
  );

  return [...required, ...wasmFiles];
}

async function verifyServedRelease(publicBaseUrl, localFiles) {
  const manifestUrl = `${publicBaseUrl}/distilbert-validator-v2/manifest.json`;
  const manifestResponse = await fetch(manifestUrl);
  if (!manifestResponse.ok) {
    throw new Error(
      `Post-upload verification failed: GET ${manifestUrl} returned ${manifestResponse.status}.`,
    );
  }
  const servedManifest = Buffer.from(await manifestResponse.arrayBuffer());
  const localManifest = localFiles.find(
    (entry) => entry.rel === "distilbert-validator-v2/manifest.json",
  );
  if (!localManifest || sha256(servedManifest) !== localManifest.digest) {
    throw new Error(
      `Post-upload verification failed: served manifest.json at ${manifestUrl} does not match local SHA-256.`,
    );
  }

  for (const entry of localFiles) {
    const url = `${publicBaseUrl}/${entry.rel}`;
    const response = await fetch(url, { method: "HEAD" });
    if (!response.ok) {
      throw new Error(
        `Post-upload verification failed: HEAD ${url} returned ${response.status}.`,
      );
    }
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader != null) {
      const servedBytes = Number(contentLengthHeader);
      if (Number.isFinite(servedBytes) && servedBytes !== entry.bytes) {
        throw new Error(
          `Post-upload verification failed: ${url} reports ${servedBytes} bytes, expected ${entry.bytes} bytes.`,
        );
      }
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const files = collectFiles();

  let totalBytes = 0;
  const localFiles = [];
  for (const rel of files) {
    const abs = path.join(MLM_DIR, rel);
    const body = readFileSync(abs);
    const bytes = statSync(abs).size;
    totalBytes += bytes;
    const digest = sha256(body);
    localFiles.push({ rel, abs, bytes, digest });
    console.log(
      `${rel.padEnd(54)} ${(bytes / (1024 * 1024)).toFixed(2).padStart(7)} MB  sha256:${digest.slice(0, 12)}`,
    );
  }
  console.log(
    `\nVerified ${files.length} files against manifest.json (${(totalBytes / (1024 * 1024)).toFixed(2)} MB)`,
  );

  if (args.dryRun) {
    console.log("\nDry run complete; all manifest digests and WASM assets verified. No files uploaded.");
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

  for (const entry of localFiles) {
    const body = readFileSync(entry.abs);
    const objectPath = `${args.prefix.replace(/\/+$/, "")}/${entry.rel}`;
    const { error } = await supabase.storage
      .from(args.bucket)
      .upload(objectPath, body, {
        contentType: contentTypeFor(entry.rel),
        cacheControl: "31536000",
        upsert: true,
      });
    if (error) {
      throw new Error(`Upload failed for ${objectPath}: ${error.message}`);
    }
    console.log(`Uploaded ${args.bucket}/${objectPath}`);
  }

  const publicBaseUrl = `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${args.bucket}/${args.prefix.replace(/\/+$/, "")}`;
  console.log(`\nVerifying served release at ${publicBaseUrl} ...`);
  await verifyServedRelease(publicBaseUrl, localFiles);
  console.log(
    `Verified all ${localFiles.length} served objects.\n\nDone. Set NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL=${publicBaseUrl}`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
