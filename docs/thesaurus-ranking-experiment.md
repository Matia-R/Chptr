# Experiment 2: Combined candidate retrieval and confidence-aware ranking

This is a development-only ranking experiment. Production-default claims below are historical: at the time of the experiment, lookups defaulted to the WordNet baseline and full masking. Current builds disable the thesaurus in production unless `NEXT_PUBLIC_THESAURUS_ENABLED` is set, and the enabled default is the contextual pipeline. Ranking scores in this report are uncalibrated ordering signals.

The question: after DistilBERT ConCat and WordNet already retrieve a useful combined pool, how well do the existing ranking signals select those useful candidates, and can those scores support adaptive suggestion counts?

## Setup

Combined retrieval unions the existing WordNet pool with DistilBERT ConCat predictions from one forward pass. Morphological processing, target normalization, original-word exclusion, and candidate eligibility stay the same as the repaired Experiment 1 baseline. Shared surfaces keep WordNet lexical score, sense prior, frequency, and provenance, and also keep the ConCat score. Model-only candidates keep frequency when the dictionary has it; lexical score and sense prior stay missing.

WordNet candidates are scored from the same ConCat prediction distribution. Single-token surfaces use the mask log probability. Multi-token WordNet surfaces use the first WordPiece only. Model retrieval still proposes single WordPiece tokens, so the combined pool does not add multi-token model candidates. On validation, 628 of 14,000 eligible candidates used this first-token approximation. Every eligible validation candidate received a ConCat score.

All ranking comparisons reuse one frozen combined pool per partition. Train has 862 examples, 57 empty analyses, 43,353 eligible candidates, oracle useful coverage 86.9%, and 6.98 useful candidates per lookup. Validation has 287 examples, 21 empty analyses, 14,000 eligible candidates, oracle useful coverage 85.7%, and 5.28 useful candidates per lookup. The held-out test partition was not used.

Judgments reuse frozen `rubric.v1` and the Grok agent workflow. Useful means `excellent` or `acceptable`. Severe semantic error means semantic equivalence of 1 or lower. Weight search used only the training partition. Ranking comparison and threshold selection used validation.

Reference points from the repaired Experiment 1 baseline:

- WordNet oracle coverage: 66.2%
- DistilBERT ConCat oracle coverage: 80.1%
- Combined oracle coverage: 85.7%
- Combined average useful candidates: 5.28
- DistilBERT ConCat actual top-1 usefulness: 34.8%

## Combined pool

Validation provenance precision is highly uneven:

| Provenance | Eligible | Useful | Precision |
|---|---:|---:|---:|
| WordNet and ConCat | 501 | 281 | 56.1% |
| WordNet only | 2,693 | 291 | 10.8% |
| ConCat only | 10,806 | 944 | 8.7% |

Train shows the same pattern: dual-source precision 51.4%, WordNet-only 10.3%, model-only 12.8%. The combined ceiling is real, and most of the useful mass is still buried in a large low-precision pool.

## Ranking strategies

Every method ranked the same frozen validation pool and returned at most 8 suggestions. Top-1 is reported over lookups that returned at least one suggestion, and over all 287 attempted lookups.

| Method | Top-1 | Top-1 all | Top-3 | Cycle precision | Useful coverage | Severe error |
|---|---:|---:|---:|---:|---:|---:|
| Dual-source first | 52.3% | 48.4% | 63.4% | 26.9% | 72.5% | 48.1% |
| Current hybrid | 47.7% | 44.3% | 61.7% | 25.8% | 73.2% | 50.0% |
| ConCat log probability | 37.2% | 34.5% | 56.4% | 22.9% | 68.3% | 53.5% |
| Normalized contextual | 37.2% | 34.5% | 56.4% | 22.9% | 68.3% | 53.5% |
| Fitted available | 37.2% | 34.5% | 56.4% | 22.9% | 68.3% | 53.5% |
| ConCat + frequency | 36.8% | 34.1% | 52.6% | 21.4% | 67.9% | 54.7% |
| Available hybrid | 35.0% | 32.4% | 54.7% | 21.6% | 67.9% | 54.6% |
| ConCat + lexical | 35.0% | 32.4% | 57.1% | 22.4% | 68.3% | 53.9% |
| ConCat + prior | 35.0% | 32.4% | 55.4% | 22.4% | 67.9% | 54.0% |
| Sense prior | 34.6% | 32.1% | 62.0% | 23.7% | 69.7% | 49.7% |
| Lexical score | 32.3% | 30.0% | 57.8% | 22.2% | 71.4% | 53.1% |
| Frequency | 12.4% | 11.5% | 24.7% | 10.8% | 47.7% | 70.6% |

