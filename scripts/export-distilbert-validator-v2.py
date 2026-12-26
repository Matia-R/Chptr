#!/usr/bin/env python3
"""Export optimized DistilBERT validator v2 ONNX graph (Experiment 6).

Improvements over Experiment 5:
1. Single tied-weight quantized model (~67 MB) serving three paths from one graph:
   - ConCat masked inference: runs encoder + MLM head ONLY at `mask_index` ([1, 30522]).
   - Contextual validation: `run_mlm=False` bypasses 100% of MLM-head computation and
     aggregates target-span hidden states inside the graph via `span_mask` ->
     `target_last [B, 768]` and `target_top4 [B, 3072]`.
   - Static token embeddings: `run_encoder=False` bypasses the encoder and MLM head
     completely and gathers + dequantizes `embed_ids` from the shared quantized
     word embedding table -> `static_embeddings [N, 768]`, eliminating the separate
     23.4 MB `embeddings.q8.bin` asset.
2. Uses quantized `MatMulInteger` on the tied MLM projection instead of dequantizing
   the entire 30522x768 embedding matrix to fp32 on every run.
3. Optional `--per-channel` weight quantization for lower q8 cosine error.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoModelForMaskedLM, AutoTokenizer

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / ".cache" / "mlm" / "export" / "distilbert-validator-v2"
PUBLIC = ROOT / "public" / "mlm" / "distilbert-validator-v2"
TOKENIZER_DIR = ROOT / "public" / "mlm" / "distilbert"
MODEL_ID = "distilbert-base-uncased"


class EncoderWithSpan(torch.nn.Module):
    def __init__(self, model: torch.nn.Module):
        super().__init__()
        self.distilbert = model.distilbert

    def forward(
        self,
        input_ids: torch.Tensor,
        attention_mask: torch.Tensor,
        span_mask: torch.Tensor,
    ):
        output = self.distilbert(
            input_ids=input_ids,
            attention_mask=attention_mask,
            output_hidden_states=True,
        )
        hidden = output.hidden_states
        last = hidden[-1]  # [B, S, 768]
        top4 = torch.cat(hidden[-4:], dim=-1)  # [B, S, 3072]
        weights = span_mask.unsqueeze(1)  # [B, 1, S]
        denom = torch.clamp(span_mask.sum(dim=1, keepdim=True), min=1.0)
        target_last = torch.bmm(weights, last).squeeze(1) / denom  # [B, 768]
        target_top4 = torch.bmm(weights, top4).squeeze(1) / denom  # [B, 3072]
        return last, target_last, target_top4


class MlmHeadAtMask(torch.nn.Module):
    def __init__(self, model: torch.nn.Module):
        super().__init__()
        self.vocab_transform = model.vocab_transform
        self.vocab_layer_norm = model.vocab_layer_norm
        self.vocab_bias = model.vocab_projector.bias
        self.word_emb = model.distilbert.embeddings.word_embeddings.weight

    def forward(self, last: torch.Tensor, mask_index: torch.Tensor):
        # last: [B, S, 768], mask_index: [n_mask] int64 (indexed on batch row 0)
        pos = last[0].index_select(0, mask_index)  # [n_mask, 768]
        x = torch.nn.functional.gelu(self.vocab_transform(pos))
        x = self.vocab_layer_norm(x)
        return torch.matmul(x, self.word_emb.t()) + self.vocab_bias


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_v2_graph(
    enc_q8_path: Path,
    head_q8_path: Path,
    out_path: Path,
    include_embed_branch: bool = True,
) -> None:
    m_enc = onnx.load(str(enc_q8_path))
    m_head = onnx.load(str(head_q8_path))

    emb_q = next(
        i for i in m_enc.graph.initializer if i.name.endswith("word_embeddings.weight_quantized")
    )
    emb_s = next(
        i for i in m_enc.graph.initializer if i.name.endswith("word_embeddings.weight_scale")
    )
    emb_z = next(
        i for i in m_enc.graph.initializer if i.name.endswith("word_embeddings.weight_zero_point")
    )

    head_big_q = next(i.name for i in m_head.graph.initializer if list(i.dims) == [768, 30522])
    head_big_prefix = head_big_q[: -len("_quantized")]
    head_big_s = head_big_prefix + "_scale"
    head_big_z = head_big_prefix + "_zero_point"
    drop_inits = {head_big_q, head_big_s, head_big_z}

    head_keep_inits = [i for i in m_head.graph.initializer if i.name not in drop_inits]

    def rename_head(name: str) -> str:
        if name in ("last_hidden_state", "mask_index", "mask_logits"):
            return name
        if name == head_big_q:
            return "mlm_emb_q_T"
        if name == head_big_s:
            return emb_s.name
        if name == head_big_z:
            return emb_z.name
        return "mlm__" + name

    head_nodes = [
        helper.make_node(
            "Transpose",
            inputs=[emb_q.name],
            outputs=["mlm_emb_q_T"],
            perm=[1, 0],
            name="mlm__EmbQuantTranspose",
        )
    ]
    for node in m_head.graph.node:
        cloned = helper.make_node(
            node.op_type,
            inputs=[rename_head(x) for x in node.input],
            outputs=[rename_head(x) for x in node.output],
            name="mlm__" + node.name,
        )
        cloned.attribute.extend(node.attribute)
        head_nodes.append(cloned)
    for init in head_keep_inits:
        init.name = rename_head(init.name)

    # Conditional MLM head subgraph: skips 100% of MLM head & emb transpose when run_mlm=False
    mlm_then = helper.make_graph(
        head_nodes,
        "mlm_then",
        inputs=[],
        outputs=[helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522])],
        initializer=head_keep_inits,
    )
    mlm_else = helper.make_graph(
        [
            helper.make_node(
                "Constant",
                inputs=[],
                outputs=["mask_logits"],
                value=numpy_helper.from_array(np.zeros((0, 30522), dtype=np.float32), name="empty_logits"),
                name="mlm__EmptyLogits",
            )
        ],
        "mlm_else",
        inputs=[],
        outputs=[helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522])],
    )
    mlm_if = helper.make_node(
        "If",
        inputs=["run_mlm"],
        outputs=["mask_logits"],
        then_branch=mlm_then,
        else_branch=mlm_else,
        name="mlm__ConditionalHead",
    )

    if not include_embed_branch:
        m_enc.graph.input.append(helper.make_tensor_value_info("mask_index", TensorProto.INT64, ["n_mask"]))
        m_enc.graph.input.append(helper.make_tensor_value_info("run_mlm", TensorProto.BOOL, []))
        kept_outputs = [o for o in m_enc.graph.output if o.name in ("target_last", "target_top4")]
        del m_enc.graph.output[:]
        m_enc.graph.output.extend(kept_outputs)
        m_enc.graph.output.append(
            helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522])
        )
        m_enc.graph.node.append(mlm_if)
        onnx.checker.check_model(m_enc)
        onnx.save(m_enc, str(out_path))
        return

    # Move word embedding initializers to outer graph so BOTH encoder and static_embed share them!
    shared_names = {emb_q.name, emb_s.name, emb_z.name}
    outer_inits = [i for i in m_enc.graph.initializer if i.name in shared_names]
    enc_only_inits = [i for i in m_enc.graph.initializer if i.name not in shared_names]

    # Encoder+MLM branch (runs when run_encoder=True)
    enc_then_nodes = list(m_enc.graph.node) + [mlm_if]
    enc_then = helper.make_graph(
        enc_then_nodes,
        "encoder_then",
        inputs=[],
        outputs=[
            helper.make_tensor_value_info("target_last", TensorProto.FLOAT, ["batch", 768]),
            helper.make_tensor_value_info("target_top4", TensorProto.FLOAT, ["batch", 3072]),
            helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522]),
        ],
        initializer=enc_only_inits,
    )
    # Encoder-skip branch (runs when run_encoder=False, e.g., static embedding lookup only)
    enc_else = helper.make_graph(
        [
            helper.make_node(
                "Constant",
                inputs=[],
                outputs=["target_last"],
                value=numpy_helper.from_array(np.zeros((0, 768), dtype=np.float32), name="empty_tl"),
                name="enc__EmptyTargetLast",
            ),
            helper.make_node(
                "Constant",
                inputs=[],
                outputs=["target_top4"],
                value=numpy_helper.from_array(np.zeros((0, 3072), dtype=np.float32), name="empty_t4"),
                name="enc__EmptyTargetTop4",
            ),
            helper.make_node(
                "Constant",
                inputs=[],
                outputs=["mask_logits"],
                value=numpy_helper.from_array(np.zeros((0, 30522), dtype=np.float32), name="empty_ml"),
                name="enc__EmptyMaskLogits",
            ),
        ],
        "encoder_else",
        inputs=[],
        outputs=[
            helper.make_tensor_value_info("target_last", TensorProto.FLOAT, ["batch", 768]),
            helper.make_tensor_value_info("target_top4", TensorProto.FLOAT, ["batch", 3072]),
            helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522]),
        ],
    )
    enc_if = helper.make_node(
        "If",
        inputs=["run_encoder"],
        outputs=["target_last", "target_top4", "mask_logits"],
        then_branch=enc_then,
        else_branch=enc_else,
        name="enc__ConditionalEncoder",
    )

    # Static embedding lookup (always cheap: when embed_ids is empty [0], Gather+Dequant is 0 work;
    # wrap in If(run_embed) to avoid any 0-dim DequantizeLinear edge case in WASM/WebGPU)
    embed_then = helper.make_graph(
        [
            helper.make_node(
                "Gather",
                inputs=[emb_q.name, "embed_ids"],
                outputs=["static_emb_q"],
                axis=0,
                name="embed__Gather",
            ),
            helper.make_node(
                "DequantizeLinear",
                inputs=["static_emb_q", emb_s.name, emb_z.name],
                outputs=["static_embeddings"],
                name="embed__Dequantize",
            ),
        ],
        "embed_then",
        inputs=[],
        outputs=[helper.make_tensor_value_info("static_embeddings", TensorProto.FLOAT, ["n_embed", 768])],
    )
    embed_else = helper.make_graph(
        [
            helper.make_node(
                "Constant",
                inputs=[],
                outputs=["static_embeddings"],
                value=numpy_helper.from_array(np.zeros((0, 768), dtype=np.float32), name="empty_se"),
                name="embed__Empty",
            )
        ],
        "embed_else",
        inputs=[],
        outputs=[helper.make_tensor_value_info("static_embeddings", TensorProto.FLOAT, ["n_embed", 768])],
    )
    embed_if = helper.make_node(
        "If",
        inputs=["run_embed"],
        outputs=["static_embeddings"],
        then_branch=embed_then,
        else_branch=embed_else,
        name="embed__ConditionalStatic",
    )

    outer_graph = helper.make_graph(
        [enc_if, embed_if],
        "distilbert_validator_v2",
        inputs=[
            helper.make_tensor_value_info("input_ids", TensorProto.INT64, ["batch", "sequence"]),
            helper.make_tensor_value_info("attention_mask", TensorProto.INT64, ["batch", "sequence"]),
            helper.make_tensor_value_info("span_mask", TensorProto.FLOAT, ["batch", "sequence"]),
            helper.make_tensor_value_info("mask_index", TensorProto.INT64, ["n_mask"]),
            helper.make_tensor_value_info("embed_ids", TensorProto.INT64, ["n_embed"]),
            helper.make_tensor_value_info("run_encoder", TensorProto.BOOL, []),
            helper.make_tensor_value_info("run_mlm", TensorProto.BOOL, []),
            helper.make_tensor_value_info("run_embed", TensorProto.BOOL, []),
        ],
        outputs=[
            helper.make_tensor_value_info("target_last", TensorProto.FLOAT, ["batch", 768]),
            helper.make_tensor_value_info("target_top4", TensorProto.FLOAT, ["batch", 3072]),
            helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522]),
            helper.make_tensor_value_info("static_embeddings", TensorProto.FLOAT, ["n_embed", 768]),
        ],
        initializer=outer_inits,
    )
    outer_model = helper.make_model(
        outer_graph,
        opset_imports=m_enc.opset_import,
        ir_version=m_enc.ir_version,
    )
    onnx.checker.check_model(outer_model)
    onnx.save(outer_model, str(out_path))


def profile_modes(model_path: Path) -> dict:
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    so = ort.SessionOptions()
    so.intra_op_num_threads = 1
    sess = ort.InferenceSession(str(model_path), sess_options=so, providers=["CPUExecutionProvider"])

    def bench(outputs, feeds, runs=7):
        sess.run(outputs, feeds)
        ts = []
        for _ in range(runs):
            t0 = time.perf_counter()
            sess.run(outputs, feeds)
            ts.append((time.perf_counter() - t0) * 1000)
        ts.sort()
        return {"medianMs": round(ts[len(ts) // 2], 2), "p95Ms": round(ts[int(0.95 * (len(ts) - 1))], 2)}

    # 1. Static embedding lookup only (50 tokens)
    empty_ids = np.zeros((1, 1), dtype=np.int64)
    empty_sm = np.zeros((1, 1), dtype=np.float32)
    embed_feeds = {
        "input_ids": empty_ids,
        "attention_mask": empty_ids,
        "span_mask": empty_sm,
        "mask_index": np.zeros((0,), dtype=np.int64),
        "embed_ids": np.arange(2000, 2050, dtype=np.int64),
        "run_encoder": np.array(False, dtype=bool),
        "run_mlm": np.array(False, dtype=bool),
        "run_embed": np.array(True, dtype=bool),
    }
    res = {"staticEmbed50": bench(["static_embeddings"], embed_feeds)}

    # 2. ConCat medium (B=1, ~37 tok)
    med = "The bright student walked into the classroom and turned on the lights near the chalkboard."
    enc_c = tokenizer(med.replace("lights", "[MASK]"), text_pair=med, return_tensors="np")
    mask_pos = int(np.where(enc_c["input_ids"][0] == 103)[0][0])
    res["concatMed"] = bench(
        ["mask_logits"],
        {
            "input_ids": enc_c["input_ids"].astype(np.int64),
            "attention_mask": enc_c["attention_mask"].astype(np.int64),
            "span_mask": np.zeros_like(enc_c["attention_mask"], dtype=np.float32),
            "mask_index": np.array([mask_pos], dtype=np.int64),
            "embed_ids": np.zeros((0,), dtype=np.int64),
            "run_encoder": np.array(True, dtype=bool),
            "run_mlm": np.array(True, dtype=bool),
            "run_embed": np.array(False, dtype=bool),
        },
    )

    # 3. Validation (B=6 and B=11, short/med/long)
    for label, text in [
        ("valShort", "He gave her a cold response."),
        ("valMed", med),
        (
            "valLong",
            'The conventional wisdom you hear about app development is to "ship before you\'re ready" and if "you\'re happy with the product, it\'s too late"',
        ),
    ]:
        for b in (6, 11):
            e = tokenizer([text] * b, return_tensors="np", padding=True)
            sm = np.zeros_like(e["attention_mask"], dtype=np.float32)
            sm[:, 3] = 1.0
            res[f"{label}_B{b}"] = bench(
                ["target_last", "target_top4"],
                {
                    "input_ids": e["input_ids"].astype(np.int64),
                    "attention_mask": e["attention_mask"].astype(np.int64),
                    "span_mask": sm,
                    "mask_index": np.zeros((0,), dtype=np.int64),
                    "embed_ids": np.zeros((0,), dtype=np.int64),
                    "run_encoder": np.array(True, dtype=bool),
                    "run_mlm": np.array(False, dtype=bool),
                    "run_embed": np.array(False, dtype=bool),
                },
            )
    return res


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--per-channel", action="store_true")
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    torch_model = AutoModelForMaskedLM.from_pretrained(MODEL_ID, local_files_only=True)
    torch_model.eval()

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        enc = tokenizer(["He gave her a cold response."], return_tensors="pt")
        span_mask = torch.zeros_like(enc["attention_mask"], dtype=torch.float32)
        span_mask[0, 5] = 1.0
        mask_index = torch.tensor([5], dtype=torch.int64)

        enc_fp32 = tmp / "enc.onnx"
        torch.onnx.export(
            EncoderWithSpan(torch_model).eval(),
            (enc["input_ids"], enc["attention_mask"], span_mask),
            str(enc_fp32),
            input_names=["input_ids", "attention_mask", "span_mask"],
            output_names=["last_hidden_state", "target_last", "target_top4"],
            dynamic_axes={
                "input_ids": {0: "batch", 1: "sequence"},
                "attention_mask": {0: "batch", 1: "sequence"},
                "span_mask": {0: "batch", 1: "sequence"},
                "last_hidden_state": {0: "batch", 1: "sequence"},
                "target_last": {0: "batch"},
                "target_top4": {0: "batch"},
            },
            opset_version=17,
            dynamo=False,
        )
        enc_q8 = tmp / "enc_q8.onnx"
        quantize_dynamic(
            str(enc_fp32),
            str(enc_q8),
            weight_type=QuantType.QInt8,
            per_channel=args.per_channel,
        )

        head_fp32 = tmp / "head.onnx"
        dummy_last = torch.randn(1, enc["input_ids"].shape[1], 768)
        torch.onnx.export(
            MlmHeadAtMask(torch_model).eval(),
            (dummy_last, mask_index),
            str(head_fp32),
            input_names=["last_hidden_state", "mask_index"],
            output_names=["mask_logits"],
            dynamic_axes={
                "last_hidden_state": {0: "batch", 1: "sequence"},
                "mask_index": {0: "n_mask"},
                "mask_logits": {0: "n_mask"},
            },
            opset_version=17,
            dynamo=False,
        )
        head_q8 = tmp / "head_q8.onnx"
        quantize_dynamic(
            str(head_fp32),
            str(head_q8),
            weight_type=QuantType.QInt8,
            per_channel=args.per_channel,
        )

        q8_path = OUT / "model_quantized.onnx"
        build_v2_graph(enc_q8, head_q8, q8_path, include_embed_branch=True)

    # Verify bit-exact static embedding parity against public/mlm/distilbert/embeddings.q8.bin
    sess = ort.InferenceSession(str(q8_path), providers=["CPUExecutionProvider"])
    probe_ids = np.array([2000, 3407, 3147, 4010, 1037, 29999], dtype=np.int64)
    got_emb = sess.run(
        ["static_embeddings"],
        {
            "input_ids": np.zeros((1, 1), dtype=np.int64),
            "attention_mask": np.zeros((1, 1), dtype=np.int64),
            "span_mask": np.zeros((1, 1), dtype=np.float32),
            "mask_index": np.zeros((0,), dtype=np.int64),
            "embed_ids": probe_ids,
            "run_encoder": np.array(False, dtype=bool),
            "run_mlm": np.array(False, dtype=bool),
            "run_embed": np.array(True, dtype=bool),
        },
    )[0]
    ref_meta = json.loads((TOKENIZER_DIR / "embeddings.q8.json").read_text())
    ref_u8 = np.frombuffer((TOKENIZER_DIR / "embeddings.q8.bin").read_bytes(), dtype=np.uint8).reshape(30522, 768)
    ref_emb = (ref_u8[probe_ids].astype(np.float32) - ref_meta["zeroPoint"]) * ref_meta["scale"]
    emb_max_diff = float(np.max(np.abs(got_emb - ref_emb)))

    timings = profile_modes(q8_path)
    manifest = {
        "model": MODEL_ID,
        "version": "validator-v2",
        "perChannel": args.per_channel,
        "q8Bytes": q8_path.stat().st_size,
        "q8Sha256": sha256(q8_path),
        "staticEmbedMaxAbsDiffVsBin": emb_max_diff,
        "cpuSingleThreadTimings": timings,
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    if args.publish:
        (PUBLIC / "onnx").mkdir(parents=True, exist_ok=True)
        (PUBLIC / "onnx" / "model_quantized.onnx").write_bytes(q8_path.read_bytes())
        (PUBLIC / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
