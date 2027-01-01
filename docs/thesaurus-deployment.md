# Thesaurus Asset Lifecycle & Deployment Guide

This document describes how to reproduce, verify, host, and roll out the production contextual thesaurus assets for Chptr.

## Architecture Overview

The production thesaurus runs **100% client-side** inside a dedicated Web Worker using a single shared-weight ONNX model (`distilbert-validator-v2`) that serves all three neural stages:

1. **ConCat masked candidate generation** (`run_encoder=true, run_mlm=true, run_embed=false`)
2. **Static token embedding lookup** (`run_encoder=false, run_mlm=false, run_embed=true`) — eliminates any separate 23.4 MB static embedding binary
3. **Contextual target-span validation** (`run_encoder=true, run_mlm=false, run_embed=false`) with backend-specific shortlist sizes (`K=8` on WebGPU, `K=5` on WASM)

Two quantized ONNX artifacts share this exact graph contract:

| Artifact | Backend | Size | SHA-256 |
| --- | --- | ---: | --- |
| `distilbert-validator-v2/onnx/model_q4_fp16.onnx` | WebGPU (primary) | 73,045,877 B (~69.7 MiB) | `b0fde68588c278183c55fb505de29ce9d0668fca7c4d14dac660721bf017fd42` |
| `distilbert-validator-v2/onnx/model_quantized.onnx` | WASM (fallback) | 67,648,164 B (~64.5 MiB) | `f5d1ec41bfe6e4a31cdbb9b88ac656b6469756cd7aaaed1b1a9f61d8babd6b52` |

Both artifacts are exported from **`distilbert-base-uncased`** pinned to Hugging Face revision **`12040accade4e8a0f71eabdb258fecc2e7e948be`** (Apache-2.0) and share the tokenizer in `public/mlm/distilbert/` (`tokenizer.json` SHA-256 `d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66`).

## Committed vs. External Static Assets

- **Committed in Git (`public/thesaurus/` & `public/mlm/distilbert/`)**:
  - `public/thesaurus/oewn-2026.json` — Open English WordNet 2026 lexical graph (CC-BY-4.0)
  - `public/thesaurus/antonyms-oewn-2026.json` — OEWN antonym index (CC-BY-4.0)
  - `public/thesaurus/learned-rankers.json` — Stage-1 learned initial ranker coefficients
  - `public/thesaurus/contextual-ranker.json` — Stage-2 learned contextual validation ranker coefficients
  - `public/mlm/distilbert/{tokenizer.json,tokenizer_config.json,vocab.txt}` — DistilBERT WordPiece tokenizer
  - `public/mlm/distilbert-validator-v2/manifest.json` — Pinned revision, byte sizes, and SHA-256 checksums
  - `public/mlm/ATTRIBUTION.txt` — Upstream licenses and attributions
- **Never committed in Git (`.gitignore`)**:
  - `public/mlm/**/*.onnx` (65–73 MB each)
  - `public/mlm/wasm/` (ONNX Runtime Web WASM binaries, ~20–80 MB)

## Reproducing All Production Assets

### 1. WordNet & Antonym Indices

```bash
npm run thesaurus:build
npm run thesaurus:antonyms
```

### 2. Validator v2 ONNX Models (Q4-FP16 + per-channel q8)

Requires Python 3.10+ with `torch`, `transformers`, `onnx`, `onnxruntime`, and `onnxconverter-common`:

```bash
npm run thesaurus:mlm:export -- --publish
```

This downloads `distilbert-base-uncased` at revision `12040accade4e8a0f71eabdb258fecc2e7e948be`, exports both `model_quantized.onnx` (per-channel q8) and `model_q4_fp16.onnx` (FP16 + 4-bit `MatMulNBits`), verifies static embedding parity against PyTorch weights, writes SHA-256 checksums to `public/mlm/distilbert-validator-v2/manifest.json`, and publishes the `.onnx` files into `public/mlm/distilbert-validator-v2/onnx/` for local development or upload.

### 3. ONNX Runtime Web WASM Assets

```bash
npm run thesaurus:mlm:wasm
```

