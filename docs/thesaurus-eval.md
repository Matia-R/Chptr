# Thesaurus evaluation

This directory documents the offline evaluation workflow for Chptr's inline thesaurus. Production ranking, filtering, and editor lookups are unchanged by these tools.

## Offset convention

Evaluation examples use JavaScript string offsets, the same UTF-16 code-unit indexes used by the editor. `text.slice(target.from, target.to)` must equal `target.text`. Intervals are half-open.

## Dataset mix

The default `v1` snapshot combines:

- SWORDS v1.1 human-annotated lexical substitution examples
- Curated coverage examples for linguistic categories that SWORDS does not label
- LLM-generated examples targeting the same categories, when generation is available
- Organic examples added incrementally from the development inspector
- A separate regression suite containing the original 22 historical examples

Held-out `test` examples must not be used to tune ranking weights or filtering thresholds.

The current `v1` membership keeps overlapping-context groups in one partition. Relative to the earlier `v1` split, 233 examples moved into `test`: 158 from `train` and 75 from `validation`. Partition counts stayed 862 / 287 / 288, but membership changed, so previously documented `v1` validation results describe the earlier split. Keep the regrouped assignments. Refit rankers on the current `train` partition and reselect on the current `validation` partition before any held-out test run.

## Commands

```bash
# Import SWORDS, and optionally CoInCo / local SemEval files
npm run thesaurus:eval:import
npm run thesaurus:eval:import -- --coinco --coinco-limit 200

# Generate targeted examples. Use --dry-run to inspect batches without API calls.
npm run thesaurus:eval:generate -- --dry-run
npm run thesaurus:eval:generate -- --count 640

# Validate, partition, and write a versioned snapshot
npm run thesaurus:eval:prepare

# Run the real thesaurus pipeline and persist candidate-level results
npm run thesaurus:eval:run -- --partition regression --strategies baseline,distilbert-hybrid
npm run thesaurus:eval:run -- --partition validation --max-examples 40

# Estimate or run optional Gemini judging. Paid calls require --approve-paid and --max-budget.
npm run thesaurus:eval:judge -- --run .cache/thesaurus-eval/runs/<run-id> --partition validation --dry-run
npm run thesaurus:eval:judge -- --run .cache/thesaurus-eval/runs/<run-id> --partition validation --approve-paid --max-budget 1

# Export blinded batches for agent judging, then import the JSONL judgments.
npm run thesaurus:eval:judge:export -- --run .cache/thesaurus-eval/runs/<run-id> --partition validation --example-ids id1,id2
npm run thesaurus:eval:judge:export -- --run .cache/thesaurus-eval/runs/<run-id> --partition validation --eligible-pool --out .cache/thesaurus-eval/runs/<run-id>/oracle-judge
npm run thesaurus:eval:judge:import -- --run .cache/thesaurus-eval/runs/<run-id>
npm run thesaurus:eval:report -- --run .cache/thesaurus-eval/runs/<run-id> --partition validation --example-ids id1,id2

# Reports, offline reranking, and calibration
npm run thesaurus:eval:report -- --run .cache/thesaurus-eval/runs/<run-id> --partition validation
npm run thesaurus:eval:rerank -- --run .cache/thesaurus-eval/runs/<run-id> --weights contextual=0.7,lexical=0.14,prior=0.08,freq=0.08
npm run thesaurus:eval:calibrate
npm run thesaurus:eval:diagnose -- --run .cache/thesaurus-eval/runs/<run-id> --partition validation
npm run thesaurus:eval:run -- --partition validation --strategies distilbert-concat-combined --run-id validation-combined-ranking
npm run thesaurus:eval:run -- --partition train --strategies distilbert-concat-combined --run-id train-combined-ranking
npm run thesaurus:eval:ranking -- --partition validation --run .cache/thesaurus-eval/runs/validation-combined-ranking
npm run thesaurus:eval:ranking -- --partition train --run .cache/thesaurus-eval/runs/train-combined-ranking --fit 0

# Semantic similarity, antonym evidence, and learned ranking
python3 scripts/extract-distilbert-embeddings.py
npm run thesaurus:antonyms
npm run thesaurus:eval:learned -- --partition validation
node --experimental-strip-types scripts/thesaurus-eval/semantic-latency.mjs

# Target-aware generation experiment. Input strategy is part of the strategy id.
npm run thesaurus:eval:run -- --partition validation --run-id validation-input-strategy --strategies baseline,distilbert-mask-model-only,distilbert-keep-model-only,distilbert-duplicate-model-only,distilbert-concat-model-only,bert-mini-mask-model-only,bert-mini-keep-model-only,bert-mini-duplicate-model-only,bert-mini-concat-model-only
npm run thesaurus:eval:judge:import -- --run .cache/thesaurus-eval/runs/validation-input-strategy --export .cache/thesaurus-eval/runs/validation-input-strategy/oracle-judge-rerun
node --experimental-strip-types scripts/thesaurus-eval/input-strategy-report.mjs --run .cache/thesaurus-eval/runs/validation-input-strategy
```

