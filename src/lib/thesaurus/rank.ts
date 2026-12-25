import type {
  CandidateProvenance,
  CandidateSenseScore,
  CandidateTrace,
  ScoreBreakdown,
} from "./trace-types.ts";
import type {
  CandidateSource,
  ContextWord,
  PackedSense,
  RankedCandidate,
  RankingSignals,
  ThesaurusDictionary,
} from "./types.ts";
import {
  packedCandidateConfidence,
  packedCandidateDestSenseId,
  packedCandidateLemma,
  packedCandidatePath,
  packedCandidateSource,
} from "./types.ts";

export type { RankedCandidate };

/** Existing ranking coefficients, kept stable for this iteration. */
export const RANKING_WEIGHTS = {
  freq: 0.32,
  overlap: 0.22,
  prior: 0.22,
  closeness: 0.24,
  genericPenalty: 0.18,
} as const;

export const SOURCE_PENALTY: Record<CandidateSource, number> = {
  synonym: 0,
  similar: 0,
  hyponym: 0.08,
  also: 0,
  "reverse-also": 0,
};

/** Modest penalty for weaker lexical paths. Unused for unexpanded assets. */
export const CONFIDENCE_PENALTY = 0.16;

/** Overlap below this is treated as no contextual match. */
export const MEANINGFUL_OVERLAP = 0.08;

function overlapScore(
  context: ContextWord[],
  keywords: string[],
  originalLemma: string,
): number {
  if (context.length === 0 || keywords.length === 0) return 0;
  const keys = new Set(keywords.filter((keyword) => keyword !== originalLemma));
  if (keys.size === 0) return 0;

  let matchedWeight = 0;
  let totalWeight = 0;
  for (const word of context) {
    if (word.lemma === originalLemma) continue;
    totalWeight += word.weight;
    if (keys.has(word.lemma)) matchedWeight += word.weight;
  }
  if (matchedWeight === 0 || totalWeight === 0) return 0;
  const overlap = matchedWeight / Math.sqrt(totalWeight * keys.size);
  return overlap >= MEANINGFUL_OVERLAP ? overlap : 0;
}

function freqScore(dictionary: ThesaurusDictionary, lemma: string): number {
  const zipf = dictionary.freq[lemma] ?? 0;
  return Math.min(1, zipf / 6);
}

function contributionsFor(signals: RankingSignals): Record<string, number> {
  const contributions: Record<string, number> = {
    freq: RANKING_WEIGHTS.freq * signals.freq,
    overlap: RANKING_WEIGHTS.overlap * signals.overlap,
    prior: RANKING_WEIGHTS.prior * signals.prior,
    closeness: RANKING_WEIGHTS.closeness * signals.closeness,
    genericPenalty: -signals.genericPenalty,
    sourcePenalty: -signals.sourcePenalty,
  };
  if (signals.confidence != null) {
    contributions.confidence = -CONFIDENCE_PENALTY * (1 - signals.confidence);
  }
  return contributions;
}

function scoreFromSignals(signals: RankingSignals, useConfidence: boolean): number {
  let score =
    RANKING_WEIGHTS.freq * signals.freq +
    RANKING_WEIGHTS.overlap * signals.overlap +
    RANKING_WEIGHTS.prior * signals.prior +
    RANKING_WEIGHTS.closeness * signals.closeness -
    signals.genericPenalty -
    signals.sourcePenalty;
  if (useConfidence && signals.confidence != null) {
    score -= CONFIDENCE_PENALTY * (1 - signals.confidence);
  }
  return score;
}

function provenanceFor(
  dictionary: ThesaurusDictionary,
  sense: PackedSense,
  candidate: PackedSense[1][number],
): CandidateProvenance {
  const destSenseId = packedCandidateDestSenseId(candidate, sense[0]);
  const meta = dictionary.senses?.[destSenseId];
  const sameSense = destSenseId === sense[0];
  return {
    source: packedCandidateSource(candidate),
    originalSenseId: sense[0],
    destinationSenseId: destSenseId,
    destinationDefinition: meta?.definition ?? null,
    destinationKeywords: sameSense
      ? sense[2]
      : (meta?.keywords ?? []),
    path: packedCandidatePath(candidate),
    confidence: packedCandidateConfidence(candidate),
  };
}

function keywordsForCandidate(
  dictionary: ThesaurusDictionary,
  sense: PackedSense,
  candidate: PackedSense[1][number],
): string[] {
  const destSenseId = packedCandidateDestSenseId(candidate, sense[0]);
  if (destSenseId === sense[0]) return sense[2];
  return dictionary.senses?.[destSenseId]?.keywords ?? sense[2];
}

function priorForCandidate(sense: PackedSense, candidate: PackedSense[1][number]): number {
  const destSenseId = packedCandidateDestSenseId(candidate, sense[0]);
  if (destSenseId === sense[0]) return sense[3];
  // Expanded destination senses are not original senses of the target word.
  return 0;
}

