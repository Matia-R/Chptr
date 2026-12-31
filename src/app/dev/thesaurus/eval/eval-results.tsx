"use client";

import { useMemo, useState } from "react";

import { formSpacing } from "~/lib/form-spacing";

type Report = {
  datasetVersion?: string;
  partition?: string;
  strategies?: Array<{
    strategy: string;
    modelId: string | null;
    metrics: {
      examples: number;
      referenceRecall: number | null;
      coverage: { rate: number | null };
      usefulCoverage?: { rate: number | null };
      abstention?: { rate: number | null };
      appropriateAbstention?: { rate: number | null };
      top1Useful?: { rate: number | null };
      top3Success: { rate: number | null };
      precisionAt3?: number | null;
      cyclingPrecision: number | null;
      incorrectSuggestionRate?: number | null;
      severeSemanticErrorRate?: number | null;
    };
  }>;
  examples?: Array<{
    exampleId: string;
    text: string;
    target: { text: string; from: number; to: number };
    references: string[];
    strategies: Record<string, { suggestions: string[]; lookupMs: number }>;
  }>;
  notes?: string[];
};

type Judgment = {
  exampleId: string;
  candidate: string;
  derivedClassification?: string;
  classification?: string;
  explanation?: string;
};

type Diagnostic = {
  completeness?: {
    uniqueEligible?: { total: number; judged: number; unjudged: number };
    references?: { total: number; judged: number; unjudged: number };
  };
  performance?: Record<
    string,
    Record<
      string,
      {
        top1UsefulUnconditional?: { rate: number | null };
        top3SuccessUnconditional?: { rate: number | null };
        usefulCoverageUnconditional?: { rate: number | null };
        precision?: number | null;
        abstention?: { rate: number | null };
      }
    >
  >;
  retrieval?: Record<
    string,
    {
      usefulCoverage?: { rate: number | null };
      averageUsefulCandidates?: number | null;
      distribution?: Record<string, number>;
    }
  >;
  failures?: Record<
    string,
    { primary?: Record<string, number>; tags?: Record<string, number> }
  >;
  recommendation?: { priorities?: string[]; caveat?: string };
  notes?: string[];
  examples?: Array<{ exampleId: string }>;
};

type DiagnosticExample = {
  exampleId: string;
  text: string;
  target: { text: string; from: number; to: number };
  references: string[];
  unionOracle?: string[];
  strategies: Record<
    string,
    {
      suggestions: string[];
      oracles?: Record<string, string[]>;
      failure?: { primary?: string; tags?: string[]; observed?: string[] };
      pool?: Array<{
        surface: string;
        source?: string;
        relationship?: string;
        path?: string[];
        combinedScore?: number | null;
        comparableScore?: number | null;
        lexicalConfidence?: number | null;
        prior?: number | null;
        freq?: number | null;
        scoringMethod?: string | null;
        exclusion?: string | null;
        judgment?: {
          derivedClassification?: string;
          explanation?: string;
        } | null;
      }>;
    }
  >;
};

