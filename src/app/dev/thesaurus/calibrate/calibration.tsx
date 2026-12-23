"use client";

import { useEffect, useMemo, useState } from "react";

import { deriveClassification } from "~/lib/thesaurus/eval/classify";
import { ERROR_CATEGORIES } from "~/lib/thesaurus/eval/schema";

type CalibrationItem = {
  exampleId: string;
  text: string;
  candidate: string;
  stratum: string;
  target: { text: string; from: number; to: number };
};

type DimensionScores = {
  semanticEquivalence: number;
  grammaticalCorrectness: number;
  contextualNaturalness: number;
  registerCompatibility: number;
};

type Classification = "excellent" | "acceptable" | "marginal" | "incorrect";

type HumanJudgment = {
  exampleId: string;
  candidate: string;
  scores: DimensionScores;
  classification: Classification;
  errorCategories: string[];
  explanation: string;
  reviewer: string;
  judgedAt: string;
};

type CalibrationFile = {
  schema?: string;
  items?: CalibrationItem[];
  humanJudgments?: HumanJudgment[];
  notes?: string;
};

const DEFAULT_SCORES: DimensionScores = {
  semanticEquivalence: 3,
  grammaticalCorrectness: 4,
  contextualNaturalness: 3,
  registerCompatibility: 3,
};

const DRAFT_KEY = "chptr.thesaurus.eval.calibration.draft";

const SCORE_FIELDS = [
  ["semanticEquivalence", "Semantic equivalence"],
  ["grammaticalCorrectness", "Grammatical correctness"],
  ["contextualNaturalness", "Contextual naturalness"],
  ["registerCompatibility", "Register compatibility"],
] as const;

