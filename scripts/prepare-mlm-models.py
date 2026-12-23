#!/usr/bin/env python3
"""Export and quantize local MLM assets for the thesaurus experiment."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from onnxruntime.quantization import QuantType, quantize_dynamic

ROOT = Path(__file__).resolve().parents[1]
EXPORT_ROOT = ROOT / ".cache" / "mlm" / "export"
PUBLIC_ROOT = ROOT / "public" / "mlm"

MODELS = {
    "bert-tiny": {
        "source": "google/bert_uncased_L-2_H-128_A-2",
        "architecture": "BertForMaskedLM",
    },
    "bert-mini": {
        "source": "google/bert_uncased_L-4_H-256_A-4",
        "architecture": "BertForMaskedLM",
    },
    "bert-small": {
        "source": "google/bert_uncased_L-4_H-512_A-8",
        "architecture": "BertForMaskedLM",
    },
}


def patch_config(path: Path, architecture: str) -> None:
    config = json.loads(path.read_text())
    config["architectures"] = [architecture]
    path.write_text(json.dumps(config, indent=2) + "\n")


def prepare_model(model_id: str, architecture: str) -> dict[str, int]:
    export_dir = EXPORT_ROOT / model_id
    public_dir = PUBLIC_ROOT / model_id
    onnx_dir = public_dir / "onnx"
    public_dir.mkdir(parents=True, exist_ok=True)
    onnx_dir.mkdir(parents=True, exist_ok=True)

    patch_config(export_dir / "config.json", architecture)
    for name in (
        "config.json",
        "tokenizer.json",
        "tokenizer_config.json",
        "special_tokens_map.json",
        "vocab.txt",
    ):
        src = export_dir / name
        if src.exists():
            shutil.copy2(src, public_dir / name)

    fp32_src = export_dir / "model.onnx"
    fp32_dst = onnx_dir / "model.onnx"
    q8_dst = onnx_dir / "model_quantized.onnx"
    shutil.copy2(fp32_src, fp32_dst)
    quantize_dynamic(str(fp32_dst), str(q8_dst), weight_type=QuantType.QInt8)
    return {
        "fp32Bytes": fp32_dst.stat().st_size,
        "q8Bytes": q8_dst.stat().st_size,
        "tokenizerBytes": (public_dir / "tokenizer.json").stat().st_size,
    }


def main() -> None:
    PUBLIC_ROOT.mkdir(parents=True, exist_ok=True)
    manifest = {"models": {}}
    for model_id, meta in MODELS.items():
        sizes = prepare_model(model_id, meta["architecture"])
        manifest["models"][model_id] = {**meta, **sizes}
        print(model_id, sizes)
    distilbert_src = EXPORT_ROOT / "distilbert"
    if (distilbert_src / "onnx" / "model_quantized.onnx").exists():
        distilbert_dst = PUBLIC_ROOT / "distilbert"
        (distilbert_dst / "onnx").mkdir(parents=True, exist_ok=True)
        for name in (
            "config.json",
            "tokenizer.json",
            "tokenizer_config.json",
            "special_tokens_map.json",
            "vocab.txt",
        ):
            src = distilbert_src / name
            if src.exists():
                shutil.copy2(src, distilbert_dst / name)
        shutil.copy2(
            distilbert_src / "onnx" / "model_quantized.onnx",
            distilbert_dst / "onnx" / "model_quantized.onnx",
        )
        manifest["models"]["distilbert"] = {
            "source": "Xenova/distilbert-base-uncased",
            "architecture": "DistilBertForMaskedLM",
            "q8Bytes": (
                distilbert_dst / "onnx" / "model_quantized.onnx"
            ).stat().st_size,
            "tokenizerBytes": (distilbert_dst / "tokenizer.json").stat().st_size
            + (distilbert_dst / "vocab.txt").stat().st_size,
        }

    wasm_dst = PUBLIC_ROOT / "wasm"
    wasm_dst.mkdir(parents=True, exist_ok=True)
    wasm_src = ROOT / "node_modules" / "onnxruntime-web" / "dist"
    for name in (
        "ort-wasm-simd-threaded.wasm",
        "ort-wasm-simd-threaded.mjs",
        "ort-wasm-simd-threaded.jsep.wasm",
        "ort-wasm-simd-threaded.jsep.mjs",
        "ort-wasm-simd-threaded.asyncify.wasm",
        "ort-wasm-simd-threaded.asyncify.mjs",
        "ort-wasm-simd-threaded.jspi.wasm",
        "ort-wasm-simd-threaded.jspi.mjs",
    ):
        src = wasm_src / name
        if src.exists():
            shutil.copy2(src, wasm_dst / name)

    (PUBLIC_ROOT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
