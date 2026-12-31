# Experiment 6: Final Performance Optimization

## Executive Summary

Experiment 6 optimized the browser-based contextual thesaurus from Experiment 5 to determine whether it can meet Chptr's production latency, memory, and UX targets while preserving (or improving) suggestion quality — without introducing new linguistic techniques, additional language models, custom training, or distillation.

**Recommendation: 1 — Proceed to V1 release preparation.**

On the primary **WebGPU (`Q4-FP16`)** path with the single tied-weight Validator v2 graph, single-batch mixed-length validation, `±32`-token bounded context, `K=8` validation shortlist, zero separate static embedding table, and conservative capped threshold (`max 3`, threshold `0.26–0.28`), the browser thesaurus beats every production latency target by **3.5× to 12×** while **reducing severe semantic errors from 22.7% to 17.0%** and **raising cycling precision from 49.0% to 54.8%**:

| Metric | Target | Exp 5 Control (WASM q8, K=10, Full, Fixed-3) | Exp 6 WebGPU Primary (`Q4-FP16`, K=8, ±32, Capped-3) | Exp 6 WASM Fallback (`q8-pc`, K=5, ±32, Capped-3) |
|---|---:|---:|---:|---:|
| Harness medium warm median | < 300 ms | 489 ms | **44.1 ms** (-91.0%) | **175.0 ms** (-64.2%) |
| Harness medium warm p95 | < 500 ms | 531 ms | **94.8 ms** (-82.1%) | **238.0 ms** (-55.2%) |
| Harness short / classroom / long quoted | < 500 ms | 342 / 759 / 1,738 ms | **76.8 / 60.9 / 119.0 ms** | **196.6 / 286.7 / 611.9 ms** |
| Live document editor (short / med / class / long) | < 500 ms | Blocked (PartyKit 401) | **66.4 / 76.8 / 101.2 / 139.8 ms** | **167.0 / 272.6 / 384.6 / 615.7 ms** |
| Cache-hit init + first lookup | — | 1,798 ms | **1,122.7 ms** (-37.6%) | **1,119.0 ms** (-37.8%) |
| Subsequent cycling latency | < 10 ms | — | **0.6–0.8 ms** (max 1.2 ms) | **0.6–0.7 ms** (max 0.7 ms) |
| Typing responsiveness (rAF p95 / max) | No degradation | — | **9.8 ms / 10.4 ms** | **9.8 ms / 10.4 ms** |
| Total model + semantic download | Minimize | 96.2 MB (incl. 23.4 MB emb) | **73.8 MB** (0 B emb) | **68.4 MB** (0 B emb) |
| Top-1 usefulness (val, quantized) | Preserve | 57.1% | **56.8%** (fixed-3: 57.1%) | **58.5%** (fixed-3: 58.9%) |
| Useful coverage (val, quantized) | Preserve | 71.4% | **69.3%** (fixed-3: 71.1%) | **68.6%** (fixed-3: 71.8%) |
| Cycling precision (val, quantized) | Improve | 49.0% | **54.8%** (+5.8 pts) | **52.5–54.7%** (+3.5–5.7 pts) |
| Severe semantic error rate (val, quantized) | Reduce | 22.7% | **17.0%** (-5.7 pts) | **16.6–18.8%** (-3.9–6.1 pts) |

All production defaults remain unchanged (`getExperimentConfig()` defaults to `strategy: "baseline"`). The held-out test partition remained completely untouched throughout Experiment 6; all training, calibration, threshold selection, and evaluation used only the frozen training and validation partitions (287 validation examples).

---

## 1. Baseline Control (Experiment 5)

Experiment 5 established the following control configuration: DistilBERT (`Xenova/distilbert-base-uncased`) exported as a custom per-tensor `q8` ONNX validator graph (`public/mlm/distilbert-validator/onnx/model_quantized.onnx`), running single-threaded WASM (`crossOriginIsolated: false`), full-sentence ConCat + contextual validation (`K=10`), same-length batching, fixed top-3 suggestion limit, and a separate `23.4 MB` quantized static embedding table (`distilbert-word-embeddings.bin`).

- **Browser performance (Exp 5 control):**
  - Medium-sentence warm median: **489 ms**; p95: **531 ms**
  - Short sentence: **342 ms**
  - Longer classroom sentence: **759 ms**
  - Long quoted sentence: **1,738 ms**
  - Cache-hit initialization + first lookup: **1,798 ms**
  - Live document editor: blocked by a local PartyKit 401 reconnection loop
- **Validation quality (Exp 5 control, quantized hidden states, K=10, fixed limit 3):**
  - Top-1 usefulness: **57.1%**
  - Top-3 success: **71.4%**
  - Cycling precision: **49.0%**
  - Severe semantic error rate: **22.7%**

---

## 2. Smaller Validation Shortlists (K = 3, 5, 8, 10)

Quantized rankers were trained specifically for each shortlist size `K ∈ {3, 5, 8, 10}` using the actual quantized mixed-batch contextual features (stored in the `v2` multi-shortlist bundle `src/lib/thesaurus/mlm/rankers/contextual-ranker.json` and `public/thesaurus/contextual-ranker.json`, `48.3 KB`) and evaluated on all 287 frozen validation examples.

### 2.1 Validation Quality by Shortlist Size (Fixed Limit 3, Quantized Mixed-Batch Features)

