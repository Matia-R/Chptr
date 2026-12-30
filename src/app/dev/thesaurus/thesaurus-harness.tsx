"use client";

import { useEffect, useMemo, useState } from "react";

import { formSpacing } from "~/lib/form-spacing";
import { formatDiagnosticReport } from "~/lib/thesaurus/diagnostics";
import { loadThesaurusDictionary } from "~/lib/thesaurus/load";
import {
  getThesaurusConfig as getExperimentConfig,
  setThesaurusConfigOverride as setExperimentConfig,
} from "~/lib/thesaurus/mlm/config";
import {
  clearLookupCache,
  lookupThesaurus,
} from "~/lib/thesaurus/mlm/lookup";
import {
  disposeMlmClient,
  ensureMlmReady,
} from "~/lib/thesaurus/mlm/client";
import {
  RANKING_METHOD_LABELS,
  RANKING_METHODS,
  rankingMethodNeedsNormalizedScale,
} from "~/lib/thesaurus/mlm/ranking";
import type {
  MlmBackend,
  MlmModelId,
  ModelLookupDiagnostics,
  RankingMethod,
  ThesaurusStrategy,
} from "~/lib/thesaurus/mlm/types";
import { resolveThesaurusTarget } from "~/lib/thesaurus/target";
import type { LookupTrace } from "~/lib/thesaurus/trace-types";
import type {
  ThesaurusDictionary,
  ThesaurusLookup,
} from "~/lib/thesaurus/types";

const EXAMPLES = [
  { sentence: "She walked to the store.", word: "walked" },
  { sentence: "The ideas were useful.", word: "ideas" },
  { sentence: "A bright student asked a question.", word: "bright" },
  { sentence: "The bright room overlooked the garden.", word: "bright" },
  {
    sentence: "A bright student sat in a bright room.",
    word: "bright",
    occurrence: 0,
  },
  {
    sentence: "A bright student sat in a bright room.",
    word: "bright",
    occurrence: 1,
  },
  {
    sentence:
      "The bright student walked into the classroom and turned on the lights.",
    word: "bright",
  },
  { sentence: "He ran a successful business.", word: "ran" },
  { sentence: "He ran through the park.", word: "ran" },
  { sentence: "He gave her a cold response.", word: "cold" },
  { sentence: "She ordered a cold drink.", word: "cold" },
  { sentence: "She made a difficult decision.", word: "difficult" },
  { sentence: "She said nothing.", word: "said" },
  { sentence: "Beautiful morning light.", word: "Beautiful" },
  { sentence: "I'm happy with the product.", word: "happy" },
  { sentence: "I'm happy to help.", word: "happy" },
  { sentence: "She was a happy child.", word: "happy" },
  { sentence: "It was a happy coincidence.", word: "happy" },
  { sentence: "She ordered a strong coffee.", word: "strong" },
  {
    sentence:
      'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re happy with the product, it\'s too late"',
    word: "happy",
  },
  {
    sentence: "The bright student turned on the bright lights.",
    word: "bright",
    occurrence: 0,
  },
  {
    sentence: "The bright student turned on the bright lights.",
    word: "bright",
    occurrence: 1,
  },
  { sentence: "It was a difficult decision.", word: "difficult" },
  { sentence: "The company experienced rapid growth.", word: "rapid" },
  { sentence: "She felt a profound sense of relief.", word: "profound" },
  { sentence: "They reached an amicable settlement.", word: "amicable" },
  { sentence: "He kicked the bucket last winter.", word: "kicked" },
  {
    sentence: "The committee will table the proposal tomorrow.",
    word: "table",
  },
  { sentence: "Her writing is remarkably lucid.", word: "lucid" },
  { sentence: "The soup was lukewarm and disappointing.", word: "lukewarm" },
];

function caretForExample(example: (typeof EXAMPLES)[number]): number {
  let from = -1;
  const occurrence = example.occurrence ?? 0;
  for (let i = 0; i <= occurrence; i += 1) {
    from = example.sentence.indexOf(example.word, from + 1);
  }
  return from >= 0 ? from : 0;
}

function formatScore(value: number): string {
  return value.toFixed(3);
}

