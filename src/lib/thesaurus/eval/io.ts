import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export function ensureDir(path: string) {
  mkdirSync(path, { recursive: true });
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function writeJson(path: string, value: unknown) {
  ensureDir(dirname(path));
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJsonl<T>(
  path: string,
  options?: { optional?: boolean },
): T[] {
  if (!existsSync(path)) {
    if (options?.optional) return [];
    throw new Error(`Missing required JSONL input: ${path}`);
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

export function readOptionalJsonl<T>(path: string): T[] {
  return readJsonl<T>(path, { optional: true });
}

export function writeJsonl(path: string, rows: unknown[]) {
  ensureDir(dirname(path));
  writeFileSync(
    path,
    rows.map((row) => JSON.stringify(row)).join("\n") +
      (rows.length ? "\n" : ""),
  );
}

export function appendJsonl(path: string, row: unknown) {
  ensureDir(dirname(path));
  writeFileSync(path, `${JSON.stringify(row)}\n`, { flag: "a" });
}
