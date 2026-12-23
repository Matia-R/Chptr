"use client";

import { useMemo, useState } from "react";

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

export function ThesaurusEvalResults() {
  const [report, setReport] = useState<Report | null>(null);
  const [judgments, setJudgments] = useState<Judgment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rows = useMemo(() => report?.strategies ?? [], [report]);
  const examples = report?.examples ?? [];
  const selected =
    examples.find((example) => example.exampleId === selectedId) ??
    examples[0] ??
    null;
  const selectedJudgments = judgments.filter(
    (item) => item.exampleId === selected?.exampleId,
  );

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">Thesaurus evaluation results</h1>
      <p className="text-sm text-muted-foreground">
        Load a local `report.json` produced by `npm run thesaurus:eval:report`.
        Optionally load `judgments.jsonl` to inspect candidate labels. This view
        does not fetch production documents or run paid evaluation.
      </p>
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
                .map((line) => JSON.parse(line) as Judgment),
            );
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      />
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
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
          {examples.length ? (
            <section className="space-y-3 rounded-lg border p-4 text-sm">
              <label className="block space-y-1">
                Example
                <select
                  className="w-full rounded-md border bg-background px-2 py-1"
                  value={selected?.exampleId ?? ""}
                  onChange={(event) => setSelectedId(event.target.value)}
                >
                  {examples.map((example) => (
                    <option key={example.exampleId} value={example.exampleId}>
                      {example.exampleId} · {example.target.text}
                    </option>
                  ))}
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
                </>
              ) : null}
            </section>
          ) : null}
          {report.notes?.length ? (
            <ul className="list-disc pl-5 text-sm text-muted-foreground">
              {report.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}

function fmt(value: number | null | undefined) {
  return value == null ? "—" : value.toFixed(3);
}
