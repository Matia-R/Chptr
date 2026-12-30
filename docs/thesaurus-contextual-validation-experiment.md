# Experiment 4: Contextual substitute validation

This is a development-only quality experiment. Production-default claims below are historical: at the time of the experiment, lookups defaulted to the WordNet baseline. Current builds disable the thesaurus in production unless `NEXT_PUBLIC_THESAURUS_ENABLED` is set, and the enabled default is the contextual pipeline. Combined retrieval, DistilBERT ConCat input, candidate eligibility, morphology, normalization, provenance, `rubric.v1`, and dataset partitions stay frozen from Experiments 2 and 3. The held-out test partition was not used.

The question: after Experiment 3 ranking, does directly comparing contextual representations of the original and substituted sentences improve the identification of useful lexical substitutions enough to justify an efficient local implementation?

## Setup

All comparisons reuse the frozen WordNet + DistilBERT ConCat candidate pools, linguistic features, learned rankers, and evaluator judgments from Experiment 3. The primary baseline is the logistic ranker with embeddings and antonym features (`lr-both`).

Validation references reproduced from Experiment 3:

- Full-pool oracle useful coverage: 85.7%
- Average useful candidates per lookup: 5.28
- Top-1 usefulness across all attempted lookups: 48.1%
- Fixed limit 3 useful coverage: 69.3%
- Fixed limit 3 cycling precision: 44.1%
- Fixed limit 3 severe semantic error rate: 27.4%
- Fixed limit 3 antonym rate: 2.1%

Train has 862 examples and 43,353 judged eligible candidates. Validation has 287 examples, 21 empty analyses, and 14,000 judged eligible candidates. Useful means `excellent` or `acceptable`. Severe semantic error means semantic equivalence of 1 or lower.

Contextual extraction used the matching `distilbert-base-uncased` checkpoint, snapshot `12040accade4e8a0f71eabdb258fecc2e7e948be`, and the production tokenizer in `public/mlm/distilbert`. Local vocab and the Hugging Face snapshot vocab are identical, 30,522 tokens. The fp32 ONNX word-embedding table matches the source model exactly. Current production ONNX graphs expose logits only, so hidden states and attentions were extracted offline in Python. Static input embeddings were not used.

Each original and substituted sentence was encoded in full, without masking the target. Target spans used exact dataset offsets. Multi-token spans used mean aggregation over the complete WordPiece span. Original-sentence representations were reused across candidates. Substitutions were batched.

Signals:

- Last-layer target-span cosine
- Concatenated top-four-layer target-span cosine
- Surrounding-token last-layer cosine, four content tokens on each side
- Non-target context last-layer cosine
- Attention-weighted last-layer cosine
- Zhou-style attention-weighted top-four-layer cosine

Validation extraction covered all 14,000 eligible candidates. No target span was missing. 7 originals and 643 candidates used multi-token aggregation.

## Shortlist oracle analysis

A second-stage validator can only recover useful candidates that survive initial ranking. Eligible pools average 48.8 candidates on validation, so a shortlist is a real computational budget even though the displayed list is shorter.

Validation `lr-both` shortlists:

| Shortlist | Oracle coverage | Avg useful | Missed useful lookups | Max cycle P@1 | Max cycle P@3 | Max cycle P@5 | 0 / 1 / 2 / 3-4 / 5+ useful |
|---|---:|---:|---:|---:|---:|---:|---|
| Top 3 | 69.3% | 1.23 | 47 | 69.3% | 40.9% | 40.9% | 88 / 88 / 69 / 42 / 0 |
| Top 5 | 75.6% | 1.77 | 29 | 75.6% | 53.1% | 35.4% | 70 / 64 / 66 / 79 / 8 |
| Top 8 | 78.4% | 2.30 | 21 | 78.4% | 59.5% | 44.0% | 62 / 53 / 57 / 71 / 44 |
| Top 10 | 80.1% | 2.62 | 16 | 80.1% | 63.3% | 48.6% | 57 / 47 / 51 / 70 / 62 |
| Top 20 | 82.2% | 3.75 | 10 | 82.2% | 70.2% | 58.2% | 51 / 35 / 34 / 66 / 101 |
| Full pool | 85.7% | 5.28 | 0 | 85.7% | 75.7% | 66.3% | 41 / 29 / 28 / 54 / 135 |

