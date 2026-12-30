# Contextual language model thesaurus experiment

This is a development-only proof of concept. The production-default claims below describe the product at the time of the experiment. Current builds disable the thesaurus in production unless `NEXT_PUBLIC_THESAURUS_ENABLED` is set, and the enabled default is the contextual pipeline.

The question under test: can a small masked language model, executed locally in the browser, rank thesaurus candidates by sentence context without turning the inline thesaurus into a conventional AI feature?

## Recommendation

**Continue experimenting. Do not migrate the production thesaurus.**

Hybrid ranking recovered the motivating failure. For:

> The conventional wisdom you hear about app development is to "ship before you're ready" and if "you're happy with the product, it's too late"

the baseline still returns `laughing, bright, golden`. DistilBERT hybrid returns `satisfied, pleased, blessed`. BERT-Mini hybrid returns `pleased, satisfied, laughing`.

That improvement does not yet justify a production change:

- DistilBERT is the strongest ranker in this set, but the quantized model is about 65 MB, plus tokenizer files, plus ONNX Runtime WASM binaries of roughly 14–27 MB. Warm hybrid lookup on the motivating sentence had a median of 215 ms.
- BERT-Mini is the only selected model near the 20 MB size target. Warm lookup median was about 100 ms, but quality only moved from 13/22 to 14/22 top-three expected hits.
- Model-only predictions are not a thesaurus. They often prefer grammatically natural but semantically wrong words such as `unhappy` or `familiar`.
- Several sense distinctions remain weak, including `happy child`, some `cold`/`bright` readings, `strong coffee`, and idioms.
- Measurements come from one high-end development machine. Mobile and lower-powered devices were not tested.

At the time of this experiment, the evidence supported keeping the contextual model as an experimental ranking backend while the product default remained the instantaneous WordNet path. Returning entirely to collocation datasets was premature, because a local MLM already solved the ranking failure that motivated this work. Adoption was waiting until a model could keep warm lookup near 100 ms on ordinary hardware without a 65 MB download.

## Model selection

Masked language modeling is required. Encoder-only ONNX exports and sentence-embedding models cannot score a `[MASK]` position.

Rejected or deferred:

| Candidate | Why it was not selected as a primary model |
|---|---|
| `onnx-community` BERT-Tiny / BERT-Mini | Available ONNX builds were encoder-only. `AutoModelForMaskedLM` did not return usable logits. |
| BERT-Tiny | Verified MLM head after local export, about 8.5 MB q8, but fill-mask quality was too weak. Remains selectable as a size-floor control. |
| Ettin 17M / 32M | MLM heads exist, but lexical substitution quality was weaker and BPE fragments were common. |

Selected experimental models, all with trained MLM heads, Apache-2.0 licensing, WordPiece vocabularies, and local q8 ONNX assets:

| Model | Source | Params | q8 model | Role |
|---|---|---:|---:|---|
| BERT-Mini | `google/bert_uncased_L-4_H-256_A-4` | 11.2M | 18.4 MB | Smallest model that recovered `pleased`/`satisfied` on the motivating sentence |
| BERT-Small | `google/bert_uncased_L-4_H-512_A-8` | 28.8M | 42.7 MB | Mid-size quality/performance tradeoff |
| DistilBERT | `Xenova/distilbert-base-uncased` | 66M | 64.6 MB | Quality reference |

Google BERT miniatures were exported locally with Optimum `--task fill-mask`, then dynamically quantized to q8. DistilBERT used the existing Xenova masked-LM ONNX build. Transformers.js 4.3.2 and ONNX Runtime Web run inference. WASM is required. WebGPU is optional and falls back to WASM.

Rebuild local assets with `npm run thesaurus:mlm:export -- --publish` and `npm run thesaurus:mlm:wasm`. Attribution is in [`public/mlm/ATTRIBUTION.txt`](../public/mlm/ATTRIBUTION.txt).

## Architecture

The lexical database, morphology, editor controller, and diagnostic traces remain independent of any one model.

