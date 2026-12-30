# Experiment 5: Production feasibility and pipeline consolidation

This is a development-only feasibility experiment. Production-default claims below are historical: at the time of the experiment, lookups defaulted to the WordNet baseline, and the proposed contextual pipeline was selectable only outside production. Current builds disable the thesaurus in production unless `NEXT_PUBLIC_THESAURUS_ENABLED` is set, and the enabled default is the contextual pipeline. The held-out test partition was not used.

The question: can the Experiment 4 quality gain be preserved inside Chptr's browser latency and asset-footprint constraints, without shipping the offline experimental stack?

## Setup

All quality comparisons reuse the frozen WordNet + DistilBERT ConCat pools, evaluator judgments, Experiment 3 learned rankers, and Experiment 4 contextual caches. Train has 862 examples. Validation has 287 examples, 21 empty analyses, and 266 successful lookups. Useful means `excellent` or `acceptable`. Severe semantic error means semantic equivalence of 1 or lower.

Experiment 4 reference, top-20 shortlist, fixed limit 3:

- Top-1 usefulness across all attempted lookups: 56.8%
- Top-3 success: 71.4%
- Cycling precision: 50.8%
- Severe semantic error rate: 21.2%
- Full-pool oracle useful coverage: 85.7%

The proposed pipeline is:

1. WordNet candidate retrieval
2. DistilBERT ConCat candidate generation
3. Existing grammatical and morphological processing
4. `lr-both` initial ranking
5. Contextual target-span validation on a shortlist
6. `lr-target` final ranking, fixed limit 3

NLI, surrounding-token validation, attention-weighted sentence scores, new candidate generation, and distillation were not added to this path.

## Shortlist quality versus computation

Second-stage rankers were retrained on the training partition for each shortlist. Validation results use a fixed suggestion limit of 3.

| Shortlist | Top-1 | Top-3 | Cycle | Coverage | Severe | Oracle | Oracle gap | Sequences |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 3 | 57.1% | 69.3% | 44.1% | 69.3% | 27.4% | 69.3% | 0.0 | 1,064 |
| 5 | 57.1% | 72.8% | 49.7% | 72.8% | 23.9% | 75.6% | 2.8 | 1,596 |
| 8 | 56.4% | 71.1% | 50.0% | 71.1% | 23.1% | 78.4% | 7.3 | 2,394 |
| 10 | 57.1% | 72.1% | 50.6% | 72.1% | 21.8% | 80.1% | 8.0 | 2,925 |
| 20 | 56.8% | 71.4% | 50.8% | 71.4% | 21.2% | 82.2% | 10.8 | 5,556 |

`lr-both` stays at 48.1% top-1 and 69.3% top-3 at every shortlist because its displayed top 3 already lie inside the top 3.

Top 5 recovers top-1 and top-3, but severe error remains 23.9%. Top 10 is the smallest shortlist that nearly preserves the top-20 cycling and severe-error results: 50.6% versus 50.8%, and 21.8% versus 21.2%. It also stays within 0.3 points of the Experiment 4 top-1 reference. Top 10 is the recommended computational budget. A warm lookup still scores the original sentence plus up to 10 substitutes, about 11 sequences.

## Minimum effective feature set

Each first-stage ranker was left as trained in Experiment 3. Each second-stage ranker was retrained without the removed features. Features were not zeroed in an already-trained model.

Validation, top-10 shortlist, limit 3:

| First stage | Shortlist oracle | Rerank top-1 | Top-3 | Cycle | Severe |
|---|---:|---:|---:|---:|---:|
| Existing features | 78.4% | 55.4% | 72.5% | 49.6% | 24.8% |
| Embeddings only | 80.1% | 56.8% | 72.1% | 50.1% | 22.8% |
| Antonyms only | 78.4% | 56.4% | 72.1% | 50.4% | 24.2% |
| Embeddings + antonyms | 80.1% | 57.1% | 72.1% | 50.6% | 21.8% |

