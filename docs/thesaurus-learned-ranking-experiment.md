# Experiment 3: Semantic similarity and learned confidence-aware ranking

This is a development-only ranking experiment. Production-default claims below are historical: at the time of the experiment, lookups defaulted to the WordNet baseline. Current builds disable the thesaurus in production unless `NEXT_PUBLIC_THESAURUS_ENABLED` is set, and the enabled default is the contextual pipeline. Combined retrieval, DistilBERT ConCat input, candidate eligibility, morphology, normalization, provenance, and `rubric.v1` stay frozen from Experiment 2. The held-out test partition was not used.

The question: can a lightweight usefulness estimator, trained on existing linguistic signals and evaluator judgments, improve suggestion ordering and support short adaptive cycling lists?

## Setup

All ranking comparisons reuse the frozen combined WordNet and DistilBERT ConCat candidate pools from Experiment 2. Train has 862 examples and 43,353 judged eligible candidates. Validation has 287 examples, 21 empty analyses, 14,000 judged eligible candidates, oracle useful coverage 85.7%, and 5.28 useful candidates per lookup. Retrieval budgets, model weights, and dataset partitions were not changed.

Useful means `excellent` or `acceptable`. Severe semantic error means semantic equivalence of 1 or lower.

Validation reference points reproduced from Experiment 2:

- Combined oracle useful coverage: 85.7%
- Average useful candidates per lookup: 5.28
- Dual-source-first top-1 usefulness across all attempted lookups: 48.4%
- Dual-source-first fixed limit 3 cycling precision: 40.2%
- Dual-source-first fixed limit 3 useful coverage: 63.4%
- Dual-source-first fixed limit 3 severe semantic error rate: 35.5%

Logistic models were fit on the training partition only. Candidates from the same partition group stayed together in the internal fit/calibration split and in 5-fold regularization selection. Validation was used for comparison, operating-threshold inspection, and selecting the reported frequency ablation. Ranking and thresholds use the uncalibrated logistic usefulness estimate. Platt parameters are stored, but Platt scaling worsened validation Brier score and expected calibration error.

## Embedding similarity

Static DistilBERT input-token embeddings were extracted offline. They are not contextual hidden states.

- fp32 table: `.cache/mlm/export/distilbert/onnx/model.onnx`, tensor `distilbert.embeddings.word_embeddings.weight`
- q8 table: `public/mlm/distilbert/onnx/model_quantized.onnx`, tensor `distilbert.embeddings.word_embeddings.weight_quantized`
- Tokenizer: `public/mlm/distilbert/vocab.txt`, matching Xenova/distilbert-base-uncased
- Shape: 30,522 × 768
- q8 dequantization: `(q - 127) * 0.008588429540395737`
- Token IDs index embedding rows directly

Single-token surfaces use that token's embedding. Multi-token surfaces average the constituent WordPiece embeddings. Unknown tokens leave the feature missing. Offline evaluation uses the fp32 table. The browser development path uses the q8 table.

On 40,000 sampled pairs, q8 versus fp32 mean absolute cosine difference was 0.0017. On the 14,000 validation candidates, the same comparison was 0.0020 mean and 0.0110 max.

Validation aggregation:

- 13,357 candidates used a single token
- 643 candidates used mean WordPiece aggregation
- 327 rows had a multi-token target
- No candidate embedding was missing

Useful single-token candidates had mean cosine 0.520 against 0.443 for unsuitable single-token candidates. Multi-token useful candidates had mean cosine 0.496 against 0.468 for unsuitable multi-token candidates. Averaging is usable, and it is a weaker separator than single-token similarity.

Storage:

- fp32 table: 93.8 MB
- q8 table: 23.4 MB
- The q8 table and metadata are gitignored development assets. They are not part of the production thesaurus bundle.

A browser implementation can fetch the q8 table once, dequantize rows on demand, and average WordPiece rows. Keeping a dequantized 93.8 MB Float32 copy in memory is unnecessary. Extracting embeddings from the already loaded ONNX session would avoid a second asset, but the current quantized artifact does not expose that table as a convenient runtime tensor. Shipping the extra 23.4 MB asset is a production decision, not a quality result.