- `src/lib/thesaurus/mlm/runtime.ts` loads Transformers.js and runs masked inference.
- `src/lib/thesaurus/mlm/inference.worker.ts` owns the model so the editor thread is not used for forward passes.
- `src/lib/thesaurus/mlm/client.ts` lazily creates the worker, caches the initialized model, and drops obsolete generations.
- At the time of this experiment, `src/lib/thesaurus/mlm/lookup.ts` kept the WordNet baseline as the default and fallback.
- Experimental strategy selection was development-only. Production then resolved to baseline.

Inference uses the sentence containing the target, with original punctuation and word order. The exact target offsets are replaced with `[MASK]`, so repeated words stay distinct.

If the model is unavailable, still initializing, or fails, the lookup falls back to the baseline candidate list. A cycling session never replaces or reorders its candidate array after it starts.

## Ranking strategies

### Baseline

The existing WordNet retrieval and ranking path. Coefficients and candidate eligibility were left unchanged.

### Model-only

The model predicts a top-50 pool for the masked position. Predictions are cleaned, checked for lexical form, and filtered with existing POS/morphology helpers. WordNet membership is not required. Raw predictions and validated survivors are both recorded.

### Hybrid

1. Analyze the target.
2. Collect the full WordNet candidate pool, not the baseline top eight.
3. Inflect each candidate into the surface form that would appear in the sentence.
4. Score those surface forms with the masked language model.
5. Min-max normalize contextual, lexical, prior, and frequency signals.
6. Combine them as `0.70 * contextual + 0.14 * lexical + 0.08 * prior + 0.08 * frequency`.
7. Keep the top eight cycling candidates.

Model probability is treated as a contextual-fit signal, not as a calibrated probability of semantic equivalence. Contextual score can override a weaker lexical prior after normalization.

## Multi-token candidates

A single masked-logit pass can score a candidate directly only when the replacement is one WordPiece token. Many valid words are not.

Naive pseudo-log-likelihood was rejected for ranking. Later subword pieces are often trivial to predict, which inflated multi-token scores and made them incomparable to single-token probabilities. On `A bright student...`, that method ranked `auspicious` first.

The experiment therefore scores every candidate from the original mask distribution using its first token. Single-token words use `single-token-logit`. Multi-token words use `first-token-approx`. This keeps one forward pass, but it is still biased: a rare first piece can under-score an otherwise good word, and two words that share a prefix can look more similar than they are.

Unsupported or failed tokenizations remain visible in diagnostics. They are not silently compared as if they were ordinary mask probabilities. A later experiment can revisit sequential scoring if the extra forward passes fit the latency budget.

## Suggestion quality

`npm run mlm:eval` compares all three strategies on the same 22 examples. Expected replacements are a non-exhaustive human reference, not an exact-match requirement. Top-three expected-hit counts:

| Strategy | Baseline | BERT-Mini | BERT-Small | DistilBERT |
|---|---:|---:|---:|---:|
| Model-only | — | 2/22 | 4/22 | 5/22 |
| Hybrid | 13/22 | 14/22 | 17/22 | 18/22 |

Representative DistilBERT hybrid results:

| Example | Baseline top 3 | Hybrid top 3 |
|---|---|---|
| motivating `happy` sentence | laughing, bright, golden | satisfied, pleased, blessed |
| I'm happy with the product. | laughing, bright, golden | pleased, satisfied, laughing |
| It was a happy coincidence. | laughing, bright, golden | fortunate, blessed, golden |
| He ran a successful business. | coursed, went, worked | operated, led, worked |
| Her writing is remarkably lucid. | sane, rational, logical | clear, transparent, coherent |

Remaining weaknesses:

- `She was a happy child.` still prefers `golden, bright, fortunate` over `cheerful`/`joyful`.
- `She ordered a strong coffee.` still prefers `hard, stiff, warm` over `bold`.
- Idioms such as `kicked the bucket` and `table the proposal` are not specially handled.
- Model-only DistilBERT can retrieve `satisfied`/`pleased` for the motivating sentence, then also offer `unhappy` and `dissatisfied`.
- Hybrid still leaves some baseline distractors in the cycling list, such as `laughing` or `bright`, even when the top ranks improve.