Dropping the 23.4 MB static embedding table keeps shortlist oracle coverage when antonyms remain absent from the comparison with embeddings-only, but severe error rises from 21.8% to 24.2% if both embeddings and the combined first stage are abandoned. Embeddings-only severe error is 22.8%. The embedding table should stay if severe-error quality is the constraint.

The antonym index is 782,492 bytes. Antonyms alone do not replace embeddings, but antonyms plus embeddings produce the best severe-error rate. Keep the antonym index.

The minimum effective feature set is therefore the Experiment 3 `lr-both` features plus last-layer and top-four target-span cosine.

## ONNX export and quantization parity

The existing `distilbert-base-uncased` weights were exported to one graph with three outputs:

- vocabulary logits
- last hidden state
- concatenated top-four hidden states

The graph reuses tied embeddings. After quantization, the MLM head reads a dequantized copy of the quantized embedding table, so the unused fp32 embedding is dropped. The q8 file is 67,475,324 bytes. The current production logits-only q8 file is 67,710,626 bytes. Shipping both would duplicate DistilBERT. The proposed runtime loads only the validator graph.

fp32 ONNX matches PyTorch closely. On the cold-response examples, last-hidden max abs error was about 1e-5 and logit max abs error was about 1e-4.

q8 hidden-state max abs error was about 1.0 to 2.5, and logit max abs error was about 4. Cosine scores moved less than the raw hidden states. On the full validation cache of 5,290 candidate comparisons:

- target-last MAE 0.027, p95 0.060, max 0.111
- target-top4 MAE 0.016, p95 0.035, max 0.068

The Python ranker was then evaluated on those q8 validation scores, still trained on the offline Python train scores. Top-10 both-feature results moved from 57.1 / 72.1 / 50.6 / 21.8 to 57.1 / 71.4 / 49.0 / 22.7. Quantization preserves top-1 and costs about 0.7 points of top-3, 1.6 points of cycling precision, and 0.9 points of severe error.

Selecting a subset of graph outputs did not skip encoder work. On CPU, median batch-8 time was about 21 to 23 ms whether the session returned logits, hidden states, or both. The MLM head still runs.

Tokenizer compatibility used the production DistilBERT tokenizer. Multi-token spans use mean aggregation over the aligned WordPiece span.

Quantized scores drift when a padded batch mixes different sequence lengths. fp32 batching did not show that drift. The browser runtime therefore batches only sequences that already share a token length. Mixed-length padding is not used.

## Browser inference

The worker loads one ONNX Runtime session for both ConCat logits and contextual hidden states. Original-sentence representations are computed once per lookup and reused across substitutes. Identical lookups are cached, up to 32 entries. Generation counters discard obsolete results. Inference stays in the worker.

A Turbopack constant-folding bug initially treated the validator flag as always false after destructuring, so the runtime rejected a successfully loaded validator graph. Explicit field assignment fixed that.

WebGPU is available in the tested browser, and the existing Transformers.js DistilBERT path can run on it. The custom quantized validator graph did not. On `The soup was lukewarm and disappointing.`, WebGPU returned `darker, ick, xley`, while WASM returned `warm, stale, bland`. The runtime now compares the WebGPU and WASM top mask token at initialization. If they disagree, it releases the WebGPU session and continues on WASM, and the inspector shows that fallback.

## Browser performance

Measurements are from the standalone harness in Cursor's Chromium browser on macOS. Node and Python timings are not used as browser results. Assets were already in the browser cache, so a cold network download was not remeasured. Transfer sizes of 300 bytes on the page timeline indicate cache hits for the embedding table and ranker files. The validator ONNX is fetched by the worker.

Tested configuration:

- Cursor 3.35 / Chrome 150 / Electron
- `hardwareConcurrency` 10
- WebGPU present
- WASM validator path

Not tested: Safari, Firefox, mobile devices, an uncached first download, and editor cycling.

