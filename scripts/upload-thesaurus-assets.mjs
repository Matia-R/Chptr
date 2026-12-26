#!/usr/bin/env node
/**
 * Publishes versioned production thesaurus model & ONNX Runtime Web WASM assets
 * to a public Cloudflare R2 bucket (S3-compatible API) so production deployments
 * do not depend on gitignored files and serve exact MIME types with $0 egress.
 *
 * Required environment variables (unless --dry-run is passed):
 *   R2_ACCOUNT_ID          Cloudflare account ID
 *   R2_ACCESS_KEY_ID       R2 S3 API access key ID (Object Read & Write)
 *   R2_SECRET_ACCESS_KEY   R2 S3 API secret access key
 *   R2_PUBLIC_BASE_URL     Public bucket origin (e.g. https://pub-xxx.r2.dev or https://assets.chptr.app)
 *
 * Optional flags:
 *   --bucket <name>   Target R2 bucket name (default: chptr-thesaurus-assets)
 *   --prefix <path>   Versioned prefix inside bucket (default: validator-v2)
 *   --dry-run         Validate local files & manifest SHA-256 digests without uploading
 */

import { createHash, createHmac } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const MLM_DIR = path.join(ROOT, "public/mlm");
const CACHE_CONTROL = "public, max-age=31536000, immutable";

function parseArgs(argv) {
  const args = {
    bucket: process.env.R2_BUCKET || "chptr-thesaurus-assets",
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

function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

function encodeRfc3986(segment) {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Path(rawPath) {
  return rawPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(encodeRfc3986)
    .join("/");
}

function contentTypeFor(filePath) {
  if (filePath.endsWith(".onnx")) return "application/octet-stream";
  if (filePath.endsWith(".wasm")) return "application/wasm";
  if (filePath.endsWith(".mjs")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

function verifyManifestFile(
  manifest,
  label,
  relPath,
  expectedBytes,
  expectedSha256,
) {
  if (
    typeof expectedBytes !== "number" ||
    typeof expectedSha256 !== "string" ||
    !expectedSha256
  ) {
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

async function putR2Object({
  accountId,
  accessKeyId,
  secretAccessKey,
  bucket,
  objectPath,
  body,
  payloadSha256,
  contentType,
}) {
  const host = `${accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeS3Path(`${bucket}/${objectPath}`)}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";

  const headersToSign = [
    ["cache-control", CACHE_CONTROL],
    ["content-type", contentType],
    ["host", host],
    ["x-amz-content-sha256", payloadSha256],
    ["x-amz-date", amzDate],
  ];
  const canonicalHeaders = headersToSign
    .map(([key, value]) => `${key}:${value}\n`)
    .join("");
  const signedHeaders = headersToSign.map(([key]) => key).join(";");

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadSha256,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256(Buffer.from(canonicalRequest, "utf8")),
  ].join("\n");

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning)
    .update(stringToSign)
    .digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const response = await fetch(`https://${host}${canonicalUri}`, {
    method: "PUT",
    headers: {
      "Cache-Control": CACHE_CONTROL,
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadSha256,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
    body,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Upload failed for ${bucket}/${objectPath} (HTTP ${response.status}): ${detail.slice(0, 400)}`,
    );
  }
}

async function verifyServedRelease(publicBaseUrl, localFiles) {
  const manifestUrl = `${publicBaseUrl}/distilbert-validator-v2/manifest.json`;
  const manifestResponse = await fetch(manifestUrl, {
    headers: { Origin: "https://chptr.vercel.app" },
  });
  if (!manifestResponse.ok) {
    throw new Error(
      `Post-upload verification failed: GET ${manifestUrl} returned ${manifestResponse.status}.`,
    );
  }
  const acao = manifestResponse.headers.get("access-control-allow-origin");
  if (!acao) {
    throw new Error(
      `Post-upload verification failed: ${manifestUrl} did not return an Access-Control-Allow-Origin header. Configure a CORS policy on the R2 bucket allowing GET/HEAD.`,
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
    if (entry.rel.endsWith(".mjs")) {
      const servedType = response.headers.get("content-type") ?? "";
      if (!servedType.toLowerCase().includes("javascript")) {
        throw new Error(
          `Post-upload verification failed: ${url} served Content-Type "${servedType}" instead of JavaScript.`,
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
    console.log(
      "\nDry run complete; all manifest digests and WASM assets verified. No files uploaded.",
    );
    return;
  }

  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const publicOrigin = process.env.R2_PUBLIC_BASE_URL?.trim().replace(
    /\/+$/,
    "",
  );
  if (!accountId || !accessKeyId || !secretAccessKey || !publicOrigin) {
    throw new Error(
      "R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_PUBLIC_BASE_URL are required to upload assets.",
    );
  }

  const cleanPrefix = args.prefix.replace(/^\/+|\/+$/g, "");
  for (const entry of localFiles) {
    const body = readFileSync(entry.abs);
    const objectPath = `${cleanPrefix}/${entry.rel}`;
    await putR2Object({
      accountId,
      accessKeyId,
      secretAccessKey,
      bucket: args.bucket,
      objectPath,
      body,
      payloadSha256: entry.digest,
      contentType: contentTypeFor(entry.rel),
    });
    console.log(`Uploaded r2://${args.bucket}/${objectPath}`);
  }

  const publicBaseUrl = `${publicOrigin}/${cleanPrefix}`;
  console.log(`\nVerifying served release at ${publicBaseUrl} ...`);
  await verifyServedRelease(publicBaseUrl, localFiles);
  console.log(
    `Verified all ${localFiles.length} served objects (digests, sizes, MIME types, and CORS).\n\nDone. Set NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL=${publicBaseUrl}`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
