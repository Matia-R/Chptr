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
  if (typeof value === "string") return value;
  return fallback;
}

export function flagNumber(
  flags: Record<string, string | boolean>,
  key: string,
  fallback?: number,
) {
  const value = flags[key];
  if (typeof value === "string" && value.trim()) return Number(value);
  return fallback;
}

export function flagBool(flags: Record<string, string | boolean>, key: string) {
  return flags[key] === true || flags[key] === "true";
}
