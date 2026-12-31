"use client";

import {
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { Button } from "~/app/_components/ui/button";
import { Input } from "~/app/_components/ui/input";
import { formSpacing } from "~/lib/form-spacing";
import { cn } from "~/lib/utils";
import { registerThesaurusDiagnosticsObserver } from "~/lib/thesaurus/diagnostics-hook";
import { loadThesaurusDictionary } from "~/lib/thesaurus/load";
import { subscribeMlmStatus } from "~/lib/thesaurus/mlm/client";
import { compareStrategies } from "~/lib/thesaurus/mlm/lookup";
import {
  RANKING_METHOD_LABELS,
  RANKING_METHODS,
  rankingMethodNeedsNormalizedScale,
} from "~/lib/thesaurus/mlm/ranking";
import type {
  ExperimentConfig,
  MlmModelId,
  ModelLookupDiagnostics,
  RankingMethod,
  ThesaurusStrategy,
} from "~/lib/thesaurus/mlm/types";
import {
  organicExampleFromTrace,
  organicExampleToJsonl,
} from "~/lib/thesaurus/eval/organic";
import type { LookupTrace, SessionTrace } from "~/lib/thesaurus/trace-types";
import { useThesaurusInspectorStore } from "./inspector-store";

const TABS = [
  "context",
  "senses",
  "candidates",
  "filtering",
  "model",
  "compare",
  "session",
  "eval",
] as const;
type Tab = (typeof TABS)[number];

function formatScore(value: number | undefined) {
  return value == null ? "—" : value.toFixed(3);
}

function keepEditorFocus(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest("input, textarea, select")) return;
  event.preventDefault();
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

function ContextTab({ trace }: { trace: LookupTrace }) {
  const sentence = trace.sentences.find((item) => item.containsTarget);
  return (
    <div className="space-y-3 text-xs">
      <Section title="Target">
        <p>
          {trace.input.original || "—"} [{trace.input.from}, {trace.input.to})
        </p>
        <p className="text-muted-foreground">
          {trace.analysis
            ? `${trace.analysis.lemma} · ${trace.analysis.pos} · ${trace.analysis.form}`
            : "No analysis"}
        </p>
      </Section>
      <Section title="Sentence">
        <p className="leading-5">{sentence?.text ?? trace.input.sentence}</p>
        <ul className="mt-1 space-y-0.5 text-muted-foreground">
          {trace.sentences.map((item) => (
            <li key={item.index}>
              [{item.start}, {item.end}) {item.containsTarget ? "← target" : ""}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Neighbours">
        {trace.neighbors.length ? (
          <ul className="space-y-1">
            {trace.neighbors.map((neighbor) => (
              <li key={neighbor.side}>
                <span className="text-muted-foreground">{neighbor.side}:</span>{" "}
                {neighbor.text}
                {neighbor.lemma ? ` → ${neighbor.lemma}` : ""}
                {neighbor.tags.length ? (
                  <span className="text-muted-foreground">
                    {" "}
                    ({neighbor.tags.join(", ")})
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No neighbouring tokens.</p>
        )}
      </Section>
      <Section title="Contextual words">
        {trace.context.length ? (
          <table className="w-full text-left">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">Word</th>
                <th className="py-1 font-medium">Lemma</th>
                <th className="py-1 font-medium">Dist</th>
                <th className="py-1 font-medium">Weight</th>
              </tr>
            </thead>
            <tbody>
              {trace.context.map((word, index) => (
                <tr key={`${word.text}-${index}`}>
                  <td className="py-0.5">{word.text}</td>
                  <td className="py-0.5">{word.lemma}</td>
                  <td className="py-0.5">{word.distance}</td>
                  <td className="py-0.5">{formatScore(word.weight)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-muted-foreground">No contextual content words.</p>
        )}
      </Section>
      <Section title="Excluded tokens">
        {trace.excludedContext.length ? (
          <ul className="space-y-0.5">
            {trace.excludedContext.map((token, index) => (
              <li key={`${token.text}-${index}`}>
                {token.text}{" "}
                <span className="text-muted-foreground">{token.reason}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">None recorded.</p>
        )}
      </Section>
    </div>
  );
}

function SensesTab({ trace }: { trace: LookupTrace }) {
  if (trace.senses.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No WordNet senses available.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {trace.senses.map((sense) => (
        <article key={sense.senseId} className="rounded-md border p-2 text-xs">
          <p className="font-medium">{sense.senseId}</p>
          <p className="mt-1 leading-5">
            {sense.definition ??
              "Definition unavailable in the current lexical asset."}
          </p>
          <p className="mt-1 text-muted-foreground">
            prior {formatScore(sense.prior)} · overlap{" "}
            {formatScore(sense.overlap)} · {sense.candidateCount} candidates
          </p>
          <p className="mt-1">{sense.keywords.join(", ") || "No keywords"}</p>
        </article>
      ))}
    </div>
  );
}

function CandidatesTab({
  trace,
  activeSuggestion,
}: {
  trace: LookupTrace;
  activeSuggestion: string | null;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return trace.candidates;
    return trace.candidates.filter((candidate) =>
      candidate.lemma.toLowerCase().includes(needle),
    );
  }, [query, trace.candidates]);

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find a candidate"
          className="h-8 pl-7 text-xs"
        />
      </div>
      {filtered.length === 0 ? (
        <p className="text-xs text-muted-foreground">No matching candidates.</p>
      ) : (
        <ul className="space-y-1">
          {filtered.map((candidate) => {
            const expanded = open === candidate.lemma;
            const active = Boolean(
              activeSuggestion?.toLowerCase().startsWith(candidate.lemma),
            );
            return (
              <li key={candidate.lemma} className="rounded-md border">
                <button
                  type="button"
                  className={cn(
                    "flex w-full items-start justify-between gap-2 px-2 py-1.5 text-left text-xs",
                    active && "bg-accent",
                  )}
                  onClick={() =>
                    setOpen((current) =>
                      current === candidate.lemma ? null : candidate.lemma,
                    )
                  }
                >
                  <span>
                    <span className="font-medium">
                      {candidate.rank}. {candidate.lemma}
                    </span>
                    <span className="mt-0.5 block text-muted-foreground">
                      {candidate.senseId} · {candidate.provenance.source} ·{" "}
                      {formatScore(candidate.score)}
                      {candidate.inCyclingList ? " · cycling" : ""}
                    </span>
                  </span>
                </button>
                {expanded ? (
                  <div className="space-y-1 border-t px-2 py-1.5 text-[11px]">
                    <p>
                      Path: {candidate.provenance.path.join(" → ") || "—"} ·
                      dest {candidate.provenance.destinationSenseId} · conf{" "}
                      {formatScore(candidate.provenance.confidence)}
                    </p>
                    <p className="text-muted-foreground">
                      {candidate.provenance.destinationDefinition ??
                        (candidate.provenance.destinationKeywords.join(", ") ||
                          "No destination sense text")}
                    </p>
                    <p>
                      Used score {formatScore(candidate.score)} from{" "}
                      {candidate.senseId}
                    </p>
                    <ul className="space-y-0.5">
                      {Object.entries(candidate.breakdown.contributions).map(
                        ([name, value]) => (
                          <li key={name}>
                            {name}: signal{" "}
                            {formatScore(
                              candidate.breakdown.signals[
                                name as keyof typeof candidate.breakdown.signals
                              ],
                            )}{" "}
                            · contrib {formatScore(value)}
                          </li>
                        ),
                      )}
                    </ul>
                    {candidate.senseScores.length > 1 ? (
                      <ul className="space-y-0.5">
                        {candidate.senseScores.map((score) => (
                          <li key={`${score.senseId}-${score.score}`}>
                            {score.senseId}: {formatScore(score.score)}
                            {score.used ? " ← used" : ""}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function preprocessNotes(trace: LookupTrace): string[] {
  const preprocess = trace.extra.preprocess;
  if (
    preprocess &&
    typeof preprocess === "object" &&
    "notes" in preprocess &&
    Array.isArray((preprocess as { notes?: unknown }).notes)
  ) {
    return (preprocess as { notes: string[] }).notes;
  }
  return [];
}

function FilteringTab({ trace }: { trace: LookupTrace }) {
  const notes = preprocessNotes(trace);
  return (
    <div className="space-y-3 text-xs">
      <Section title="Runtime filtering">
        {trace.filtering.length ? (
          <ul className="space-y-1">
            {trace.filtering.map((item, index) => (
              <li key={`${item.lemma}-${item.reason}-${index}`}>
                {item.lemma}
                {item.inflected ? ` → ${item.inflected}` : ""}{" "}
                <span className="text-muted-foreground">{item.reason}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            No runtime rejections were recorded for this lookup.
          </p>
        )}
      </Section>
      <Section title="Dictionary preprocessing">
        {notes.length ? (
          <ul className="space-y-1">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            No preprocessing notes are stored in this asset. A word missing from
            the dictionary was not rejected by runtime filtering.
          </p>
        )}
      </Section>
    </div>
  );
}

function SessionTab({ session }: { session: SessionTrace | null }) {
  if (!session) {
    return (
      <p className="text-xs text-muted-foreground">
        No cycling session has been recorded yet.
      </p>
    );
  }
  return (
    <div className="space-y-3 text-xs">
      <Section title="Session">
        <p>ID {session.sessionId}</p>
        <p>Original {session.original}</p>
        <p>Preview {session.preview}</p>
        <p>
          Index {session.index} · {session.engineInvocations} engine invocation
          {session.engineInvocations === 1 ? "" : "s"}
        </p>
        <p>
          Cycling latency{" "}
          {session.lastCycleMs != null
            ? `${session.lastCycleMs.toFixed(2)} ms`
            : "—"}
        </p>
        <p>Suggestion count {Math.max(0, session.cycle.length - 1)}</p>
        <p className="text-muted-foreground">
          {session.ended
            ? `Ended: ${session.endReason ?? "unknown"}`
            : "Active"}
        </p>
      </Section>
      <Section title="Cycling array">
        <ol className="list-decimal space-y-0.5 pl-4">
          {session.cycle.map((word, index) => (
            <li
              key={`${word}-${index}`}
              className={cn(index === session.index && "font-medium")}
            >
              {word}
            </li>
          ))}
        </ol>
      </Section>
      <Section title="Lifecycle">
        <ul className="space-y-1">
          {session.events.map((event, index) => (
            <li key={`${event.at}-${index}`}>
              <span className="text-muted-foreground">{event.at}</span>{" "}
              {event.type}: {event.detail}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function modelDiagnostics(
  trace: LookupTrace | null,
): ModelLookupDiagnostics | null {
  const value = trace?.extra.model;
  if (!value || typeof value !== "object") return null;
  return value as ModelLookupDiagnostics;
}

function ModelTab({ trace }: { trace: LookupTrace }) {
  const diagnostics = modelDiagnostics(trace);
  if (!diagnostics) {
    return (
      <p className="text-xs text-muted-foreground">
        No contextual-model diagnostics for this lookup.
      </p>
    );
  }
  return (
    <div className="space-y-3 text-xs">
      <Section title="Strategy">
        <p>
          {diagnostics.strategy}
          {diagnostics.fallback
            ? ` · fallback: ${diagnostics.fallbackReason ?? "baseline"}`
            : ""}
        </p>
        <p className="text-muted-foreground">
          {diagnostics.timing.lookupMs.toFixed(1)} ms lookup
          {diagnostics.timing.inferenceMs != null
            ? ` · ${diagnostics.timing.inferenceMs.toFixed(1)} ms inference`
            : ""}
        </p>
        {diagnostics.rankingMethod ? (
          <p className="text-muted-foreground">
            Ranking {RANKING_METHOD_LABELS[diagnostics.rankingMethod]}
            {diagnostics.suggestionThreshold != null
              ? ` · threshold ${diagnostics.suggestionThreshold.toFixed(3)}`
              : " · no threshold"}
            {diagnostics.suggestionLimit != null
              ? ` · limit ${diagnostics.suggestionLimit}`
              : " · adaptive count"}
            {` · ${diagnostics.wordnetPool.filter((item) => item.survived).length} suggestions`}
            {diagnostics.calibration && diagnostics.calibration !== "none"
              ? ` · ${diagnostics.calibration}`
              : ""}
            {diagnostics.timing.semanticMs != null
              ? ` · ${diagnostics.timing.semanticMs.toFixed(1)} ms features`
              : ""}
            {diagnostics.timing.rankingMs != null
              ? ` · ${diagnostics.timing.rankingMs.toFixed(1)} ms ranking`
              : ""}
            {diagnostics.timing.validationMs != null
              ? ` · ${diagnostics.timing.validationMs.toFixed(1)} ms validation`
              : ""}
          </p>
        ) : null}
      </Section>
      <Section title="Model input">
        <p>
          {diagnostics.model?.modelLabel ?? "model"} · {diagnostics.inputStrategy}
          {diagnostics.truncated ? " · truncated" : ""}
        </p>
        <p className="leading-5">{diagnostics.constructedInput ?? diagnostics.maskedInput ?? "—"}</p>
        <p className="mt-1 text-muted-foreground">
          {diagnostics.tokenCount ?? 0} tokens
          {diagnostics.predictionIndex != null
            ? ` · prediction index ${diagnostics.predictionIndex}`
            : ""}
          {diagnostics.targetTokenCount != null
            ? ` · target tokens ${diagnostics.targetTokenCount}`
            : ""}
          {diagnostics.contextWindowTokens
            ? ` · window ${diagnostics.contextWindowTokens}`
            : " · full sentence"}
        </p>
        {diagnostics.originalTarget ? (
          <p className="mt-1 text-muted-foreground">
            Original “{diagnostics.originalTarget.token}” rank{" "}
            {diagnostics.originalTarget.rank} · p{" "}
            {diagnostics.originalTarget.probability.toFixed(4)}
            {diagnostics.originalTarget.copyAtRank1 ? " · copied at rank 1" : ""}
          </p>
        ) : null}
        {diagnostics.contextualValidation ? (
          <p className="mt-1 text-muted-foreground">
            Validation{" "}
            {diagnostics.contextualValidation.performed
              ? "performed"
              : diagnostics.contextualValidation.skipped
                ? "skipped"
                : "idle"}
            {diagnostics.contextualValidation.shortlistSize != null
              ? ` · shortlist ${diagnostics.contextualValidation.shortlistSize}`
              : ""}
            {diagnostics.contextualValidation.sequences != null
              ? ` · ${diagnostics.contextualValidation.sequences} sequences`
              : ""}
            {diagnostics.contextualValidation.batches != null
              ? ` · ${diagnostics.contextualValidation.batches} batches of ${diagnostics.contextualValidation.batchSize}`
              : ""}
            {diagnostics.contextualValidation.inputTokens != null
              ? ` · ${diagnostics.contextualValidation.inputTokens} tokens`
              : ""}
            {diagnostics.contextualValidation.skipReason
              ? ` · ${diagnostics.contextualValidation.skipReason}`
              : ""}
          </p>
        ) : null}
        {diagnostics.limitations.length ? (
          <p className="mt-1 text-muted-foreground">
            Limitations: {diagnostics.limitations.join(", ")}
          </p>
        ) : null}
        <p className="mt-1 break-words text-muted-foreground">
          {diagnostics.tokens.join(" ")}
        </p>
      </Section>
      <Section title="Raw predictions">
        {diagnostics.rawPredictions.length ? (
          <ol className="space-y-0.5">
            {diagnostics.rawPredictions
              .slice(0, 20)
              .map((prediction, index) => (
                <li key={`${prediction.tokenId}-${index}`}>
                  {index + 1}. {prediction.token} · p{" "}
                  {prediction.probability.toFixed(4)} · logit{" "}
                  {prediction.logit.toFixed(3)}
                </li>
              ))}
          </ol>
        ) : (
          <p className="text-muted-foreground">None recorded.</p>
        )}
        {diagnostics.validatedPredictions.length ? (
          <p className="mt-1">
            Validated: {diagnostics.validatedPredictions.join(", ")}
          </p>
        ) : null}
      </Section>
      <Section title="Candidate scores">
        <p className="text-muted-foreground">{diagnostics.multiTokenMethod}</p>
        {diagnostics.wordnetPool.length ? (
          <div className="mt-1 max-h-64 overflow-auto">
            <table className="w-full text-left">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Word</th>
                  <th className="py-1 font-medium">Ctx</th>
                  <th className="py-1 font-medium">Lex</th>
                  <th className="py-1 font-medium">Prior</th>
                  <th className="py-1 font-medium">Freq</th>
                  <th className="py-1 font-medium">Cos</th>
                  <th className="py-1 font-medium">Ant</th>
                  <th className="py-1 font-medium">Use</th>
                  <th className="py-1 font-medium">Tgt</th>
                  <th className="py-1 font-medium">Score</th>
                  <th className="py-1 font-medium">Rank</th>
                </tr>
              </thead>
              <tbody>
                {diagnostics.wordnetPool.map((candidate) => {
                  const eligible =
                    candidate.exclusion == null ||
                    candidate.exclusion === "suggestion-limit" ||
                    candidate.exclusion === "below-threshold";
                  const thresholdState =
                    candidate.exclusion === "below-threshold"
                      ? "rejected"
                      : candidate.survived
                        ? "accepted"
                        : eligible
                          ? "held"
                          : "ineligible";
                  return (
                    <tr key={`${candidate.origin}-${candidate.surface}`}>
                      <td className="py-0.5">
                        {candidate.surface}
                        <span className="block text-[10px] text-muted-foreground">
                          {candidate.origin}
                          {candidate.model?.method
                            ? ` · ${candidate.model.method}`
                            : ""}
                          {candidate.embeddingAggregation
                            ? ` · embed ${candidate.embeddingAggregation}`
                            : ""}
                          {eligible ? " · eligible" : " · ineligible"}
                          {` · ${thresholdState}`}
                          {candidate.exclusion ? ` · ${candidate.exclusion}` : ""}
                          {candidate.survived ? " · cycling" : ""}
                        </span>
                      </td>
                      <td className="py-0.5">
                        {formatScore(
                          candidate.model?.logProbability ??
                            candidate.model?.comparableScore ??
                            undefined,
                        )}
                      </td>
                      <td className="py-0.5">
                        {formatScore(candidate.baselineScore ?? undefined)}
                      </td>
                      <td className="py-0.5">
                        {formatScore(candidate.prior ?? undefined)}
                      </td>
                      <td className="py-0.5">
                        {formatScore(candidate.freq ?? undefined)}
                      </td>
                      <td className="py-0.5">
                        {formatScore(candidate.embeddingCosine ?? undefined)}
                      </td>
                      <td className="py-0.5">
                        {candidate.antonymSense
                          ? "sense"
                          : candidate.antonymLemma
                            ? "lemma"
                            : "—"}
                      </td>
                      <td className="py-0.5">
                        {formatScore(
                          candidate.usefulnessRaw ??
                            candidate.usefulnessCalibrated ??
                            undefined,
                        )}
                      </td>
                      <td className="py-0.5">
                        {formatScore(candidate.targetTop4 ?? undefined)}
                      </td>
                      <td className="py-0.5">
                        {formatScore(candidate.combinedScore ?? undefined)}
                      </td>
                      <td className="py-0.5">{candidate.finalRank ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-muted-foreground">No scored candidate pool.</p>
        )}
      </Section>
    </div>
  );
}

function CompareTab() {
  const comparison = useThesaurusInspectorStore((s) => s.comparison);
  const comparisonInput = useThesaurusInspectorStore((s) => s.comparisonInput);
  const setComparison = useThesaurusInspectorStore((s) => s.setComparison);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-2 text-xs">
      <p className="text-muted-foreground">
        Comparison uses the original lookup snapshot and runs only when
        requested.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-7 px-2"
        disabled={!comparisonInput || running}
        onClick={async () => {
          if (!comparisonInput) return;
          const requested = comparisonInput;
          setRunning(true);
          setError(null);
          try {
            const dictionary = await loadThesaurusDictionary();
            const result = await compareStrategies(dictionary, requested);
            if (
              useThesaurusInspectorStore.getState().comparisonInput === requested
            ) {
              setComparison(result);
            }
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setRunning(false);
          }
        }}
      >
        {running ? "Comparing…" : "Compare strategies"}
      </Button>
      {error ? <p className="text-destructive">{error}</p> : null}
      {comparison ? (
        <div className="grid gap-2">
          {comparison.rows.map((row) => (
            <article key={row.strategy} className="rounded-md border p-2">
              <p className="font-medium">
                {row.strategy} · {row.durationMs.toFixed(1)} ms
              </p>
              <p>{row.suggestions.join(", ") || "—"}</p>
              {row.fallback ? (
                <p className="text-muted-foreground">
                  Fallback: {row.fallbackReason}
                </p>
              ) : null}
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {row.candidates.slice(0, 8).map((candidate) => (
                  <li key={`${row.strategy}-${candidate.surface}`}>
                    {candidate.rank}. {candidate.surface} · {candidate.origin}
                    {candidate.contextualScore != null
                      ? ` · ${candidate.contextualScore.toFixed(3)}`
                      : ""}
                    {candidate.survived ? " · kept" : " · filtered"}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function EvalTab({
  trace,
  notes,
  preferred,
  exported,
  onNotes,
  onPreferred,
  onExported,
}: {
  trace: LookupTrace | null;
  notes: string;
  preferred: string;
  exported: boolean;
  onNotes: (value: string) => void;
  onPreferred: (value: string) => void;
  onExported: () => void;
}) {
  if (!trace) {
    return (
      <p className="text-xs text-muted-foreground">
        Trigger a lookup before adding an evaluation example.
      </p>
    );
  }

  const buildPayload = () =>
    organicExampleToJsonl(
      organicExampleFromTrace({
        trace,
        notes: notes.trim() || undefined,
        preferredReplacements: preferred
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      }),
    );

  return (
    <div className={`${formSpacing.stack} text-xs`}>
      <p className="text-muted-foreground">
        Export this lookup as an organic evaluation example. Nothing is written
        to disk or sent to a server unless you save the downloaded file.
      </p>
      <p>
        {trace.input.original} [{trace.input.from}, {trace.input.to})
      </p>
      <p className="text-muted-foreground">
        {trace.suggestions.join(", ") || "No suggestions"}
      </p>
      <label className={`block ${formSpacing.tight}`}>
        Preferred replacements
        <Input
          value={preferred}
          onChange={(event) => onPreferred(event.target.value)}
          placeholder="satisfied, pleased"
          className="h-7 text-xs"
        />
      </label>
      <label className={`block ${formSpacing.tight}`}>
        Notes
        <textarea
          value={notes}
          onChange={(event) => onNotes(event.target.value)}
          className="min-h-16 w-full rounded-md border bg-background px-2 py-1"
          placeholder="Why the suggestions were good or poor"
        />
      </label>
      <div className="flex flex-wrap gap-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2"
          onClick={async () => {
            await navigator.clipboard.writeText(buildPayload());
            onExported();
          }}
        >
          {exported ? "Copied" : "Add to evaluation dataset"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2"
          onClick={() => {
            const blob = new Blob([buildPayload()], {
              type: "application/jsonl",
            });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = "thesaurus-eval-organic.jsonl";
            link.click();
            URL.revokeObjectURL(url);
          }}
        >
          Download JSONL
        </Button>
      </div>
    </div>
  );
}

export function ThesaurusInspector() {
  const tracingEnabled = useThesaurusInspectorStore((s) => s.tracingEnabled);
  const consoleLogging = useThesaurusInspectorStore((s) => s.consoleLogging);
  const collapsed = useThesaurusInspectorStore((s) => s.collapsed);
  const width = useThesaurusInspectorStore((s) => s.width);
  const height = useThesaurusInspectorStore((s) => s.height);
  const history = useThesaurusInspectorStore((s) => s.history);
  const selectedLookupId = useThesaurusInspectorStore(
    (s) => s.selectedLookupId,
  );
  const session = useThesaurusInspectorStore((s) => s.session);
  const experiment = useThesaurusInspectorStore((s) => s.experiment);
  const modelStatus = useThesaurusInspectorStore((s) => s.modelStatus);
  const setExperiment = useThesaurusInspectorStore((s) => s.setExperiment);
  const setModelStatus = useThesaurusInspectorStore((s) => s.setModelStatus);
  const setTracingEnabled = useThesaurusInspectorStore(
    (s) => s.setTracingEnabled,
  );
  const setConsoleLogging = useThesaurusInspectorStore(
    (s) => s.setConsoleLogging,
  );
  const setCollapsed = useThesaurusInspectorStore((s) => s.setCollapsed);
  const setSize = useThesaurusInspectorStore((s) => s.setSize);
  const selectLookup = useThesaurusInspectorStore((s) => s.selectLookup);
  const selectLatest = useThesaurusInspectorStore((s) => s.selectLatest);
  const clearHistory = useThesaurusInspectorStore((s) => s.clearHistory);
  const copyReport = useThesaurusInspectorStore((s) => s.copyReport);

  const [tab, setTab] = useState<Tab>("context");
  const [mounted, setMounted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [evalNotes, setEvalNotes] = useState("");
  const [evalPreferred, setEvalPreferred] = useState("");
  const [evalExported, setEvalExported] = useState(false);
  const [evalLookupId, setEvalLookupId] = useState<string | null>(null);
  useEffect(() => {
    if (evalLookupId === selectedLookupId) return;
    setEvalLookupId(selectedLookupId);
    setEvalNotes("");
    setEvalPreferred("");
    setEvalExported(false);
  }, [evalLookupId, selectedLookupId]);
  const resizeRef = useRef<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);

  useEffect(() => {
    setMounted(true);
    setTracingEnabled(true);
    const unsubscribeStatus = subscribeMlmStatus((status) =>
      setModelStatus(status),
    );
    const unsubscribeDiagnostics = registerThesaurusDiagnosticsObserver({
      tracingEnabled: () => useThesaurusInspectorStore.getState().tracingEnabled,
      onLookup: (trace) =>
        useThesaurusInspectorStore.getState().recordLookup(trace),
      onSessionStart: (snapshot) =>
        useThesaurusInspectorStore.getState().recordSessionStart(snapshot),
      onSessionUpdate: (update, event) =>
        useThesaurusInspectorStore
          .getState()
          .recordSessionUpdate(update, event),
      onSessionEvent: (event, warning) =>
        useThesaurusInspectorStore
          .getState()
          .recordSessionEvent(
            event,
            warning
              ? {
                  code: warning.code as Parameters<
                    ReturnType<
                      typeof useThesaurusInspectorStore.getState
                    >["recordSessionEvent"]
                  >[1] extends infer W
                    ? W extends { code: infer C }
                      ? C
                      : never
                    : never,
                  message: warning.message,
                }
              : undefined,
          ),
      onSessionEnd: (reason, unexpected) =>
        useThesaurusInspectorStore.getState().endSession(reason, unexpected),
    });
    return () => {
      unsubscribeDiagnostics();
      unsubscribeStatus();
      setTracingEnabled(false);
    };
  }, [setModelStatus, setTracingEnabled]);

  const trace =
    history.find((item) => item.lookupId === selectedLookupId) ??
    history[0] ??
    null;
  const activeSuggestion = session && !session.ended ? session.preview : null;

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const start = resizeRef.current;
      if (!start) return;
      const nextWidth = Math.min(
        Math.max(320, start.w + (start.x - event.clientX)),
        window.innerWidth - 24,
      );
      const nextHeight = Math.min(
        Math.max(240, start.h + (start.y - event.clientY)),
        window.innerHeight - 24,
      );
      setSize(nextWidth, nextHeight);
    };
    const onUp = () => {
      resizeRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [setSize]);

  if (!mounted) return null;

  const panel = collapsed ? (
    <button
      type="button"
      data-thesaurus-inspector=""
      className="fixed bottom-4 right-4 z-[60] rounded-full border bg-background px-3 py-1.5 text-xs shadow-md"
      onMouseDown={keepEditorFocus}
      onClick={() => setCollapsed(false)}
    >
      Thesaurus inspector
    </button>
  ) : (
    <aside
      className="fixed bottom-4 right-4 z-[60] flex flex-col overflow-hidden rounded-lg border bg-background shadow-lg"
      style={{ width, height }}
      data-thesaurus-inspector=""
      onMouseDown={keepEditorFocus}
    >
      <header className="flex items-center justify-between gap-2 border-b px-2 py-1.5">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium">Thesaurus inspector</p>
          <p className="truncate text-[11px] text-muted-foreground">
            {trace
              ? `${trace.input.original || "lookup"} · ${trace.lookupId}`
              : tracingEnabled
                ? "Waiting for a lookup"
                : "Tracing off"}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={() => setCollapsed(true)}
            aria-label="Collapse inspector"
          >
            <ChevronDown className="h-4 w-4" />
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2"
          onClick={async () => {
            const report = copyReport();
            if (!report) return;
            await navigator.clipboard.writeText(report);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          }}
        >
          <ClipboardCopy className="mr-1 h-3.5 w-3.5" />
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2"
          onClick={clearHistory}
        >
          <Trash2 className="mr-1 h-3.5 w-3.5" />
          Clear
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2"
          onClick={() => setConsoleLogging(!consoleLogging)}
        >
          Console {consoleLogging ? "on" : "off"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2"
          onClick={selectLatest}
        >
          <RotateCcw className="mr-1 h-3.5 w-3.5" />
          Latest
        </Button>
        <Button
          type="button"
          size="sm"
          variant={tracingEnabled ? "secondary" : "outline"}
          className="h-7 px-2"
          onClick={() => setTracingEnabled(!tracingEnabled)}
        >
          Trace {tracingEnabled ? "on" : "off"}
        </Button>
      </div>

      <div className="space-y-1 border-b px-2 py-1.5 text-[11px]">
        <div className="flex flex-wrap gap-1">
          {(
            [
              ["baseline", "Baseline"],
              ["model-only", "Model only"],
              ["hybrid", "Hybrid"],
              ["combined", "Combined"],
            ] as Array<[ThesaurusStrategy, string]>
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={cn(
                "rounded-md border px-2 py-1",
                experiment.strategy === value && "bg-accent font-medium",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                setExperiment(
                  value === "combined"
                    ? { strategy: value, inputStrategy: "concat" }
                    : { strategy: value },
                )
              }
            >
              {label}
            </button>
          ))}
        </div>
        {experiment.strategy === "combined" ? (
          <div className="space-y-1 pt-1">
            <div className="flex flex-wrap items-center gap-1">
              <select
                className="h-7 rounded-md border bg-background px-1"
                value={experiment.rankingMethod}
                onChange={(event) => {
                  const rankingMethod = event.target.value as RankingMethod;
                  setExperiment({
                    rankingMethod,
                    suggestionThreshold: null,
                    contextualValidation: rankingMethod === "lr-target",
                  });
                }}
              >
                {RANKING_METHODS.map((method) => (
                  <option key={method} value={method}>
                    {RANKING_METHOD_LABELS[method]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="rounded-md border px-2 py-1"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setExperiment({ suggestionThreshold: null })}
              >
                Threshold off
              </button>
            </div>
            <label className="flex items-center gap-2 text-muted-foreground">
              Threshold
              <input
                type="range"
                className="w-28"
                min={
                  rankingMethodNeedsNormalizedScale(experiment.rankingMethod)
                    ? 0
                    : -16
                }
                max={
                  rankingMethodNeedsNormalizedScale(experiment.rankingMethod)
                    ? 1
                    : 0
                }
                step={
                  rankingMethodNeedsNormalizedScale(experiment.rankingMethod)
                    ? 0.01
                    : 0.1
                }
                value={
                  experiment.suggestionThreshold ??
                  (rankingMethodNeedsNormalizedScale(experiment.rankingMethod)
                    ? 0
                    : -16)
                }
                onMouseDown={(event) => event.preventDefault()}
                onChange={(event) =>
                  setExperiment({
                    suggestionThreshold: Number(event.target.value),
                  })
                }
              />
              <span>
                {experiment.suggestionThreshold == null
                  ? "off · limit 8"
                  : experiment.suggestionThreshold.toFixed(2)}
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                className={cn(
                  "rounded-md border px-2 py-1",
                  experiment.contextualValidation && "bg-accent font-medium",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() =>
                  setExperiment({
                    strategy: "combined",
                    inputStrategy: "concat",
                    modelId: "distilbert",
                    rankingMethod: experiment.contextualValidation
                      ? "lr-both"
                      : "lr-target",
                    contextualValidation: !experiment.contextualValidation,
                    shortlistSize: 10,
                    suggestionLimit: 3,
                    suggestionThreshold: null,
                  })
                }
              >
                Proposed pipeline {experiment.contextualValidation ? "on" : "off"}
              </button>
              <select
                className="rounded-md border bg-background px-1.5 py-1 text-[11px]"
                aria-label="Validation shortlist size"
                value={experiment.shortlistSize}
                onChange={(event) =>
                  setExperiment({
                    shortlistSize: Number(event.target.value),
                  })
                }
              >
                <option value={3}>K=3</option>
                <option value={5}>K=5</option>
                <option value={8}>K=8</option>
                <option value={10}>K=10</option>
              </select>
              <span className="text-muted-foreground">
                shortlist {experiment.shortlistSize} · limit{" "}
                {experiment.suggestionLimit ?? "adaptive"}
              </span>
            </div>
            <p className="text-muted-foreground">
              Ranking and threshold apply on the next lookup. An active cycling
              list stays unchanged. Learned scores are logistic usefulness
              estimates. Platt parameters are stored, but validation
              calibration currently prefers the uncalibrated estimate. The
              proposed pipeline is development-only and does not change the
              production default.
            </p>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-1">
          {(
            [
              ["mask", "Mask"],
              ["keep", "Keep"],
              ["duplicate", "Duplicate"],
              ["concat", "ConCat"],
            ] as Array<[ExperimentConfig["inputStrategy"], string]>
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={cn(
                "rounded-md border px-2 py-1",
                experiment.inputStrategy === value && "bg-accent font-medium",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setExperiment({ inputStrategy: value })}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1">
          <select
            className="h-7 rounded-md border bg-background px-1"
            value={experiment.modelId}
            onChange={(event) =>
              setExperiment({ modelId: event.target.value as MlmModelId })
            }
          >
            <option value="distilbert">DistilBERT Validator v2</option>
          </select>
          <select
            className="h-7 rounded-md border bg-background px-1"
            value={experiment.backend}
            onChange={(event) =>
              setExperiment({
                backend: event.target.value === "webgpu" ? "webgpu" : "wasm",
              })
            }
          >
            <option value="wasm">WASM</option>
            <option value="webgpu">WebGPU</option>
          </select>
          <select
            className="h-7 rounded-md border bg-background px-1"
            value={experiment.contextWindowTokens ?? ""}
            onChange={(event) =>
              setExperiment({
                contextWindowTokens: event.target.value
                  ? Number(event.target.value)
                  : null,
              })
            }
          >
            <option value="">Full sentence</option>
            <option value="8">±8 tokens</option>
            <option value="16">±16 tokens</option>
            <option value="32">±32 tokens</option>
          </select>
        </div>
        {modelStatus ? (
          <dl className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-muted-foreground">
            <dt>Model</dt>
            <dd>
              {modelStatus.modelLabel} · {modelStatus.version}
            </dd>
            <dt>Quantization</dt>
            <dd>{modelStatus.quantization}</dd>
            <dt>Backend</dt>
            <dd>
              {modelStatus.activeBackend ?? modelStatus.requestedBackend}
              {modelStatus.webgpuSupported ? "" : " · WebGPU unavailable"}
            </dd>
            <dt>Download</dt>
            <dd>{modelStatus.downloadStatus}</dd>
            <dt>Initialization</dt>
            <dd>{modelStatus.initState}</dd>
            <dt>Asset size</dt>
            <dd>
              {modelStatus.assetBytes
                ? `${(modelStatus.assetBytes / 1_000_000).toFixed(1)} MB`
                : "—"}
            </dd>
            <dt>Init / warm-up</dt>
            <dd>
              {modelStatus.initMs != null
                ? `${modelStatus.initMs.toFixed(0)} ms`
                : "—"}
              {" / "}
              {modelStatus.warmupMs != null
                ? `${modelStatus.warmupMs.toFixed(0)} ms`
                : "—"}
            </dd>
            <dt>Inference</dt>
            <dd>{modelStatus.available ? "available" : "unavailable"}</dd>
            <dt>Fallback</dt>
            <dd>
              {modelStatus.fallback
                ? (modelStatus.fallbackReason ?? "yes")
                : "none"}
            </dd>
            <dt>Validator</dt>
            <dd>
              {modelStatus.validatorLoaded
                ? "loaded"
                : experiment.contextualValidation
                  ? "requested, not loaded"
                  : "off"}
            </dd>
            <dt>Cache</dt>
            <dd>{modelStatus.cacheStatus ?? modelStatus.downloadStatus}</dd>
            <dt>Cycling</dt>
            <dd>
              {session?.lastCycleMs != null
                ? `${session.lastCycleMs.toFixed(2)} ms`
                : "—"}
            </dd>
          </dl>
        ) : (
          <p className="text-muted-foreground">
            Model idle. Baseline lookups do not load it.
          </p>
        )}
      </div>

      {history.length > 0 ? (
        <label className="flex items-center gap-2 border-b px-2 py-1.5 text-[11px]">
          History
          <select
            className="h-7 flex-1 rounded-md border bg-background px-1"
            value={selectedLookupId ?? ""}
            onChange={(event) => selectLookup(event.target.value)}
          >
            {history.map((item) => (
              <option key={item.lookupId} value={item.lookupId}>
                {item.input.original} ·{" "}
                {item.suggestions.slice(0, 3).join(", ")}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {trace?.warnings.length ? (
        <ul className="border-b bg-muted/40 px-2 py-1.5 text-[11px]">
          {trace.warnings.map((warning) => (
            <li key={warning.code}>{warning.message}</li>
          ))}
        </ul>
      ) : null}

      <div className="flex gap-1 overflow-x-auto border-b px-2 py-1">
        {TABS.map((item) => (
          <button
            key={item}
            type="button"
            className={cn(
              "rounded-md px-2 py-1 text-[11px] capitalize",
              tab === item ? "bg-accent font-medium" : "text-muted-foreground",
            )}
            onClick={() => setTab(item)}
          >
            {item}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-2">
        {tab === "candidates" ? (
          <p className="mb-2 text-[11px] text-muted-foreground">
            {modelDiagnostics(trace)?.contextualValidation?.performed
              ? "Contextual target-span validation reranked the shortlist."
              : modelDiagnostics(trace)?.contextualValidation?.requested
                ? `Contextual validation was skipped: ${
                    modelDiagnostics(trace)?.contextualValidation?.skipReason ??
                    "the validator was unavailable"
                  }. The displayed list is the first-stage ranking, not the contextual pipeline.`
                : "Contextual validation is off. Enable the proposed pipeline to score target-span similarity."}
          </p>
        ) : null}
        {!trace && tab !== "session" && tab !== "compare" ? (
          <p className="text-xs text-muted-foreground">
            Trigger the thesaurus to capture a lookup trace.
          </p>
        ) : null}
        {trace && tab === "context" ? <ContextTab trace={trace} /> : null}
        {trace && tab === "senses" ? <SensesTab trace={trace} /> : null}
        {trace && tab === "candidates" ? (
          <CandidatesTab trace={trace} activeSuggestion={activeSuggestion} />
        ) : null}
        {trace && tab === "filtering" ? <FilteringTab trace={trace} /> : null}
        {trace && tab === "model" ? <ModelTab trace={trace} /> : null}
        {tab === "compare" ? <CompareTab /> : null}
        {tab === "session" ? <SessionTab session={session} /> : null}
        {tab === "eval" ? (
          <EvalTab
            trace={trace}
            notes={evalNotes}
            preferred={evalPreferred}
            exported={evalExported}
            onNotes={setEvalNotes}
            onPreferred={setEvalPreferred}
            onExported={() => {
              setEvalExported(true);
              window.setTimeout(() => setEvalExported(false), 1200);
            }}
          />
        ) : null}
      </div>

      <button
        type="button"
        aria-label="Resize inspector"
        className="absolute left-0 top-0 h-3 w-3 cursor-nwse-resize"
        onPointerDown={(event) => {
          event.preventDefault();
          resizeRef.current = {
            x: event.clientX,
            y: event.clientY,
            w: width,
            h: height,
          };
        }}
      >
        <ChevronUp className="h-3 w-3 rotate-[-45deg] text-muted-foreground" />
      </button>
    </aside>
  );

  return createPortal(panel, document.body);
}
