import { analyzeTarget } from "./analyze.ts";
import { preserveCase } from "./case.ts";
import {
  collectLookupWarnings,
  isThesaurusTracingEnabled,
  logLookupTrace,
  nextLookupId,
  rememberLookupTrace,
} from "./diagnostics.ts";
import { inflectLemma } from "./inflect.ts";
import { rankCandidates, type RankTraceSink } from "./rank.ts";
import type { FilterRejection, LookupOptions, LookupTrace } from "./trace-types.ts";
import type {
  RankedCandidate,
  ThesaurusDictionary,
  ThesaurusInput,
  ThesaurusLookup,
} from "./types.ts";

const MAX_SYNONYMS = 8;
const UNSUITABLE = new Set(["cock", "cocks", "cocked", "cocking"]);

type FilterResult = {
  synonyms: string[];
  rejections: FilterRejection[];
  acceptedLemmas: Set<string>;
};

function inflectedSynonyms(
  ranked: RankedCandidate[],
  analysis: NonNullable<ThesaurusLookup["analysis"]>,
  tracing: boolean,
): FilterResult {
  const synonyms: string[] = [];
  const rejections: FilterRejection[] = [];
  const acceptedLemmas = new Set<string>();
  const seen = new Set<string>([
    analysis.original.toLowerCase(),
    analysis.lemma,
  ]);

  for (const candidate of ranked) {
    const inflected = inflectLemma(candidate.lemma, analysis);
    if (!inflected) {
      if (tracing) {
        rejections.push({
          lemma: candidate.lemma,
          inflected: null,
          reason: "inflection-failed",
        });
      }
      continue;
    }
    const cased = preserveCase(analysis.original, inflected);
    const key = cased.toLowerCase();
    if (seen.has(key)) {
      if (tracing) {
        rejections.push({
          lemma: candidate.lemma,
          inflected: cased,
          reason:
            key === analysis.original.toLowerCase() || key === analysis.lemma
              ? "original-or-lemma"
              : "duplicate",
        });
      }
      continue;
    }
    if (/\s/.test(cased)) {
      if (tracing) {
        rejections.push({
          lemma: candidate.lemma,
          inflected: cased,
          reason: "unsupported-form",
        });
      }
      continue;
    }
    if (UNSUITABLE.has(key)) {
      if (tracing) {
        rejections.push({
          lemma: candidate.lemma,
          inflected: cased,
          reason: "unsuitable",
        });
      }
      continue;
    }
    if (synonyms.length >= MAX_SYNONYMS) {
      if (tracing) {
        rejections.push({
          lemma: candidate.lemma,
          inflected: cased,
          reason: "suggestion-limit",
        });
        continue;
      }
      break;
    }
    seen.add(key);
    synonyms.push(cased);
    acceptedLemmas.add(candidate.lemma);
  }
  return { synonyms, rejections, acceptedLemmas };
}

function emptyLookup(): ThesaurusLookup {
  return { analysis: null, synonyms: [], context: [], ranked: [] };
}

function cycleListLocal(original: string, synonyms: string[]): string[] {
  if (synonyms.length === 0) return [];
  return [...synonyms, original];
}

