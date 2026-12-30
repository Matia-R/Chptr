# Experiment 1: Target-aware lexical substitution

This is a development-only experiment. Production-default claims below are historical: at the time of the experiment, lookups defaulted to the WordNet baseline and full masking. Current builds disable the thesaurus in production unless `NEXT_PUBLIC_THESAURUS_ENABLED` is set, and the enabled default is the contextual pipeline.

The question: can the existing local masked language models retrieve better substitutes if the original target word stays visible, without changing ranking weights, WordNet filters, or model weights?

## Setup

Four input strategies were run on DistilBERT and BERT-Mini, using the already exported q8 ONNX graphs. No new weights, custom exports, or training were added.

For `I am happy with the product.` and target `happy`:

| Strategy | Input |
|---|---|
| Full mask | `I am [MASK] with the product.` |
| Keep target | `I am happy with the product.` |
| Duplicate input | `I am happy with the product. [SEP] I am [MASK] with the product.` |
| ConCat | `I am [MASK] with the product. [SEP] I am happy with the product.` |

Pair strategies are tokenized as one sentence-pair and scored with one forward pass. BERT graphs receive `token_type_ids`; DistilBERT graphs receive only `input_ids` and `attention_mask`. Keep-target reads logits at the original target position. The other strategies read the `[MASK]` position.

Candidate eligibility, the top-50 retrieval budget, original-word exclusion, and morphological normalization are the same across strategies. Model-generated candidates are not required to appear in WordNet. The original token's probability and rank are recorded before exclusion.

Evaluation used the frozen v1 validation partition of 287 examples. The held-out test partition was not used. Judgments reused the frozen `rubric.v1` agent workflow. Useful means `excellent` or `acceptable`. Severe semantic error means semantic equivalence of 1 or lower.

### Evaluation repair

The first validation pass was not comparable across strategies. Compromise's second-argument lexicon permanently overwrote tags such as Superlative and Plural. A later lookup of the same surface form could then fail analysis, so later strategies skipped examples that the baseline had already analyzed. Inflection now tags only the local document. After that fix, analysis stayed stable across repeated lookups, 266 of 287 examples ran the model on every strategy, and the remaining 21 examples abstained consistently because the current analyzer still cannot resolve them.

The earlier diagnostic ceilings were measured before this repair:

- BERT-Mini masked oracle useful coverage: 47.0%
- WordNet oracle useful coverage: 63.1%
- Combined WordNet and masked-model oracle useful coverage: 74.2%

The repaired validation run is the comparison used below. On that run, WordNet oracle coverage is 66.2%, and BERT-Mini full-mask oracle coverage is 49.5%.

## Candidate generation quality

Oracle metrics use the eligible pool, including candidates dropped only by the suggestion limit.

| Strategy | Useful coverage | Avg useful | 0 / 1 / 2 / 3 / 4+ | Pool precision | Severe error | Useful outside WordNet | Copy at rank 1 |
|---|---:|---:|---|---:|---:|---:|---:|
| WordNet baseline | 66.2% | 1.98 | 97 / 70 / 38 / 22 / 60 | 17.9% | 60.9% | 0 | — |
| DistilBERT mask | 61.0% | 2.40 | 112 / 43 / 29 / 27 / 76 | 6.2% | 80.3% | 551 in 158 examples | 12.4% |
| DistilBERT keep | 79.8% | 3.72 | 58 / 33 / 38 / 37 / 121 | 10.7% | 69.6% | 825 in 215 examples | 93.2% |
| DistilBERT duplicate | 79.4% | 4.16 | 59 / 35 / 25 / 33 / 135 | 10.5% | 70.7% | 946 in 213 examples | 78.2% |
| DistilBERT ConCat | 80.1% | 4.19 | 57 / 35 / 30 / 28 / 137 | 10.7% | 69.8% | 949 in 218 examples | 79.3% |
| BERT-Mini mask | 49.5% | 1.50 | 145 / 43 / 36 / 22 / 41 | 3.9% | 86.7% | 352 in 130 examples | 3.8% |
| BERT-Mini keep | 73.9% | 2.96 | 75 / 42 / 42 / 31 / 97 | 7.6% | 77.9% | 659 in 194 examples | 94.0% |
| BERT-Mini duplicate | 72.1% | 2.68 | 80 / 45 / 40 / 32 / 90 | 6.9% | 79.6% | 589 in 185 examples | 85.7% |
| BERT-Mini ConCat | 71.1% | 2.72 | 83 / 42 / 39 / 30 / 93 | 6.9% | 79.6% | 598 in 186 examples | 84.6% |