No word-specific overrides were added.

## Performance

Aspirational targets were warm inference under 50 ms, warm lookup under 100 ms, cycling under 10 ms, negligible main-thread blocking, zero per-lookup network requests, and model assets under 20 MB. These were evaluation targets, not expected results.

Node CPU timings, 20 warm runs, hybrid scoring of 8 candidates, Apple M1 Pro:

| Model | Asset size | Warm inference median / p95 |
|---|---:|---:|
| BERT-Mini | 20.0 MB | 68.0 / 74.3 ms |
| BERT-Small | 45.5 MB | 68.5 / 76.3 ms |
| DistilBERT | 68.4 MB | 78.9 / 86.0 ms |

Browser measurements used the same machine, Cursor's Chromium browser, and the development harness. Warm hybrid lookups of the motivating sentence:

| Model / backend | Cold lookup | Warm lookup median / p95 | Last inference |
|---|---:|---:|---:|
| BERT-Mini / WASM | 1076 ms | 99.8 / 114.6 ms | 97.2 ms |
| BERT-Mini / WebGPU | — | 133.9 / 143.9 ms | 142.0 ms |
| DistilBERT / WASM | — | 215.4 / 220.6 ms | 218.6 ms |
| DistilBERT / WebGPU | — | 250.8 / 297.1 ms | 250.9 ms |

In the document editor, cached DistilBERT WASM initialization took 863 ms plus 113 ms warm-up. The first hybrid lookup took 306 ms, of which 264 ms was inference. Subsequent cycling stayed around 1 ms and reused a stable candidate array.

WASM was faster than WebGPU for these q8 models on this machine. WebGPU remains optional.

Main-thread cycling was negligible. Model forward passes ran in a worker. One 89 ms long task was observed on the page during an earlier DistilBERT session; that is not a full main-thread profile. Worker heap size was not reliably measurable from the page. `performance.memory` only reported the editor's JS heap.

After the first asset load, lookups did not make per-word network requests. A baseline document load did not fetch `/mlm/` assets.

These numbers are not production-readiness evidence. Lower-powered laptops, phones, and Safari/Firefox were not tested.

## How to evaluate

These commands belong to the archived experiment revision. Current evaluation uses `docs/thesaurus-eval.md`.

1. Check out the archived experiment revision if the original `mlm:prepare`, `mlm:eval`, and `mlm:bench` scripts are required.
2. Open `/dev/thesaurus` and switch Baseline / Model only / Hybrid.
3. In a development document, use the thesaurus inspector to change strategy, model, backend, and context window. Changes apply to the next lookup, not an active cycling session.
4. Use Compare to rerun the original lookup snapshot across strategies.
5. Copy the diagnostic report for the masked input, tokens, predictions, candidate scores, and timings.
6. On the archived revision, re-run `npm run mlm:eval` and `npm run mlm:bench` for the Node quality and timing reports.

## Limitations

- First-token scoring is an approximation for multi-token replacements.
- Context-window controls exist, but the reported quality runs used the full sentence.
- q8 quantization can change ranks slightly across backends.
- Turbopack workers run from `blob:` URLs, so model and WASM fetches are rewritten to the page origin and stored in a local Cache API bucket.
- Experimental Transformers.js code is loaded only after an experimental strategy is selected, but the editor still contains the small strategy/client glue needed to fall back to baseline.
- The ONNX weights are gitignored and must be rebuilt locally.

## Production safeguards

These safeguards describe the experiment-era product, not the current default:

- Default strategy remained baseline.
- Production builds forced baseline even if development experiment state was present.
- Unsupported browsers kept the WordNet thesaurus.
- No server inference, paid API, or document upload was used.
- Model files were versioned by local path and checksummed indirectly through `public/mlm/manifest.json`.

Current behavior: with `NEXT_PUBLIC_THESAURUS_ENABLED` unset, production disables the thesaurus. When the flag is enabled, the default configuration selects the contextual pipeline.
