export type AntonymIndex = {
  version: number;
  source: string;
  antonymSenses: Record<string, string[]>;
  antonymLemmasBySense: Record<string, string[]>;
  antonymLemmasByLemmaPos: Record<string, string[]>;
};

export type AntonymEvidence = {
  sense: boolean;
  lemma: boolean;
  destinationSense: boolean;
  originalSenseId: string | null;
  kind: "sense" | "lemma" | "none";
};

export function antonymEvidence(options: {
  index: AntonymIndex | null;
  originalLemma: string;
  originalPos: string | null;
  originalSenseId: string | null;
  candidateLemma: string;
  destinationSenseId?: string | null;
}): AntonymEvidence {
  const candidate = options.candidateLemma.trim().toLowerCase();
  const original = options.originalLemma.trim().toLowerCase();
  if (!options.index || !candidate || candidate === original) {
    return {
      sense: false,
      lemma: false,
      destinationSense: false,
      originalSenseId: options.originalSenseId,
      kind: "none",
    };
  }

  const senseLemmas = options.originalSenseId
    ? (options.index.antonymLemmasBySense[options.originalSenseId] ?? [])
    : [];
  const senseHit = senseLemmas.includes(candidate);
  const destHit = Boolean(
    options.originalSenseId &&
      options.destinationSenseId &&
      (options.index.antonymSenses[options.originalSenseId] ?? []).includes(
        options.destinationSenseId,
      ),
  );
  const lemmaKey =
    options.originalPos != null
      ? `${original}|${options.originalPos}`
      : null;
  const lemmaHit = Boolean(
    lemmaKey &&
      (options.index.antonymLemmasByLemmaPos[lemmaKey] ?? []).includes(candidate),
  );

  return {
    sense: senseHit || destHit,
    lemma: lemmaHit,
    destinationSense: destHit,
    originalSenseId: options.originalSenseId,
    kind: senseHit || destHit ? "sense" : lemmaHit ? "lemma" : "none",
  };
}
