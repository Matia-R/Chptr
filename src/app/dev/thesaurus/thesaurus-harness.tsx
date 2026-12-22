"use client";

import { useEffect, useMemo, useState } from "react";

import { lookupSynonyms } from "~/lib/thesaurus/engine";
import { loadThesaurusDictionary } from "~/lib/thesaurus/load";
import { resolveThesaurusTarget } from "~/lib/thesaurus/target";
import type {
  ThesaurusDictionary,
  ThesaurusLookup,
} from "~/lib/thesaurus/types";

const EXAMPLES = [
  "She walked to the store.",
  "The ideas were useful.",
  "A bright student sat in a bright room.",
  "She said nothing.",
  "Beautiful morning light.",
];

export function ThesaurusHarness() {
  const [dictionary, setDictionary] = useState<ThesaurusDictionary | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [sentence, setSentence] = useState(EXAMPLES[0]!);
  const [caret, setCaret] = useState(6);

  useEffect(() => {
    void loadThesaurusDictionary()
      .then(setDictionary)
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

  const lookup: ThesaurusLookup | null = useMemo(() => {
    if (!dictionary || !target) return null;
    return lookupSynonyms(dictionary, {
      sentence,
      from: target.from,
      to: target.to,
    });
  }, [dictionary, sentence, target]);

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-5 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold">Thesaurus harness</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Development-only inspector for targeting, analysis, and ranked
          synonyms. No network lookup after the lexical asset loads.
        </p>
      </div>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <label className="flex flex-col gap-1.5 text-sm">
        Sentence
        <textarea
          className="min-h-24 rounded-md border bg-background px-3 py-2"
          value={sentence}
          onChange={(event) => setSentence(event.target.value)}
        />
      </label>

      <label className="flex flex-col gap-1.5 text-sm">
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

      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            className="rounded-md border px-2.5 py-1 text-sm"
            onClick={() => {
              setSentence(example);
              setCaret(Math.min(6, example.length));
            }}
          >
            {example}
          </button>
        ))}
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
          <span className="text-muted-foreground">Context:</span>{" "}
          {lookup?.context.length ? lookup.context.join(", ") : "—"}
        </p>
        <p className="mt-2">
          <span className="text-muted-foreground">Synonyms:</span>{" "}
          {lookup?.synonyms.length ? lookup.synonyms.join(", ") : "—"}
        </p>
      </section>
    </main>
  );
}