| Shortlist `K` | Val Sequences | Backend Features | Top-1 Useful | Top-3 Success | Cycling Precision | Severe Semantic Error | Shortlist Oracle |
|---:|---:|---|---:|---:|---:|---:|---:|
| **K = 3** | 4 | `v2pc-mixed` (WASM q8) | 56.1% | 69.3% | 44.1% | 27.4% | 70.7% |
| **K = 5** | 6 | `v2pc-mixed` (WASM q8) | **58.9%** | 71.8% | 48.9% | 23.7% | 75.6% |
| **K = 8** | 9 | `v2pc-mixed` (WASM q8) | 57.1% | **72.5%** | 49.2% | 21.9% | 78.4% |
| **K = 10** | 11 | `v2pc-mixed` (WASM q8) | 57.1% | 72.1% | **49.7%** | **21.7%** | 80.1% |
| **K = 3** | 4 | `q4fp16-mixed` (WebGPU) | 56.4% | 69.3% | 44.1% | 27.4% | 70.7% |
| **K = 5** | 6 | `q4fp16-mixed` (WebGPU) | 56.4% | **72.1%** | 49.0% | 23.9% | 75.6% |
| **K = 8** | 9 | `q4fp16-mixed` (WebGPU) | **57.1%** | 71.1% | 49.5% | 22.7% | 78.4% |
| **K = 10** | 11 | `q4fp16-mixed` (WebGPU) | 56.4% | 70.4% | **49.6%** | **22.2%** | 80.1% |

*(Cross-backend transfer sanity check: evaluating the `v2pc`-trained `K=8` ranker directly on `q4fp16-mixed` features yields `56.8%` Top-1, `72.1%` Top-3, `49.4%` cycling precision, and `22.6%` severe errors — confirming strong cross-backend stability.)*

### 2.2 End-to-End Browser Harness Latency by Shortlist Size (`±32` Context, Single Mixed Batch)

Measured in Chromium (Apple Silicon, Metal-3 WebGPU, single-threaded WASM `crossOriginIsolated: false`) via `/dev/thesaurus` end-to-end through the Web Worker and `lookupThesaurus`:

| Backend | Shortlist `K` | Medium Suite Median | Medium Suite p95 | Short | Classroom | Long Quoted | Extra Long |
|---|---:|---:|---:|---:|---:|---:|---:|
| **WebGPU (`Q4-FP16`)** | K = 3 | 43.6 ms | 423.6 ms\* | 84.6 ms | 40.5 ms | 74.9 ms | 74.6 ms |
| **WebGPU (`Q4-FP16`)** | **K = 5** | **36.8 ms** | **89.2 ms** | **70.5 ms** | **47.7 ms** | **90.7 ms** | **92.5 ms** |
| **WebGPU (`Q4-FP16`)** | **K = 8** | **44.1 ms** | **94.8 ms** | **76.8 ms** | **60.9 ms** | **119.0 ms** | **120.3 ms** |
| **WebGPU (`Q4-FP16`)** | K = 10 | 50.4 ms | 100.3 ms | 81.4 ms | 70.0 ms | 138.5 ms | 138.7 ms |
| **WASM (`q8-pc`, 1T)** | K = 3 | 143.2 ms | — | 169.9 ms | 212.2 ms | 458.5 ms | 471.7 ms |
| **WASM (`q8-pc`, 1T)** | **K = 5** | **175.0 ms** | **238.0 ms** | **196.6 ms** | **286.7 ms** | **611.9 ms** | **612.0 ms** |
| **WASM (`q8-pc`, 1T)** | K = 8 | 234.4 ms | 282.2 ms | 278.6 ms | 386.2 ms | 832.4 ms | 839.0 ms |
| **WASM (`q8-pc`, 1T)** | K = 10 | 290.2 ms | 329.8 ms | 313.4 ms | 455.6 ms | 980.5 ms | 993.0 ms |

*\*WebGPU K=3 was the first suite executed after fresh session creation and included a one-time WGSL shader compilation spike on its first distinct tensor shape (`423.6 ms`); its steady-state `mediumCold` latency was `33.1 ms`.*

### 2.3 Recommended Shortlist Size

- **`K = 3` is rejected**: severe semantic errors jump to `27.4%` (+5.5 pts over K=8) and cycling precision drops to `44.1%` because there is too little headroom for contextual reranking to promote valid candidates from ranks 4–8.
- **`K = 8` is recommended for WebGPU (primary)**: it matches `K = 10` on validation quality (`57.1%` Top-1, `71.1–72.5%` Top-3, `49.2–49.5%` cycling precision, `21.9–22.7%` severe errors, `78.4%` shortlist oracle) while cutting WebGPU long-sentence latency from `138.5 ms` to `119.0 ms` and medium median to **`44.1 ms`**.
- **`K = 5` is recommended for WASM fallback**: on single-threaded CPU fallback, `K = 5` cuts medium latency from `290.2 ms` to **`175.0 ms`** (-40%) and long-quoted latency from `980.5 ms` to **`611.9 ms`** (-38%), while retaining `58.9%` Top-1 / `71.8%` Top-3 (at a modest `+1.8 pt` severe-error trade-off vs `K = 8` before adaptive thresholding, shrinking to `+0.1–1.1 pts` after adaptive thresholding).

---

## 3. Eliminating Unnecessary MLM-Head Computation (Validator v2)

### 3.1 Root-Cause Profiling of Experiment 5

ONNX Runtime operator-level profiling on the Experiment 5 validator graph confirmed why merely omitting `logits` from `session.run()` output fetches did not save time:

- The Experiment 5 graph executed the full unquantized FP32 vocabulary projection `(B × S, 768) @ (768, 30522)` plus `DequantizeLinear` on the `30,522 × 768` tied embedding matrix for **every token in every sequence** during contextual validation.
- This unused MLM head accounted for **61–65%** of total validation runtime.
- Additionally, `src/lib/thesaurus/mlm/score.ts` was recomputing `logSumExp` (`Math.exp()` over all 30,522 logits) ~110 times per lookup (~3.36 million `Math.exp()` calls + a full 30k array sort per lookup). Precomputing `logSumExp` once per mask vector eliminated that JS overhead completely.

### 3.2 Validator v2 Graph Architecture (Single Tied-Weight Model Asset)

We exported two single-asset Validator v2 graphs under `public/mlm/distilbert-validator-v2/onnx/` sharing an identical ONNX I/O contract (zero duplicate encoder copies):

- **Inputs**: `input_ids [B, S]`, `attention_mask [B, S]`, `span_mask [B, S]`, `mask_index [n_mask]`, `embed_ids [n_embed]`, plus three boolean control flags: `run_encoder`, `run_mlm`, `run_embed`.
- **Outputs**: `mask_logits [n_mask, 30522]`, `target_last [B, 768]`, `target_top4 [B, 3072]`, `static_embeddings [n_embed, 768]`.
- **Conditional execution (`If` subgraphs)**:
  1. `If(run_encoder)`: runs the 6-layer DistilBERT encoder and computes masked mean-pooled `target_last [B, 768]` and `target_top4 [B, 3072]` **inside the graph** via `span_mask`, avoiding full `[B, S, 768]` hidden-state transfers back to JS.
  2. `If(run_mlm)`: executes **only** during candidate generation (`run_mlm = true`), slicing only the single masked token hidden state (`Gather` via `mask_index`) before projecting through the MLM head (`[1, 768] @ [768, 30522]` instead of `[B × S, 768] @ [768, 30522]`). During contextual validation (`run_mlm = false`), all 11 MLM-head nodes are completely skipped and an empty `[0, 30522]` tensor is returned.
  3. `If(run_embed)`: gathers static rows directly from the encoder's shared `word_embeddings` initializer without running the transformer (`run_encoder = false, run_mlm = false, run_embed = true`).

### 3.3 Exported Graph Variants, Size, Parity, and Verified Execution Skip

| Artifact | Backend | File Size | Quantization | Validation vs PyTorch FP32 (5,290 rows) | MLM-Head Execution Verified Skipped? |
|---|---|---:|---|---|---|
| Exp 5 `model_quantized.onnx` | WASM | 67.6 MB | Per-tensor q8, FP32 MLM head | top4 MAE `0.0174` (p95 `0.0368`) | No (61–65% wasted compute) |
| **v2 `model_quantized.onnx`** | **WASM fallback** | **67.6 MB** (`67,648,164 B`) | Per-channel q8, `MatMulInteger` tied MLM head | **top4 MAE `0.0125` indiv / `0.0139` mixed** | **Yes** (`If(run_mlm)=false` skips all MLM nodes) |
| **v2 `model_q4_fp16.onnx`** | **WebGPU primary** | **73.0 MB** (`73,045,877 B`) | 4-bit block-32 `MatMulNBits` weights + FP16 activations | **top4 MAE `0.0081` indiv & mixed** (2.1× tighter than Exp 5) | **Yes** (`If(run_mlm)=false` skips all 11 MLM nodes) |

---

## 4. Quantized Mixed-Length Batching Diagnosis

### 4.1 Root Cause of Experiment 5's Mixed-Length Discrepancy

In Experiment 5, grouping candidates with different WordPiece lengths into a padded `q8` batch shifted contextual cosine similarities. Diagnostic inspection isolated the exact cause:

1. **Batch-coupled activation quantization**: ONNX `DynamicQuantizeLinear` computes a **single `(scale, zero_point)` scalar pair across the entire `[B, S, H]` activation tensor**. Mixing sequences into one `B > 1` batch changes the global min/max activation bounds, altering quantization step sizes for every row in the batch (even same-length `B > 1` batches shift cosines by `0.003–0.015`).
2. **Not a masking bug**: attention masks were applied accurately (`[PAD]` activations remained within `[-5.25, 0.71]`, strictly inside real token bounds `[-10.12, 3.73]`), and FP32 mixed-length batching matched individual FP32 inference to `7.63e-6`.

### 4.2 Parity & Ranking Impact Across All 5,290 Validation Rows

| Configuration | ORT Calls (287 val) | Pad Token Ratio | Top-4 Cosine MAE vs FP32 | Top-4 Cosine p95 Error | Indiv vs Mixed Max Diff | Fixed-3 Val Quality (`K=10`: Top1 / Top3 / Cyc / Sev) |
|---|---:|---:|---:|---:|---:|---|
| Exp 5 q8 `same_len` | 947 | 0.0% | 0.0174 | 0.0368 | — | 57.1 / 71.4 / 49.0 / 22.7 |
| Exp 5 q8 `mixed` (chunk 11) | 531 (-44%) | 0.9% | 0.0174 | 0.0369 | ~0.015 | Parity preserved |
| **v2 per-channel q8 `indiv`** | 5,290 | 0.0% | **0.0125** | **0.0270** | — | — |
| **v2 per-channel q8 `mixed`** | **287** (1/lookup) | 0.9% | **0.0139** | **0.0294** | ~0.008 | **57.1 / 72.1 / 49.7 / 21.7** |
| **v2 `Q4-FP16` `indiv`** | 5,290 | 0.0% | **0.0081** | **0.0200** | — | — |
| **v2 `Q4-FP16` `mixed`** | **287** (1/lookup) | 0.9% | **0.0081** | **0.0200** | **`2.96e-4`** (mean `1.49e-5`) | **56.4 / 70.4 / 49.6 / 22.2** |

