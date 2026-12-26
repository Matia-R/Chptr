#!/usr/bin/env python3
"""Extract DistilBERT input token embeddings for offline semantic similarity.

Sources, in order of evaluation preference:
- fp32 ONNX export of Xenova/distilbert-base-uncased
- q8 ONNX artifact used by the browser runtime

The quantized table is the same weight tensor the local runtime loads.
Static input embeddings are not contextual hidden states.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / ".cache" / "thesaurus-eval" / "embeddings"
FP32_ONNX = ROOT / ".cache" / "mlm" / "export" / "distilbert" / "onnx" / "model.onnx"
Q8_ONNX = ROOT / "public" / "mlm" / "distilbert" / "onnx" / "model_quantized.onnx"
VOCAB = ROOT / "public" / "mlm" / "distilbert" / "vocab.txt"


def initializer_map(path: Path) -> dict[str, np.ndarray]:
    model = onnx.load(str(path), load_external_data=False)
    return {init.name: numpy_helper.to_array(init) for init in model.graph.initializer}


def write_f32(path: Path, matrix: np.ndarray) -> None:
    path.write_bytes(np.ascontiguousarray(matrix, dtype=np.float32).tobytes())


def cosine(a: np.ndarray, b: np.ndarray) -> float:
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom == 0:
        return 0.0
    return float(np.dot(a, b) / denom)


def main() -> None:
    if not FP32_ONNX.exists():
        raise SystemExit(f"Missing fp32 ONNX export: {FP32_ONNX}")
    if not Q8_ONNX.exists():
        raise SystemExit(f"Missing quantized ONNX artifact: {Q8_ONNX}")

    vocab = VOCAB.read_text().splitlines()
    OUT.mkdir(parents=True, exist_ok=True)

    fp32_inits = initializer_map(FP32_ONNX)
    fp32 = np.asarray(fp32_inits["distilbert.embeddings.word_embeddings.weight"], dtype=np.float32)
    if fp32.shape != (30522, 768):
        raise SystemExit(f"Unexpected fp32 embedding shape {fp32.shape}")

    q8_inits = initializer_map(Q8_ONNX)
    quantized = np.asarray(q8_inits["distilbert.embeddings.word_embeddings.weight_quantized"])
    scale = float(np.asarray(q8_inits["distilbert.embeddings.word_embeddings.weight_scale"]).reshape(-1)[0])
    zero_point = int(np.asarray(q8_inits["distilbert.embeddings.word_embeddings.weight_zero_point"]).reshape(-1)[0])
    if quantized.shape != (30522, 768):
        raise SystemExit(f"Unexpected q8 embedding shape {quantized.shape}")
    dequant = (quantized.astype(np.float32) - zero_point) * scale

    write_f32(OUT / "distilbert-fp32.f32", fp32)
    (OUT / "distilbert-q8.u8").write_bytes(np.ascontiguousarray(quantized, dtype=np.uint8).tobytes())
    write_f32(OUT / "distilbert-q8-dequant.f32", dequant)

    token_to_id = {token: index for index, token in enumerate(vocab)}
    probes = [
        ("happy", "glad"),
        ("happy", "unhappy"),
        ("happy", "table"),
        ("bad", "good"),
        ("bad", "poor"),
        ("cold", "warm"),
        ("cold", "harsh"),
    ]
    probe_rows = []
    abs_diffs = []
    cosine_diffs = []
    rng = np.random.default_rng(20261225)
    sample_ids = rng.choice(len(vocab), size=400, replace=False)
    for left in sample_ids[:200]:
        for right in sample_ids[200:]:
            fp = cosine(fp32[left], fp32[right])
            q8 = cosine(dequant[left], dequant[right])
            cosine_diffs.append(abs(fp - q8))
    abs_diffs = np.abs(fp32 - dequant)

    for left, right in probes:
        li = token_to_id.get(left)
        ri = token_to_id.get(right)
        if li is None or ri is None:
            continue
        probe_rows.append(
            {
                "left": left,
                "right": right,
                "fp32": cosine(fp32[li], fp32[ri]),
                "q8": cosine(dequant[li], dequant[ri]),
            }
        )

    metadata = {
        "model": "Xenova/distilbert-base-uncased",
        "localId": "distilbert",
        "vocabSize": 30522,
        "hiddenSize": 768,
        "tokenizer": "public/mlm/distilbert/vocab.txt",
        "fp32": {
            "source": str(FP32_ONNX.relative_to(ROOT)),
            "tensor": "distilbert.embeddings.word_embeddings.weight",
            "dtype": "float32",
            "bytes": int(fp32.nbytes),
            "path": str((OUT / "distilbert-fp32.f32").relative_to(ROOT)),
        },
        "q8": {
            "source": str(Q8_ONNX.relative_to(ROOT)),
            "tensor": "distilbert.embeddings.word_embeddings.weight_quantized",
            "dtype": "uint8",
            "scale": scale,
            "zeroPoint": zero_point,
            "bytes": int(quantized.size),
            "dequantFormula": "(q - zeroPoint) * scale",
            "path": str((OUT / "distilbert-q8.u8").relative_to(ROOT)),
            "dequantPath": str((OUT / "distilbert-q8-dequant.f32").relative_to(ROOT)),
        },
        "quantizationError": {
            "meanAbs": float(abs_diffs.mean()),
            "maxAbs": float(abs_diffs.max()),
            "meanAbsCosineDiff": float(np.mean(cosine_diffs)),
            "maxAbsCosineDiff": float(np.max(cosine_diffs)),
            "sampledPairs": len(cosine_diffs),
        },
        "probes": probe_rows,
        "notes": [
            "These are static input token embeddings, not contextual hidden states.",
            "fp32 embeddings come from the matching ONNX export of the same Xenova checkpoint.",
            "q8 embeddings come from the quantized artifact loaded by the browser runtime.",
        ],
    }
    (OUT / "metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    public_dir = ROOT / "public" / "mlm" / "distilbert"
    public_dir.mkdir(parents=True, exist_ok=True)
    (public_dir / "embeddings.q8.bin").write_bytes(
        np.ascontiguousarray(quantized, dtype=np.uint8).tobytes()
    )
    (public_dir / "embeddings.q8.json").write_text(
        json.dumps(
            {
                "vocabSize": 30522,
                "hiddenSize": 768,
                "dtype": "uint8",
                "scale": scale,
                "zeroPoint": zero_point,
                "source": "public/mlm/distilbert/onnx/model_quantized.onnx",
                "tensor": "distilbert.embeddings.word_embeddings.weight_quantized",
            },
            indent=2,
        )
        + "\n"
    )
    print(json.dumps(metadata["quantizationError"], indent=2))
    print("wrote", OUT)


if __name__ == "__main__":
    main()