Dual-source-first is weaker at every shortlist size. On validation, dual-source top 20 still reaches only 76.0% oracle coverage and misses 28 lookups that contain a useful full-pool candidate.

No evaluated shortlist below the full pool retains 90% of average useful candidates. Top 20 is the smallest learned-ranker shortlist that keeps validation oracle coverage within 4 points of the full pool and leaves only 10 lookups whose useful candidates sit entirely outside the shortlist. Top 8 and top 10 remain the more realistic computational budgets if a later browser implementation cannot absorb 20 extra forward passes.

The second-stage rankers below were trained and evaluated on the `lr-both` top 20 shortlist. That shortlist raises the useful rate from 10.8% in the full pool to 20.3%.

## Individual contextual validation signals

Validation usefulness prediction on the frozen combined pool:

| Signal | AP | Mean lookup AP | AUROC | Semantic | Naturalness | Useful vs severe | Useful vs antonym | Useful vs fluent contradiction |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Top-4 target cosine | 0.370 | 0.525 | 0.804 | 0.463 | 0.225 | 0.841 | 0.730 | 0.717 |
| Last-layer target cosine | 0.361 | 0.516 | 0.792 | 0.448 | 0.226 | 0.827 | 0.712 | 0.698 |
| Experiment 3 `lr-both` | 0.369 | 0.481 | 0.766 | 0.345 | 0.289 | 0.794 | 0.735 | 0.718 |
| Surrounding-token cosine | 0.230 | 0.474 | 0.674 | 0.284 | 0.191 | 0.698 | 0.634 | 0.630 |
| Static embedding cosine | 0.212 | 0.403 | 0.658 | 0.233 | 0.116 | 0.683 | 0.609 | 0.606 |
| Attention top-4 cosine | 0.205 | 0.412 | 0.661 | 0.252 | 0.185 | 0.684 | 0.599 | 0.596 |
| ConCat log probability | 0.181 | 0.323 | 0.612 | 0.103 | 0.418 | 0.616 | 0.502 | 0.463 |
| Attention last-layer cosine | 0.187 | 0.392 | 0.633 | 0.222 | 0.158 | 0.653 | 0.575 | 0.575 |
| Non-target context cosine | 0.151 | 0.409 | 0.572 | 0.140 | -0.044 | 0.586 | 0.585 | 0.617 |

Top-4 target cosine is the strongest standalone usefulness signal in this experiment. It exceeds static embeddings, ConCat probability, and the Experiment 3 ranker on AUROC, mean lookup AP, and semantic correlation. ConCat still tracks naturalness more closely.

The new signal is not a restatement of the old ones. Spearman correlation with static embedding cosine is 0.516, with `lr-both` 0.454, and with ConCat log probability 0.091.

Useful candidates have mean top-4 target cosine 0.840, against 0.770 for unsuitable candidates and 0.795 for antonym or contradiction errors. The separation is real and incomplete. Contextual target similarity does not reliably distinguish synonyms from antonyms. `faster`/`slower` scores 0.944, `right`/`left` 0.908, and `cold`/`warm` 0.899 on one validation sentence. Attention-weighted sentence scores sit near 0.99 for almost every substitution because most tokens stay unchanged, so they add little independent ranking information.

Category slices for top-4 target cosine:

- Polysemy: AUROC 0.775, against embedding 0.699 and `lr-both` 0.782
- Collocation: AUROC 0.741, against embedding 0.696
- Multi-token targets or replacements: AUROC 0.706, against embedding 0.553
- Useful versus semantic drift: AUROC 0.798, against embedding 0.648
- Useful versus antonym or contradiction: AUROC 0.730, against embedding 0.609 and `lr-both` 0.735

Contextual validation helps most on drift and multi-token substitutions. It does not beat the Experiment 3 ranker on antonym discrimination, and it still assigns high scores to wrong-sense `bright` replacements such as `radiant`, `shiny`, and `luminous`.

Successful contextual cases include useful `caution`/`care`, `almost`/`about`, and `bad`/`wrong`, where static cosine is below 0.45 and target cosine is above 0.86. Failure cases include low-scoring useful substitutions such as `good`/`cracking` and high-scoring fluent contradictions.