Static embeddings have a clear limitation: antonyms remain close. DistilBERT `happy`/`unhappy` cosine is 0.732, above `happy`/`glad` at 0.587. `cold`/`warm` is 0.582.

## Negative lexical evidence

Open English WordNet 2026 antonym links were indexed by synset ID. Sense evidence fires when the selected original synset lists the candidate lemma, or when the candidate's destination synset is linked as an antonym of that original synset. Lemma-and-POS evidence is a fallback only when sense evidence is absent. A missing antonym link is not treated as compatibility.

The public index is 782 KB and stores antonym maps only.

On validation:

- Sense flags: 37 candidates
- Sense-flagged useful candidates: 0
- Sense-flagged antonym or contradiction errors: 26
- Precision against antonym or contradiction labels: 70.3%
- Recall against those labels: 3.6%
- Useful candidates penalized: 0
- Sense or lemma flags: 68, still 0 useful

The feature is precise and almost never punishes a useful candidate. It has little recall because many rubric antonym or contradiction labels are not WordNet antonyms of the selected sense. On `He gave her a cold response.`, WordNet selected the temperature sense of `cold`, whose antonym is `hot`. `warm` remained unflagged.

## Individual semantic signals

Validation usefulness prediction on the frozen combined pool:

| Signal | Availability | Average precision | Mean lookup AP | AUROC | Spearman usefulness | Semantic | Naturalness | Useful vs severe AUROC | Useful vs antonym AUROC |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Embedding cosine | 100% | 0.212 | 0.403 | 0.658 | 0.170 | 0.233 | 0.116 | 0.683 | 0.609 |
| Sense prior | 22.8% | 0.269 | — | 0.666 | 0.225 | 0.286 | 0.135 | 0.697 | 0.787 |
| Lexical score | 22.8% | 0.282 | — | 0.658 | 0.209 | 0.226 | 0.176 | 0.674 | 0.710 |
| ConCat log probability | 100% | 0.181 | 0.324 | 0.612 | 0.121 | 0.103 | 0.418 | 0.616 | 0.502 |
| Dual-source indicator | 100% | 0.219 | — | 0.584 | 0.281 | 0.228 | 0.139 | 0.588 | 0.592 |
| Sense antonym inverted | 100% | 0.109 | — | 0.501 | 0.018 | 0.036 | -0.046 | 0.502 | 0.518 |
| Frequency | 91.1% | 0.102 | — | 0.448 | -0.057 | -0.084 | 0.080 | 0.438 | 0.425 |

Embedding cosine is available for every candidate and tracks semantic equivalence more closely than ConCat log probability. ConCat still tracks naturalness more closely. Embedding AUROC is 0.648 for WordNet-only candidates, 0.646 for model-only candidates, and 0.668 for dual-source candidates.

The primary hypothesis is partly supported. Embedding similarity adds meaning-preservation information that ConCat probability does not capture well. Explicit antonym evidence is a high-precision veto with low recall, so its standalone AUROC stays near chance.

Successful embedding cases include useful `favourites`, `notorious`, `stiffened`, and `gazed`, all with cosine above 0.83. Failure cases include high-similarity antonyms and contrasts: `faster`/`slower` 0.823, `stiffened`/`loosened` 0.767, and `eager`/`unwilling` 0.752. Low-similarity useful cases include function-word or loosely related substitutions such as `with`, `one`, and `room`. Sense antonym hits include `right`/`wrong`, `bad`/`good`, `bright`/`dull`, and `cold`/`hot`.

## Learned usefulness estimators

Each configuration is regularized logistic regression. Missing lexical, prior, embedding, and frequency values stay missing and are paired with explicit missing-evidence indicators. Frequency is excluded from the primary feature sets.

| Config | Features | Regularization | Fit rows | Calibration rows |
|---|---|---:|---:|---:|
| A existing | ConCat log probability, contextual percentile, provenance, lexical score, sense prior, missing indicators, multi-token indicator | 10 | 31,118 | 12,235 |
| B embed | A plus embedding cosine and embedding-missing | 10 | 31,118 | 12,235 |
| C antonym | A plus sense and lemma antonym indicators | 100 | 31,118 | 12,235 |
| D both | A plus embedding and antonym features | 100 | 31,118 | 12,235 |
| Ablation both-freq | D plus frequency and frequency-missing | 100 | 31,118 | 12,235 |