Target-aware inputs raise useful coverage on both models. DistilBERT ConCat is the strongest generator: 80.1% coverage, 4.19 useful candidates per lookup, and 137 lookups with four or more useful candidates. BERT-Mini improves too, but its best target-aware strategy is keep-target at 73.9%, and ConCat reaches 71.1%.

Pool precision rises and the severe-error rate falls relative to full masking, but the pools remain noisy. DistilBERT ConCat still marks 69.8% of eligible candidates as severe semantic errors. Antonym-tagged eligible candidates also rise for the pair strategies: DistilBERT mask 4.6%, duplicate 6.3%, ConCat 6.3%. Keep-target is lower at 3.6%, mostly because more of its probability stays on the original word.

### Paired comparison against full masking

A gain is an example where full masking retrieved no useful eligible candidate and the target-aware strategy did. A loss is the reverse.

| Model | Strategy | Gains | Losses |
|---|---|---:|---:|
| DistilBERT | keep | 57 | 3 |
| DistilBERT | duplicate | 54 | 1 |
| DistilBERT | ConCat | 56 | 1 |
| BERT-Mini | keep | 75 | 5 |
| BERT-Mini | duplicate | 69 | 4 |
| BERT-Mini | ConCat | 67 | 5 |

DistilBERT ConCat gains include `back` → `return`, `bad` → `poor, weak, wrong, terrible`, `bright` student → `brilliant, gifted, smart, talented, wise`, `carefully` → `cautiously, thoroughly, closely, thoughtfully`, and `cold` review → `harsh`. Its one coverage loss is `forms` in “large and small forms”, where masking retrieved `animals` and ConCat did not.

BERT-Mini ConCat losses are sense failures rather than empty lookups: `bank` lost `shore`, `book` lost `hold, rent`, `charges` lost `expenses`, `stop` lost `quit`, and `waivers` lost `permission`.

## Combined pool potential

This is an offline union of each model pool with the WordNet pool. No hybrid ranker was implemented or tuned.

| Strategy | Union useful coverage | Union avg useful |
|---|---:|---:|
| WordNet alone | 66.2% | 1.98 |
| DistilBERT mask + WordNet | 80.1% | 3.90 |
| DistilBERT keep + WordNet | 85.7% | 4.85 |
| DistilBERT duplicate + WordNet | 85.4% | 5.28 |
| DistilBERT ConCat + WordNet | 85.7% | 5.28 |
| BERT-Mini mask + WordNet | 77.4% | 3.21 |
| BERT-Mini keep + WordNet | 84.7% | 4.28 |
| BERT-Mini duplicate + WordNet | 83.3% | 4.03 |
| BERT-Mini ConCat + WordNet | 82.9% | 4.07 |

Target-aware generation is complementary, not just a rediscovery of WordNet. DistilBERT ConCat retrieved 949 useful candidates absent from the WordNet pool, across 218 examples. The union ceiling is 85.7%, above the 78% evaluation target.

## Current cycling lists

Oracle gains are larger than the lists the current ranker actually shows. Ranking was not changed.

| Strategy | Lookups with a useful suggestion | Top-1 useful |
|---|---:|---:|
| WordNet baseline | 184 / 287 (64.1%) | 106 |
| DistilBERT mask | 113 / 287 (39.4%) | 37 |
| DistilBERT keep | 196 / 287 (68.3%) | 98 |
| DistilBERT duplicate | 191 / 287 (66.6%) | 95 |
| DistilBERT ConCat | 194 / 287 (67.6%) | 100 |
| BERT-Mini mask | 73 / 287 (25.4%) | 16 |
| BERT-Mini ConCat | 151 / 287 (52.6%) | 50 |

DistilBERT ConCat often retrieves a useful word and still opens with an antonym or wrong sense. On the `bad` example the pool contains `poor, weak, wrong, terrible`, but the cycle list starts with `good`. On the cold-review example the pool contains `harsh`, but the cycle list starts with `warm`. Across validation, 41 DistilBERT ConCat lookups open with a candidate judged as an antonym or wrong sense.

## Motivating example

The experiment was not tuned for this sentence.

`I am happy with the product.`