export type RankTraceSink = {
  candidates: CandidateTrace[];
  senseOverlaps: Record<string, number>;
};

export function rankCandidates(
  dictionary: ThesaurusDictionary,
  senses: PackedSense[],
  context: ContextWord[],
  originalLemma: string,
  trace?: RankTraceSink,
): RankedCandidate[] {
  const best = new Map<string, RankedCandidate>();
  const senseScores = trace ? new Map<string, CandidateSenseScore[]>() : null;
  const provenance = trace ? new Map<string, CandidateProvenance>() : null;
  const breakdowns = trace ? new Map<string, ScoreBreakdown>() : null;
  const originalFreq = dictionary.freq[originalLemma] ?? 3;

  for (const sense of senses) {
    const [senseId, candidates, keywords, prior] = sense;
    const senseOverlap = overlapScore(context, keywords, originalLemma);
    for (const candidate of candidates) {
      const lemma = packedCandidateLemma(candidate);
      if (lemma === originalLemma) continue;
      const source = packedCandidateSource(candidate);
      const destSenseId = packedCandidateDestSenseId(candidate, senseId);
      const expanded =
        destSenseId !== senseId ||
        source === "also" ||
        source === "reverse-also";
      const zipf = dictionary.freq[lemma] ?? 0;
      const closeness = 1 - Math.min(1, Math.abs(zipf - originalFreq) / 3);
      const genericPenalty =
        zipf > originalFreq + 1.1 ? RANKING_WEIGHTS.genericPenalty : 0;
      const sourcePenalty = SOURCE_PENALTY[source] ?? 0;
      const candidateKeywords = keywordsForCandidate(
        dictionary,
        sense,
        candidate,
      );
      const overlap = expanded
        ? overlapScore(context, candidateKeywords, originalLemma)
        : senseOverlap;
      const signals: RankingSignals = {
        freq: freqScore(dictionary, lemma),
        overlap,
        prior: expanded ? priorForCandidate(sense, candidate) : prior,
        closeness,
        genericPenalty,
        sourcePenalty,
      };
      if (expanded) {
        signals.confidence = packedCandidateConfidence(candidate);
        signals.confidencePenalty =
          CONFIDENCE_PENALTY * (1 - signals.confidence);
      }

      const score = scoreFromSignals(signals, expanded);
      const previous = best.get(lemma);
      if (previous == null || score > previous.score) {
        best.set(lemma, { lemma, score, source, senseId, signals });
      }

      if (trace && senseScores && provenance && breakdowns) {
        const breakdown: ScoreBreakdown = {
          signals,
          contributions: contributionsFor(signals),
          score,
        };
        const scores = senseScores.get(lemma) ?? [];
        scores.push({
          ...breakdown,
          senseId,
          source,
          used: false,
        });
        senseScores.set(lemma, scores);
        const current = best.get(lemma);
        if (current?.senseId === senseId && current.score === score) {
          provenance.set(lemma, provenanceFor(dictionary, sense, candidate));
          breakdowns.set(lemma, breakdown);
        }
      }
    }
  }

  const ranked = [...best.values()].sort(
    (a, b) => b.score - a.score || a.lemma.localeCompare(b.lemma),
  );

  if (trace) {
    for (const sense of senses) {
      trace.senseOverlaps[sense[0]] = overlapScore(
        context,
        sense[2],
        originalLemma,
      );
    }
  }

  if (trace && senseScores && provenance && breakdowns) {
    trace.candidates = ranked.map((candidate, index) => {
      const scores = (senseScores.get(candidate.lemma) ?? []).map((score) => ({
        ...score,
        used:
          score.senseId === candidate.senseId && score.score === candidate.score,
      }));
      return {
        lemma: candidate.lemma,
        rank: index + 1,
        senseId: candidate.senseId,
        provenance: provenance.get(candidate.lemma) ?? {
          source: candidate.source,
          originalSenseId: candidate.senseId,
          destinationSenseId: candidate.senseId,
          destinationDefinition: null,
          destinationKeywords: [],
          path: [candidate.source],
          confidence: packedCandidateConfidence([
            candidate.lemma,
            candidate.source,
          ]),
        },
        score: candidate.score,
        breakdown: breakdowns.get(candidate.lemma) ?? {
          signals: candidate.signals,
          contributions: contributionsFor(candidate.signals),
          score: candidate.score,
        },
        senseScores: scores,
        inCyclingList: false,
      };
    });
  }

  return ranked;
}

/** Unordered baseline used to document ranking quality. */
export function unorderedSynonyms(
  senses: PackedSense[],
  originalLemma: string,
): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const [, candidates] of senses) {
    for (const candidate of candidates) {
      const lemma = packedCandidateLemma(candidate);
      if (lemma === originalLemma || seen.has(lemma)) continue;
      seen.add(lemma);
      words.push(lemma);
    }
  }
  return words;
}