## Sentence-level NLI comparison

Contextual target embeddings improved usefulness ranking and left antonym and contradiction errors insufficiently separated. A lightweight NLI model was therefore evaluated offline as a quality reference.

- Model: `cross-encoder/nli-MiniLM2-L6-H768`
- Architecture: MiniLMv2 cross-encoder, 6 layers, hidden size 768
- Parameters: 82,120,707
- Training: SNLI and MultiNLI
- License: Apache-2.0
- Quantized availability: official qint8 ONNX exports of about 82.8 MB, plus fp32 ONNX of about 329 MB
- Browser feasibility: possible in principle through ONNX Runtime Web or Transformers.js, as a second model beside DistilBERT

Both original-to-substituted and substituted-to-original directions were scored. Whole-sentence NLI is not treated as proof of lexical equivalence.

| Signal | AP | Mean lookup AP | AUROC | Semantic | Naturalness | Useful vs antonym | Useful vs fluent contradiction |
|---|---:|---:|---:|---:|---:|---:|---:|
| Minimum bidirectional entailment | 0.285 | 0.471 | 0.740 | 0.371 | -0.024 | 0.863 | 0.876 |
| Mean bidirectional entailment | 0.276 | 0.466 | 0.727 | 0.357 | -0.011 | 0.856 | 0.869 |
| Inverted max contradiction | 0.260 | 0.382 | 0.697 | 0.291 | 0.063 | 0.853 | 0.857 |

NLI is weaker than top-4 target cosine as a general usefulness ranker, and much stronger at antonym and fluent-contradiction detection. On `The editor's cold review...`, NLI marks `warm` as a contradiction with probability 0.998 and `icy` as an entailment. It also misfires: useful `walked`/`jogged` is scored as a contradiction, and some rubric antonym or contrast labels such as `cool`/`nice` are treated as entailments. Naturalness correlation is near zero.

NLI stayed offline. It was not added to the production application.

## Learned second-stage ranking

Second-stage models are regularized logistic regressions trained on training-partition candidates from the same top-20 `lr-both` shortlist used at validation. Contrastive and partition groups stayed together in the internal fit/calibration split and in 5-fold regularization selection. Ranking uses the uncalibrated usefulness estimate. The held-out test partition stayed closed.

| Method | Features |
|---|---|
| A | Frozen Experiment 3 `lr-both` |
| A retrained | Experiment 3 features, retrained on the shortlist |
| B | Experiment 3 features + last-layer and top-4 target cosine |
| C | Experiment 3 features + surrounding-token and non-target context cosine |
| D | Experiment 3 features + target, surrounding, and attention top-4 cosine |
| E | Experiment 3 features + minimum entailment and max contradiction |
| E + target | Experiment 3 features + target cosine + NLI features |

Fixed limit 3, validation, identical retrieved pools and shortlist budget:

| Method | Top-1 | Top-1 all | Top-3 | Precision@3 | Cycle precision | Useful coverage | Severe error | Antonym rate | Wrong sense | Shortlist oracle gap |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A `lr-both` | 51.9% | 48.1% | 69.3% | 44.1% | 44.1% | 69.3% | 27.4% | 2.1% | 10.5% | 12.9 |
| A retrained | 51.5% | 47.7% | 68.6% | 43.5% | 43.5% | 68.6% | 27.6% | 2.1% | 10.4% | 13.6 |
| B target | 61.3% | 56.8% | 71.4% | 50.8% | 50.8% | 71.4% | 21.2% | 2.4% | 10.0% | 10.8 |
| C surround | 57.9% | 53.7% | 71.1% | 47.9% | 47.9% | 71.1% | 23.9% | 1.9% | 10.0% | 11.1 |
| D combo | 60.9% | 56.4% | 71.4% | 50.1% | 50.1% | 71.4% | 21.4% | 2.1% | 10.5% | 10.8 |
| E NLI | 55.3% | 51.2% | 72.1% | 47.7% | 47.7% | 72.1% | 23.4% | 1.4% | 9.1% | 10.1 |
| E + target | 60.5% | 56.1% | 72.8% | 52.1% | 52.1% | 72.8% | 19.5% | 1.3% | 9.0% | 9.4 |

