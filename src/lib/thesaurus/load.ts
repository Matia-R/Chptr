import type { ThesaurusDictionary } from "./types.ts";

export const THESAURUS_ASSET_PATH = "/thesaurus/oewn-2026.json";

let cached: Promise<ThesaurusDictionary> | null = null;

export function loadThesaurusDictionary(
  fetchImpl: typeof fetch = fetch,
): Promise<ThesaurusDictionary> {
  if (!cached) {
    const request = fetchImpl(THESAURUS_ASSET_PATH)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(
            `Thesaurus asset failed to load (${response.status})`,
          );
        }
        const dictionary = (await response.json()) as ThesaurusDictionary;
        if (dictionary.version !== 2 && dictionary.version !== 3) {
          throw new Error(
            `Unsupported thesaurus asset version (${dictionary.version})`,
          );
        }
        return dictionary;
      })
      .catch((error) => {
        if (cached === request) cached = null;
        throw error;
      });
    cached = request;
  }
  return cached;
}

export function resetThesaurusDictionaryCache() {
  cached = null;
}