export function ThesaurusEvalResults() {
  const [report, setReport] = useState<Report | null>(null);
  const [judgments, setJudgments] = useState<Judgment[]>([]);
  const [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null);
  const [diagnosticExamples, setDiagnosticExamples] = useState<
    DiagnosticExample[]
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rows = useMemo(() => report?.strategies ?? [], [report]);
  const examples = report?.examples ?? [];
  const diagnosticExample =
    diagnosticExamples.find((example) => example.exampleId === selectedId) ??
    (!selectedId ? (diagnosticExamples[0] ?? null) : null);
  const reportExample =
    examples.find((example) => example.exampleId === selectedId) ??
    (!selectedId ? (examples[0] ?? null) : null);
  const selected =
    reportExample ??
    (diagnosticExample
      ? {
          exampleId: diagnosticExample.exampleId,
          text: diagnosticExample.text,
          target: diagnosticExample.target,
          references: diagnosticExample.references,
          strategies: Object.fromEntries(
            Object.entries(diagnosticExample.strategies).map(
              ([strategy, row]) => [
                strategy,
                { suggestions: row.suggestions, lookupMs: 0 },
              ],
            ),
          ),
        }
      : null);
  const selectedJudgments = judgments.filter(
    (item) => item.exampleId === selected?.exampleId,
  );

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">Thesaurus evaluation results</h1>
      <p className="text-sm text-muted-foreground">
        Load a local `report.json` produced by `npm run thesaurus:eval:report`.
        Optionally load `judgments.jsonl`, `diagnostic.json`, and
        `diagnostic-examples.jsonl`. This view does not fetch production
        documents or run paid evaluation.
      </p>
      <label className={`block ${formSpacing.tight} text-sm`}>
        Evaluation report
        <input
          type="file"
          accept="application/json"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            try {
              const parsed = JSON.parse(await file.text()) as Report;
              setReport(parsed);
              setSelectedId(parsed.examples?.[0]?.exampleId ?? null);
              setError(null);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        />
      </label>
      <label className={`block ${formSpacing.tight} text-sm`}>
        Judgments
        <input
          type="file"
          accept="application/jsonl,.jsonl,application/json"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            try {
              const text = await file.text();
              setJudgments(
                text
                  .split("\n")
                  .map((line) => line.trim())
                  .filter(Boolean)
                  .map((line) => {
                    const row = JSON.parse(line) as
                      | Judgment
                      | { judgment?: Judgment };
                    return "judgment" in row && row.judgment
                      ? row.judgment
                      : (row as Judgment);
                  }),
              );
              setError(null);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        />
      </label>
      <label className={`block ${formSpacing.tight} text-sm`}>
        Diagnostic report
        <input
          type="file"
          accept="application/json"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            try {
              const parsed = JSON.parse(await file.text()) as Diagnostic;
              setDiagnostic(parsed);
              setSelectedId(
                (current) => current ?? parsed.examples?.[0]?.exampleId ?? null,
              );
              setError(null);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        />
      </label>
      <label className={`block ${formSpacing.tight} text-sm`}>
        Diagnostic examples
        <input
          type="file"
          accept="application/jsonl,.jsonl,application/json"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            try {
              const text = await file.text();
              const rows = text
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean)
                .map((line) => JSON.parse(line) as DiagnosticExample);
              setDiagnosticExamples(rows);
              setSelectedId((current) => {
                const options = report?.examples?.length
                  ? report.examples
                  : rows;
                if (
                  current &&
                  options.some((example) => example.exampleId === current)
                ) {
                  return current;
                }
                return options[0]?.exampleId ?? null;
              });
              setError(null);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        />
      </label>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {diagnostic ? (
        <section className="space-y-3 rounded-lg border p-4 text-sm">
          <h2 className="font-medium">Architecture diagnostic</h2>
          <p>
            Eligible judgments:{" "}
            {diagnostic.completeness?.uniqueEligible?.judged ?? "—"}/
            {diagnostic.completeness?.uniqueEligible?.total ?? "—"} · unjudged{" "}
            {diagnostic.completeness?.uniqueEligible?.unjudged ?? "—"}
            {diagnostic.completeness?.references
              ? ` · references ${diagnostic.completeness.references.judged}/${diagnostic.completeness.references.total}`
              : ""}
          </p>
          <p className="text-muted-foreground">
            Oracle rows are theoretical ceilings. Judgments used by those
            ceilings are unavailable during production inference.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th className="py-1">Strategy</th>
                  <th>Variant</th>
                  <th>Top-1 useful</th>
                  <th>Top-3 success</th>
                  <th>Useful coverage</th>
                  <th>Precision</th>
                  <th>Abstention</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(diagnostic.performance ?? {}).flatMap(
                  ([strategy, variants]) =>
                    Object.entries(variants).map(([variant, metrics]) => (
                      <tr key={`${strategy}:${variant}`} className="border-t">
                        <td className="py-1">{strategy}</td>
                        <td>{variant}</td>
                        <td>{fmt(metrics.top1UsefulUnconditional?.rate)}</td>
                        <td>{fmt(metrics.top3SuccessUnconditional?.rate)}</td>
                        <td>{fmt(metrics.usefulCoverageUnconditional?.rate)}</td>
                        <td>{fmt(metrics.precision)}</td>
                        <td>{fmt(metrics.abstention?.rate)}</td>
                      </tr>
                    )),
                )}
              </tbody>
            </table>
          </div>
          {diagnostic.retrieval ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th className="py-1">Strategy</th>
                    <th>Pool coverage</th>
                    <th>Avg useful</th>
                    <th>0</th>
                    <th>1</th>
                    <th>2</th>
                    <th>3</th>
                    <th>4+</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(diagnostic.retrieval).map(
                    ([strategy, row]) => (
                      <tr key={`retrieval:${strategy}`} className="border-t">
                        <td className="py-1">{strategy}</td>
                        <td>{fmt(row.usefulCoverage?.rate)}</td>
                        <td>{fmt(row.averageUsefulCandidates)}</td>
                        <td>{row.distribution?.["0"] ?? "—"}</td>
                        <td>{row.distribution?.["1"] ?? "—"}</td>
                        <td>{row.distribution?.["2"] ?? "—"}</td>
                        <td>{row.distribution?.["3"] ?? "—"}</td>
                        <td>{row.distribution?.["4+"] ?? "—"}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          ) : null}
          {diagnostic.failures ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th className="py-1">Strategy</th>
                    <th>Retrieval</th>
                    <th>Selection</th>
                    <th>Ranking</th>
                    <th>Filtering</th>
                    <th>Abstention tags</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(diagnostic.failures).map(
                    ([strategy, row]) => (
                      <tr key={`failure:${strategy}`} className="border-t">
                        <td className="py-1">{strategy}</td>
                        <td>{row.primary?.retrieval ?? 0}</td>
                        <td>{row.primary?.selection ?? 0}</td>
                        <td>{row.primary?.ranking ?? 0}</td>
                        <td>{row.primary?.filtering ?? 0}</td>
                        <td>{row.tags?.abstention ?? 0}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          ) : null}
          {diagnostic.recommendation?.priorities?.length ? (
            <ul className="list-disc pl-5">
              {diagnostic.recommendation.priorities.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : null}
          {diagnostic.notes?.length ? (
            <ul className="list-disc pl-5 text-muted-foreground">
              {diagnostic.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      {report ? (
        <section className="space-y-3">
          <p className="text-sm">
            Dataset {report.datasetVersion} · partition {report.partition}
          </p>
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className="py-1">Strategy</th>
                <th>Model</th>
                <th>Examples</th>
                <th>Top-1 useful</th>
                <th>Top-3 success</th>
                <th>Precision@3</th>
                <th>Cycling precision</th>
                <th>Incorrect</th>
                <th>Severe semantic</th>
                <th>Useful coverage</th>
                <th>Abstention</th>
                <th>Appropriate abstention</th>
                <th>Coverage</th>
                <th>Reference recall</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.strategy} className="border-t">
                  <td className="py-1">{row.strategy}</td>
                  <td>{row.modelId ?? "—"}</td>
                  <td>{row.metrics.examples}</td>
                  <td>{fmt(row.metrics.top1Useful?.rate)}</td>
                  <td>{fmt(row.metrics.top3Success.rate)}</td>
                  <td>{fmt(row.metrics.precisionAt3)}</td>
                  <td>{fmt(row.metrics.cyclingPrecision)}</td>
                  <td>{fmt(row.metrics.incorrectSuggestionRate)}</td>
                  <td>{fmt(row.metrics.severeSemanticErrorRate)}</td>
                  <td>{fmt(row.metrics.usefulCoverage?.rate)}</td>
                  <td>{fmt(row.metrics.abstention?.rate)}</td>
                  <td>{fmt(row.metrics.appropriateAbstention?.rate)}</td>
                  <td>{fmt(row.metrics.coverage.rate)}</td>
                  <td>{fmt(row.metrics.referenceRecall)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      ) : null}
      {examples.length || diagnosticExamples.length ? (
            <section className="space-y-3 rounded-lg border p-4 text-sm">
              <label className={`block ${formSpacing.tight}`}>
                Example
                <select
                  className="w-full rounded-md border bg-background px-2 py-1"
                  value={selected?.exampleId ?? ""}
                  onChange={(event) => setSelectedId(event.target.value)}
                >
                  {(examples.length ? examples : diagnosticExamples).map(
                    (example) => (
                      <option key={example.exampleId} value={example.exampleId}>
                        {example.exampleId} · {example.target.text}
                      </option>
                    ),
                  )}
                </select>
              </label>
              {selected ? (
                <>
                  <p>
                    {selected.text.slice(0, selected.target.from)}
                    <mark>{selected.target.text}</mark>
                    {selected.text.slice(selected.target.to)}
                  </p>
                  <p className="text-muted-foreground">
                    References: {selected.references.join(", ") || "none"}
                  </p>
                  <div className="grid gap-3 md:grid-cols-2">
                    {Object.entries(selected.strategies).map(
                      ([strategy, row]) => (
                        <div key={strategy} className="rounded-md border p-2">
                          <p className="font-medium">{strategy}</p>
                          <p>{row.suggestions.join(", ") || "No suggestions"}</p>
                          <p className="text-muted-foreground">
                            {row.lookupMs.toFixed(1)} ms
                          </p>
                        </div>
                      ),
                    )}
                  </div>
                  {selectedJudgments.length ? (
                    <ul className="space-y-1 text-muted-foreground">
                      {selectedJudgments.map((judgment) => (
                        <li key={`${judgment.exampleId}:${judgment.candidate}`}>
                          {judgment.candidate}:{" "}
                          {judgment.derivedClassification ??
                            judgment.classification}
                          {judgment.explanation
                            ? ` — ${judgment.explanation}`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {diagnosticExample ? (
                    <div className="space-y-3">
                      <p className="text-muted-foreground">
                        Union-pool oracle:{" "}
                        {diagnosticExample.unionOracle?.join(", ") ?? "none"}
                      </p>
                      {Object.entries(diagnosticExample.strategies).map(
                        ([strategy, row]) => (
                          <div
                            key={`diag:${strategy}`}
                            className="rounded-md border p-2"
                          >
                            <p className="font-medium">{strategy}</p>
                            <p>
                              Failure: {row.failure?.primary ?? "—"}
                              {row.failure?.tags?.length
                                ? ` · ${row.failure.tags.join(", ")}`
                                : ""}
                            </p>
                            <p>
                              Final-list oracle:{" "}
                              {row.oracles?.["final-list-rank"]?.join(", ") ??
                                "none"}
                            </p>
                            <p>
                              Full-pool oracle:{" "}
                              {row.oracles?.["full-pool-rank"]?.join(", ") ??
                                "none"}
                            </p>
                            <p>
                              Filtered oracle:{" "}
                              {row.oracles?.["full-pool-rank-filter"]?.join(
                                ", ",
                              ) ?? "none"}
                            </p>
                            {row.pool?.length ? (
                              <ul className="mt-2 space-y-1 text-muted-foreground">
                                {row.pool.map((candidate) => (
                                  <li key={`${strategy}:${candidate.surface}`}>
                                    {candidate.surface}:{" "}
                                    {candidate.judgment
                                      ?.derivedClassification ?? "unjudged"}
                                    {candidate.relationship || candidate.source
                                      ? ` · ${candidate.relationship ?? candidate.source}`
                                      : ""}
                                    {candidate.path?.length
                                      ? ` · ${candidate.path.join(" → ")}`
                                      : ""}
                                    {candidate.combinedScore != null
                                      ? ` · score ${candidate.combinedScore.toFixed(3)}`
                                      : ""}
                                    {candidate.comparableScore != null
                                      ? ` · contextual ${candidate.comparableScore.toFixed(3)}`
                                      : ""}
                                    {candidate.lexicalConfidence != null
                                      ? ` · lex ${candidate.lexicalConfidence.toFixed(3)}`
                                      : ""}
                                    {candidate.prior != null
                                      ? ` · prior ${candidate.prior.toFixed(3)}`
                                      : ""}
                                    {candidate.freq != null
                                      ? ` · freq ${candidate.freq.toFixed(3)}`
                                      : ""}
                                    {candidate.scoringMethod
                                      ? ` · ${candidate.scoringMethod}`
                                      : ""}
                                    {candidate.exclusion
                                      ? ` · ${candidate.exclusion}`
                                      : ""}
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                          </div>
                        ),
                      )}
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="text-muted-foreground">
                  Diagnostics for the selected example are unavailable.
                </p>
              )}
            </section>
          ) : null}
      {report?.notes?.length ? (
        <ul className="list-disc pl-5 text-sm text-muted-foreground">
          {report.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
    </main>
  );
}

function fmt(value: number | null | undefined) {
  return value == null ? "—" : value.toFixed(3);
}