- DistilBERT mask ranks `happy` fifth at p 0.071. Top predictions: `obsessed`, `pleased`, `satisfied`, `impressed`. Filtered suggestions start `pleased, satisfied, familiar`.
- DistilBERT keep copies `happy` at p 0.990. After exclusion the remaining mass is thin: `pleased` 0.006, then `excited`, `thrilled`.
- DistilBERT duplicate copies `happy` at p 0.679, with `pleased` 0.120 and `satisfied` 0.048.
- DistilBERT ConCat copies `happy` at p 0.589, with `pleased` 0.185 and `satisfied` 0.057. Suggestions start `pleased, satisfied, delighted, thrilled`, and still include `unhappy`.

Long sentence: `you're happy with the product, it's too late`

- DistilBERT mask already prefers `satisfied` at 0.604.
- Keep, duplicate, and ConCat copy `happy` at about 0.97, 0.88, and 0.93. After exclusion, ConCat still surfaces `satisfied, pleased, unhappy`.
- BERT-Mini target-aware strategies copy `happy` at about 0.96–0.997. The remaining suggestions are weak: `good`, `pleased`, `happier`, `unhappy`.

Seeing the original word helps DistilBERT keep satisfaction adjectives near the top, and it also makes copying the default first prediction. The original word is excluded before suggestions are shown, so copying is a retrieval tax rather than a displayed candidate.

## Failure analysis

**Original-word copying.** Keep-target copies the original at rank 1 on 93–94% of model lookups. Duplicate and ConCat copy on about 78–86%. Full masking copies on 12.4% of DistilBERT lookups and 3.8% of BERT-Mini lookups. Copying does not prevent useful retrieval after exclusion, but it concentrates the distribution and, for keep-target, leaves little probability for alternatives.

**Antonyms.** Pair strategies retrieve more useful substitutes and more antonyms. `unhappy` remains near the top of the happy examples. Current ranking does not separate those from synonyms.

**Incorrect senses.** Target-aware inputs can lock onto the wrong sense. BERT-Mini ConCat lost `shore` for river `bank` and `hold, rent` for verb `book`. DistilBERT ConCat still opened the cold-review list with `warm`.

**Multi-token targets.** Seven validation targets split into multiple WordPieces: `ephemeral`, `wishful`, `pretentious`, `vagrants`, `tiniest`, `approving`, `receptive`. Masked strategies replace the whole span with one `[MASK]` and record `multi-token-target-single-mask`. Keep-target reads only the first piece and records `multi-token-target-first-position`. That approximation fails in the cycle list: DistilBERT keep returns fragments such as `of, ep, en` for `ephemeral`, `pre, the, of` for `pretentious`, and `va, the, whore` for `vagrants`. BERT-Mini keep retrieved no useful candidate on any of the seven multi-token examples. ConCat still retrieved some useful substitutes, including `foolish` for `wishful` and `responsive` for `receptive`, but multi-token generation remains unsupported as a full-span prediction.

**Truncation.** No validation lookup exceeded the model sequence limit. Context-window mode, when enabled, still windows pair inputs by a character radius and records `context-window-character-approx`.

## Limitations

- Transformers.js tokenizers for these local models do not return offset mappings. Target spans are aligned by separately encoding the prefix, target, and suffix, then checking that the pieces reconstruct the sentence.
- Keep-target multi-token prediction uses the first target token only.
- Masked multi-token targets are replaced by a single `[MASK]`, so the model is not asked to regenerate the original number of pieces.
- Copy statistics use the first WordPiece of the target surface.
- Candidate scores use the first WordPiece of each candidate. This is the existing model-only scoring rule, not a new ranker.
- Agent judgments are not exhaustive human ground truth.

## Performance

Node timings are not browser timings. Browser measurements were taken on the development harness after judging had finished.

### Browser

Cold first lookup after a fresh harness load: DistilBERT 1663 ms, BERT-Mini 1066 ms. No main-thread long tasks were observed during those cold lookups; model work stayed in the worker.

Warm short sentence, `I'm happy with the product.`:

| Model | Strategy | Lookup median / p95 | Inference median / p95 |
|---|---|---|---|
| DistilBERT | mask | 93.5 / 98.0 ms | 85.0 / 92.1 ms |
| DistilBERT | keep | 89.4 / 105.3 ms | 82.2 / 98.1 ms |
| DistilBERT | duplicate | 130.5 / 141.8 ms | 125.5 / 136.4 ms |
| DistilBERT | ConCat | 130.5 / 148.8 ms | 125.1 / 143.5 ms |
| BERT-Mini | mask | 47.3 / 83.6 ms | 41.5 / 64.0 ms |
| BERT-Mini | ConCat | 61.7 / 63.0 ms | 57.4 / 58.9 ms |

Warm long sentence, the motivating happy sentence:

| Model | Strategy | Lookup median / p95 | Inference median / p95 |
|---|---|---|---|
| DistilBERT | mask | 214.8 / 223.5 ms | 207.6 / 215.2 ms |
| DistilBERT | keep | 213.9 / 216.0 ms | 207.6 / 209.9 ms |
| DistilBERT | duplicate | 384.0 / 427.7 ms | 378.2 / 420.4 ms |
| DistilBERT | ConCat | 378.8 / 382.1 ms | 373.5 / 376.7 ms |
| BERT-Mini | mask | 97.7 / 100.5 ms | 91.3 / 94.2 ms |
| BERT-Mini | ConCat | 163.8 / 174.7 ms | 159.1 / 169.9 ms |

One forward pass is not free when the sequence doubles. On the long sentence, DistilBERT pair inputs rose from 37 tokens to 73 and roughly doubled inference time. Those pair lookups miss the preferred 300 ms warm target, while remaining under the 500 ms p95 target. BERT-Mini pair lookups stayed under 300 ms. Repeated identical lookups were deterministic. Editor cycling on a DistilBERT ConCat session measured 0.7–2.3 ms, under the 10 ms target.

### Node

On the same long sentence, 20 warm runs:

| Model | Strategy | Tokens | Infer median / p95 |
|---|---|---:|---|
| DistilBERT | mask | 37 | 57.5 / 82.5 ms |
| DistilBERT | keep | 37 | 60.8 / 80.8 ms |
| DistilBERT | duplicate | 73 | 108.5 / 128.9 ms |
| DistilBERT | ConCat | 73 | 112.4 / 150.0 ms |
| BERT-Mini | mask | 37 | 43.3 / 45.7 ms |
| BERT-Mini | ConCat | 73 | 85.1 / 86.7 ms |

Node cold initialization was 494 ms for DistilBERT and 87 ms for BERT-Mini. Across the validation run, median inference was about 55 ms for DistilBERT single-sentence inputs and 81 ms for pair inputs; BERT-Mini was about 46 ms and 67–68 ms.

## Success criteria

Relative to the requested targets:

- Target-aware model oracle coverage reached at least 55%. DistilBERT keep, duplicate, and ConCat are all about 80%. BERT-Mini target-aware strategies are 71–74%.
- Combined pool oracle coverage reached at least 78%. Every target-aware union is above that line. DistilBERT ConCat plus WordNet is 85.7%.
- Useful-candidate richness increased. DistilBERT ConCat has 137 lookups with four or more useful candidates, against 76 for DistilBERT masking and 60 for WordNet.
- Useful candidates absent from WordNet increased. DistilBERT ConCat retrieved 949, against 551 for DistilBERT masking.
- Browser latency is acceptable on short lookups and on BERT-Mini, and mixed for DistilBERT pair inputs on a long sentence.

The earlier 47.0% / 63.1% / 74.2% reference points remain the historical baseline. The repaired run is higher even for full masking, so the target-aware gains should be read against the repaired controls, not only against those earlier numbers.

## Recommendation

Yes. Changing how the original word is presented to the existing models substantially improves candidate retrieval.

Pursue DistilBERT ConCat as the next experimental generator. It has the best DistilBERT coverage and useful-candidate richness, one coverage loss against full masking, and a lower copy rate than keep-target. Keep the production default unchanged.

Do not pursue keep-target as the next generator. It copies the original most aggressively and fails multi-token targets by predicting WordPiece fragments.

Duplicate input is close to ConCat on DistilBERT and is not better enough to prefer. BERT-Mini also benefits from target-aware inputs, but it retrieves fewer useful candidates than DistilBERT and its remaining distribution is weaker after the copy is removed.

The next quality bottleneck is ranking and filtering, not another change to the production default. ConCat can put useful substitutes in the pool and still open the cycle list with an antonym. Any later ranking work should keep this generation result fixed and should continue to treat antonym rate, copy rate, and multi-token targets as separate failure modes.