export function ThesaurusCalibration() {
  const [items, setItems] = useState<CalibrationItem[]>([]);
  const [judgments, setJudgments] = useState<HumanJudgment[]>([]);
  const [notes, setNotes] = useState<string | null>(null);
  const [scores, setScores] = useState<DimensionScores>(DEFAULT_SCORES);
  const [explanation, setExplanation] = useState("");
  const [errorCategories, setErrorCategories] = useState<string[]>([]);
  const [reviewer, setReviewer] = useState("local-dev");
  const current = items[judgments.length] ?? null;
  const derived = deriveClassification(scores);
  const replaced = useMemo(() => {
    if (!current) return "";
    return (
      current.text.slice(0, current.target.from) +
      current.candidate +
      current.text.slice(current.target.to)
    );
  }, [current]);

  useEffect(() => {
    if (!items.length) return;
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ items, judgments, notes, reviewer }),
    );
  }, [items, judgments, notes, reviewer]);

  const loadCalibration = (parsed: CalibrationFile) => {
    setItems(parsed.items ?? []);
    setJudgments(parsed.humanJudgments ?? []);
    setNotes(parsed.notes ?? null);
    setExplanation("");
    setErrorCategories([]);
    setScores(DEFAULT_SCORES);
  };

  const record = (classification: Classification) => {
    if (!current) return;
    setJudgments((prev) => [
      ...prev,
      {
        exampleId: current.exampleId,
        candidate: current.candidate,
        scores,
        classification,
        errorCategories,
        explanation: explanation.trim(),
        reviewer: reviewer.trim() || "local-dev",
        judgedAt: new Date().toISOString(),
      },
    ]);
    setExplanation("");
    setErrorCategories([]);
    setScores(DEFAULT_SCORES);
  };

  const download = (filename: string, contents: string, type: string) => {
    const blob = new Blob([contents], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">Thesaurus evaluator calibration</h1>
      <p className="text-sm text-muted-foreground">
        Load `data/thesaurus-eval/v1/calibration.json`, review each candidate,
        and download human judgments. These labels stay separate from LLM
        judgments. Record your own classification; the derived rubric label is
        shown only for comparison and is not frozen.
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          type="file"
          accept="application/json"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            loadCalibration(JSON.parse(await file.text()) as CalibrationFile);
          }}
        />
        <button
          type="button"
          className="rounded-md border px-2 py-1 text-sm"
          onClick={() => {
            const raw = window.localStorage.getItem(DRAFT_KEY);
            if (!raw) return;
            const draft = JSON.parse(raw) as {
              items?: CalibrationItem[];
              judgments?: HumanJudgment[];
              notes?: string | null;
              reviewer?: string;
            };
            setItems(draft.items ?? []);
            setJudgments(draft.judgments ?? []);
            setNotes(draft.notes ?? null);
            if (draft.reviewer) setReviewer(draft.reviewer);
          }}
        >
          Restore draft
        </button>
      </div>
      <label className="block max-w-xs space-y-1 text-sm">
        Reviewer
        <input
          className="w-full rounded-md border bg-background px-2 py-1"
          value={reviewer}
          onChange={(event) => setReviewer(event.target.value)}
        />
      </label>
      {notes ? <p className="text-sm text-muted-foreground">{notes}</p> : null}
      {current ? (
        <section className="space-y-3 rounded-lg border p-4 text-sm">
          <p className="text-muted-foreground">
            {judgments.length + 1} / {items.length} · {current.stratum}
          </p>
          <p>{current.text}</p>
          <p>
            Target <strong>{current.target.text}</strong> →{" "}
            <strong>{current.candidate}</strong>
          </p>
          <p className="text-muted-foreground">{replaced}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {SCORE_FIELDS.map(([key, label]) => (
              <label key={key} className="block space-y-1">
                {label}
                <select
                  className="w-full rounded-md border bg-background px-2 py-1"
                  value={scores[key]}
                  onChange={(event) =>
                    setScores((prev) => ({
                      ...prev,
                      [key]: Number(event.target.value),
                    }))
                  }
                >
                  {[0, 1, 2, 3, 4].map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <p>
            Derived rubric classification: <strong>{derived}</strong>
            {derived === "acceptable" && scores.registerCompatibility <= 2
              ? " · register is not required for acceptable"
              : ""}
            {derived === "acceptable" && scores.contextualNaturalness === 2
              ? " · naturalness 2 still counts as acceptable"
              : ""}
          </p>
          <fieldset className="space-y-1">
            <legend>Error categories</legend>
            <div className="flex flex-wrap gap-2">
              {ERROR_CATEGORIES.map((category) => {
                const checked = errorCategories.includes(category);
                return (
                  <label key={category} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setErrorCategories((prev) =>
                          checked
                            ? prev.filter((item) => item !== category)
                            : [...prev, category],
                        )
                      }
                    />
                    {category}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <label className="block space-y-1">
            Explanation
            <textarea
              className="min-h-16 w-full rounded-md border bg-background px-2 py-1"
              value={explanation}
              onChange={(event) => setExplanation(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {(
              ["excellent", "acceptable", "marginal", "incorrect"] as const
            ).map((classification) => (
              <button
                key={classification}
                type="button"
                className="rounded-md border px-2 py-1"
                onClick={() => record(classification)}
              >
                {classification}
              </button>
            ))}
            <button
              type="button"
              className="rounded-md border px-2 py-1"
              disabled={!judgments.length}
              onClick={() => {
                const previous = judgments.at(-1);
                if (!previous) return;
                setJudgments((prev) => prev.slice(0, -1));
                setScores(previous.scores);
                setExplanation(previous.explanation);
                setErrorCategories(previous.errorCategories);
              }}
            >
              Undo last
            </button>
          </div>
        </section>
      ) : items.length ? (
        <p className="text-sm">
          Calibration review complete. Download the judgments before leaving
          this page.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="w-fit rounded-md border px-3 py-1.5 text-sm"
          onClick={() => {
            download(
              "thesaurus-eval-human-judgments.jsonl",
              judgments.map((item) => JSON.stringify(item)).join("\n") +
                (judgments.length ? "\n" : ""),
              "application/jsonl",
            );
          }}
        >
          Download human judgments
        </button>
        <button
          type="button"
          className="w-fit rounded-md border px-3 py-1.5 text-sm"
          disabled={!items.length}
          onClick={() => {
            download(
              "calibration.json",
              JSON.stringify(
                {
                  schema: "chptr.thesaurus.eval.calibration.v1",
                  items,
                  humanJudgments: judgments,
                  notes:
                    notes ??
                    "Human labels stay distinct from LLM judgments.",
                },
                null,
                2,
              ) + "\n",
              "application/json",
            );
          }}
        >
          Download calibration file
        </button>
      </div>
    </main>
  );
}
