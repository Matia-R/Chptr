#!/usr/bin/env node
/**
 * Copies ONNX Runtime Web WASM binaries from node_modules into public/mlm/wasm/
 * for local development and static asset publication.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SOURCE_CANDIDATES = [
  path.join(ROOT, "node_modules/onnxruntime-web/dist"),
  path.join(
    ROOT,
    "node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist",
  ),
];
const TARGET_DIR = path.join(ROOT, "public/mlm/wasm");

const sourceDir = SOURCE_CANDIDATES.find((candidate) => existsSync(candidate));
if (!sourceDir) {
  console.error(
    "Could not locate onnxruntime-web/dist in node_modules. Run `npm install` first.",
  );
  process.exit(1);
}

mkdirSync(TARGET_DIR, { recursive: true });
const files = readdirSync(sourceDir).filter(
  (name) =>
    name.startsWith("ort-wasm") &&
    (name.endsWith(".wasm") || name.endsWith(".mjs")),
);

if (files.length === 0) {
  console.error(`No ort-wasm files found in ${sourceDir}.`);
  process.exit(1);
}

for (const file of files) {
  copyFileSync(path.join(sourceDir, file), path.join(TARGET_DIR, file));
}

console.log(
  `Copied ${files.length} ONNX Runtime Web files from ${path.relative(ROOT, sourceDir)} to public/mlm/wasm/.`,
);
