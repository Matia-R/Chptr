#!/usr/bin/env python3
"""Write the offline DistilBERT fp32 input-embedding table used by evaluation.

The production Validator v2 graph gathers the same rows at runtime. Offline
learned ranking still reads this cache file:

  .cache/thesaurus-eval/embeddings/distilbert-fp32.f32
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import torch
from transformers import AutoModel

ROOT = Path(__file__).resolve().parents[1]
MODEL_ID = "distilbert-base-uncased"
MODEL_REVISION = "12040accade4e8a0f71eabdb258fecc2e7e948be"
DEFAULT_OUT = ROOT / ".cache" / "thesaurus-eval" / "embeddings" / "distilbert-fp32.f32"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--revision", default=MODEL_REVISION)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    model = AutoModel.from_pretrained(MODEL_ID, revision=args.revision)
    weights = (
        model.embeddings.word_embeddings.weight.detach().cpu().numpy().astype(np.float32)
    )
    if weights.shape != (30522, 768):
        raise SystemExit(f"Unexpected embedding shape {weights.shape}")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(out.suffix + ".tmp")
    weights.tofile(tmp)
    tmp.replace(out)
    print(f"wrote {out} ({weights.nbytes} bytes)")


if __name__ == "__main__":
    main()