Interrupted generation, thesaurus runs, and judging resume from checkpoints and caches.

## Adding examples

1. In development, open the thesaurus inspector, run a lookup, and use **Add to evaluation dataset**.
2. Save the copied or downloaded JSONL.
3. Re-run `npm run thesaurus:eval:prepare -- --organic path/to/organic.jsonl`.

The default organic destination is `.cache/thesaurus-eval/datasets/organic-v1`, not the frozen `v1` snapshot. Pass `--out` only for a private directory. Do not commit unpublished document sentences. Judging an organic row can send the original sentence to the evaluator, and agent export includes the original and replacement sentences.

The browser never writes evaluation files automatically and never uploads document content.

## Adding a model or strategy

Add the model to the MLM catalog if needed, then pass `--model` / `--strategies` to `thesaurus:eval:run`. Persist candidate-level traces so later ranking experiments can reuse inference.

## Evaluator configuration

Gemini judging uses `GOOGLE_GENERATIVE_AI_API_KEY` from the local environment and remains available as an optional paid backend. The evaluator is a development script, not part of the production AI prompt router.

Agent judging does not need a Gemini key. `thesaurus:eval:judge:export` writes blinded batches under `<run-dir>/agent-judge/`. Each batch includes the original sentence, exact target span, candidate, replaced sentence, `rubric.v1`, and the structured output schema. Strategy, model, rank, scores, and reference status are omitted. The coding agent writes one JSON object per line to `batches/<batch-id>.judgments.jsonl`. `thesaurus:eval:judge:import` validates those rows, records evaluator identity plus prompt and rubric versions, and merges them into the existing judgment cache.

Cached judgments are keyed by text, offsets, candidate, evaluator identity, prompt version, and rubric version. Ranking-weight changes do not invalidate judgments. Re-running export skips candidates already present for that evaluator. Import can be repeated after partial batches.

Do not treat agent or Gemini judgments as exhaustive ground truth. Review individual labels before using a judged comparison to change ranking.

## Reviewing judgments

```bash
npm run thesaurus:eval:calibrate
```

Imported agent judgments are also written to `<run-dir>/judgments-review.md`. Open `/dev/thesaurus/eval`, load `report.json` and `judgments.jsonl`, and inspect each candidate label.

Open `/dev/thesaurus/calibrate`, load `data/thesaurus-eval/v1/calibration.json`, and review each candidate. Record dimension scores, your classification, error categories, and an explanation. The page shows the derived rubric label for comparison and keeps a local draft. Download the JSONL judgments, or download an updated calibration file. These human labels stay separate from LLM judgments. Agreement analysis can be attached with:

```bash
npm run thesaurus:eval:report -- --run <run-dir> --human path/to/human-judgments.jsonl
```

