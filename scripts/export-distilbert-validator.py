#!/usr/bin/env python3
"""Export a DistilBERT ONNX graph with ConCat logits and target-span hidden states.

The production quantized graph currently exposes logits only. This development
export keeps one weight set and adds the final hidden state plus a concatenated
top-four-layer representation. Quantization is applied after export.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import time
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoModelForMaskedLM, AutoTokenizer

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / ".cache" / "mlm" / "export" / "distilbert-validator"
PUBLIC = ROOT / "public" / "mlm" / "distilbert-validator"
TOKENIZER_DIR = ROOT / "public" / "mlm" / "distilbert"
MODEL_ID = "distilbert-base-uncased"


class DistilBertValidator(torch.nn.Module):
    """Serve ConCat logits and contextual states from one tied-weight encoder."""

    def __init__(self, model: torch.nn.Module):
        super().__init__()
        self.distilbert = model.distilbert
        self.vocab_transform = model.vocab_transform
        self.vocab_layer_norm = model.vocab_layer_norm
        self.vocab_bias = model.vocab_projector.bias

    def forward(self, input_ids: torch.Tensor, attention_mask: torch.Tensor):
        output = self.distilbert(
            input_ids=input_ids,
            attention_mask=attention_mask,
            output_hidden_states=True,
        )
        hidden = output.hidden_states
        last = hidden[-1]
        top4 = torch.cat(hidden[-4:], dim=-1)
        transformed = torch.nn.functional.gelu(self.vocab_transform(last))
        transformed = self.vocab_layer_norm(transformed)
        logits = torch.matmul(
            transformed,
            self.distilbert.embeddings.word_embeddings.weight.t(),
        ) + self.vocab_bias
        return logits, last, top4


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def export_fp32(path: Path) -> None:
    model = AutoModelForMaskedLM.from_pretrained(MODEL_ID)
    model.eval()
    wrapper = DistilBertValidator(model)
    wrapper.eval()
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    encoded = tokenizer(
        ["He gave her a cold response."],
        return_tensors="pt",
        padding=True,
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        wrapper,
        (encoded["input_ids"], encoded["attention_mask"]),
        str(path),
        input_names=["input_ids", "attention_mask"],
        output_names=["logits", "last_hidden_state", "top4_hidden_state"],
        dynamic_axes={
            "input_ids": {0: "batch", 1: "sequence"},
            "attention_mask": {0: "batch", 1: "sequence"},
            "logits": {0: "batch", 1: "sequence"},
            "last_hidden_state": {0: "batch", 1: "sequence"},
            "top4_hidden_state": {0: "batch", 1: "sequence"},
        },
        opset_version=17,
        dynamo=False,
    )
    share_tied_embeddings(path)
    onnx.checker.check_model(str(path))


def share_tied_embeddings(path: Path) -> None:
    model = onnx.load(str(path))
    embedding = next(
        (
            init
            for init in model.graph.initializer
            if init.name.endswith("word_embeddings.weight")
            or init.name == "distilbert.embeddings.word_embeddings.weight"
        ),
        None,
    )
    if embedding is None:
        raise RuntimeError("Missing DistilBERT word embedding initializer.")
    embedding_array = onnx.numpy_helper.to_array(embedding)
    duplicates = []
    for init in model.graph.initializer:
        if init.name == embedding.name:
            continue
        array = onnx.numpy_helper.to_array(init)
        if array.shape == embedding_array.T.shape and np.array_equal(array, embedding_array.T):
            duplicates.append(init.name)
    if not duplicates:
        return
    transpose_name = "tied_word_embeddings_transposed"
    transpose = onnx.helper.make_node(
        "Transpose",
        inputs=[embedding.name],
        outputs=[transpose_name],
        perm=[1, 0],
        name="TiedWordEmbeddingTranspose",
    )
    for node in model.graph.node:
        node.input[:] = [
            transpose_name if name in duplicates else name for name in node.input
        ]
    model.graph.node.insert(0, transpose)
    kept = [init for init in model.graph.initializer if init.name not in duplicates]
    del model.graph.initializer[:]
    model.graph.initializer.extend(kept)
    onnx.save(model, str(path))


def drop_unused_fp32_embeddings(path: Path) -> None:
    model = onnx.load(str(path))
    quantized = next(
        (
            init
            for init in model.graph.initializer
            if init.name.endswith("word_embeddings.weight_quantized")
        ),
        None,
    )
    scale = next(
        (
            init
            for init in model.graph.initializer
            if init.name.endswith("word_embeddings.weight_scale")
        ),
        None,
    )
    zero = next(
        (
            init
            for init in model.graph.initializer
            if init.name.endswith("word_embeddings.weight_zero_point")
        ),
        None,
    )
    if quantized and scale and zero:
        dequant_name = "tied_word_embeddings_dequantized"
        model.graph.node.insert(
            0,
            onnx.helper.make_node(
                "DequantizeLinear",
                inputs=[quantized.name, scale.name, zero.name],
                outputs=[dequant_name],
                name="TiedWordEmbeddingDequantize",
            ),
        )
        for node in model.graph.node:
            if node.name == "TiedWordEmbeddingTranspose":
                node.input[:] = [dequant_name]
    used = {name for node in model.graph.node for name in node.input}
    kept = [
        init
        for init in model.graph.initializer
        if not (
            init.name.endswith("word_embeddings.weight")
            and init.data_type == onnx.TensorProto.FLOAT
            and init.name not in used
        )
    ]
    del model.graph.initializer[:]
    model.graph.initializer.extend(kept)
    onnx.save(model, str(path))


def cosine(left: np.ndarray, right: np.ndarray) -> float:
    denom = float(np.linalg.norm(left) * np.linalg.norm(right))
    return 0.0 if denom == 0 else float(np.dot(left, right) / denom)


def span_mean(hidden: np.ndarray, start: int, end: int) -> np.ndarray:
    return hidden[start:end].mean(axis=0)


def parity_report(fp32_path: Path, q8_path: Path) -> dict:
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    torch_model = AutoModelForMaskedLM.from_pretrained(MODEL_ID)
    torch_model.eval()
    sentences = [
        "He gave her a cold response.",
        "He gave her a distant response.",
        "He gave her a warm response.",
        "The soup was lukewarm and disappointing.",
    ]
    fp32 = ort.InferenceSession(str(fp32_path), providers=["CPUExecutionProvider"])
    q8 = ort.InferenceSession(str(q8_path), providers=["CPUExecutionProvider"])

    rows = []
    with torch.inference_mode():
        for sentence in sentences:
            encoded = tokenizer(sentence, return_tensors="pt")
            torch_out = torch_model(
                **encoded,
                output_hidden_states=True,
            )
            feeds = {
                "input_ids": encoded["input_ids"].numpy().astype(np.int64),
                "attention_mask": encoded["attention_mask"].numpy().astype(np.int64),
            }
            fp32_out = fp32.run(None, feeds)
            q8_out = q8.run(None, feeds)
            torch_last = torch_out.hidden_states[-1][0].numpy()
            torch_top4 = torch.cat(torch_out.hidden_states[-4:], dim=-1)[0].numpy()
            torch_logits = torch_out.logits[0].numpy()
            rows.append(
                {
                    "sentence": sentence,
                    "fp32LastMaxAbs": float(np.max(np.abs(fp32_out[1][0] - torch_last))),
                    "fp32Top4MaxAbs": float(np.max(np.abs(fp32_out[2][0] - torch_top4))),
                    "fp32LogitsMaxAbs": float(np.max(np.abs(fp32_out[0][0] - torch_logits))),
                    "q8LastMaxAbs": float(np.max(np.abs(q8_out[1][0] - torch_last))),
                    "q8Top4MaxAbs": float(np.max(np.abs(q8_out[2][0] - torch_top4))),
                    "q8LogitsMaxAbs": float(np.max(np.abs(q8_out[0][0] - torch_logits))),
                    "q8VsFp32LastMaxAbs": float(np.max(np.abs(q8_out[1][0] - fp32_out[1][0]))),
                    "q8VsFp32LogitsMaxAbs": float(np.max(np.abs(q8_out[0][0] - fp32_out[0][0]))),
                }
            )

    original = "He gave her a cold response."
    candidates = {
        "distant": "He gave her a distant response.",
        "warm": "He gave her a warm response.",
        "icy": "He gave her a icy response.",
    }
    target_scores = []
    encoded_original = tokenizer(original, return_tensors="pt", return_offsets_mapping=True)
    original_offsets = encoded_original.pop("offset_mapping")[0].tolist()
    original_span = [
        index
        for index, (start, end) in enumerate(original_offsets)
        if end > start and start < 18 and end > 14
    ]
    feeds = {
        "input_ids": encoded_original["input_ids"].numpy().astype(np.int64),
        "attention_mask": encoded_original["attention_mask"].numpy().astype(np.int64),
    }
    original_fp32 = fp32.run(None, feeds)
    original_q8 = q8.run(None, feeds)
    with torch.inference_mode():
        original_torch = torch_model(**encoded_original, output_hidden_states=True)
    torch_original_top4 = torch.cat(original_torch.hidden_states[-4:], dim=-1)[0].numpy()

    for name, sentence in candidates.items():
        encoded = tokenizer(sentence, return_tensors="pt", return_offsets_mapping=True)
        offsets = encoded.pop("offset_mapping")[0].tolist()
        start = 14
        end = 14 + len(name)
        span = [
            index
            for index, (tok_start, tok_end) in enumerate(offsets)
            if tok_end > tok_start and tok_start < end and tok_end > start
        ]
        feeds = {
            "input_ids": encoded["input_ids"].numpy().astype(np.int64),
            "attention_mask": encoded["attention_mask"].numpy().astype(np.int64),
        }
        cand_fp32 = fp32.run(None, feeds)
        cand_q8 = q8.run(None, feeds)
        with torch.inference_mode():
            cand_torch = torch_model(**encoded, output_hidden_states=True)
        torch_cand_top4 = torch.cat(cand_torch.hidden_states[-4:], dim=-1)[0].numpy()
        target_scores.append(
            {
                "candidate": name,
                "torchTop4": cosine(
                    span_mean(torch_original_top4, original_span[0], original_span[-1] + 1),
                    span_mean(torch_cand_top4, span[0], span[-1] + 1),
                ),
                "fp32Top4": cosine(
                    span_mean(original_fp32[2][0], original_span[0], original_span[-1] + 1),
                    span_mean(cand_fp32[2][0], span[0], span[-1] + 1),
                ),
                "q8Top4": cosine(
                    span_mean(original_q8[2][0], original_span[0], original_span[-1] + 1),
                    span_mean(cand_q8[2][0], span[0], span[-1] + 1),
                ),
            }
        )

    graph = graph_execution_report(q8_path)
    return {
        "examples": rows,
        "coldTargetTop4": target_scores,
        "fp32Outputs": [item.name for item in fp32.get_outputs()],
        "q8Outputs": [item.name for item in q8.get_outputs()],
        "graphExecution": graph,
    }


def graph_execution_report(path: Path) -> dict:
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    encoded = tokenizer(
        ["He gave her a cold response."] * 8,
        return_tensors="np",
        padding=True,
    )
    feeds = {
        "input_ids": encoded["input_ids"].astype(np.int64),
        "attention_mask": encoded["attention_mask"].astype(np.int64),
    }
    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    requests = {
        "logitsOnly": ["logits"],
        "hiddenOnly": ["last_hidden_state", "top4_hidden_state"],
        "allOutputs": ["logits", "last_hidden_state", "top4_hidden_state"],
    }
    timings = {}
    for name, outputs in requests.items():
        session.run(outputs, feeds)
        samples = []
        for _ in range(8):
            started = time.perf_counter()
            result = session.run(outputs, feeds)
            samples.append((time.perf_counter() - started) * 1000)
            for tensor in result:
                del tensor
        samples.sort()
        timings[name] = {
            "outputs": outputs,
            "medianMs": samples[len(samples) // 2],
            "p95Ms": samples[int(0.95 * (len(samples) - 1))],
        }
    return timings


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    fp32_path = OUT / "model.onnx"
    q8_path = OUT / "model_quantized.onnx"
    export_fp32(fp32_path)
    quantize_dynamic(str(fp32_path), str(q8_path), weight_type=QuantType.QInt8)
    drop_unused_fp32_embeddings(q8_path)
    report = parity_report(fp32_path, q8_path)
    manifest = {
        "model": MODEL_ID,
        "outputs": ["logits", "last_hidden_state", "top4_hidden_state"],
        "fp32Bytes": fp32_path.stat().st_size,
        "q8Bytes": q8_path.stat().st_size,
        "fp32Sha256": sha256(fp32_path),
        "q8Sha256": sha256(q8_path),
        "parity": report,
        "notes": [
            "One graph serves ConCat logits and contextual hidden states.",
            "Selecting a subset of outputs does not skip the encoder; the MLM head still runs.",
            "Development export only. Production users should not download this automatically.",
        ],
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    if args.publish:
        PUBLIC.mkdir(parents=True, exist_ok=True)
        (PUBLIC / "onnx").mkdir(parents=True, exist_ok=True)
        for name in (
            "config.json",
            "tokenizer.json",
            "tokenizer_config.json",
            "special_tokens_map.json",
            "vocab.txt",
        ):
            src = TOKENIZER_DIR / name
            if src.exists():
                (PUBLIC / name).write_bytes(src.read_bytes())
        (PUBLIC / "onnx" / "model_quantized.onnx").write_bytes(q8_path.read_bytes())
        config = json.loads((PUBLIC / "config.json").read_text())
        config["architectures"] = ["DistilBertForMaskedLM"]
        (PUBLIC / "config.json").write_text(json.dumps(config, indent=2) + "\n")
    print(json.dumps({key: manifest[key] for key in manifest if key != "parity"}, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