export function lookupSynonyms(
  dictionary: ThesaurusDictionary,
  input: ThesaurusInput,
  options?: LookupOptions,
): ThesaurusLookup {
  const tracing = options?.tracing ?? isThesaurusTracingEnabled();
  const started = tracing ? performance.now() : 0;
  const original = input.sentence.slice(input.from, input.to);

  const analyzed = analyzeTarget(
    input.sentence,
    input.from,
    input.to,
    dictionary,
    tracing ? { tracing: true } : undefined,
  );

  if (!analyzed) {
    const lookup = emptyLookup();
    if (tracing) {
      lookup.trace = finalizeTrace({
        dictionary,
        input,
        original,
        lookup,
        sessionId: options?.sessionId ?? null,
        started,
        senses: [],
        rankTrace: { candidates: [], senseOverlaps: {} },
        filtering: [],
        diagnostics: undefined,
      });
    }
    return lookup;
  }

  const { analysis, context, diagnostics } = analyzed;
  const senses = dictionary.lemmas[analysis.lemma]?.[analysis.pos] ?? [];
  if (senses.length === 0) {
    const lookup: ThesaurusLookup = {
      analysis,
      synonyms: [],
      context,
      ranked: [],
    };
    if (tracing) {
      lookup.trace = finalizeTrace({
        dictionary,
        input,
        original,
        lookup,
        sessionId: options?.sessionId ?? null,
        started,
        senses: [],
        rankTrace: { candidates: [], senseOverlaps: {} },
        filtering: [],
        diagnostics,
      });
    }
    return lookup;
  }

  const rankTrace: RankTraceSink | undefined = tracing
    ? { candidates: [], senseOverlaps: {} }
    : undefined;
  const ranked = rankCandidates(
    dictionary,
    senses,
    context,
    analysis.lemma,
    rankTrace,
  );
  const filtered = inflectedSynonyms(ranked, analysis, tracing);
  const lookup: ThesaurusLookup = {
    analysis,
    synonyms: filtered.synonyms,
    context,
    ranked,
  };

  if (tracing && rankTrace) {
    for (const candidate of rankTrace.candidates) {
      candidate.inCyclingList = filtered.acceptedLemmas.has(candidate.lemma);
    }
    lookup.trace = finalizeTrace({
      dictionary,
      input,
      original,
      lookup,
      sessionId: options?.sessionId ?? null,
      started,
      senses: senses.map((sense) => ({
        senseId: sense[0],
        definition: dictionary.senses?.[sense[0]]?.definition ?? null,
        keywords: sense[2],
        prior: sense[3],
        overlap: rankTrace.senseOverlaps[sense[0]] ?? 0,
        candidateCount: sense[1].length,
      })),
      rankTrace,
      filtering: filtered.rejections,
      diagnostics,
    });
  }

  return lookup;
}

function finalizeTrace(options: {
  dictionary: ThesaurusDictionary;
  input: ThesaurusInput;
  original: string;
  lookup: ThesaurusLookup;
  sessionId: string | null;
  started: number;
  senses: LookupTrace["senses"];
  rankTrace: RankTraceSink;
  filtering: FilterRejection[];
  diagnostics: ReturnType<typeof analyzeTarget> extends infer T
    ? T extends { diagnostics?: infer D }
      ? D
      : undefined
    : undefined;
}): LookupTrace {
  const { dictionary, input, lookup } = options;
  const warnings = collectLookupWarnings({
    dictionary,
    sentence: input.sentence,
    from: input.from,
    to: input.to,
    lookup,
    sessionId: options.sessionId,
    sessionLookupCount: 1,
  });

  const trace: LookupTrace = {
    schema: "chptr.thesaurus.trace.v1",
    lookupId: nextLookupId(),
    sessionId: options.sessionId,
    dictionaryVersion: dictionary.version,
    dictionaryGeneratedAt: dictionary.generatedAt ?? null,
    input: {
      sentence: input.sentence,
      from: input.from,
      to: input.to,
      original: options.original,
    },
    analysis: lookup.analysis,
    sentences: options.diagnostics?.sentences ?? [],
    context: lookup.context,
    excludedContext: options.diagnostics?.excludedContext ?? [],
    neighbors: options.diagnostics?.neighbors ?? [],
    senses: options.senses,
    candidates: options.rankTrace.candidates,
    filtering: options.filtering,
    suggestions: lookup.synonyms,
    cycleList: lookup.analysis
      ? cycleListLocal(options.original, lookup.synonyms)
      : [],
    durationMs: Math.round((performance.now() - options.started) * 100) / 100,
    warnings,
    extra: {
      preprocess: dictionary.preprocess ?? null,
    },
  };

  rememberLookupTrace(trace);
  logLookupTrace(trace);
  return trace;
}

export function getSynonyms(
  dictionary: ThesaurusDictionary,
  input: ThesaurusInput,
): string[] {
  return lookupSynonyms(dictionary, input).synonyms;
}

/** Stable cycle list: alternatives first, original last. */
export function cycleList(original: string, synonyms: string[]): string[] {
  if (synonyms.length === 0) return [];
  return [...synonyms, original];
}