### 4.3 Decision

**Adopt single mixed-length batching (`batchSize = 12`, 1 ORT validation call per lookup for all `K ≤ 10`) on both backends.**
- Under **WebGPU `Q4-FP16`**, FP16 activations do not use `DynamicQuantizeLinear` at all, completely eliminating batch-dependent drift (`meanTop4Diff = 1.49e-5` across all 5,290 rows).
- Under **WASM per-channel `q8`**, per-channel weight quantization is accurate enough that **mixed-length v2 `q8` (`0.0139` MAE) is more accurate than Experiment 5's individual `q8` (`0.0174` MAE)** and slightly improves validation quality (`72.1%` Top-3, `21.7%` severe errors vs Exp 5's `71.4%` / `22.7%`).

---

## 5. Bounded Context Windows

Implemented in `src/lib/thesaurus/mlm/context-window.ts` (3/3 unit tests passing in `context-window.test.ts`), supporting `full`, `centered`, and `clause` strategies with exact WordPiece token budgeting, complete target-span preservation, and character-offset remapping. Also fixed an Experiment 5 bug in `src/lib/thesaurus/mlm/lookup.ts` where `adapter.validate` passed the entire editor paragraph (`input.sentence`) rather than the containing sentence (`masked.sentence`).

Every context-window variant below was evaluated with **freshly recomputed ConCat top-250 candidate generation and freshly recomputed `v2pc-mixed` contextual features** (zero full-sentence cache reuse), on both all 287 validation examples and the 20-example long-sentence subset (sentences exceeding 32 tokens before ConCat duplication).

### 5.1 Quality & Retrieval Impact (Recomputed ConCat + Recomputed Contextual Validation)

| Context Policy | Truncated Lookups | Max ConCat Tokens | MLM Candidates Dropped (of 10,806) | ALL (287) `K=8` Fixed-3 (Top1 / Top3 / Cyc / Sev) | ALL (287) `K=10` Fixed-3 (Top1 / Top3 / Cyc / Sev) | LONG (20) `K=10` Fixed-3 (Top1 / Top3 / Cyc / Sev / sOrc) |
|---|---:|---:|---:|---|---|---|
| `full` | 0 / 266 (0.0%) | 181 | 0 | 56.1 / 71.4 / 49.4 / 22.3 | 56.1 / 70.4 / 49.0 / 23.7 | 55.0 / 70.0 / 43.3 / 26.7 / 80.0% |
| `centered-64` | 1 / 266 (0.4%) | 129 | 0 | 56.1 / 71.4 / 49.4 / 22.3 | 56.1 / 70.4 / 49.0 / 23.7 | 55.0 / 70.0 / 43.3 / 26.7 / 80.0% |
| **`centered-32` (Selected)** | **20 / 266 (7.5%)** | **67** | **1** (0.009%) | **56.4 / 71.8 / 49.2 / 22.6** | **56.1 / 70.7 / 49.1 / 23.6** | **55.0 / 75.0 / 45.0 / 25.0 / 85.0%** |
| `clause-32` | 20 / 266 (7.5%) | 67 | 17 | 56.4 / 72.1 / 49.2 / 22.6 | 56.4 / 71.1 / 49.1 / 23.7 | 55.0 / 80.0 / 45.0 / 26.7 / 85.0% |
| `centered-16` | 137 / 266 (51.5%) | 35 | 76 | 56.1 / 70.7 / 48.6 / 23.7 | 55.7 / 70.0 / 48.8 / 24.4 | Degrades retrieval & errors |

### 5.2 Browser Latency Impact on Long Sentences

| Sentence | Backend (`K`) | Full Context | `centered-32` (`±32` tokens) | Reduction |
|---|---|---:|---:|---:|
| Long Quoted (~45 tok) | WebGPU (`K=10`) | 147.7 ms | **138.5 ms** (`K=8`: **119.0 ms**) | -6.2% (-19.4% w/ K=8) |
| Extra Long (~90+ tok) | WebGPU (`K=10`) | 220.7 ms | **138.7 ms** (`K=8`: **120.3 ms**) | **-37.2%** (-45.5% w/ K=8) |
| Long Quoted (~45 tok) | WASM (`K=5`) | 667.6 ms | **611.9 ms** | -8.3% |
| Extra Long (~90+ tok) | WASM (`K=5`) | 1,092.6 ms | **612.0 ms** | **-44.0%** |

### 5.3 Decision

**Adopt `centered-32` (32-token target-centered window before ConCat, capping ConCat at ≤ 67 tokens).**
- Bounds worst-case latency completely flat on arbitrarily long sentences (`120 ms` on WebGPU `K=8`, `612 ms` on single-threaded WASM `K=5`), preventing the `1,738 ms` Experiment 5 latency spikes.
- Preserves 98.4% top-50 candidate overlap overall (dropping only 1 of 10,806 MLM candidates), while actually **improving** long-sentence Top-3 success (`70.0% → 75.0%`) and lowering long-sentence severe errors (`26.7% → 25.0%`) by trimming distant distracting clauses.
- `centered-16` is too aggressive (truncates 51.5% of inputs and raises severe errors); `clause-32` adds sentence-clause parsing complexity without lowering severe errors compared to `centered-32`.

---

## 6. WebGPU Correctness Investigation & Fallback

### 6.1 Root Causes Found