Copies the matching `ort-wasm-*.wasm` and `.mjs` files from `node_modules/onnxruntime-web/dist` into `public/mlm/wasm/`.

## Production Hosting & Cache Versioning

Production deployments **must not** rely on gitignored `public/mlm/**/*.onnx` files on a developer machine. Instead, host the versioned asset tree in **Vercel Blob** (public store with global CDN, CORS, and exact MIME types) or **Cloudflare R2** (10 GB free storage, $0 egress), and point `NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL` at the versioned prefix.

### Publishing to Vercel Blob

1. Create and connect a public Blob store:
   ```bash
   vercel blob create-store chptr-thesaurus-assets --access public --region iad1 --yes
   vercel storage connect chptr-thesaurus-assets --yes
   ```
2. Validate local artifacts, then upload and verify all served digests, sizes, MIME types, and CORS headers:
   ```bash
   npm run thesaurus:assets:upload -- --dry-run

   BLOB_STORE_ID="store_<id>" npm run thesaurus:assets:upload -- --provider vercel-blob --prefix validator-v2
   ```
3. Set `NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL` in Vercel to the printed URL (e.g. `https://<store-host>.public.blob.vercel-storage.com/validator-v2`).

### Publishing to Cloudflare R2 (Alternative)

1. In Cloudflare Dashboard → **R2 Object Storage**, create a bucket named `chptr-thesaurus-assets`.
2. Under the bucket's **Settings**:
   - Enable **Public Development URL** (`https://pub-<id>.r2.dev`) or attach a custom domain (e.g., `https://assets.chptr.app`).
   - Add a **CORS Policy** allowing `GET` and `HEAD` from your Chptr origins (or `*` for public immutable static model assets):
     ```json
     [
       {
         "AllowedOrigins": ["*"],
         "AllowedMethods": ["GET", "HEAD"],
         "AllowedHeaders": ["*"],
         "MaxAgeSeconds": 86400
       }
     ]
     ```
3. Under **R2 → Manage R2 API Tokens**, create an **Object Read & Write** token scoped to `chptr-thesaurus-assets`.
4. Validate local artifacts first:

   ```bash
   npm run thesaurus:assets:upload -- --dry-run
   ```

5. Upload and verify the versioned `validator-v2` tree (immutable `Cache-Control: public, max-age=31536000, immutable`, exact MIME types, and post-upload digest + CORS + MIME verification):

   ```bash
   R2_ACCOUNT_ID="<cloudflare-account-id>" \
   R2_ACCESS_KEY_ID="<r2-access-key-id>" \
   R2_SECRET_ACCESS_KEY="<r2-secret-access-key>" \
   R2_PUBLIC_BASE_URL="https://pub-<id>.r2.dev" \
   npm run thesaurus:assets:upload -- --bucket chptr-thesaurus-assets --prefix validator-v2
   ```

6. Configure environment variables in Vercel / deployment settings:

   ```bash
   NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL="https://pub-<id>.r2.dev/validator-v2"
   ```

When `NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL` is unset (e.g., local development), the runtime falls back to serving from `/mlm/...`.

### Cache Invalidation

Model binaries are cached in browser `CacheStorage` under `THESAURUS_MODEL_CACHE_NAME` (`chptr-thesaurus-mlm-v2` in `src/lib/thesaurus/mlm/assets.ts`). Whenever a model artifact changes:

1. Upload to a new versioned prefix (e.g., `validator-v3`).
2. Update `THESAURUS_MODEL_ARTIFACTS` checksums and bump `THESAURUS_MODEL_CACHE_NAME` in `src/lib/thesaurus/mlm/assets.ts`.
3. Update `NEXT_PUBLIC_THESAURUS_ASSET_BASE_URL` alongside the deployment.

## Feature Flag

The contextual thesaurus is **disabled by default in production builds** (`NODE_ENV === "production"`):

- Development & test builds: enabled unless `NEXT_PUBLIC_THESAURUS_ENABLED="false"`.
- Production builds: disabled unless `NEXT_PUBLIC_THESAURUS_ENABLED="true"`.

See `src/lib/thesaurus/feature-flag.ts`. Enabling the feature in production is reserved for the final release-preparation PR after held-out evaluation and browser verification pass.