export function ThesaurusHarness() {
  const [dictionary, setDictionary] = useState<ThesaurusDictionary | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [sentence, setSentence] = useState(EXAMPLES[0]!.sentence);
  const [caret, setCaret] = useState(caretForExample(EXAMPLES[0]!));
  const [copied, setCopied] = useState(false);
  const [strategy, setStrategy] = useState<ThesaurusStrategy>(
    getExperimentConfig().strategy,
  );
  const [modelId, setModelId] = useState<MlmModelId>(
    getExperimentConfig().modelId,
  );
  const [backend, setBackend] = useState<MlmBackend>(
    getExperimentConfig().backend,
  );
  const [inputStrategy, setInputStrategy] = useState(
    getExperimentConfig().inputStrategy,
  );
  const [rankingMethod, setRankingMethod] = useState<RankingMethod>(
    getExperimentConfig().rankingMethod,
  );
  const [suggestionThreshold, setSuggestionThreshold] = useState<number | null>(
    getExperimentConfig().suggestionThreshold,
  );
  const [contextualValidation, setContextualValidation] = useState(
    getExperimentConfig().contextualValidation,
  );
  const effectiveRankingMethod = contextualValidation
    ? "lr-target"
    : rankingMethod;
  const [shortlistSize, setShortlistSize] = useState(
    getExperimentConfig().shortlistSize ?? 5,
  );
  const [contextWindowTokens, setContextWindowTokens] = useState<number | null>(
    getExperimentConfig().contextWindowTokens,
  );
  const [lookup, setLookup] = useState<ThesaurusLookup | null>(null);

  useEffect(() => {
    void loadThesaurusDictionary()
      .then((loadedDict) => {
        setDictionary(loadedDict);
        (
          window as unknown as { __chptrThesaurusBench?: unknown }
        ).__chptrThesaurusBench = {
          dictionary: loadedDict,
          lookupThesaurus,
          clearLookupCache,
          ensureMlmReady,
          disposeMlmClient,
          setExperimentConfig,
          getExperimentConfig,
        };
      })
      .catch((err: unknown) => {
        setError(
          err instanceof Error ? err.message : "Failed to load thesaurus",
        );
      });
  }, []);

  const target = useMemo(
    () => resolveThesaurusTarget(sentence, caret, caret),
    [sentence, caret],
  );

  useEffect(() => {
    setExperimentConfig({
      strategy,
      modelId,
      backend,
      inputStrategy: strategy === "combined" ? "concat" : inputStrategy,
      rankingMethod: contextualValidation ? "lr-target" : rankingMethod,
      suggestionThreshold,
      contextualValidation,
      shortlistSize,
      contextWindowTokens,
      suggestionLimit: contextualValidation ? 3 : 8,
    });
  }, [
    strategy,
    modelId,
    backend,
    inputStrategy,
    rankingMethod,
    suggestionThreshold,
    contextualValidation,
    shortlistSize,
    contextWindowTokens,
  ]);

  useEffect(() => {
    if (!dictionary || !target) {
      setLookup(null);
      return;
    }
    let cancelled = false;
    void lookupThesaurus(
      dictionary,
      {
        sentence,
        from: target.from,
        to: target.to,
      },
      {
        tracing: true,
        strategy,
        config: {
          ...getExperimentConfig(),
          strategy,
          modelId,
          backend,
          inputStrategy: strategy === "combined" ? "concat" : inputStrategy,
          rankingMethod: contextualValidation ? "lr-target" : rankingMethod,
          suggestionThreshold,
          contextualValidation,
          shortlistSize,
          contextWindowTokens,
          suggestionLimit: contextualValidation ? 3 : 8,
        },
      },
    ).then((result) => {
      if (!cancelled) setLookup(result);
    });
    return () => {
      cancelled = true;
    };
  }, [
    dictionary,
    sentence,
    target,
    strategy,
    modelId,
    backend,
    inputStrategy,
    rankingMethod,
    suggestionThreshold,
    contextualValidation,
    shortlistSize,
    contextWindowTokens,
  ]);

  const trace: LookupTrace | null = lookup?.trace ?? null;
  const modelDiagnostics =
    trace?.extra.model && typeof trace.extra.model === "object"
      ? (trace.extra.model as ModelLookupDiagnostics)
      : null;

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-5 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold">Thesaurus harness</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Development-only inspector for targeting, sentence context, candidate
          sources, ranking signals, and the shared diagnostic trace. No network
          lookup after the lexical asset loads.
        </p>
      </div>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <label className={`flex flex-col ${formSpacing.tightGap} text-sm`}>
        Sentence
        <textarea
          className="min-h-24 rounded-md border bg-background px-3 py-2"
          value={sentence}
          onChange={(event) => setSentence(event.target.value)}
        />
      </label>

      <label className={`flex flex-col ${formSpacing.tightGap} text-sm`}>
        Caret offset
        <input
          className="rounded-md border bg-background px-3 py-2"
          type="number"
          min={0}
          max={sentence.length}
          value={caret}
          onChange={(event) => setCaret(Number(event.target.value))}
        />
      </label>

      <div className={`flex flex-wrap ${formSpacing.stackGap}`}>
        <select
          className="rounded-md border bg-background px-2 py-1 text-sm"
          value={strategy}
          onChange={(event) =>
            setStrategy(event.target.value as ThesaurusStrategy)
          }
        >
          <option value="baseline">Baseline</option>
          <option value="model-only">Model only</option>
          <option value="hybrid">Hybrid</option>
          <option value="combined">Combined</option>
        </select>
        <select
          className="rounded-md border bg-background px-2 py-1 text-sm"
          value={modelId}
          onChange={(event) => setModelId(event.target.value as MlmModelId)}
        >
          <option value="distilbert">DistilBERT Validator v2</option>
        </select>
        <select
          className="rounded-md border bg-background px-2 py-1 text-sm"
          value={backend}
          onChange={(event) =>
            setBackend(event.target.value === "webgpu" ? "webgpu" : "wasm")
          }
        >
          <option value="wasm">WASM</option>
          <option value="webgpu">WebGPU</option>
        </select>
        <select
          className="rounded-md border bg-background px-2 py-1 text-sm"
          value={inputStrategy}
          onChange={(event) =>
            setInputStrategy(
              event.target.value as typeof inputStrategy,
            )
          }
        >
          <option value="mask">Full mask</option>
          <option value="keep">Keep target</option>
          <option value="duplicate">Duplicate input</option>
          <option value="concat">ConCat</option>
        </select>
        {strategy === "combined" ? (
          <>
            <select
              className="rounded-md border bg-background px-2 py-1 text-sm"
              value={effectiveRankingMethod}
              onChange={(event) => {
                const next = event.target.value as RankingMethod;
                setRankingMethod(next);
                setSuggestionThreshold(null);
                setContextualValidation(next === "lr-target");
              }}
            >
              {RANKING_METHODS.map((method) => (
                <option key={method} value={method}>
                  {RANKING_METHOD_LABELS[method]}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              Threshold
              <input
                type="range"
                min={
                  rankingMethodNeedsNormalizedScale(effectiveRankingMethod)
                    ? 0
                    : -16
                }
                max={
                  rankingMethodNeedsNormalizedScale(effectiveRankingMethod)
                    ? 1
                    : 0
                }
                step={
                  rankingMethodNeedsNormalizedScale(effectiveRankingMethod)
                    ? 0.01
                    : 0.1
                }
                value={
                  suggestionThreshold ??
                  (rankingMethodNeedsNormalizedScale(effectiveRankingMethod)
                    ? 0
                    : -16)
                }
                onChange={(event) =>
                  setSuggestionThreshold(Number(event.target.value))
                }
              />
              <button
                type="button"
                className="rounded-md border px-2 py-1"
                onClick={() => setSuggestionThreshold(null)}
              >
                {suggestionThreshold == null
                  ? `off · limit ${contextualValidation ? 3 : 8}`
                  : suggestionThreshold.toFixed(2)}
              </button>
            </label>
            <select
              className="rounded-md border bg-background px-2 py-1 text-sm"
              aria-label="Validation shortlist size"
              value={shortlistSize}
              onChange={(event) => setShortlistSize(Number(event.target.value))}
            >
              <option value={3}>Shortlist 3</option>
              <option value={5}>Shortlist 5</option>
              <option value={8}>Shortlist 8</option>
              <option value={10}>Shortlist 10</option>
            </select>
            <select
              className="rounded-md border bg-background px-2 py-1 text-sm"
              aria-label="Context window tokens"
              value={contextWindowTokens ?? 0}
              onChange={(event) => {
                const value = Number(event.target.value);
                setContextWindowTokens(value > 0 ? value : null);
              }}
            >
              <option value={0}>Context: Full</option>
              <option value={64}>Context: 64 tok</option>
              <option value={32}>Context: 32 tok</option>
              <option value={16}>Context: 16 tok</option>
            </select>
            <button
              type="button"
              className="rounded-md border px-2 py-1 text-sm"
              onClick={() => {
                const next = !contextualValidation;
                setContextualValidation(next);
                setModelId("distilbert");
                setStrategy("combined");
                setInputStrategy("concat");
                setRankingMethod(next ? "lr-target" : "lr-both");
              }}
            >
              Proposed pipeline {contextualValidation ? "on" : "off"}
            </button>
          </>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map((example) => {
          const label =
            example.occurrence === 1
              ? `${example.sentence} [2nd ${example.word}]`
              : example.sentence;
          return (
            <button
              key={label}
              type="button"
              className="rounded-md border px-2.5 py-1 text-sm"
              onClick={() => {
                setSentence(example.sentence);
                setCaret(caretForExample(example));
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      <section className="rounded-lg border p-4 text-sm">
        <p>
          <span className="text-muted-foreground">Target:</span>{" "}
          {target ? `${target.word} [${target.from}, ${target.to})` : "none"}
        </p>
        <p className="mt-2">
          <span className="text-muted-foreground">Analysis:</span>{" "}
          {lookup?.analysis
            ? `${lookup.analysis.original} → ${lookup.analysis.lemma} (${lookup.analysis.pos}, ${lookup.analysis.form})`
            : "none"}
        </p>
        <p className="mt-2">
          <span className="text-muted-foreground">Synonyms:</span>{" "}
          {lookup?.synonyms.length ? lookup.synonyms.join(", ") : "—"}
        </p>
        {modelDiagnostics ? (
          <p className="mt-2">
            <span className="text-muted-foreground">Strategy:</span>{" "}
            {modelDiagnostics.requestedStrategy} · {modelDiagnostics.inputStrategy}
            {modelDiagnostics.rankingMethod
              ? ` · ${RANKING_METHOD_LABELS[modelDiagnostics.rankingMethod]}`
              : ""}
            {modelDiagnostics.suggestionThreshold != null
              ? ` · threshold ${modelDiagnostics.suggestionThreshold.toFixed(2)}`
              : ""}
            {modelDiagnostics.calibration && modelDiagnostics.calibration !== "none"
              ? ` · ${modelDiagnostics.calibration}`
              : ""}
            {modelDiagnostics.fallback
              ? ` · fallback: ${modelDiagnostics.fallbackReason ?? "baseline"}`
              : ""}
            {modelDiagnostics.strategy !== "baseline"
                ? ` · ${modelDiagnostics.timing.lookupMs.toFixed(1)} ms lookup${
                    modelDiagnostics.model?.activeBackend
                      ? ` · ${modelDiagnostics.model.activeBackend}`
                      : ""
                  }${
                    modelDiagnostics.timing.inferenceMs != null
                      ? ` · ${modelDiagnostics.timing.inferenceMs.toFixed(1)} ms inference`
                      : ""
                  }${
                    modelDiagnostics.timing.semanticMs != null
                      ? ` · ${modelDiagnostics.timing.semanticMs.toFixed(1)} ms features`
                      : ""
                  }${
                    modelDiagnostics.timing.rankingMs != null
                      ? ` · ${modelDiagnostics.timing.rankingMs.toFixed(1)} ms ranking`
                      : ""
                  }${
                    modelDiagnostics.timing.validationMs != null
                      ? ` · ${modelDiagnostics.timing.validationMs.toFixed(1)} ms validation`
                      : ""
                  } · ${modelDiagnostics.wordnetPool.filter((item) => item.survived).length} suggestions`
                : ""}
          </p>
        ) : null}
        {trace ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p className="text-muted-foreground">
              Trace {trace.lookupId} · {trace.durationMs.toFixed(2)} ms · dict v
              {trace.dictionaryVersion}
            </p>
            <button
              type="button"
              className="rounded-md border px-2.5 py-1 text-sm"
              onClick={() => {
                void navigator.clipboard
                  .writeText(formatDiagnosticReport({ trace }))
                  .then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1200);
                  })
                  .catch(() => {
                    setError("Clipboard write failed");
                  });
              }}
            >
              {copied ? "Copied report" : "Copy diagnostic report"}
            </button>
          </div>
        ) : null}
        {trace?.warnings.length ? (
          <ul className="mt-2 list-disc pl-5 text-amber-700">
            {trace.warnings.map((warning) => (
              <li key={warning.code}>{warning.message}</li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <caption className="px-4 py-3 text-left font-medium">
            Extracted context
          </caption>
          <thead className="border-y bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Word</th>
              <th className="px-4 py-2 font-medium">Lemma</th>
              <th className="px-4 py-2 font-medium">POS</th>
              <th className="px-4 py-2 font-medium">Distance</th>
              <th className="px-4 py-2 font-medium">Weight</th>
            </tr>
          </thead>
          <tbody>
            {lookup?.context.length ? (
              lookup.context.map((word, index) => (
                <tr
                  key={`${word.text}-${word.distance}-${index}`}
                  className="border-b last:border-0"
                >
                  <td className="px-4 py-2">{word.text}</td>
                  <td className="px-4 py-2">{word.lemma}</td>
                  <td className="px-4 py-2">{word.pos}</td>
                  <td className="px-4 py-2">{word.distance}</td>
                  <td className="px-4 py-2">{formatScore(word.weight)}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td className="px-4 py-3 text-muted-foreground" colSpan={5}>
                  No contextual content words in this sentence.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {trace ? (
        <section className="rounded-lg border p-4 text-sm">
          <h2 className="font-medium">Neighbours and excluded tokens</h2>
          <p className="mt-2 text-muted-foreground">
            {trace.neighbors
              .map(
                (neighbor) =>
                  `${neighbor.side} ${neighbor.text}${
                    neighbor.lemma ? ` (${neighbor.lemma})` : ""
                  }`,
              )
              .join(" · ") || "No neighbouring tokens."}
          </p>
          <p className="mt-2 text-muted-foreground">
            Excluded:{" "}
            {trace.excludedContext
              .map((token) => `${token.text} [${token.reason}]`)
              .join(", ") || "none"}
          </p>
        </section>
      ) : null}

      {trace ? (
        <section className="rounded-lg border p-4 text-sm">
          <h2 className="font-medium">WordNet senses</h2>
          <ul className="mt-2 space-y-2">
            {trace.senses.map((sense) => (
              <li key={sense.senseId}>
                <p className="font-medium">{sense.senseId}</p>
                <p>{sense.definition ?? sense.keywords.join(", ")}</p>
                <p className="text-muted-foreground">
                  prior {formatScore(sense.prior)} · overlap{" "}
                  {formatScore(sense.overlap)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <caption className="px-4 py-3 text-left font-medium">
            Ranked candidates
            <span className="mt-1 block text-xs font-normal text-muted-foreground">
              Enable the proposed pipeline to rerank a top-10 shortlist with
              contextual target-span validation. NLI remains offline-only.
              {modelDiagnostics?.contextualValidation?.performed
                ? ` Validation ran on ${modelDiagnostics.contextualValidation.sequences ?? 0} sequences in ${modelDiagnostics.timing.validationMs?.toFixed(1) ?? "—"} ms.`
                : modelDiagnostics?.contextualValidation?.skipReason
                  ? ` Validation skipped: ${modelDiagnostics.contextualValidation.skipReason}`
                  : ""}
            </span>
          </caption>
          <thead className="border-y bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Lemma</th>
              <th className="px-4 py-2 font-medium">Source</th>
              <th className="px-4 py-2 font-medium">Sense</th>
              <th className="px-4 py-2 font-medium">Freq</th>
              <th className="px-4 py-2 font-medium">Overlap</th>
              <th className="px-4 py-2 font-medium">Prior</th>
              <th className="px-4 py-2 font-medium">Closeness</th>
              <th className="px-4 py-2 font-medium">Generic</th>
              <th className="px-4 py-2 font-medium">Source penalty</th>
              <th className="px-4 py-2 font-medium">Score</th>
              <th className="px-4 py-2 font-medium">Cycling</th>
            </tr>
          </thead>
          <tbody>
            {trace?.candidates.length ? (
              trace.candidates.map((candidate) => (
                <tr key={candidate.lemma} className="border-b last:border-0">
                  <td className="px-4 py-2">
                    {candidate.rank}. {candidate.lemma}
                  </td>
                  <td className="px-4 py-2">{candidate.provenance.source}</td>
                  <td className="px-4 py-2">
                    {candidate.provenance.destinationSenseId}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.breakdown.signals.freq)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.breakdown.signals.overlap)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.breakdown.signals.prior)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.breakdown.signals.closeness)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.breakdown.signals.genericPenalty)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.breakdown.signals.sourcePenalty)}
                  </td>
                  <td className="px-4 py-2">{formatScore(candidate.score)}</td>
                  <td className="px-4 py-2">
                    {candidate.inCyclingList ? "yes" : "no"}
                  </td>
                </tr>
              ))
            ) : lookup?.ranked.length ? (
              lookup.ranked.slice(0, 16).map((candidate) => (
                <tr key={candidate.lemma} className="border-b last:border-0">
                  <td className="px-4 py-2">{candidate.lemma}</td>
                  <td className="px-4 py-2">{candidate.source}</td>
                  <td className="px-4 py-2">{candidate.senseId}</td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.signals.freq)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.signals.overlap)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.signals.prior)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.signals.closeness)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.signals.genericPenalty)}
                  </td>
                  <td className="px-4 py-2">
                    {formatScore(candidate.signals.sourcePenalty)}
                  </td>
                  <td className="px-4 py-2">{formatScore(candidate.score)}</td>
                  <td className="px-4 py-2">—</td>
                </tr>
              ))
            ) : (
              <tr>
                <td className="px-4 py-3 text-muted-foreground" colSpan={11}>
                  No ranked candidates for this target.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {modelDiagnostics?.wordnetPool.length ? (
        <section className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <caption className="px-4 py-3 text-left font-medium">
              Combined candidate pool
            </caption>
            <thead className="border-y bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">Candidate</th>
                <th className="px-4 py-2 font-medium">Origin</th>
                <th className="px-4 py-2 font-medium">Cosine</th>
                <th className="px-4 py-2 font-medium">Antonym</th>
                <th className="px-4 py-2 font-medium">First stage</th>
                <th className="px-4 py-2 font-medium">Target last</th>
                <th className="px-4 py-2 font-medium">Target top-4</th>
                <th className="px-4 py-2 font-medium">Usefulness</th>
                <th className="px-4 py-2 font-medium">Score</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {[
                ...modelDiagnostics.wordnetPool.slice(0, 24),
                ...modelDiagnostics.wordnetPool
                  .slice(24)
                  .filter((candidate) =>
                    Boolean(candidate.antonymSense ?? candidate.antonymLemma),
                  ),
              ].map((candidate) => {
                const eligible =
                  candidate.exclusion == null ||
                  candidate.exclusion === "suggestion-limit" ||
                  candidate.exclusion === "below-threshold";
                return (
                  <tr
                    key={`${candidate.origin}-${candidate.surface}`}
                    className="border-b last:border-0"
                  >
                    <td className="px-4 py-2">{candidate.surface}</td>
                    <td className="px-4 py-2">{candidate.origin}</td>
                    <td className="px-4 py-2">
                      {candidate.embeddingCosine == null
                        ? "—"
                        : formatScore(candidate.embeddingCosine)}
                    </td>
                    <td className="px-4 py-2">
                      {candidate.antonymSense
                        ? "sense"
                        : candidate.antonymLemma
                          ? "lemma"
                          : "—"}
                    </td>
                    <td className="px-4 py-2">
                      {candidate.firstStageScore == null
                        ? "—"
                        : formatScore(candidate.firstStageScore)}
                    </td>
                    <td className="px-4 py-2">
                      {candidate.targetLast == null
                        ? "—"
                        : formatScore(candidate.targetLast)}
                    </td>
                    <td className="px-4 py-2">
                      {candidate.targetTop4 == null
                        ? "—"
                        : formatScore(candidate.targetTop4)}
                    </td>
                    <td className="px-4 py-2">
                      {candidate.usefulnessRaw == null
                        ? "—"
                        : formatScore(candidate.usefulnessRaw)}
                    </td>
                    <td className="px-4 py-2">
                      {candidate.combinedScore == null
                        ? "—"
                        : formatScore(candidate.combinedScore)}
                    </td>
                    <td className="px-4 py-2">
                      {eligible ? "eligible" : "ineligible"}
                      {candidate.exclusion === "below-threshold"
                        ? " · rejected"
                        : candidate.survived
                          ? " · accepted"
                          : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : null}

      {trace?.filtering.length ? (
        <section className="rounded-lg border p-4 text-sm">
          <h2 className="font-medium">Runtime filtering</h2>
          <ul className="mt-2 space-y-1">
            {trace.filtering.map((item, index) => (
              <li key={`${item.lemma}-${index}`}>
                {item.lemma}
                {item.inflected ? ` → ${item.inflected}` : ""} [{item.reason}]
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
