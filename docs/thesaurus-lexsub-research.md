# Contextual lexical substitution research and feasibility

Research only. This report does not change production thesaurus behavior, ranking weights, the evaluation rubric, or dataset partitions. Held-out test examples remain unused.

The validation diagnostic found that the current architecture is limited mainly by candidate generation and contextual semantic understanding. Hybrid ranking still operates on a WordNet pool that is essentially the same across BERT-Mini, BERT-Small, and DistilBERT. Fully masked model prediction is a weaker retrieval source than WordNet. The union of those pools is richer than either source alone, which means generation, not ranking-weight tuning, is the first architectural question.

Chptr constraints used throughout:

- Instant or near-instant suggestions.
- Local browser inference.
- No external LLM or round-trip API during thesaurus use.
- Context-aware lexical alternatives, not generic masked prediction, rewriting, or generation.
- Minimal impact on editor responsiveness and application footprint.

Preferred performance targets, treated as measurement goals rather than rejection criteria: warm lookup under 300 ms, P95 under 500 ms, cycling under 10 ms, no noticeable typing degradation, and no external API calls during inference.

Literature metrics (`best`, `P@1` on LS07/CoInCo/SWORDS) are not comparable to Chptr's derived rubric.v1 usefulness. They are reported only as published evidence of method direction.

## 1. Relevant lexical substitution research

### What the task requires

Lexical substitution asks for a replacement of one target word in a sentence such that the replacement:

1. preserves the intended meaning of the original word,
2. fits the local context,
3. remains grammatically compatible.

A masked language model that sees only the surrounding context solves a different task: predict any word that is plausible in that slot. That prediction can be a synonym, a hypernym, an antonym, a collocate, or a word of the opposite polarity. The current Chptr MLM path is this cloze task. `src/lib/thesaurus/mlm/mask.ts` replaces the target span with one `[MASK]`, and `src/lib/thesaurus/mlm/runtime.ts` reads the mask-position distribution from a single forward pass.

Zhou et al. (2019) state the same failure directly: masking produces contextually fit but semantically different candidates, while leaving the target unmasked concentrates almost all probability on the original word.

### Zhou et al., ACL 2019: partial embedding dropout plus validation