Exported models live in `src/lib/thesaurus/mlm/rankers/learned-rankers.json` and `public/thesaurus/learned-rankers.json`. Inference is a standardized linear score plus a sigmoid. No machine-learning runtime is required.

Notable coefficients after standardization, configuration D:

- ConCat log probability: +0.439
- Contextual percentile: +0.410
- Embedding cosine: +0.484
- Sense prior: +0.332
- Dual-source provenance: +0.178
- Sense antonym: -0.187
- Lemma antonym fallback: -0.058
- Missing lexical or prior evidence: -0.131
- Lexical score: -0.102

The negative lexical coefficient is a residual effect after prior, provenance, and missingness are already in the model. It is not evidence that lexical score is harmful on its own. In the frequency ablation, frequency is -0.203. Dual-source membership remains a positive feature. Embedding cosine is one of the largest positive weights once it is available.

## Ranking comparison

Every method ranked the same frozen validation pool. Top-1 is reported among lookups that returned at least one suggestion, and across all 287 attempted lookups.

Fixed limit 3:

| Method | Top-1 | Top-1 all | Top-3 | Precision@3 | Cycle precision | Useful coverage | Severe error | Antonym rate | Wrong sense | Oracle gap |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| WordNet baseline | 40.0% | 36.9% | 54.0% | 31.7% | 31.7% | 54.0% | 42.5% | 0.3% | 27.3% | 31.7 |
| Dual-source first | 52.3% | 48.4% | 63.4% | 40.2% | 40.2% | 63.4% | 35.5% | 3.8% | 7.5% | 22.3 |
| Current hybrid | 47.7% | 44.3% | 61.7% | 36.3% | 36.3% | 61.7% | 42.5% | 6.4% | 7.4% | 24.0 |
| ConCat log probability | 37.2% | 34.5% | 56.4% | 31.3% | 31.3% | 56.4% | 45.7% | 9.5% | 7.8% | 29.3 |
| Logistic existing | 49.2% | 45.6% | 66.6% | 42.4% | 42.4% | 66.6% | 33.2% | 2.9% | 10.8% | 19.2 |
| Logistic + embeddings | 50.4% | 46.7% | 69.0% | 43.2% | 43.2% | 69.0% | 28.4% | 3.0% | 10.9% | 16.7 |
| Logistic + antonyms | 50.4% | 46.7% | 66.9% | 42.6% | 42.6% | 66.9% | 32.8% | 2.4% | 10.5% | 18.8 |
| Logistic + embeddings + antonyms | 51.9% | 48.1% | 69.3% | 44.1% | 44.1% | 69.3% | 27.4% | 2.1% | 10.5% | 16.4 |
| Logistic + semantic + frequency | 53.4% | 49.5% | 69.7% | 43.9% | 43.9% | 69.7% | 28.9% | 2.9% | 11.4% | 16.0 |

Fixed limit 8 useful coverage: dual-source 72.5%, logistic existing 77.7%, logistic + embeddings 78.7%, logistic + embeddings + antonyms 78.4%, frequency ablation 79.4%. Oracle coverage remains 85.7%.

The improvements come from both learned weighting and the new semantic features. Existing-feature logistic ranking already beats dual-source first on top-3 success, cycling precision, useful coverage, and severe error rate, while remaining slightly behind on top-1. Adding embeddings produces the largest further drop in severe errors. Adding antonyms mainly reduces antonym rate. Configuration D is the strongest primary model: at limit 3 it matches dual-source top-1 within 0.3 points, raises cycling precision from 40.2% to 44.1%, raises useful coverage from 63.4% to 69.3%, and lowers severe error from 35.5% to 27.4%.

The frequency ablation has the highest validation top-1 among the learned models. It is reported as a controlled ablation. Frequency remains excluded from the primary feature set.

Paired top-1 changes at limit 8:

- Dual-source first versus logistic + embeddings + antonyms: 22 improved, 23 regressed, 242 unchanged
- Existing features versus embeddings + antonyms: 20 improved, 13 regressed, 254 unchanged
- Existing features versus embeddings: 16 improved, 13 regressed
- Existing features versus antonyms: 3 improved, 0 regressed

