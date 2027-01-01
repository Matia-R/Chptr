/**
 * Production activation safeguard for the inline contextual thesaurus.
 *
 * - In production builds, the feature stays disabled by default until
 *   explicitly enabled via `NEXT_PUBLIC_THESAURUS_ENABLED=true`.
 * - In development and test builds, the feature runs by default (unless
 *   explicitly disabled via `NEXT_PUBLIC_THESAURUS_ENABLED=false`) so local
 *   editing and tests exercise the production-oriented implementation.
 */
export function isThesaurusEnabled(
  env: {
    NODE_ENV?: string;
    NEXT_PUBLIC_THESAURUS_ENABLED?: string;
  } = {
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_THESAURUS_ENABLED: process.env.NEXT_PUBLIC_THESAURUS_ENABLED,
  },
): boolean {
  const raw = env.NEXT_PUBLIC_THESAURUS_ENABLED?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return env.NODE_ENV !== "production";
}