[BERT-based Lexical Substitution](https://aclanthology.org/P19-1328/) uses uncased BERT-large and two stages.

**Proposal.** Dropout is applied to the target word's input embedding, zeroing a subset of dimensions (paper ratio 0.3). The model therefore still sees a degraded trace of the target, unlike full masking. Candidates are ranked by a proposal score that excludes the original token.

**Validation.** Each candidate is substituted into the sentence and scored by attention-weighted cosine similarity between the original and substituted contextual representations, using the concatenation of the top four BERT layers. The final score combines proposal and validation.

Published results:

| Setting | LS07 P@1 | CoInCo P@1 |
|---|---:|---:|
| Embedding dropout only | 13.1 | 14.3 |
| Dropout + validation | 51.1 | 56.3 |

Dropout alone is a weak ranker. Most of the published gain comes from validation, which requires an additional forward pass per candidate. Arefyev et al. (2020) and Lin et al. (2022) both report that Zhou's original numbers were difficult to reproduce, and that the original code was unavailable. Later papers that reimplemented the method obtained much lower scores. Treat the 51.1 / 56.3 figures as unreplicated upper bounds.

This method addresses candidate generation through partial target retention, and semantic validation through sentence-level representation comparison.

### Arefyev et al., COLING 2020: keep the target in mind

[Always Keep your Target in Mind](https://aclanthology.org/2020.coling-main.107/) compares target-injection methods on context2vec, ELMo, BERT, RoBERTa, and XLNet, mostly large models, with no task-specific fine-tuning.

Injection methods:

- **Original / keep-target input.** Leave the target visible and read the distribution at the target position. Exclude the original token afterwards.
- **Duplicate input.** Present a second copy of the sentence with the target hidden, so one copy retains the target and the other asks for a prediction.
- **Dynamic patterns.** Rewrite the sentence as patterns such as `target and [MASK]`.
- **+embs.** Combine the contextual proposal distribution with embedding similarity to the original target word.

Table 2, same post-processing for every model:

| Model | SemEval P@1 | CoInCo P@1 |
|---|---:|---:|
| BERT (sees target) | 38.34 | 42.56 |
| BERT+embs | 41.64 | 46.05 |
| RoBERTa | 32.00 | 34.77 |
| RoBERTa+embs | 44.13 | 46.54 |
| XLNet | 31.70 | 38.16 |
| XLNet+embs | 49.48 | 51.48 |

Findings that matter for Chptr:

- Models that already see the target are strong baselines. BERT keep-target P@1 is 38.34 on SemEval, well above Zhou's dropout-only 13.1.
- +embs is usually the best injection method, especially for recall, and still uses one forward pass.
- Duplicate input helps Transformer models and is weaker for LSTM models.
- Dynamic patterns can be worse than not seeing the target, because a pattern such as `verb and _` invites related actions rather than substitutes.
- If the original token is not excluded, XLNet+embs P@1 collapses to 0.4 / 2.5 because the model copies the target.
- Substitute validation is treated as orthogonal and expensive.

Code: [bsheludko/lexical-substitution](https://github.com/bsheludko/lexical-substitution) points to [Samsung/LexSubGen](https://github.com/Samsung/LexSubGen), Apache-2.0. The paper repository itself does not list a separate license.

This family addresses candidate generation and a cheap semantic prior. It does not replace sentence-level validation.

### LexSubCon, ACL 2022: WordNet-guided mix-up and multi-signal ranking

[LexSubCon](https://aclanthology.org/2022.acl-long.87/) combines lexical knowledge with contextual proposal.

**Mix-up embedding.** Instead of random dropout, the target input embedding is interpolated with the mean embedding of WordNet synonyms:

\[
X' = \lambda X_{\text{target}} + (1-\lambda)\overline{X}_{\text{synonyms}}, \quad \lambda = 0.25
\]

If the target is absent from WordNet, Gaussian noise is added to the target embedding instead.

**Candidate pool.** WordNet synonyms, hypernyms, and hyponyms, plus candidates proposed by the mix-up BERT model.

**Ranking signals.** Mix-up proposal score, Zhou-style validation, gloss similarity after fine-tuned WSD, and sentence similarity from a fine-tuned `stsb-roberta-large` model.

Published comparison of embedding policies on BERT-large, proposal-only:

| Policy | LS07 P@1 | CoInCo P@1 |
|---|---:|---:|
| Mask | 27.0 | 31.7 |
| Dropout | 38.8 | 39.5 |
| Gaussian | 38.9 | 39.7 |
| Keep | 39.2 | 39.7 |
| Mix-up | 40.8 | 41.3 |

Full LexSubCon: LS07 P@1 51.7, CoInCo P@1 50.5. Mix-up is only a small proposal gain over keep or dropout. The large end-to-end numbers depend on the validation, gloss, and sentence-similarity stack.

The paper uses uncased BERT-large for proposal and validation, GlossBERT for sense selection, and RoBERTa-large for sentence similarity. That stack is on the order of 1.1B parameters. Reported LS07 runtime was 74k seconds, versus 30k seconds for their BERT reimplementation. Implementation: [gmichalo/LexSubCon](https://github.com/gmichalo/LexSubCon), Apache-2.0. Gloss and similarity checkpoints are downloaded by repository scripts; they are not the official Hugging Face weights Chptr currently ships.

LexSubCon is the clearest published argument for combining a lexical pool with a target-aware model pool. The published system is not a browser architecture.

### Lin et al., NAACL 2022: gloss-regularized pretraining

[Improving Contextual Representation with Gloss Regularized Pre-training](https://aclanthology.org/2022.findings-naacl.68/) argues that a fully masked MLM learns `p(x | context without target)`, while lexical substitution needs a distribution closer to `p(x | full sentence)`, which the authors decompose into masked contextual probability plus a PMI term for contextual token similarity. They further pretrain BERT-base and RoBERTa-base so that contextual token representations align with dictionary glosses.

SC GR-RoBERTa-base, no post-process: LS07 P@1 47.4, CoInCo P@1 48.8. With +embs and validation: CoInCo `best` 15.2. This is the strongest published evidence that a model can propose meaning-preserving substitutes from the unmasked sentence distribution.

No official checkpoint was found. The only Hugging Face hit for `gr-roberta-base` is an unrelated Macedonian model. Reproducing GR pretraining would be custom training, not reuse of Chptr's current weights.

### ConCat, ICAART 2025

[ConCat](https://arxiv.org/abs/2502.04173) concatenates the masked sentence with the original sentence so the model predicts `[MASK]` while still seeing the target in the second sentence. The published system uses `roberta-base`, then filters candidates with WordNet synonym, antonym, hypernym, hyponym, meronym, and holonym lists.

Published benchmark scores are much lower than Zhou or LexSubCon: LS07 P@1 21.67, CoInCo P@1 34.66. The authors note that Zhou's original scores could not be replicated. Human preference in their survey favored ConCat over their reimplementation of Zhou and, in some settings, over gold substitutes. The paper also argues that lexical substitution is not only synonym substitution, and that CoInCo gold labels contain inconsistencies.

Code: [sebischair/ConCat](https://github.com/sebischair/ConCat), MIT. This is a one-pass, weight-preserving injection method. Its published quality is not strong enough to treat as a drop-in winner, but the mechanism is directly testable on Chptr's existing models.

### Later and adjacent methods

- **ParaLS** (Qiang et al., 2023) decodes substitutes from a pretrained paraphraser. It is a generation system, closer to rewriting than to a thesaurus lookup. It conflicts with the instant-local constraint and with the request to study lexical substitution rather than sentence rewriting. Code: [qiang2100/ParaLS](https://github.com/qiang2100/ParaLS).
- **SenseBERT** and other WSD models improve sense identity, but they are not lexical substitution systems. They become relevant only if a later experiment needs sense-specific gloss selection.
- **Entailment and learned ranking** papers improve candidate ordering after a pool already exists. They do not repair the retrieval ceiling.
- **SWORDS** (Lee et al., 2021) is the lexical-substitution dataset closest to Chptr's evaluation source. Published LS numbers on SWORDS are not interchangeable with Chptr's held-out rubric judgments.

### What the literature agrees on

1. Fully masking the target is the wrong proposal policy for lexical substitution.
2. The model must retain some information about the original word: visible target, duplicated context, partial embedding, mix-up, or a similarity prior.
3. Contextual fit and meaning preservation are different signals. Proposal probability alone is not a sufficient substitute score.
4. Lexical resources and model proposals are complementary.
5. The strongest published rankers add expensive semantic validation.
6. Published systems almost always use BERT-base, BERT-large, RoBERTa, or XLNet. Distilled and miniature BERT results are not reported in these papers.

## 2. Comparison of promising techniques and available models

### Technique comparison

| Technique | Generation | Validation | Extra training | Passes | Reuses current weights | Browser fit |
|---|---|---|---|---|---|---|
| Current full mask | Yes, cloze | No | No | 1 | Yes | Already running |
| Keep-target / original input | Yes | Weak, via visible target | No | 1 | Yes | High |
| Duplicate input | Yes | Indirect | No | 1, longer sequence | Yes | High, latency unmeasured |
| ConCat masked + original | Yes | Indirect | No | 1, about 2x sequence | Yes | High, latency unmeasured |
| +embs similarity prior | Ranking / generation filter | Cheap semantic prior | No | 1 | Yes, if embeddings are available | High |
| Embedding dropout | Yes | No | No | 1 | Weights yes; graph no | Medium, needs re-export |
| Gaussian embedding noise | Yes | No | No | 1 | Weights yes; graph no | Medium |
| WordNet mix-up embedding | Yes, lexical-guided | No | No | 1 | Weights yes; graph no | Medium |
| Zhou contextual validation | No | Yes | No | 1 + N candidates | Weights yes; graph needs hidden states and attentions | Poor for full lists |
| Cheap substituted-sentence similarity | No | Yes, weaker | No | Batched extra passes | Current graphs output logits only | Maybe for top-k only |
| Gloss similarity with a small encoder | Ranking | Yes | Small encoder download | Several | No | Possible later, not first |
| LexSubCon full stack | Both | Yes | Fine-tuned large models | Many | No | Unsuitable |
| GR-BERT / GR-RoBERTa | Yes | Partial | Further pretraining | 1 | No public checkpoint | Future, training-dependent |
| ParaLS paraphraser | Generation by decoding | Meaning-oriented | Pretrained paraphraser | Autoregressive | No | Unsuitable for instant lookup |
| Distillation to Mini/Small | Either | Either | Yes | Depends | Teacher can be larger | Future, after a working teacher |

### Available models relative to Chptr

| Model | Params | Hidden | Current q8 asset | License | Notes |
|---|---:|---:|---:|---|---|
| `google/bert_uncased_L-4_H-256_A-4` (BERT-Mini) | 11.2M | 256 | 19.3 MB | Apache-2.0 | Current miniature; 4 layers, so Zhou's "top four layers" would be the whole model |
| `google/bert_uncased_L-4_H-512_A-8` (BERT-Small) | 28.8M | 512 | 44.7 MB | Apache-2.0 | Same depth as Mini |
| `Xenova/distilbert-base-uncased` | 66M | 768 | 67.7 MB | Apache-2.0 | Strongest current contextual signal; no `token_type_ids` |
| BERT-base / RoBERTa-base | ~110–125M | 768 | not shipped | Apache-2.0 / MIT | Literature default for ConCat and GR; larger than current preferred footprint |
| BERT-large | ~340M | 1024 | not shipped | Apache-2.0 | Zhou and LexSubCon proposal model |
| GR-RoBERTa-base | ~125M | 768 | unavailable | paper only | No official checkpoint found |
| GlossBERT | BERT-base class | 768 | not shipped | research checkpoint | LexSubCon WSD component |
| `stsb-roberta-large` | ~355M | 1024 | not shipped | research / model card | LexSubCon sentence similarity |
| MiniLM sentence encoders | ~22–33M | — | not shipped | typically Apache-2.0 | Possible later validation encoder, not a generator |

Open English WordNet, already used by Chptr, is CC BY 4.0. Sense definitions are present in the dictionary and already used by production traces. They are available for a later gloss experiment without a new lexical download.

## 3. Suitability for Chptr

### Current architecture, verified in code

This note describes the experiment-era product, when production lookup remained the WordNet baseline in `src/lib/thesaurus/rank.ts`. Current builds disable the thesaurus in production unless `NEXT_PUBLIC_THESAURUS_ENABLED` is set, and the enabled default is the contextual pipeline.

Current MLM lookup:

1. Mask the target span with one `[MASK]`.
2. Run one forward pass.
3. Score WordNet surfaces from that mask distribution, using the first WordPiece token.
4. In hybrids, rerank the WordNet pool with contextual, lexical, prior, and frequency weights.
5. In model-only mode, rank cleaned mask predictions.

The inference worker accepts `maskedText` and a candidate list. The runtime calls the model with `input_ids` and `attention_mask` only. BERT graphs also accept `token_type_ids`, and the current runtime does not pass them. DistilBERT graphs accept only `input_ids` and `attention_mask`.

Hybrid candidate collection in `src/lib/thesaurus/mlm/strategies.ts` inflects WordNet lemmas and drops any inflected form containing whitespace. Multiword substitutes are therefore outside the current hybrid MLM pool. Model scoring uses a first-token approximation for multi-token surfaces.

### Validation evidence this research starts from

These figures are from the completed validation diagnostic, not from new experiments:

- WordNet baseline oracle useful coverage: 63.1%.
- Hybrid oracle useful coverage: 60.6%. Hybrid retrieval is slightly below baseline because morphology and eligibility filters drop some WordNet candidates.
- Standalone masked-model oracle useful coverage: 47.0%.
- Combined candidate-pool oracle useful coverage: 74.2%. This is a diagnostic union, not a current strategy ceiling.
- 81 / 287 hybrid lookups, 28.2%, contain three or more useful candidates.
- DistilBERT hybrid top-1 usefulness: 49.4% conditional, 123/249.
- DistilBERT hybrid cycling precision: 32.9%.
- DistilBERT hybrid severe semantic error rate: 41.7%.
- DistilBERT log probability is more predictive of usefulness than the current combined score. Spearman usefulness 0.364 versus 0.324; average precision 0.490 versus 0.405.
- Model predictions in the diagnostic pool were useful at 4.0%.

The current MLM is therefore already informative as a contextual score, and weak as a substitute generator. That matches the literature: a fully masked model estimates contextual plausibility, not preservation of the original word's meaning.

### Suitability judgment

**Keep-target, duplicate input, and ConCat are the most suitable first methods.** They reuse the exported MaskedLM graphs, keep one forward pass, and directly test whether the current models can propose better substitutes once the original word remains visible. Duplicate input and ConCat roughly double sequence length, so latency must be measured. BERT ConCat should pass segment ids; the current runtime does not. DistilBERT has no segment ids and can still concatenate with `[SEP]`.

**+embs is the most suitable first semantic prior.** It can be applied after the same forward pass if the target embedding or an equivalent vector is available. It is a ranking or filtering signal, and should not be mixed into the first generation experiment.

**Embedding dropout, Gaussian noise, and WordNet mix-up are suitable second methods.** Literature on BERT-large shows they beat full masking as proposal policies. They cannot run on the current exported graphs without a new export. Mix-up is the most Chptr-specific of the three because the WordNet synonym inventory already exists. Dropout is stochastic; a thesaurus should use a fixed seed or a deterministic partial mask if this path is chosen.

**Zhou-style validation is scientifically relevant and operationally expensive.** Scoring every WordNet and model candidate with a second contextual pass is unlikely to meet the 300 ms warm-lookup preference on DistilBERT, whose current warm WASM lookup is already 215 ms. A top-k validation pass remains a later ranking experiment if generation improves and ranking is still the remaining error.

**Full LexSubCon, ParaLS, and GR pretraining are poor first investments.** LexSubCon's published stack is far outside the browser budget. ParaLS is paraphrastic generation. GR models have no verified public checkpoint and would require custom training.

**Custom fine-tuning and distillation remain future options.** They become justified only if target-aware use of the existing weights fails to improve oracle coverage on the current small models.

### Small-model caveat

Every strong published number above uses a model larger than BERT-Mini and usually larger than DistilBERT. BERT-Mini has hidden size 256 and 4 layers. DistilBERT has hidden size 768 and 6 layers, distilled from BERT-base. A method that works because BERT-large representations separate senses may fail, or shrink, on these models. The experiments below are designed to measure that transfer rather than assume it.

## 4. Technical feasibility grounded in the codebase

### Verified graph inputs

Inspected local files:

- `public/mlm/bert-mini/onnx/model_quantized.onnx` inputs: `input_ids`, `attention_mask`, `token_type_ids`. Output: `logits`.
- `.cache/mlm/export/bert-mini/model.onnx` has the same inputs and output.
- `public/mlm/distilbert/onnx/model_quantized.onnx` inputs: `input_ids`, `attention_mask`. Output: `logits`.

These graphs cannot accept `inputs_embeds` or an embedding mask. Partial embedding perturbation cannot be implemented by changing tokenizer input alone.

Hugging Face BERT can run from `inputs_embeds` in PyTorch. That path replaces token embeddings only; position and token-type embeddings are still added inside the model. Exporting such a graph is a custom ONNX export, not the current `scripts/prepare-mlm-models.py` pipeline. That script copies Optimum-style exports and dynamically quantizes weights.

Two feasible export designs, neither implemented:

1. A wrapper graph whose inputs are `inputs_embeds`, `attention_mask`, and optionally `token_type_ids`. JavaScript would look up embeddings, apply dropout, noise, or mix-up, then call the graph.
2. A split design: one small embedding graph and one encoder graph. This makes embedding surgery explicit and keeps the encoder reusable.

An explicit embedding-mask input is possible in a custom wrapper: multiply selected embedding dimensions by a mask before the encoder. It is not present in the current graphs. It is also unnecessary if JavaScript already owns the embedding tensor.

Quantized embedding access is an open implementation risk. Dynamic q8 quantization stores integer weights. JavaScript-side mix-up needs either a dequantized embedding table or a separate float embedding asset. DistilBERT tied embeddings at hidden size 768 are larger than BERT-Mini embeddings at hidden size 256. Exact extra bytes were not measured in this phase.

Transformers.js 4.x can run a custom ONNX session if the input names match. The current runtime uses `PreTrainedModel` and passes only `input_ids` and `attention_mask`. A custom-input graph would need a development inference path. WASM and WebGPU remain available through the existing ONNX Runtime Web assets. WebGPU was slower than WASM for the current q8 models on the measured machine, so a new graph should be timed on both backends.

### Target injection on the existing graphs

Keep-target, duplicate input, and ConCat need only token ids. They are compatible with the current graphs.

Required development changes, not made here:

- The worker protocol currently assumes a masked string containing `[MASK]`. Keep-target inference has no mask token. `runMaskedInference` currently throws if the mask token is absent.
- ConCat and duplicate input change sequence length and the prediction index.
- BERT ConCat should set `token_type_ids` so the model can distinguish the masked sentence from the original sentence. The BERT graph accepts that input; the runtime currently omits it.
- Cache keys must include the injection method, otherwise a masked result could be reused for a keep-target lookup.
- The original token, and inflections of the same lemma, must be excluded. Arefyev's ablation shows copy predictions destroy P@1.

Assumption: keep-target DistilBERT will put most probability on the original word, as Zhou observed for BERT. The useful question is whether the remaining distribution is richer and more meaning-preserving than the current mask distribution. That has to be measured.

### Multi-token and multiword support

None of the proposal methods above generate multiword substitutes from one mask position. They still emit one vocabulary token. Multiword WordNet candidates remain a dictionary problem. The current hybrid path already drops whitespace forms. A generation experiment should record multiword WordNet candidates separately and leave morphology policy unchanged until a generation method is chosen.

First-token scoring of multi-token single words remains a known hybrid limitation. The diagnostic already tags `first-token-approx` on unsuitable hybrid suggestions. Target injection does not fix that by itself.

### Integration points

| Area | Current behavior | What a later experiment would touch |
|---|---|---|
| Model preparation | Optimum/Xenova ONNX, q8, `public/mlm` | Unchanged for token-id injection. New export only for embedding inputs or hidden-state outputs |
| Inference worker | `init` / `infer` / `status` / `dispose`; infer payload is masked text | New infer fields for injection method and prediction index |
| Caching | Browser cache `chptr-mlm-v1`; eval cache keyed by model, dtype, masked text, candidates | Cache key must include injection method and input text |
| Candidate generation | Masked top-k or WordNet pool | New development strategy ids; production baseline unchanged |
| Morphology | Lemma analysis, inflection, same-lemma exclusion | Reuse; add explicit original-token exclusion for keep-target methods |
| Evaluation runner | Strategy list, cached inference, eligible-pool records | Add generation-only strategies; keep validation partition |
| Oracle analysis | Eligible-pool useful coverage and richness | Reuse unchanged on the new pools |
| Grok judgment | Cache by candidate and sentence; rubric.v1 | Reuse existing judgments; judge only new pairs |
| Inspector and viewer | `/dev/thesaurus` and `/dev/thesaurus/eval` | Later: show injection method, prediction index, and new provenance |

Production `lookupSynonyms` should stay on the WordNet path during experiments.

### Measured performance baseline

From `docs/thesaurus-mlm-experiment.md`, Node CPU, 20 warm hybrid runs, Apple M1 Pro:

| Model | Asset size | Warm inference median / p95 |
|---|---:|---:|
| BERT-Mini | 20.0 MB | 68.0 / 74.3 ms |
| BERT-Small | 45.5 MB | 68.5 / 76.3 ms |
| DistilBERT | 68.4 MB | 78.9 / 86.0 ms |

Browser warm hybrid lookups on the same machine:

| Model / backend | Warm lookup median / p95 |
|---|---:|
| BERT-Mini / WASM | 99.8 / 114.6 ms |
| DistilBERT / WASM | 215.4 / 220.6 ms |
| DistilBERT / WebGPU | 250.8 / 297.1 ms |

Cycling after a lookup was about 1 ms. These measurements are one machine and are not a cross-device guarantee. They do show that one DistilBERT pass currently fits the preferred 300 ms warm-lookup target, and that a second full pass would put DistilBERT near or over that target. A ConCat sequence of roughly twice the tokens may cost more than the current single-sentence pass even though it is still one forward. That cost is unmeasured.

### Licensing

- Current BERT miniatures, DistilBERT, Transformers.js: Apache-2.0. ONNX Runtime Web: MIT.
- Open English WordNet data used by Chptr: CC BY 4.0.
- LexSubCon code: Apache-2.0. Its downloaded GlossBERT and similarity checkpoints inherit the licenses of those upstream models and should be checked before any reuse.
- LexSubGen: Apache-2.0.
- ConCat: MIT.
- GR-RoBERTa: no checkpoint license to evaluate, because no official checkpoint was found.
- LS07, CoInCo, and SWORDS have their own research licenses. Chptr experiments should continue to use the existing internal evaluation set rather than republishing those corpora.

## 5. Prioritized shortlist

### Experiment 1. Target-visible candidate generation

Compare, on the existing validation partition, candidate pools produced by:

- current fully masked prediction,
- keep-target prediction,
- duplicate-input prediction,
- ConCat prediction.

Run DistilBERT first, then BERT-Mini as the small-model check. Do not change ranking weights. Do not union with WordNet until each generator is measured alone.

This isolates the contribution of target visibility. It reuses current weights and graphs, needs one forward pass, and tests the literature's central claim on the models Chptr already ships.

### Experiment 2. WordNet-guided embedding mix-up

Only after Experiment 1, export a development graph that accepts target embeddings, and compare:

- current full mask,
- keep-target,
- deterministic partial embedding mask or Gaussian noise,
- WordNet synonym mix-up with \(\lambda = 0.25\), and Gaussian noise when WordNet has no synonyms.

Use the same proposal vocabulary and the same eligibility filters. This isolates embedding perturbation from injection-by-input-text. It is the first experiment that requires a new ONNX graph.

### Experiment 3. Combined pool, then a separate semantic filter

Freeze the best generator from Experiments 1 and 2. Then measure two pools with ranking held fixed:

- WordNet pool alone,
- WordNet union target-aware model candidates.

After the generation comparison, and only then, evaluate ranking and filtering on that frozen pool:

- current hybrid score,
- raw model log probability,
- +embs similarity to the original target,
- optional top-k contextual validation if latency allows.

This follows the diagnostic finding that the union pool reaches 74.2% useful coverage, and it keeps generation separate from ranking.

## 6. Implementation and evaluation plan

All experiments use the validation partition only. The held-out test partition stays closed. Existing rubric.v1 judgments are reused whenever the sentence and candidate pair were already judged. New pairs go through the existing external Grok judgment workflow. Oracle metrics use the eligible pool before displayed ranking. Ranked metrics use the existing derived classifications.

Do not retune production ranking weights during these experiments. If a new score is measured, record it as a development signal.

### Experiment 1 plan

Development-only work, after this research phase:

1. Add injection modes to a development inference path: `mask`, `keep`, `duplicate`, `concat`.
2. For keep-target, read logits at the original target index and exclude the original token id.
3. For duplicate and ConCat, construct the two-sentence input, locate the mask index, and pass `token_type_ids` for BERT.
4. Apply the existing model-only cleaning, POS, and morphology filters so pool differences come from the generator.
5. Cache by model, injection mode, and exact input text.
6. Run validation inference and judge only unseen eligible candidates.
7. Report oracle useful coverage, average useful candidates, the 0/1/2/3/4+ richness histogram, pool size, original-token copy rate before exclusion, and warm/P95 latency.

Comparisons:

- full mask versus each target-visible generator,
- DistilBERT versus BERT-Mini for the same generator,
- generator useful rate and severe-error rate on the model's top 10, still without changing the product ranker.

### Experiment 2 plan

1. Export a development BERT-Mini and DistilBERT graph with `inputs_embeds`.
2. Confirm numerical agreement between `input_ids` inference and looked-up embeddings on a masked sentence, within quantization tolerance.
3. Implement mix-up from the existing WordNet synonym list, using the same uncased tokenizer embeddings.
4. Keep proposal, filtering, judgment, and oracle analysis identical to Experiment 1.
5. Measure extra asset size if a float embedding table is required.
6. Record determinism. Dropout must not change the candidate list across repeated lookups of the same sentence.

Compare mix-up against the winning token-id method from Experiment 1. Mix-up is worth keeping only if it improves oracle coverage or useful-candidate richness beyond that method.

### Experiment 3 plan

Generation stage, ranking frozen:

1. Take the winning generator's top eligible candidates.
2. Build the WordNet eligible pool with the current hybrid eligibility rules.
3. Evaluate WordNet alone, model alone, and the union.
4. Report oracle coverage and richness. Do not change displayed ranking yet.

Ranking stage, pool frozen:

1. Rank the frozen union with the current hybrid weights.
2. Rank the same pool by model log probability.
3. Rank by +embs, using a temperature chosen on a small validation slice that is not the held-out test set.
4. If a validation pass is tried, restrict it to the top 8 or top 10 and measure added latency separately.
5. Report top-1 usefulness, top-3 success, cycling precision, severe semantic error rate, abstention, and suggestion count.

### Success criteria

Generation is worth pursuing if, on validation:

- model-only oracle useful coverage rises from 47.0% to at least 55%, or
- the union with WordNet rises from 74.2% to at least 78%, and
- average useful candidates in the hybrid-eligible union rises above 1.92, and
- the share of lookups with three or more useful candidates rises from 28.2% toward 40%.

A generator that only copies the original word, or that increases pool size without increasing useful coverage, fails.

A ranked system is worth pursuing if, on the same frozen pool:

- top-1 usefulness rises from 49.4% conditional,
- cycling precision rises from 32.9%,
- severe semantic error rate falls from 41.7%,
- abstention does not increase merely because the system hides candidates,
- top-3 success improves or holds while severe errors fall.

Performance measurements, after quality is known:

- warm lookup under 300 ms and P95 under 500 ms remain the preferred targets,
- cycling should stay under 10 ms because ranking stays on the already computed candidate array,
- one extra forward pass is acceptable only if quality gains are large and P95 stays near 500 ms,
- asset growth should be justified; Experiment 1 should add no model bytes,
- typing and editor interaction should remain on the main thread, with inference in the worker.

If Experiment 1 improves generation and latency stays inside the preferred band, that is enough to continue. If quality improves only with a second model or a second full pass, the result is still informative, but adoption would need a separate product decision.

## 7. Recommendation

Implement Experiment 1 first: target-visible candidate generation on the existing DistilBERT and BERT-Mini graphs.

Reasons:

- The diagnostic bottleneck is candidate generation and meaning preservation. The current generator hides the target, which is the proposal policy the literature consistently finds weakest for lexical substitution.
- Keep-target, duplicate input, and ConCat can be tested with the weights and ONNX graphs already exported. They do not require custom training, a second model, or a new download.
- The experiment can be scored with oracle coverage and candidate richness before any ranking change, which matches the decision this phase is meant to support.
- DistilBERT warm lookup is currently about 215 ms on the measured machine, so a one-pass method has a realistic chance of remaining inside the preferred latency band. Embedding export and per-candidate validation do not have that starting position.
- If target-visible generation fails on Mini and DistilBERT, that result is decisive: the limitation is the small model's representation, and mix-up or distillation can be considered with evidence. If it succeeds, Chptr can improve retrieval without abandoning the current local inference stack.

Experiment 2 should follow only if Experiment 1 does not recover enough useful candidates, or if keep-target prediction collapses to copies and near-copies. Experiment 3 should follow the winning generator, and should add +embs or contextual validation only after the pool itself is better.

## 8. References

Papers:

- Zhou, Ding, Liu, Liu, and Zhang. [BERT-based Lexical Substitution](https://aclanthology.org/P19-1328/). ACL 2019.
- Arefyev, Sheludko, Podolskiy, and Panchenko. [Always Keep your Target in Mind: Studying Semantics and Improving Performance of Neural Lexical Substitution](https://aclanthology.org/2020.coling-main.107/). COLING 2020.
- Michalopoulos, McKillop, and others. [LexSubCon: Integrating Knowledge from Lexical Resources into Contextual Embeddings for Lexical Substitution](https://aclanthology.org/2022.acl-long.87/). ACL 2022.
- Lin, An, Wu, and Ma. [Improving Contextual Representation with Gloss Regularized Pre-training](https://aclanthology.org/2022.findings-naacl.68/). Findings of NAACL 2022.
- Vladika and Meisenbacher. [Lexical Substitution is not Synonym Substitution: On the Importance of Producing Contextually Relevant Word Substitutes](https://arxiv.org/abs/2502.04173). ICAART 2025. [arXiv HTML](https://arxiv.org/html/2502.04173).
- Qiang et al. [ParaLS: Lexical Substitution via Pretrained Paraphraser](https://aclanthology.org/2023.acl-long.498/). ACL 2023.
- McCarthy and Navigli. SemEval-2007 Task 10, English Lexical Substitution.
- Kremer, Erk, Padó, and Thater. What Substitutes Tell Us — Analysis of an "All-Words" Lexical Substitution Corpus. CoInCo / LS14.
- Lee et al. SWORDS: A Benchmark for Lexical Substitution with Improved Data Coverage and Quality. NAACL 2021.
- Turc et al. Well-Read Students Learn Better: On the Importance of Pre-training Compact Models. 2019. Source of the BERT miniatures.
- Sanh et al. DistilBERT, a distilled version of BERT. 2019.

Implementations and checkpoints:

- [https://github.com/gmichalo/LexSubCon](https://github.com/gmichalo/LexSubCon)
- [https://github.com/Samsung/LexSubGen](https://github.com/Samsung/LexSubGen)
- [https://github.com/bsheludko/lexical-substitution](https://github.com/bsheludko/lexical-substitution)
- [https://github.com/sebischair/ConCat](https://github.com/sebischair/ConCat)
- [https://github.com/qiang2100/ParaLS](https://github.com/qiang2100/ParaLS)
- [https://huggingface.co/google/bert_uncased_L-4_H-256_A-4](https://huggingface.co/google/bert_uncased_L-4_H-256_A-4)
- [https://huggingface.co/google/bert_uncased_L-4_H-512_A-8](https://huggingface.co/google/bert_uncased_L-4_H-512_A-8)
- [https://huggingface.co/Xenova/distilbert-base-uncased](https://huggingface.co/Xenova/distilbert-base-uncased)
- [https://huggingface.co/docs/transformers.js](https://huggingface.co/docs/transformers.js)
- [https://onnxruntime.ai/docs/tutorials/web/](https://onnxruntime.ai/docs/tutorials/web/)

Local evidence used for feasibility:

- `docs/thesaurus-mlm-experiment.md`
- `docs/thesaurus-eval.md`
- `.cache/thesaurus-eval/runs/validation-all/diagnostic.md`
- `src/lib/thesaurus/mlm/lookup.ts`
- `src/lib/thesaurus/mlm/runtime.ts`
- `src/lib/thesaurus/mlm/strategies.ts`
- `src/lib/thesaurus/mlm/mask.ts`
- `scripts/prepare-mlm-models.py`
- inspected ONNX inputs under `public/mlm/`