Polysemy accounts for 4 of the dual-source-to-D top-1 gains and no regressions. Professional examples regress 4 times against dual-source. Collocation regresses 3 times. Benchmark examples improve 17 and regress 12. Semantic features help more than they hurt relative to the existing-feature ranker, while top-1 against dual-source first remains a near tie.

Remaining unsuitable suggestions from the frequency-ablation ranker at limit 8 are still dominated by semantic drift (799), wrong word sense (280), unnatural collocation (219), incorrect grammatical form (141), and antonym or contradiction (94).

## Confidence calibration

Uncalibrated logistic estimates on validation:

| Config | Brier | ECE | Platt Brier | Platt ECE |
|---|---:|---:|---:|---:|
| Existing | 0.086 | 0.027 | 0.090 | 0.064 |
| Embeddings | 0.085 | 0.037 | 0.090 | 0.077 |
| Antonyms | 0.086 | 0.028 | 0.089 | 0.064 |
| Both | 0.084 | 0.037 | 0.089 | 0.076 |
| Both + frequency | 0.085 | 0.040 | 0.091 | 0.081 |

Configuration D reliability, uncalibrated:

| Predicted bin | Count | Mean estimate | Observed usefulness |
|---|---:|---:|---:|
| 0.0–0.1 | 6,533 | 0.062 | 0.038 |
| 0.1–0.2 | 4,643 | 0.141 | 0.102 |
| 0.2–0.3 | 1,539 | 0.242 | 0.177 |
| 0.3–0.4 | 632 | 0.342 | 0.291 |
| 0.4–0.5 | 269 | 0.441 | 0.353 |
| 0.5–0.6 | 116 | 0.545 | 0.509 |
| 0.6–0.7 | 88 | 0.649 | 0.614 |
| 0.7–0.8 | 65 | 0.749 | 0.615 |
| 0.8–0.9 | 74 | 0.853 | 0.743 |
| 0.9–1.0 | 41 | 0.932 | 0.902 |

The low and high ends are reasonably close. Mid-range estimates are still optimistic. Most candidates sit below 0.3, which is consistent with a pool whose useful rate is about 10.8%. These numbers are usefulness estimates. They are not production probabilities.

## Adaptive suggestion limits

Thresholds were swept on the frequency-ablation ranker because it had the highest validation top-1. Zero suggestions are allowed. The 21 analysis failures abstain on every fixed-limit policy, and those abstentions are appropriate.

| Policy | Top-1 all | Top-3 | Cycle precision | Useful coverage | Severe error | Abstention | Inappropriate abstention | Avg suggestions | 0 / 1 / 2 / 3 / 4+ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Fixed limit 1 | 49.5% | 49.5% | 53.4% | 49.5% | 20.3% | 7.3% | 0.0% | 0.93 | 21 / 266 / 0 / 0 / 0 |
| Fixed limit 3 | 49.5% | 69.7% | 43.9% | 69.7% | 28.9% | 7.3% | 0.0% | 2.78 | 21 / 0 / 0 / 266 / 0 |
| Fixed limit 5 | 49.5% | 69.7% | 37.1% | 76.0% | 35.2% | 7.3% | 0.0% | 4.63 | 21 / 0 / 0 / 0 / 266 |
| Fixed limit 8 | 49.5% | 69.7% | 31.0% | 79.4% | 41.2% | 7.3% | 0.0% | 7.41 | 21 / 0 / 0 / 0 / 266 |
| Adaptive, threshold 0.245 | 49.1% | 67.6% | 32.6% | 71.8% | 38.7% | 9.8% | 21.4% | 7.32 | 28 / 16 / 22 / 32 / 189 |
| Adaptive, threshold 0.298 | 48.8% | 63.8% | 39.0% | 67.2% | 32.3% | 13.6% | 38.5% | 4.88 | 39 / 40 / 36 / 25 / 147 |
| Adaptive, threshold 0.394 | 46.0% | 57.8% | 52.1% | 59.2% | 19.8% | 24.7% | 56.3% | 2.44 | 71 / 62 / 43 / 33 / 78 |

