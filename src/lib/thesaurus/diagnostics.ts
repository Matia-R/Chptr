import type { ThesaurusDictionary, ThesaurusLookup } from "./types.ts";
import type {
  DiagnosticWarning,
  LookupTrace,
  SessionTrace,
} from "./trace-types.ts";

const HISTORY_LIMIT = 20;

let tracingEnabled = false;
let consoleLoggingEnabled = false;
let lookupSeq = 0;

const suggestionFingerprints = new Map<string, string>();
const lookupHistory: LookupTrace[] = [];

export function setThesaurusTracingEnabled(enabled: boolean) {
  tracingEnabled = enabled;
}

export function isThesaurusTracingEnabled() {
  return tracingEnabled;
}

export function setThesaurusConsoleLoggingEnabled(enabled: boolean) {
  consoleLoggingEnabled = enabled;
}

export function isThesaurusConsoleLoggingEnabled() {
  return consoleLoggingEnabled;
}

export function nextLookupId() {
  lookupSeq += 1;
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `lk-${lookupSeq}-${random}`;
}

export function nextSessionId() {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `ss-${random}`;
}

function fingerprintKey(
  dictionary: ThesaurusDictionary,
  sentence: string,
  from: number,
  to: number,
) {
  return `${dictionary.version}|${dictionary.generatedAt ?? ""}|${from}|${to}|${sentence}`;
}

export function collectLookupWarnings(options: {
  dictionary: ThesaurusDictionary;
  sentence: string;
  from: number;
  to: number;
  lookup: ThesaurusLookup;
  sessionId: string | null;
  sessionLookupCount: number;
}): DiagnosticWarning[] {
  const warnings: DiagnosticWarning[] = [];
  const { lookup } = options;

  if (lookup.analysis) {
    const entry =
      options.dictionary.lemmas[lookup.analysis.lemma]?.[lookup.analysis.pos] ??
      [];
    if (entry.length === 0) {
      warnings.push({
        code: "missing-dictionary-entry",
        message: `No dictionary entry for ${lookup.analysis.lemma} (${lookup.analysis.pos}).`,
      });
    }
  } else if (options.sentence.slice(options.from, options.to).trim()) {
    warnings.push({
      code: "missing-dictionary-entry",
      message: "No dictionary entry exists for the analyzed lemma and POS.",
    });
  }

  if (
    lookup.ranked.length > 0 &&
    lookup.ranked.every((candidate) => candidate.signals.overlap === 0)
  ) {
    warnings.push({
      code: "zero-context-overlap",
      message: "All contextual overlap scores are zero.",
    });
  }

  if (lookup.analysis && lookup.synonyms.length === 0) {
    warnings.push({
      code: "no-candidates-after-filter",
      message: "No candidates survived runtime filtering.",
    });
  }

  if (options.sessionId && options.sessionLookupCount > 1) {
    warnings.push({
      code: "multiple-lookups-in-session",
      message: `Session ${options.sessionId} invoked the engine ${options.sessionLookupCount} times.`,
    });
  }

  const key = fingerprintKey(
    options.dictionary,
    options.sentence,
    options.from,
    options.to,
  );
  const ordered = lookup.synonyms.join("\u0001");
  const previous = suggestionFingerprints.get(key);
  if (previous != null && previous !== ordered) {
    warnings.push({
      code: "inconsistent-suggestions",
      message:
        "Identical engine inputs and dictionary version produced different ordered suggestions.",
    });
  }
  suggestionFingerprints.set(key, ordered);

  return warnings;
}

export function rememberLookupTrace(trace: LookupTrace) {
  lookupHistory.unshift(trace);
  if (lookupHistory.length > HISTORY_LIMIT) lookupHistory.pop();
}

export function getLookupHistory() {
  return lookupHistory.slice();
}

export function clearLookupHistory() {
  lookupHistory.length = 0;
}

export function logLookupTrace(
  trace: LookupTrace,
  session?: SessionTrace | null,
) {
  if (!consoleLoggingEnabled) return;
  const label = `[thesaurus] ${trace.lookupId} ${trace.input.original || "(none)"}`;
  console.groupCollapsed(label);
  console.log("trace", trace);
  if (session) console.log("session", session);
  if (trace.warnings.length > 0) console.log("warnings", trace.warnings);
  console.groupEnd();
}

export function formatDiagnosticReport(options: {
  trace: LookupTrace;
  session?: SessionTrace | null;
  historyIds?: string[];
  comparison?: unknown;
  experiment?: unknown;
}) {
  return JSON.stringify(
    {
      schema: "chptr.thesaurus.report.v2",
      capturedAt: new Date().toISOString(),
      historyIds:
        options.historyIds ?? lookupHistory.map((item) => item.lookupId),
      session: options.session ?? null,
      experiment: options.experiment ?? null,
      comparison: options.comparison ?? null,
      trace: options.trace,
    },
    null,
    2,
  );
}

export function resetDiagnosticStateForTests() {
  tracingEnabled = false;
  consoleLoggingEnabled = false;
  lookupSeq = 0;
  suggestionFingerprints.clear();
  lookupHistory.length = 0;
}