| Stage | Observed |
|---|---|
| Cache-hit first lookup, including session init | 1,798 ms |
| Warm ConCat inference, typical | 86 to 151 ms |
| Warm validation, short sentence | 251 to 267 ms |
| Warm validation, medium sentence | 320 to 418 ms |
| Warm lookup, `Beautiful morning light.` | 342 ms |
| Warm lookup, 19 medium harness sentences | median 489 ms, p95 531 ms |
| Warm lookup, longer classroom sentence | 759 ms |
| Warm lookup, long quoted sentence | 1,738 ms |
| Repeated identical lookup | same suggestions, 0.00 ms trace |
| Page long tasks during harness lookups | none recorded |

Warm lookup stayed above the 300 ms target. The medium-sentence p95 was 531 ms, just over the 500 ms target, and longer sentences were substantially slower. Validation is the bottleneck: about 11 WASM sequences, often 320 to 420 ms on medium sentences and 1.4 s on the long quoted sentence. Same-length batching did not remove that cost, because substituted sentences often change token length and then run alone.

The preferred targets remain unmet:

- warm lookup under 300 ms: not met
- p95 lookup under 500 ms: not met once longer sentences are included
- cycling under 10 ms: not measured in the editor
- no noticeable typing degradation: inference stayed off the main thread; a typing study was not run
- no per-lookup external network requests: met after local assets are present

Cycling itself does not rerun the model. The editor could not confirm cycling latency because PartyKit returned 401 and the document stayed in `Reconnecting. Editing is paused.` The inspector did expose the proposed-pipeline control, and enabling it selected DistilBERT, ConCat, `lr-target`, shortlist 10, and limit 3.

## Selective validation

Policies were fit on train and compared on validation, using the both-feature top-10 ranker.

| Policy | Lookups validated | Sequences / lookup | Top-1 | Top-3 | Severe |
|---|---:|---:|---:|---:|---:|
| Always validate | 100% | 11.0 | 57.1% | 72.1% | 21.8% |
| Never validate | 0% | 0 | 48.1% | 69.3% | 27.4% |
| Uncertain only | 64.8% | 7.1 | 56.4% | 71.4% | 23.1% |
| Variable shortlist | 100% | 8.5 | 57.1% | 71.1% | 22.9% |

Selective validation reduces sequences, but severe error worsens. At the measured WASM cost, dropping from 11 sequences to 7 would not reliably bring warm lookup under 300 ms, and it gives back part of the quality gain. Do not skip validation based on the current uncalibrated first-stage scores.

## Adaptive suggestion counts

The both-feature top-10 `lr-target` ranker was used. Empty analyses already abstain.

| Policy | Coverage | Cycle | Severe | Abstain | Avg count |
|---|---:|---:|---:|---:|---:|
| Fixed 1 | 57.1% | 61.7% | 16.9% | 7.3% | 0.93 |
| Fixed 3 | 72.1% | 50.6% | 21.8% | 7.3% | 2.78 |
| Fixed 5 | 77.0% | 40.9% | 28.9% | 7.3% | 4.63 |
| Uncapped threshold 0.3084 | 71.8% | 45.4% | 23.4% | 12.9% | 4.63 |
| Uncapped threshold 0.4322 | 64.5% | 55.3% | 15.6% | 18.5% | 2.78 |
| Threshold 0.1978, max 3 | 71.4% | 53.1% | 18.7% | 9.1% | 2.62 |

A capped threshold can trade a little coverage for higher cycling precision and lower severe error. The uncapped threshold that matches fixed-3 coverage returns longer lists and worse precision. The evaluation does not support enabling adaptive counts in production. Keep a fixed limit of 3, with the existing empty-analysis abstention.

## Recommended architecture

Keep production default unchanged.

If this pipeline is later offered as a development or opt-in path, use:

- one quantized DistilBERT graph for ConCat logits and target-span hidden states
- WASM execution, with an explicit fallback if WebGPU disagrees with WASM
- `lr-both` shortlist of 10
- contextual validation of that shortlist
- `lr-target` ranking
- fixed suggestion limit 3
- static embeddings and the antonym index
- worker inference, lookup cache, and generation checks