At matched coverage near the fixed limit 3 operating point, adaptive lists are longer and less precise. At matched average suggestion count near 2.8, the adaptive threshold 0.394 raises cycling precision to 52.1% and lowers severe error to 19.8%, but useful coverage falls to 59.2% and 56.3% of abstentions still had a useful candidate in the pool. Threshold-induced abstention is 13.9% of lookups at that point. Unsuitable-pool abstention is 3.5%. Analysis-failure abstention remains 7.3%.

The learned estimator supports better fixed short lists. It does not yet support short, adaptive, high-quality cycling lists. Tightening the threshold still removes useful candidates before it produces reliably short lists, because many unsuitable candidates keep mid-range usefulness estimates.

## Inspector and browser measurements

The development inspector and `/dev/thesaurus` harness can select combined retrieval, each learned ranker, and a usefulness threshold. Combined lookups record provenance, contextual and lexical features, embedding cosine, embedding aggregation, antonym evidence, estimated usefulness, calibration status, threshold acceptance, suggestion count, feature latency, ranking latency, and lookup latency. Ranking and threshold changes apply on the next lookup. An active cycling session keeps the list captured at lookup time.

Measured WASM lookups on `/dev/thesaurus` with DistilBERT ConCat and logistic embeddings-plus-antonyms ranking:

- `I'm happy with the product.`: 152.3 ms lookup, 143.1 ms inference, 0.9 ms features, 7.5 ms ranking, 8 suggestions. Top suggestions: pleased, satisfied, laughing, glad, contented, thrilled, content, delighted. `unhappy` had cosine 0.731, a sense antonym flag, usefulness 0.022, and stayed out of the cycling list.
- `He gave her a cold response.`: 203.1 ms lookup, 2.4 ms features, 7.8 ms ranking. `warm` remained eligible because the selected sense antonym is `hot`.
- Same cold lookup with threshold 0.40: 188.8 ms lookup, 1.6 ms features, 5.4 ms ranking, 4 suggestions. Candidates below 0.40 were rejected. Returning fewer than 8 suggestions is supported.
- `The soup was lukewarm and disappointing.`: 146.2 ms lookup, 1.3 ms features, 3.6 ms ranking. `lukewarm` is the WordPiece sequence `luke`, `##war`, `##m`.

The first combined lookup after a cold asset load spent hundreds of milliseconds attaching features while the q8 table, antonym index, and ranker JSON were fetched. Warm feature attachment is about 1–2 ms.

Node feature preparation on the 287 validation lookups and 14,000 candidates took 780.5 ms, or 2.72 ms per lookup, including antonym and embedding attachment.

Editor cycling latency was not measured. The document editor on the local collaboration path remained paused with `Reconnecting. Editing is paused.`, and PartyKit connect attempts for the sample document returned 401. No placeholder cycling time is reported.

## Browser deployment feasibility

The ranker JSON is a few kilobytes and can run in JavaScript without a machine-learning runtime. The antonym index is 782 KB. The q8 embedding table is 23.4 MB extra on top of the existing DistilBERT assets. Offline quality improvement does not establish production feasibility. The embedding table stays a development asset until that download and memory cost is accepted or the embeddings are read from the already loaded model.

## Recommendation

Keep the production thesaurus unchanged.

Use logistic ranking with existing features, embedding cosine, and sense antonym evidence as the experimental ranker, with a fixed suggestion limit of 3. That configuration is the strongest primary model on cycling precision, useful coverage, and severe error rate, and it nearly matches dual-source-first top-1.

Keep frequency out of the primary ranker. The frequency ablation is a small top-1 gain and a regression on cycling precision and severe error relative to configuration D.

Do not enable adaptive suggestion counts. The usefulness estimator is good enough to reorder candidates and to reject some low-scoring ones, and it is not yet reliable enough to choose list length.

The next experiment should attack the remaining meaning errors that static embeddings and WordNet antonyms miss: wrong sense selection, fluent contradictions that are not WordNet antonyms, and semantic drift. Better sense evidence would also make the current antonym feature less brittle. Any additional embedding asset should be justified by measured browser cost, not by offline ranking gains alone.
