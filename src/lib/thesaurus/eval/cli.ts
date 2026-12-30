export function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) flags[key] = true;
      else {
        flags[key] = next;
        i += 1;
      }
    } else rest.push(token);
  }
  return { flags, rest };
}

export function flagString(
  flags: Record<string, string | boolean>,
  key: string,
  fallback?: string,
) {
  const value = flags[key];
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`--${key} requires a value`);
  }
  return value;
}

export function flagNumber(
  flags: Record<string, string | boolean>,
  key: string,
  fallback?: number,
) {
  const value = flags[key];
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`--${key} requires a numeric value`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`--${key} must be a finite number`);
  }
  return parsed;
}

export function flagInteger(
  flags: Record<string, string | boolean>,
  key: string,
  fallback?: number,
) {
  const value = flagNumber(flags, key, fallback);
  if (value == null) return fallback;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`--${key} must be a nonnegative integer`);
  }
  return value;
}

export function flagBool(flags: Record<string, string | boolean>, key: string) {
  return flags[key] === true || flags[key] === "true";
}
