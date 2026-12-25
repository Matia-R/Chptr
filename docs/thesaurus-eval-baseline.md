# Thesaurus evaluation baseline

This is a local, pre-judgment baseline. It uses the real thesaurus pipeline and the versioned `v1` dataset. It does **not** include LLM candidate judgments. Gemini generation and judging could not run because the configured Google AI project returned depleted prepaid credits.

Node timings in the run artifacts are not browser latency.

## Dataset

| Split | Examples |
|---|---:|
| Train | 862 |
| Validation | 287 |
| Held-out test | 288 |
| Regression | 22 |
| Total scored examples | 1,437 + 22 regression |

Sources:

- 1,132 SWORDS v1.1 examples, CC-BY-3.0-US
- 305 curated coverage examples added because LLM generation was unavailable
- 0 organic examples yet
- 0 LLM-generated examples yet

Human and curated replacements are non-exhaustive. The held-out test partition was scored only after the infrastructure was in place and was not used to change ranking or filtering.

The curated set covers every required linguistic category, including contrastive groups. Those groups are kept intact and spread across train, validation, and test.

## Local reference metrics

These numbers measure overlap with non-exhaustive reference lists. They are not a substitute for cycling-list usefulness judgments.

### Validation

| Strategy | Pool reference recall | Cycling reference recall | Coverage |
|---|---:|---:|---:|
| Baseline | 0.277 | 0.214 | 0.882 |
| BERT-Mini model-only | 0.171 | 0.069 | 0.878 |
| BERT-Mini hybrid | 0.274 | 0.226 | 0.868 |
| BERT-Small hybrid | 0.274 | 0.226 | 0.868 |
| DistilBERT hybrid | 0.274 | 0.237 | 0.868 |

Paired top-3 reference hits, DistilBERT hybrid versus baseline: 24 hybrid-only successes, 5 baseline-only successes, on 251 examples with references. That is a directional gain, not yet a judged quality result.

### Held-out test

| Strategy | Pool reference recall | Cycling reference recall | Coverage |
|---|---:|---:|---:|
| Baseline | 0.286 | 0.226 | 0.903 |
| BERT-Mini model-only | 0.184 | 0.071 | 0.892 |
| BERT-Mini hybrid | 0.274 | 0.234 | 0.892 |
| BERT-Small hybrid | 0.274 | 0.238 | 0.892 |
| DistilBERT hybrid | 0.274 | 0.239 | 0.892 |

Paired top-3 reference hits, DistilBERT hybrid versus baseline: 23 hybrid-only successes, 6 baseline-only successes, on 243 examples with references.

### Regression suite

| Strategy | Pool reference recall | Cycling reference recall | Coverage |
|---|---:|---:|---:|
| Baseline | 0.700 | 0.379 | 1.000 |
| BERT-Mini model-only | 0.275 | 0.100 | 1.000 |
| BERT-Mini hybrid | 0.700 | 0.546 | 1.000 |
| BERT-Small hybrid | 0.700 | 0.529 | 1.000 |
| DistilBERT hybrid | 0.700 | 0.546 | 1.000 |

Hybrid ranking improves cycling overlap with the historical regression references. On the larger validation and test partitions the same direction is visible, but the absolute gains are small. Differences among BERT-Mini, BERT-Small, and DistilBERT hybrid are smaller still. Pool recall stays close to baseline because hybrid currently reranks the WordNet pool rather than retrieving a different pool. Model-only retrieval is weaker on both pool and cycling overlap.

About 120 validation examples and 118 test examples had no human reference recovered in the DistilBERT hybrid pool. That is a retrieval problem, not only a ranking problem. SWORDS majority substitutes are often outside the current WordNet expansion.

On both validation and test, all four compared contrastive groups changed their suggestion lists across contexts. That shows the lists are not identical, not that the context-specific replacements were the right ones.

## Cost estimate

A dry run over the validation strategies estimated 6,973 unique candidate judgments for 287 examples.

A dry run over the held-out test strategies estimated 6,947 unique candidate judgments for 288 examples.

Scaled to the 1,437-example dataset, a full non-exhaustive judging pass is roughly:

- 35,000 unique candidate judgments
- about $1.40 at the configured Gemini Flash estimate of $0.10 / $0.40 per million input/output tokens
- plus a later LLM generation pass if curated coverage examples are replaced or supplemented

These prices are estimates. No paid judging or generation was started. A full run still needs restored API credits and explicit approval.

A small pilot, for example 12 validation examples, would be on the order of a few hundred judgments and a few cents, once billing works.

## What this baseline does not yet show

Usefulness, antonym rate, grammatical error rate, cycling precision, and abstention quality all require candidate judgments. Reference overlap can miss a good suggestion that no annotator wrote down, and it can reward a list that also contains several unsuitable items.

## Recommended next experiments

Do these only after a judged pilot and a frozen rubric:

1. Restore Gemini billing, generate the targeted LLM examples, and replace or supplement the curated coverage set.
2. Run a 12-example judged pilot, then human-review the 100-item calibration set at `/dev/thesaurus/calibrate`.
3. After approval, judge validation first. Keep the held-out test partition unused for weight or threshold search.
4. Use cached candidate traces to compare hybrid weights, suggestion limits, and abstention thresholds without rerunning masked-language-model inference.
5. Investigate retrieval misses separately from ranking misses, especially rare vocabulary and SWORDS substitutes absent from WordNet.
6. Compare first-token multi-token scoring against a better candidate scoring method only after judged cycling precision is available.
7. Keep production ranking unchanged until a held-out judged comparison supports a specific change.