Do not auto-download the experimental validator for production users. Do not present the WordNet baseline as equivalent when the contextual model is missing, still loading, or unsupported. The inspector and harness should say that validation was skipped and why.

The quality gain is real and close to Experiment 4. The browser path does not yet meet the latency targets. The specific bottleneck is repeated WASM DistilBERT evaluation of substituted sentences, especially when sentence length grows. Evidence-supported alternatives, in order:

1. Keep the quality pipeline behind a development flag until a faster local validator exists.
2. Revisit a smaller shortlist only if the product accepts the severe-error increase from 21.8% at top 10 to 23.9% at top 5.
3. Do not adopt selective validation or adaptive list length on the current evidence.
4. A later experiment could test a smaller model or a compiled WebGPU graph that matches WASM. That is outside this experiment's constraints.

## Asset lifecycle

Generate the validator reproducibly from the same DistilBERT snapshot used by the current tokenizer, export fp32, quantize to q8, and record SHA-256 checksums. The current development export is:

- fp32: 268,055,211 bytes, `7ca4486c98cf50b08047f92313c25a9eea021d74f9750e92115643d8df4e7c2e`
- q8: 67,475,324 bytes, `726776c553f56de5167ea89136369c3e86e00be619299617d6277e880b2a8870`

Version the model, tokenizer, embedding table, antonym index, and ranker JSON together. Distribute them as static same-origin assets. Cache them locally. Initialize the session after the editor is interactive, not during first paint. When the model or ranker changes, bump the cache key and leave the previous session until the new one is ready. Release the session when the experimental pipeline is turned off or the editor is disposed.

If the model is unavailable, still initializing, or unsupported, keep the current suggestion UI explicit about the fallback. Do not silently substitute the WordNet baseline and label it as the contextual pipeline.

Development copies currently live under gitignored `public/mlm/` paths. Production users should not fetch `distilbert-validator` automatically.

Approximate development footprint if the contextual pipeline is enabled:

- validator q8 ONNX: 67.5 MB, replacing the 67.7 MB logits-only graph rather than adding a second copy
- static embeddings: 23.4 MB
- antonym index: 0.78 MB
- tokenizer files: about 0.94 MB
- ranker JSON: about 12 KB
- ONNX Runtime WASM: one runtime binary, about 14 to 28 MB depending on the backend file actually loaded

## Architectural cleanup

Keep these boundaries. Do not delete the research infrastructure in this experiment.

- Production editor integration: shortcut handling, stable cycling session, stale-result rejection, explicit unavailable state
- Shared thesaurus engine: targeting, WordNet retrieval, morphology, ranking, suggestion limits
- Production inference runtime: one DistilBERT session, tokenizer, WASM worker, asset cache
- Development inspector: backend, init and cache status, shortlist, first-stage and final scores, target cosines, validation skip reason, thresholds, per-stage latency, cycling latency
- Offline evaluation tooling: dataset, judgments, caches, ranker training, parity scripts
- Research assets: NLI scores, attention caches, fp32 export, alternate rankers, experiment reports

The production path should not depend on Python, PyTorch, NLI, attention extraction, or a second DistilBERT download. The current development tree still contains those tools so the experiments remain reproducible.

## Remaining limitations

- Warm browser lookup is about 0.5 s on medium sentences and much slower on long sentences.
- q8 validation scores slightly reduce cycling precision and raise severe error relative to the offline Python scores.
- WebGPU did not produce correct outputs for the custom quantized validator graph in the tested browser.
- Editor lookup, cycling latency, and typing responsiveness were not measured because collaboration reconnect paused editing.
- Organic harness checks still show remaining quality failures, including idiom and wrong-sense substitutions.
- Adaptive counts and selective validation are not justified for production.

The Experiment 4 quality gain can be reproduced locally in the browser. It cannot yet be delivered inside the preferred latency budget with this DistilBERT WASM validator.