## Reusing & archiving caches

Evaluation caches and intermediate artifacts live under `.cache/thesaurus-eval/` (gitignored; never commit large cache directories to Git):

- Inference runs & candidate traces: `.cache/thesaurus-eval/runs/<run-id>/inference-cache.jsonl`
- Blinded & Gemini judgments: `.cache/thesaurus-eval/judgments/cache.jsonl` (keyed by text, UTF-16 offsets, candidate, evaluator identity, prompt version, and rubric version)
- Contextual validation features: `.cache/thesaurus-eval/contextual/`
- Raw benchmark downloads (SWORDS v1.1): `.cache/thesaurus-eval/raw/`

To preserve expensive judgment caches and inference runs across machines or before clearing `.cache/`, archive `.cache/thesaurus-eval/judgments/` and `.cache/thesaurus-eval/runs/` to a private bucket or local backup tarball (`tar -czf thesaurus-eval-artifacts-<date>.tar.gz .cache/thesaurus-eval/judgments .cache/thesaurus-eval/runs`).

Use `thesaurus:eval:rerank` to try alternative weights, suggestion limits, or thresholds without rerunning the masked language model.

## Reproducing the selected production configuration (Experiment 6)

1. Prepare production assets (see `docs/thesaurus-deployment.md` for pinned revision, SHA-256 checksums, and CDN upload):
   ```bash
   npm run thesaurus:build
   npm run thesaurus:antonyms
   npm run thesaurus:mlm:export -- --publish
   npm run thesaurus:mlm:wasm
   ```
2. Prepare the offline fp32 embedding table used by learned ranking:
   ```bash
   python3 scripts/extract-distilbert-embeddings.py
   ```
3. Run candidate generation on `train` and `validation`:
   ```bash
   npm run thesaurus:eval:run -- --partition train --strategies distilbert-concat-combined --run-id train-combined-ranking
   npm run thesaurus:eval:run -- --partition validation --strategies distilbert-concat-combined --run-id validation-combined-ranking
   ```
4. Acquire training and validation judgments. Candidate generation does not create labels. Export blinded batches, judge them, then import:
   ```bash
   npm run thesaurus:eval:judge:export -- --run .cache/thesaurus-eval/runs/train-combined-ranking --partition train --eligible-pool
   npm run thesaurus:eval:judge:export -- --run .cache/thesaurus-eval/runs/validation-combined-ranking --partition validation --eligible-pool
   npm run thesaurus:eval:judge:import -- --run .cache/thesaurus-eval/runs/train-combined-ranking
   npm run thesaurus:eval:judge:import -- --run .cache/thesaurus-eval/runs/validation-combined-ranking
   ```
5. Fit and evaluate Stage-1 learned ranking (`public/thesaurus/learned-rankers.json`):
   ```bash
   npm run thesaurus:eval:learned -- --partition validation
   ```
6. Generate fp32 contextual scores and evaluate Stage-2 ranking:
   ```bash
   node --experimental-strip-types scripts/thesaurus-eval/contextual-jobs.mjs --partition train
   node --experimental-strip-types scripts/thesaurus-eval/contextual-jobs.mjs --partition validation
   python3 scripts/extract-distilbert-contextual.py --jobs .cache/thesaurus-eval/contextual/train-jobs.jsonl --out .cache/thesaurus-eval/contextual/train.jsonl
   python3 scripts/extract-distilbert-contextual.py --jobs .cache/thesaurus-eval/contextual/validation-jobs.jsonl --out .cache/thesaurus-eval/contextual/validation.jsonl
   npm run thesaurus:eval:contextual -- --partition validation --train-scores .cache/thesaurus-eval/contextual/train.jsonl --validation-scores .cache/thesaurus-eval/contextual/validation.jsonl
   ```
   `extract-distilbert-contextual.py` scores the fp32 DistilBERT checkpoint. Write those rows to the fp32 defaults `train.jsonl` and `validation.jsonl`. Do not copy them to `train-v2pc-mixed.jsonl`, `validation-v2pc-mixed.jsonl`, `train-q4fp16-mixed.jsonl`, or `validation-q4fp16-mixed.jsonl`.