Retraining the Experiment 3 features on the shortlist does not explain the gain. Contextual target similarity does. B raises top-1 usefulness across all attempted lookups from 48.1% to 56.8%, cycling precision from 44.1% to 50.8%, and useful coverage from 69.3% to 71.4%, while cutting severe errors from 27.4% to 21.2%. Adding surrounding or attention features on top of target cosine does not improve B.

NLI alone is a weaker top-1 ranker than B, and it is the better contradiction filter. Combining target cosine with NLI gives the cleanest limit-3 list: cycling precision 52.1%, severe error 19.5%, antonym rate 1.3%, wrong-sense rate 9.0%. Top-1 is 0.7 points behind B.

Paired top-1 changes against A:

- B: 31 improved, 6 regressed, 250 unchanged
- C: 20 improved, 4 regressed
- D: 31 improved, 7 regressed
- E: 14 improved, 5 regressed
- E + target: 30 improved, 7 regressed

B gains include `clear`/`distinct` instead of `explicit`, `cold`/`chilly` instead of `cool`, `late`/`delayed` instead of `recent`, and `sharp`/`steep` instead of `distinct`. B regressions include `cool`/`positive` instead of `cold`, and wrong-sense `bright`/`radiant` instead of `brilliant`. Polysemy top-1 rises from 70% to 75% on 20 validation examples. Collocation top-3 falls on a 6-example slice and should not be over-interpreted.

The remaining shortlist oracle gap at limit 3 is 10.8 points for B and 9.4 points for E + target, against a shortlist oracle of 82.2% and a full-pool oracle of 85.7%. Ranking improved more than coverage. Many useful candidates still sit outside the displayed top 3.

After standardization, B gives the largest positive weight to top-4 target cosine (+0.766), then ConCat log probability (+0.535), last-layer target cosine (+0.389), and sense prior (+0.367). Static embedding cosine becomes slightly negative once contextual similarity is present.

## Adaptive suggestion limits

Usefulness estimates were fit on the training shortlist and inspected on validation. Zero suggestions are allowed. Fixed policies still return a list whenever analysis succeeds and the shortlist is non-empty.

On the validation shortlist, B has Brier score 0.129 and expected calibration error 0.052. E + target has Brier 0.124 and ECE 0.045. Both are better Brier scores than the frozen Experiment 3 shortlist estimates, whose Brier score is 0.142 because the shortlist useful rate is higher than the full-pool rate those scores were trained on.

Reliability for B, uncalibrated:

| Predicted bin | Count | Mean estimate | Observed usefulness |
|---|---:|---:|---:|
| 0.0-0.1 | 1,244 | 0.058 | 0.032 |
| 0.1-0.2 | 1,356 | 0.148 | 0.090 |
| 0.2-0.3 | 979 | 0.247 | 0.171 |
| 0.3-0.4 | 679 | 0.347 | 0.300 |
| 0.4-0.5 | 418 | 0.446 | 0.404 |
| 0.5-0.6 | 250 | 0.544 | 0.492 |
| 0.6-0.7 | 144 | 0.642 | 0.562 |
| 0.7-0.8 | 82 | 0.748 | 0.695 |
| 0.8-0.9 | 94 | 0.849 | 0.777 |
| 0.9-1.0 | 44 | 0.926 | 0.886 |

The high end is closer than in Experiment 3. Mid-range estimates remain optimistic.

Matched against B's fixed limit 3 operating point:

| Policy | Coverage | Cycle precision | Severe error | Avg suggestions | Abstention | Inappropriate abstention |
|---|---:|---:|---:|---:|---:|---:|
| B fixed limit 3 | 71.4% | 50.8% | 21.2% | 2.78 | 7.3% | 0% |
| B adaptive, coverage-matched | 71.1% | 44.4% | 24.6% | 5.53 | 13.6% | 30.8% |
| B adaptive, count-matched | 61.3% | 56.8% | 15.1% | 2.77 | 22.0% | 49.2% |
| E + target fixed limit 3 | 72.8% | 52.1% | 19.5% | 2.78 | 7.3% | 0% |
| E + target adaptive, count-matched | 61.0% | 60.3% | 12.1% | 2.77 | 24.7% | 54.9% |