Train confirms the same order. Dual-source first reaches 59.0% top-1, current hybrid 53.3%, and ConCat log probability 43.7%.

The current hybrid formula still helps on this combined pool, but the gain comes from treating missing lexical, prior, and frequency values as zero. That zero-fill prefers WordNet-backed candidates and especially dual-source candidates. Available hybrid, which omits missing signals and renormalizes the remaining weights, falls back to about the ConCat baseline. Model-only candidates should keep their contextual evidence when lexical evidence is absent; the current hybrid gain is a provenance effect, not evidence that the old blend is the right missing-signal policy.

A training-partition grid search over available-signal weights selected contextual 1.0 and lexical, prior, and frequency 0. Fitted available ranking therefore matches normalized ConCat ranking. The existing blend weights do not improve selection once missing signals are left missing.

Dual-source first is a simple provenance rule: candidates retrieved by both WordNet and ConCat rank ahead of the rest, then ConCat log probability orders the list. It is the strongest current ranking baseline. It still leaves a large gap to the 85.7% oracle.

Lexical, frequency, and prior ranking fall back to min-max ConCat score when the named signal is missing, so model-only candidates are ordered by context rather than dropped to the bottom. Frequency ranking remains harmful even with that fallback.

## Individual signal effectiveness

Validation usefulness prediction:

| Signal | Availability | Average precision | Mean lookup AP | AUROC | Spearman usefulness | Semantic | Naturalness | Useful vs severe AUROC |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Dual-source indicator | 100% | 0.219 | 0.406 | 0.584 | 0.281 | 0.228 | 0.139 | 0.588 |
| Sense prior | 22.8% | 0.269 | 0.661 | 0.666 | 0.225 | 0.286 | 0.135 | 0.697 |
| Lexical score | 22.8% | 0.282 | 0.579 | 0.658 | 0.209 | 0.226 | 0.176 | 0.674 |
| ConCat log probability | 100% | 0.181 | 0.324 | 0.612 | 0.121 | 0.103 | 0.418 | 0.616 |
| Rank percentile contextual | 100% | 0.204 | 0.323 | 0.638 | 0.148 | 0.155 | 0.368 | 0.649 |
| Min-max contextual | 100% | 0.180 | 0.324 | 0.604 | 0.112 | 0.117 | 0.322 | 0.611 |
| Frequency | 91.1% | 0.102 | 0.173 | 0.448 | -0.057 | -0.084 | 0.080 | 0.438 |

Useful ConCat candidates have median log probability -6.40, against -7.19 for unsuitable candidates. The distributions overlap heavily. Sense prior useful median is 0.50 against 0.25 for unsuitable WordNet-backed candidates. Frequency is higher for unsuitable candidates than for useful ones.

Within provenance, ConCat log probability is more informative for WordNet-only candidates (AUROC 0.702) and dual-source candidates (0.699) than for model-only candidates (0.621). Dual-source membership is the strongest usefulness correlate among the globally available signals.

Pairwise Spearman correlations on overlapping candidates show that lexical score and sense prior are redundant (0.653). Lexical score also correlates with frequency (0.497). ConCat log probability is only weakly related to dual-source membership (0.101), so the two signals carry different information.

Valuable signals: dual-source provenance, ConCat log probability, and, among WordNet-backed candidates, sense prior and lexical score.

Redundant signals: lexical score and sense prior largely overlap; normalized contextual ranking does not change within-lookup order relative to raw ConCat log probability.

Detrimental signal: frequency. Its AUROC is below chance, and using it as a ranker collapses top-1 usefulness.

Current hybrid ranking AUROC is 0.643 and dual-source ranking AUROC is 0.652. Available hybrid AUROC is 0.588, below raw ConCat log probability.

## Min-max normalization

Min-max does not change the within-lookup order of a single monotonic signal. It does weaken cross-lookup comparability. Raw ConCat AUROC is 0.612; min-max contextual AUROC is 0.604. Rank percentile raises global AUROC to 0.638, while mean lookup average precision stays about 0.323 for raw, min-max, and percentile scores. The ranking loss from min-max is therefore mostly a global comparability loss, which matters for thresholding more than for within-list order.

The mean gap between the top ConCat score and the next score is 8.4% of the lookup range. Only 9 of 266 scored validation lookups have a top-score gap of at least 35% of the range. Outliers exist, but they are not the main reason the current scores fail as usefulness thresholds.