7. Save production contextual rankers only after genuine backend scores exist. Write `public/thesaurus/contextual-ranker.json` and `src/lib/thesaurus/mlm/rankers/contextual-ranker.json`:
   ```bash
   node --experimental-strip-types scripts/thesaurus-eval/save-contextual-ranker.mjs
   ```
   `save-contextual-ranker.mjs` reads `train-v2pc-mixed.jsonl` and `validation-v2pc-mixed.jsonl` for q8, and `train-q4fp16-mixed.jsonl` plus `validation-q4fp16-mixed.jsonl` when both q4fp16 files exist. Those files must come from the matching Validator v2 backend, not from the fp32 extractor. If the q8 backend files are absent, the script falls back to the fp32 defaults and records `quantizedSource` as `python-fp32`. It writes both ranker copies together and refuses to replace them if scores, results, or judgments are missing.
8. Freeze configuration before touching the held-out `test` partition (`data/thesaurus-eval/v1/examples.jsonl`, `partition === "test"`). Never tune weights or thresholds on `test`. `thesaurus:eval:run --partition test` requires `--allow-held-out`.

## Historical experiment reports

Architectural decisions from Experiments 1–6 are preserved in `docs/`:

- `docs/thesaurus-lexsub-research.md` — Initial lexical substitution research
- `docs/thesaurus-eval-baseline.md` — Baseline OEWN evaluation
- `docs/thesaurus-mlm-experiment.md` — Early MLM model comparisons
- `docs/thesaurus-input-strategy-experiment.md` — Experiment 1 (ConCat input strategy)
- `docs/thesaurus-ranking-experiment.md` — Experiment 2 (combined lexical + model ranking)
- `docs/thesaurus-learned-ranking-experiment.md` — Experiment 3 (learned initial ranker + embeddings + antonyms)
- `docs/thesaurus-contextual-validation-experiment.md` — Experiment 4 (contextual target-span validation)
- `docs/thesaurus-production-feasibility-experiment.md` — Experiment 5 (browser latency & feasibility)
- `docs/thesaurus-final-performance-optimization.md` — Experiment 6 (Validator v2, Q4-FP16 WebGPU, q8 WASM, Capped-3 selection)

## Reports

Machine-readable reports are written to `<run-dir>/report.json`. The markdown report includes judged quality metrics: top-1 useful, top-3 success, precision@3, cycling precision, incorrect suggestion rate, severe semantic error rate, useful coverage, and abstention quality. Usefulness uses the derived rubric classification. A lightweight viewer is available at `/dev/thesaurus/eval`. Load `report.json` there to compare strategies and inspect individual examples. Node timings in these reports are not browser latency. Candidate matching is case-sensitive, so sentence-initial `Abruptly` is not treated as the same replacement as reference `abruptly`.

`thesaurus:eval:diagnose` writes `<run-dir>/diagnostic.json`, `<run-dir>/diagnostic.md`, and `<run-dir>/diagnostic-examples.jsonl`. Those files compare current lists with offline oracle rankings, retrieval capacity, failure attribution, candidate provenance, and ranking-signal quality. Oracle judgments are unavailable during production inference, so oracle metrics are theoretical ceilings rather than deployable strategies. Unjudged candidates are left unjudged and are never counted as incorrect. Load the diagnostic files in `/dev/thesaurus/eval` to inspect each example's pool, suggestions, oracle lists, judgments, ranking signals, provenance, and failure attribution.

## Optimization hold

This infrastructure is meant to make later experiments cheap. Do not treat the held-out test partition as a tuning set, and do not treat LLM judgments or generated replacements as exhaustive ground truth.