At matched coverage, adaptive lists are longer and less precise. At matched average suggestion count, adaptive lists are cleaner and withhold useful alternatives. Stronger semantic evidence improves the usefulness estimator, and it still does not beat a short fixed list.

Abstention sources at the B count-matched threshold 0.451:

- Analysis failures: included in the 7.3% analysis-failure rate of every policy that can return zero
- Retrieval failures: lookups whose full pool has no useful candidate
- Shortlist exclusions: useful candidates present in the full pool and absent from the top 20
- Threshold rejections: useful shortlist candidates removed by the confidence cutoff

At that operating point, threshold abstention is 9.4% of lookups. The fixed limit 3 policies abstain only on the 21 analysis failures.

## Performance and implementation constraints

These measurements are Python/PyTorch on this machine. They are not browser latencies and should not be read as WASM or WebGPU timings.

Contextual DistilBERT extraction, full validation pool, MPS, batch size 32:

- Forward passes: 447 batched invocations
- Sequences: 14,266, including 266 original sentences reused across candidates
- Input tokens: 631,372
- Elapsed time: 75.7 s
- Median batch: 65.2 ms
- p95 batch: 158.2 ms

Top-20 validation shortlist, same setup:

- Forward passes: 175
- Sequences: 5,556
- Input tokens: 252,284
- Elapsed time: 36.6 s

Unbatched per-lookup contextual validation, one original plus the shortlist, MPS:

| Shortlist | Sequences | Median | p95 |
|---|---:|---:|---:|
| Top 3 | 4 | 13.5 ms | 24.6 ms |
| Top 5 | 6 | 15.0 ms | 17.6 ms |
| Top 8 | 9 | 16.8 ms | 18.3 ms |
| Top 10 | 11 | 18.2 ms | 20.6 ms |
| Top 20 | 21 | 28.0 ms | 32.2 ms |

The same top-8 lookup on CPU took a median 81.4 ms. NLI for a top-8 shortlist, both directions, took a median 41.2 ms on MPS for 16 pair classifications.

A batched invocation is not the same as the amount of inference. Batch size 32 reduced wall time for offline scoring and does not describe a single browser lookup.

Additional assets and memory:

- DistilBERT source model: 66,362,880 parameters, about 254 MB fp32 weights
- Current quantized DistilBERT ONNX: 65 MB, logits only
- NLI model: 82.1 million parameters; qint8 ONNX about 82.8 MB if a later browser path is built
- Hidden-state extraction currently needs a development export or the source model, because production graphs do not expose hidden states or attentions

The production constraints remain local inference, no round-trip APIs, warm lookups ideally under 300 ms, p95 under 500 ms, and near-instant cycling. Experiment 3 already measured DistilBERT ConCat warm WASM lookups around 150-215 ms. Adding 9 to 21 extra DistilBERT passes, or a second NLI model, is unlikely to fit that budget without batching, a smaller validator, selective validation, or a distilled ranker. Those optimizations were not implemented here. No custom training or distillation was performed.

## Inspector

The development inspector now states that contextual substitute validation is offline-only. Current ONNX graphs expose logits, so the inspector does not show hidden-state similarity, NLI scores, reranked order, or validation latency. Browser inference results were not simulated. Active cycling lists remain the lists captured at lookup time.

## Recommendation

Keep the production thesaurus unchanged.

Contextual substitute validation provides a sufficiently large quality improvement to justify engineering an efficient local implementation. The useful signal is target-span contextual similarity, especially the concatenated top four DistilBERT layers. Surrounding-token and attention-weighted sentence scores add little once the target span is compared directly.

Use a learned-ranker shortlist, not the full eligible pool, as the first implementation budget. Top 20 retains most validation oracle coverage. Top 8 or top 10 is the more realistic first browser budget.

Do not treat contextual cosine as an antonym detector. If contradiction filtering becomes the next quality target, NLI is the stronger offline reference, and it is a second model with its own download, memory, and latency cost.

Do not enable adaptive list lengths yet. Fixed short lists remain cleaner at matched coverage.

The next engineering step is a browser-compatible hidden-state export of the existing DistilBERT weights, measured on the current WASM and WebGPU backends, with original-sentence reuse and candidate batching. Only if that path cannot meet the latency budget should the project consider a smaller validator or distillation. Any production change should wait for those measurements.