## Adaptive thresholds

Thresholds were swept over validation ranking scores. A candidate is accepted when its ranking score is at least the threshold. These scores are ordering signals. They are not probabilities of usefulness.

Dual-source first with a fixed limit remains stronger than adaptive log-probability thresholds at the same coverage:

| Policy | Top-1 | Top-3 | Cycle precision | Useful coverage | Severe error | Abstention | Avg suggestions | 0 / 1 / 2 / 3 / 4+ |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Fixed limit 1 | 52.3% | 48.4% | 52.3% | 48.4% | 26.3% | 7.3% | 0.93 | 21 / 266 / 0 / 0 / 0 |
| Fixed limit 3 | 52.3% | 63.4% | 40.2% | 63.4% | 35.5% | 7.3% | 2.78 | 21 / 0 / 0 / 266 / 0 |
| Fixed limit 5 | 52.3% | 63.4% | 33.5% | 70.7% | 41.3% | 7.3% | 4.63 | 21 / 0 / 0 / 0 / 266 |
| Fixed limit 8 | 52.3% | 63.4% | 26.9% | 72.5% | 48.1% | 7.3% | 7.41 | 21 / 0 / 0 / 0 / 266 |
| Adaptive, coverage 63.8% | 52.5% | 56.8% | 16.5% | 63.8% | 64.1% | 16.4% | 12.20 | 47 / 16 / 11 / 13 / 200 |
| Adaptive, coverage 72.5% | 53.4% | 59.9% | 13.8% | 72.5% | 67.0% | 12.5% | 21.95 | 36 / 9 / 11 / 5 / 226 |

The 21 empty analyses abstain on every fixed-limit policy, and all of those abstentions are appropriate. Raising a ConCat threshold creates additional abstentions, and inappropriate abstention rises quickly: at the coverage-63.8% operating point, 44.7% of abstentions still had a useful candidate in the pool.

Current hybrid thresholds behave similarly. At hybrid threshold 0.6615, average suggestions fall to 4.88 and cycling precision rises to 27.8%, but useful coverage falls to 64.5% and abstention stays at the analysis-failure floor. At 0.7049, cycling precision reaches 38.9% with 2.44 suggestions, coverage falls to 54.4%, and 36.1% of abstentions are inappropriate.

Adaptive lists stay long because many unsuitable candidates still clear a mid-range ConCat or hybrid score. Tightening the threshold removes useful candidates before it produces short, precise lists. The existing signals are therefore unsuitable for production-style adaptive suggestion counts.

## Remaining failures and the oracle gap

Dual-source first at limit 8 still leaves a 13.2 point gap between 85.7% oracle useful coverage and 72.5% achieved coverage. Top-1 usefulness is 52.3% of non-abstaining lookups, against 5.28 useful candidates in the average pool. Ranking, not retrieval, is now the main quality bottleneck.

Unsuitable dual-source suggestions at limit 8 are dominated by semantic drift (951), wrong word sense (217), unnatural collocation (138), and antonym or contradiction (127). ConCat log probability tracks naturalness more closely than semantic equivalence, so a fluent antonym can outrank a less common substitute. Dual-source membership reduces that failure rate and does not remove it.

The 21 validation analysis failures remain outside ranking. They account for the 7.3% abstention floor on every fixed-limit method.

## Inspector

The development inspector can select combined retrieval, each experimental ranking method, and an adjustable threshold. Combined lookups record provenance, contextual, lexical, prior, frequency, and combined scores, eligibility, threshold acceptance, suggestion count, lookup latency, and cycling latency. Ranking and threshold changes apply on the next lookup. An active cycling session keeps the suggestion list captured at lookup time.

## Recommendation

Keep the production default unchanged.

Use dual-source-first ranking with a fixed short list as the experimental ranking baseline. Limit 3 is the strongest current precision-coverage compromise: top-3 success 63.4% and cycling precision 40.2%. Limit 5 recovers more coverage at a clear precision cost.

Do not treat current hybrid, available hybrid, frequency, or uncalibrated ConCat thresholds as the next production ranker. Drop frequency from later blends. Keep dual-source provenance as an explicit feature. Leave missing lexical evidence missing.

The next ranking work should estimate usefulness more directly than ConCat log probability, especially the gap between naturalness and semantic equivalence, and should do that before any adaptive suggestion count is enabled. Embedding similarity, additional language models, and custom training remain out of scope until that ranking foundation is in place.