1. **Why Experiment 5 failed on WebGPU**: Experiment 5's `DequantizeLinear → Transpose → FP32 MatMul` pattern produced corrupted vocabulary logits under ONNX Runtime WebGPU. Meanwhile, running integer `q8` (`MatMulInteger` / `DynamicQuantizeLinear`) on WebGPU produces valid outputs but falls back to CPU kernels with expensive GPU↔CPU round-trip copies.
2. **Initial `Q4-FP16` validation failure**: An early `model_q4_fp16.onnx` export without an `If(run_mlm)` guard threw `[WebGPU] Kernel "[Gemm] /vocab_transform/Gemm" failed. Error: invalid shape specified` whenever `mask_index: []` passed a `[0, 768]` tensor into `Gemm` during validation. Wrapping all 11 MLM-head nodes inside `If(run_mlm)` completely resolved this error.

### 6.2 Multi-Probe Runtime Verification & Automatic WASM Fallback

`src/lib/thesaurus/mlm/validator-runtime.ts` now executes a **3-probe runtime verification suite** (not a single top-token equality check) immediately after loading `model_q4_fp16.onnx` on WebGPU:

1. **ConCat vocabulary prediction distribution probe**: verifies finite log-probabilities, valid softmax normalization, and expected top contextual synonym distribution (not just top-1 identity).
2. **Mixed-length contextual validation probe**: executes a multi-item mixed-length batch containing both single-token and multi-token WordPiece candidates, verifying finite `[B, 768]` / `[B, 3072]` embeddings and expected cosine similarity ordering between valid vs mismatched substitutions.
3. **Static embedding lookup probe**: executes `run_encoder=false, run_embed=true` and verifies finite non-zero embedding vectors and expected cosine similarity ordering.

If WebGPU is unavailable, initialization throws, or any of the three probes fails, the worker transparently falls back to WASM (`model_quantized.onnx`), records `fallback: true` + `fallbackReason` in runtime diagnostics, and never blocks editing. On Chromium (Apple Silicon Metal-3), all three probes pass with **`fallback: false`**, delivering a **4×–7× speedup over single-threaded WASM** (`44.1 ms` vs `234.4 ms` medium median at `K=8`).

---

## 7. Eliminating the 23.4 MB Static Embedding Table

Both Validator v2 graphs expose the model's existing `word_embeddings` initializer through the `run_encoder=false, run_mlm=false, run_embed=true` path (`adapter.embedTokens` wired through `validator-runtime.ts`, `inference.worker.ts`, `protocol.ts`, `client.ts`, `lookup.ts`, `embeddings.ts`, and `semantic-assets.ts`).

- **Numerical fidelity**: `meanAbsCosDiff = 0.001247` vs the FP32 reference embedding table — functionally identical for static cosine features.
- **Latency**: **`0.1 ms`** on WASM and **`2.0 ms`** on WebGPU per lookup (fetching only the ~40–80 unique WordPiece IDs present in that lookup's candidate pool).
- **Verified zero download**: live Chromium Performance Resource Timing confirmed **`embeddingsFetchedCount: 0`** (`0 B` transferred for `distilbert-word-embeddings.bin`).

### Asset Download, Browser Cache, and Memory Footprint

| Asset | Exp 5 Control | Exp 6 WebGPU Primary | Exp 6 WASM Fallback |
|---|---:|---:|---:|
| Model ONNX graph (cached in `chptr-mlm-v1`) | 67.6 MB | **73.0 MB** (`model_q4_fp16.onnx`) | **67.6 MB** (`model_quantized.onnx`) |
| Tokenizer (`tokenizer.json` + config) | 0.7 MB | 0.7 MB | 0.7 MB |
| Separate static embedding table | **23.4 MB** | **0 B (eliminated)** | **0 B (eliminated)** |
| WordNet dictionary + antonyms + ranker JSON | ~4.5 MB | ~4.5 MB (`contextual-ranker.json`: 48 KB) | ~4.5 MB (`contextual-ranker.json`: 48 KB) |
| **Total first-visit model + semantic download** | **96.2 MB** | **78.2 MB** (model+tok: 73.8 MB) | **72.8 MB** (model+tok: 68.4 MB) |
| **Browser Cache API storage (`chptr-mlm-v1`)** | 91.7 MB | **73.8 MB** (-19.5%) | **68.4 MB** (-25.4%) |
| **Measured JS Heap delta (`performance.memory`)** | ~+38 MB (incl. 23.4 MB typed array) | **+11.0 MB** (`55.3 → 66.3 MB`) | **+14.6 MB** (`44.2 → 58.8 MB`) |

*(Note: WebGPU allocates ~75–110 MB in GPU/driver memory outside the V8 JS heap; WASM allocates linear WASM heap memory outside V8 JS heap. Eliminating the 23.4 MB table removes a full redundant copy from download bandwidth, Cache API disk quota, and JS heap.)*

---

## 8. Conservative Adaptive Suggestion Counts

### 8.1 Calibration Audit (Important Caveat)

Calibration diagnostics on the quantized logistic rankers show that **raw logistic scores are NOT well-calibrated probabilities** (ECE `10.6–11.4%`, Brier `0.16–0.18`). In particular, scores are systematically overconfident in the middle range:
- Score bin `0.20–0.40`: mean score `0.292` vs empirical usefulness `15.0%`
- Score bin `0.40–0.60`: mean score `0.487` vs empirical usefulness `34.7%`

Accordingly, threshold values `t` below are treated strictly as **empirical operating cutoffs on the uncalibrated ranking score**, never as calibrated probability guarantees.

### 8.2 Fixed vs Capped-Adaptive (`max 3`) Precision–Coverage Trade-Offs (287 Validation Examples)

#### WebGPU `q4fp16-mixed`, `K = 8`

| Policy | Unconditional Top-1 Useful | Useful Coverage | Cycling Precision | Severe Semantic Errors | Abstention Rate | Avg Suggestions | Count Dist `{0 / 1 / 2 / 3}` |
|---|---:|---:|---:|---:|---:|---:|---|
| Fixed limit 1 | 57.1% | 57.1% | 61.7% | 17.3% | 7.3% | 0.93 | `21 / 266 / 0 / 0` |
| Fixed limit 3 | 57.1% | 71.1% | 49.5% | 22.7% | 7.3% | 2.78 | `21 / 0 / 0 / 266` |
| Capped-3, `t = 0.2265` | 56.8% | 70.0% | 53.4% | 17.8% | 9.8% | 2.55 | `28 / 15 / 16 / 228` |
| **Capped-3, `t = 0.2862` (Recommended V1)** | **56.8%** | **69.3%** | **54.8%** | **17.0%** | **11.5%** | **2.40** | **`33 / 23 / 26 / 205`** |
| Capped-3, `t = 0.3504` (More conservative) | 55.7% | 66.9% | 57.2% | 15.8% | 14.6% | 2.23 | `42 / 32 / 31 / 182` |
| Capped-3, `t = 0.4408` (High precision) | 53.3% | 61.7% | 60.9% | 13.5% | 19.5% | 1.85 | `56 / 57 / 47 / 127` |
| Capped-3, `t = 0.6101` (Ultra conservative) | 40.1% | 43.2% | 71.3% | 7.5% | 45.6% | 0.97 | `131 / 69 / 51 / 36` |

#### WASM `v2pc-mixed`, `K = 8` and `K = 5`

| Policy | Unconditional Top-1 Useful | Useful Coverage | Cycling Precision | Severe Semantic Errors | Abstention Rate | Avg Suggestions | Count Dist `{0 / 1 / 2 / 3}` |
|---|---:|---:|---:|---:|---:|---:|---|
| `K=8` Fixed limit 3 | 57.1% | 72.5% | 49.2% | 21.9% | 7.3% | 2.78 | `21 / 0 / 0 / 266` |
| **`K=8` Capped-3, `t = 0.2863`** | **56.4%** | **69.3%** | **53.7%** | **16.7%** | **12.2%** | **2.40** | **`35 / 22 / 23 / 207`** |
| `K=5` Fixed limit 3 | 58.9% | 71.8% | 48.9% | 23.7% | 7.3% | 2.78 | `21 / 0 / 0 / 266` |
| **`K=5` Capped-3, `t = 0.2229` (WASM Balanced)** | **58.5%** | **68.6%** | **52.5%** | **18.8%** | **11.1%** | **2.49** | **`32 / 18 / 15 / 222`** |
| **`K=5` Capped-3, `t = 0.2909` (WASM Conservative)** | **57.5%** | **66.9%** | **54.7%** | **16.6%** | **13.9%** | **2.31** | **`40 / 24 / 31 / 192`** |

### 8.3 Recommended Conservative V1 Policy

**Adopt `Capped-3` (`maxSize = 3`) with score threshold `t = 0.286` (allowing zero-suggestion abstention when no candidate meets `t`).**
- Compared to Fixed-3, this sacrifices only **1.8 percentage points of useful coverage** (`71.1% → 69.3%`) and **0.3 points of Top-1** (`57.1% → 56.8%`), while **cutting severe semantic errors by 5.7 percentage points** (`22.7% → 17.0%`, a 25% relative error reduction!) and **raising cycling precision by +5.3 points** (`49.5% → 54.8%`).
- Zero-suggestion abstention rises modestly from `7.3%` (lexicon/filtering empty) to `11.5%`, meaning writers receive fewer misleading swaps on low-confidence targets while still getting 2–3 strong options on ~80% of lookups (`231 / 287` examples receive 2 or 3 suggestions).

---

## 9. Complete Editor Experience Verification

### 9.1 Resolving the Experiment 5 PartyKit Blocker

Experiment 5's live editor measurements were blocked by a PartyKit `401` reconnection loop (`"Reconnecting. Editing is paused."`). Diagnosis revealed an environment-specific local port conflict: `wrangler dev` (`:1999`) sent `/api/partykit/connect` to `APP_URL=http://localhost:3000`, where another process on `:3000` redirected unauthenticated traffic to `/login`, while our local Next.js instance on `:3001` held the authenticated session. Running a paired Next.js (`:3002`, `NEXT_PUBLIC_PARTYKIT_HOST=localhost:1998`) and `wrangler dev --port 1998 --var APP_URL:http://localhost:3002` immediately established a live `101 Switching Protocols` Yjs/PartyKit connection (`editable="true"`, `reconnecting=false`, full collaborative presence and persistence).

### 9.2 Live Document Editor Measurements (Real BlockNote/ProseMirror + Yjs + PartyKit)

Measured directly inside `/documents/cab89159-ec4c-41fc-8bd4-b0f7802f0bf1` using real `Alt+Tab` / `Alt+Shift+Tab` / `Escape` shortcuts and DOM `MutationObserver` timing from keydown to visible replacement:

| Scenario (100% Uncached Warm Lookups, `±32` Context) | WebGPU `K=8` (Median / Max) | WebGPU `K=5` (Uncached) | WASM `K=8` (Uncached) | WASM `K=5` (Uncached) |
|---|---:|---:|---:|---:|
| Short sentence (~6 words) | **66.4 ms** / 69.1 ms | **60.5 ms** | 238.2 ms | 167.0 ms |
| Medium sentence (~10 words) | **76.8 ms** / 83.8 ms | **79.1 ms** | 356.4 ms | 272.6 ms |
| Longer classroom sentence (~18 words) | **101.2 ms** / 104.4 ms | **91.4 ms** | 513.3 ms | 384.6 ms |
| Long quoted sentence (~40 words) | **139.8 ms** / 144.3 ms | **123.1 ms** | 835.8 ms | 615.7 ms |
| Cached repeat lookup (in-memory LRU hit) | **3.6–4.5 ms** | **3.8–5.2 ms** | 4.0–6.2 ms | 4.2–5.8 ms |
| Subsequent cycling (`Alt+Tab` / `Alt+Shift+Tab`) | **0.6–0.8 ms** (max 1.0 ms) | **0.5–0.8 ms** (max 0.9 ms) | **0.6–0.8 ms** (max 1.2 ms) | **0.6–0.7 ms** (max 0.7 ms) |

### 9.3 Cold vs Cache-Hit Initialization (Separated)

| Phase | WebGPU (`model_q4_fp16.onnx`, 73.0 MB) | WASM (`model_quantized.onnx`, 67.6 MB) |
|---|---:|---:|
| Cold download + init + 1st lookup (localhost harness) | 2,310.7 ms (init `1,868.5 ms`, warmup `13.1 ms`) | 1,264.7 ms (init `879.1 ms`, warmup `71.6 ms`) |
| Cache-hit init + 1st lookup (harness) | **1,122.7 ms** (init `931.7 ms`, warmup `11.3 ms`) | **1,119.0 ms** (init `740.6 ms`, warmup `70.9 ms`) |
| Live editor cache-hit init / warm-up | **683 ms / 9 ms** | **293 ms / 32 ms** |

### 9.4 Functional Editor Checklist (Live Verification Results)

| Check | Status | Verified Behavior / Findings |
|---|---|---|
| Shortcut-to-first-suggestion | **PASS** | `66–144 ms` across all sentence lengths on WebGPU `K=8`; `167–616 ms` on WASM `K=5`. |
| Subsequent cycling (< 10 ms) | **PASS** | `0.6–0.8 ms` median, `1.2 ms` max via zero-mutation ProseMirror preview widget. |
| Stable cycling lists | **PASS** | 16/16 wrap-around tests verified `[s1, s2, s3, orig, s1]` and reverse `Alt+Shift+Tab` back to `orig`. |
| Escape cancellation | **PASS** | 16/16 tests cleanly restored exact original word with zero document mutation. |
| Stale-result rejection | **PASS** | Typing `X` 30 ms into a ~350 ms WASM lookup (`genXtle`) cleanly discarded the stale async result. |
| Typing responsiveness | **PASS** | 58-character burst recorded `9.8 ms` p95 / `10.4 ms` max rAF frame gap (zero dropped frames). |
| Collaboration updates (2 live tabs) | **PASS** | Preview cycling sends **zero premature Yjs mutations**; accepting (`blur`) syncs the single atomic replacement to Tab 2 over PartyKit immediately; remote edits arriving mid-preview cancel the preview cleanly without corrupting text. |
| Model init & unavailable fallback | **PASS** | WebGPU 3-probe failure automatically falls back to WASM; baseline remains instant when model is idle/unavailable. |
| **Formatting preservation** | **BUG FOUND** | Replacing a bold+italic word surrounded by unstyled text (`She gave a <strong><em>fierce</em></strong> speech`) dropped `<strong><em>` on commit. Root cause: `controller.ts:328` calls `doc.resolve(from).marks()`, which in ProseMirror reads marks *preceding* `from` (the unstyled space) instead of `doc.resolve(Math.min(from + 1, to)).marks()`. Trivial 1-line fix for V1 prep. |
| **Undo (`Cmd+Z`)** | **NEEDS V1 PREP CHECK** | `Meta+z` was intercepted (`defaultPrevented: true`) by BlockNote/ProseMirror, but neither normal typing nor committed thesaurus `view.dispatch(tr.replaceWith(...))` reverted under synthetic/CDP `Meta+z` in collaborative mode (`document.execCommand("undo")` only unwound browser DOM input). Must verify BlockNote `Collaboration` + `yUndoPlugin` history registration explicitly during V1 release preparation. |

### 9.5 Tested vs Untested Configurations

- **Tested**: Chromium (macOS Apple Silicon, Metal-3 WebGPU adapter), single-threaded WASM (`crossOriginIsolated: false`), both `/dev/thesaurus` harness and live collaborative BlockNote/Yjs/PartyKit editor.
- **Untested (must smoke-test during V1 release prep)**:
  - **Safari / WebKit** (macOS & iOS WebGPU/WASM behavior and Cache API quotas)
  - **Firefox** (WebGPU flag status, WASM SIMD performance)
  - **Windows / Linux GPUs** (Vulkan/Direct3D12 WebGPU shader compilation times & Q4-FP16 probe parity)
  - **Low-end non-Apple-Silicon CPUs** (single-threaded WASM fallback latency budget; consider COOP/COEP headers for multi-threaded WASM if needed)
  - **Mobile browsers** (memory pressure under 73 MB ONNX session + Cache API eviction)
  - **Real WAN cold-download latency** (73.8 MB download over cellular/broadband; measured cold timings above were on localhost)

---

## 10. Cumulative Proposed V1 Architecture

| Retained Optimization | Implementation Approach | Measured Performance Impact | Quality Impact | Asset / Memory Impact | Engineering Complexity |
|---|---|---|---|---|---|
| 1. Validator v2 `If(run_mlm)` + inside-graph `span_mask` pooling | Single tied-weight ONNX graph (`export-distilbert-validator-v2.py`) + `score.ts` single `logSumExp` | Eliminates 61–65% wasted MLM-head compute + 3.36M JS `exp()` calls; WASM K=10 medium `489 → 290 ms` | Improved (per-channel q8 top4 MAE `0.0174 → 0.0139`) | Neutral (`67.6 MB` q8, `73.0 MB` q4-fp16) | Moderate (complete) |
| 2. WebGPU `Q4-FP16` primary + 3-probe WASM fallback | `model_q4_fp16.onnx` (`MatMulNBits` + FP16) + runtime verification in `validator-runtime.ts` | **4×–7× faster than WASM**: medium `44.1 ms`, long `119.0 ms` (`K=8`) | Improved numerical fidelity (`0.0081` MAE vs `0.0174` Exp 5) | `+5.4 MB` vs q8; JS heap `+11.0 MB` | Moderate (complete) |
| 3. Single mixed-length validation batch (`batchSize=12`) | 1 ORT call for target + all `K` candidates | Cuts ORT dispatches 44–67% | Zero drift on Q4-FP16 (`1.49e-5` mean diff); better than Exp 5 on v2pc q8 | None | Low (complete) |
| 4. Bounded `centered-32` context window | `context-window.ts` (≤ 32 tok before ConCat, ≤ 67 tok ConCat) + sentence-scoped validation fix | Caps long sentences flat: Extra Long `-37%` WebGPU (`120 ms`), `-44%` WASM (`612 ms`) | **+5.0 pts** long-sentence Top-3, `-1.7 pts` long severe errors; 1/10,806 MLM cand dropped | Lower peak activation memory | Low (complete) |
| 5. Tiered validation shortlist (`K=8` WebGPU, `K=5` WASM) | `contextual-ranker.json` v2 multi-K quantized rankers | WebGPU `K=8` medium `44.1 ms`; WASM `K=5` medium `175.0 ms` (-40% vs K=10) | `K=8` matches `K=10`; `K=5` preserves `58.9%` Top-1 / `71.8%` Top-3 | `+48 KB` JSON | Low (complete) |
| 6. Shared-weight static embedding extraction (`run_embed`) | Gather rows from ONNX `word_embeddings` initializer; `skipEmbeddings: true` | `+0.1 ms` WASM / `+2.0 ms` WebGPU per lookup | Parity (`meanAbsCosDiff = 0.00125`) | **-23.4 MB** download, cache, and JS heap (`0 B` fetched) | Low (complete) |
| 7. Conservative Capped-3 adaptive policy (`t = 0.286`) | `suggestionLimit: 3`, `suggestionThreshold: 0.286` (allows 0-suggestion abstention) | None | **-5.7 pts severe errors** (`22.7% → 17.0%`), **+5.3 pts cycling precision** (`49.5% → 54.8%`), `-1.8 pts` coverage | None | Very Low |

---

## 11. Remaining Limitations & Final Recommendation

### Remaining Engineering & Quality Limitations
1. **Formatting mark boundary bug**: Fix `controller.ts:328` (`doc.resolve(Math.min(from + 1, to)).marks()`) during V1 release prep and add a ProseMirror unit test for partially bold/italic target words.
2. **Collaborative undo verification**: Verify and fix `yUndoPlugin` / `Mod-z` undo capture for committed thesaurus transactions in BlockNote collaborative mode before shipping V1.
3. **Single-threaded WASM long-sentence tail**: On devices without WebGPU and without `crossOriginIsolated` (no `SharedArrayBuffer`), long sentences at `K=5` take `~612 ms` (above the `500 ms` p95 target, though short/medium/classroom are all `167–385 ms`). Enabling multi-threaded WASM or shipping WebGPU-first with WASM `K=5` fallback (and optional graceful timeout/cancel) addresses this cleanly.
4. **Cold download size (~73.8 MB)**: First-ever visit requires downloading `73.8 MB` before contextual mode activates (while baseline WordNet remains immediately usable during background download/init). CDN gzip/brotli compression, lazy opt-in or background idle preload, and explicit UI download state should be finalized in V1 prep.
5. **Cross-browser & hardware matrix**: Safari, Firefox, Windows/Linux GPUs, low-end CPUs, and mobile devices must be smoke-tested before GA.
6. **Held-out test partition**: Still untouched; freeze the V1 config (`Q4-FP16 K=8` / `q8-pc K=5`, `centered-32`, `Capped-3 t=0.286`) and run a single final evaluation on the held-out test split as the gate for V1 release.
7. **Reproducible Q4-FP16 export flag**: Add a `--q4-fp16` flag to `scripts/export-distilbert-validator-v2.py` during V1 prep so both ONNX artifacts are generated from a single script invocation.

### Final Decision

**Recommendation 1: Proceed to V1 release preparation.**

Experiment 6 demonstrates that the DistilBERT contextual thesaurus architecture is computationally practical for production browser execution without further model research or distillation. On WebGPU (`Q4-FP16`), real in-editor lookups run in **66–144 ms** across short through long sentences with **0.6–0.8 ms** cycling, **zero typing degradation**, **23.4 MB** less asset footprint, and **25% fewer severe semantic errors** (`17.0%` vs `22.7%`) under the conservative `Capped-3 (t=0.286)` policy. The remaining items are standard V1 release-engineering tasks (formatting boundary fix, collaborative undo verification, cross-browser QA, CDN preload UX, and one final held-out test-set verification).
