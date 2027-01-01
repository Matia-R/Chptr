#!/usr/bin/env python3
"""Export production DistilBERT validator v2 ONNX graphs (q8 WASM + Q4-FP16 WebGPU).

Both artifacts expose the exact same 8-input / 4-output graph contract:
  Inputs:
    input_ids       int64[batch, sequence]
    attention_mask  int64[batch, sequence]
    span_mask       float32[batch, sequence]
    mask_index      int64[n_mask]
    embed_ids       int64[n_embed]
    run_encoder     bool[]
    run_mlm         bool[]
    run_embed       bool[]
  Outputs:
    target_last        float32[batch, 768]
    target_top4        float32[batch, 3072]
    mask_logits        float32[n_mask, 30522]
    static_embeddings  float32[n_embed, 768]

Usage:
  python3 scripts/export-distilbert-validator-v2.py --all --publish
"""

from __future__ import annotations

import argparse
import hashlib
import json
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
MODEL_REVISION = "12040accade4e8a0f71eabdb258fecc2e7e948be"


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


def build_v2_q8_graph(
    enc_q8_path: Path,
    head_q8_path: Path,
    out_path: Path,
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

    shared_names = {emb_q.name, emb_s.name, emb_z.name}
    outer_inits = [i for i in m_enc.graph.initializer if i.name in shared_names]
    enc_only_inits = [i for i in m_enc.graph.initializer if i.name not in shared_names]

    enc_then = helper.make_graph(
        list(m_enc.graph.node) + [mlm_if],
        "encoder_then",
        inputs=[],
        outputs=[
            helper.make_tensor_value_info("target_last", TensorProto.FLOAT, ["batch", 768]),
            helper.make_tensor_value_info("target_top4", TensorProto.FLOAT, ["batch", 3072]),
            helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522]),
        ],
        initializer=enc_only_inits,
    )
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


def build_v2_q4_fp16_graph(
    enc_fp32_path: Path,
    head_fp32_path: Path,
    out_path: Path,
) -> None:
    """Build WebGPU Q4-FP16 validator graph (FP16 activations + 4-bit MatMulNBits encoder)."""
    from onnxconverter_common import float16
    from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        enc_fp16_path = tmp / "enc_fp16.onnx"
        head_fp16_path = tmp / "head_fp16.onnx"
        enc_q4_path = tmp / "enc_q4_fp16.onnx"

        enc_fp16 = float16.convert_float_to_float16(
            onnx.load(str(enc_fp32_path)),
            keep_io_types=True,
            disable_shape_infer=False,
        )
        onnx.save(enc_fp16, str(enc_fp16_path))

        head_fp16 = float16.convert_float_to_float16(
            onnx.load(str(head_fp32_path)),
            keep_io_types=True,
            disable_shape_infer=False,
        )
        onnx.save(head_fp16, str(head_fp16_path))

        quantizer = MatMulNBitsQuantizer(
            model=str(enc_fp16_path),
            block_size=32,
            is_symmetric=True,
            accuracy_level=4,
            nodes_to_exclude=[],
        )
        quantizer.process()
        quantizer.model.save_model_to_file(str(enc_q4_path))

        m_enc = onnx.load(str(enc_q4_path))
        m_head = onnx.load(str(head_fp16_path))

        emb_w = next(
            i for i in m_enc.graph.initializer if i.name.endswith("word_embeddings.weight")
        )
        head_emb_t = next(
            (i.name for i in m_head.graph.initializer if list(i.dims) == [768, 30522]),
            None,
        )
        drop_head_inits = {head_emb_t} if head_emb_t else set()
        head_keep_inits = [i for i in m_head.graph.initializer if i.name not in drop_head_inits]

        def rename_head(name: str) -> str:
            if name in ("last_hidden_state", "mask_index", "mask_logits"):
                return name
            if head_emb_t and name == head_emb_t:
                return "q4_mlm_emb_T"
            return "q4_mlm__" + name

        head_nodes = []
        if head_emb_t:
            head_nodes.append(
                helper.make_node(
                    "Transpose",
                    inputs=[emb_w.name],
                    outputs=["q4_mlm_emb_T"],
                    perm=[1, 0],
                    name="q4_mlm__EmbTranspose",
                )
            )
        for node in m_head.graph.node:
            cloned = helper.make_node(
                node.op_type,
                inputs=[rename_head(x) for x in node.input],
                outputs=[rename_head(x) for x in node.output],
                name="q4_mlm__" + node.name,
            )
            cloned.attribute.extend(node.attribute)
            head_nodes.append(cloned)
        for init in head_keep_inits:
            init.name = rename_head(init.name)

        mlm_then = helper.make_graph(
            head_nodes,
            "q4_mlm_then",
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
                    value=numpy_helper.from_array(np.zeros((0, 30522), dtype=np.float32), name="q4_empty_logits"),
                    name="q4_mlm__EmptyLogits",
                )
            ],
            "q4_mlm_else",
            inputs=[],
            outputs=[helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522])],
        )
        mlm_if = helper.make_node(
            "If",
            inputs=["run_mlm"],
            outputs=["mask_logits"],
            then_branch=mlm_then,
            else_branch=mlm_else,
            name="q4_mlm__ConditionalHead",
        )

        outer_inits = list(m_enc.graph.initializer)
        enc_then = helper.make_graph(
            list(m_enc.graph.node) + [mlm_if],
            "q4_encoder_then",
            inputs=[],
            outputs=[
                helper.make_tensor_value_info("target_last", TensorProto.FLOAT, ["batch", 768]),
                helper.make_tensor_value_info("target_top4", TensorProto.FLOAT, ["batch", 3072]),
                helper.make_tensor_value_info("mask_logits", TensorProto.FLOAT, ["n_mask", 30522]),
            ],
        )
        enc_else = helper.make_graph(
            [
                helper.make_node(
                    "Constant",
                    inputs=[],
                    outputs=["target_last"],
                    value=numpy_helper.from_array(np.zeros((0, 768), dtype=np.float32), name="q4_empty_tl"),
                    name="q4_enc__EmptyTargetLast",
                ),
                helper.make_node(
                    "Constant",
                    inputs=[],
                    outputs=["target_top4"],
                    value=numpy_helper.from_array(np.zeros((0, 3072), dtype=np.float32), name="q4_empty_t4"),
                    name="q4_enc__EmptyTargetTop4",
                ),
                helper.make_node(
                    "Constant",
                    inputs=[],
                    outputs=["mask_logits"],
                    value=numpy_helper.from_array(np.zeros((0, 30522), dtype=np.float32), name="q4_empty_ml"),
                    name="q4_enc__EmptyMaskLogits",
                ),
            ],
            "q4_encoder_else",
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
            name="q4_enc__ConditionalEncoder",
        )

        embed_then = helper.make_graph(
            [
                helper.make_node(
                    "Gather",
                    inputs=[emb_w.name, "embed_ids"],
                    outputs=["q4_static_emb_fp16"],
                    axis=0,
                    name="q4_embed__Gather",
                ),
                helper.make_node(
                    "Cast",
                    inputs=["q4_static_emb_fp16"],
                    outputs=["static_embeddings"],
                    to=TensorProto.FLOAT,
                    name="q4_embed__CastFp32",
                ),
            ],
            "q4_embed_then",
            inputs=[],
            outputs=[helper.make_tensor_value_info("static_embeddings", TensorProto.FLOAT, ["n_embed", 768])],
        )
        embed_else = helper.make_graph(
            [
                helper.make_node(
                    "Constant",
                    inputs=[],
                    outputs=["static_embeddings"],
                    value=numpy_helper.from_array(np.zeros((0, 768), dtype=np.float32), name="q4_empty_se"),
                    name="q4_embed__Empty",
                )
            ],
            "q4_embed_else",
            inputs=[],
            outputs=[helper.make_tensor_value_info("static_embeddings", TensorProto.FLOAT, ["n_embed", 768])],
        )
        embed_if = helper.make_node(
            "If",
            inputs=["run_embed"],
            outputs=["static_embeddings"],
            then_branch=embed_then,
            else_branch=embed_else,
            name="q4_embed__ConditionalStatic",
        )

        outer_graph = helper.make_graph(
            [enc_if, embed_if],
            "distilbert_validator_v2_q4_fp16",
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
        onnx.save(outer_model, str(out_path))


def verify_static_embeddings(model_path: Path, torch_model: torch.nn.Module) -> float:
    sess = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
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
    ref_emb = (
        torch_model.distilbert.embeddings.word_embeddings.weight.detach()
        .cpu()
        .numpy()[probe_ids]
    )
    return float(np.max(np.abs(got_emb - ref_emb)))


def profile_modes(model_path: Path) -> dict:
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    so = ort.SessionOptions()
    so.intra_op_num_threads = 1
    sess = ort.InferenceSession(str(model_path), sess_options=so, providers=["CPUExecutionProvider"])

    def bench(outputs, feeds, runs=5):
        sess.run(outputs, feeds)
        ts = []
        for _ in range(runs):
            t0 = time.perf_counter()
            sess.run(outputs, feeds)
            ts.append((time.perf_counter() - t0) * 1000)
        ts.sort()
        return {"medianMs": round(ts[len(ts) // 2], 2), "p95Ms": round(ts[int(0.95 * (len(ts) - 1))], 2)}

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
    return res


def main() -> None:
    parser = argparse.ArgumentParser(description="Export DistilBERT Validator v2 ONNX models.")
    parser.add_argument("--revision", default=MODEL_REVISION, help="Pinned Hugging Face revision SHA.")
    parser.add_argument("--per-channel", action="store_true", default=True, help="Use per-channel q8 quantization.")
    parser.add_argument("--q8", action="store_true", help="Export per-channel q8 WASM artifact.")
    parser.add_argument("--q4-fp16", action="store_true", help="Export Q4-FP16 WebGPU artifact.")
    parser.add_argument("--all", action="store_true", help="Export both q8 and Q4-FP16 artifacts.")
    parser.add_argument("--publish", action="store_true", help="Copy artifacts & manifest to public/mlm/.")
    parser.add_argument("--local-files-only", action="store_true", help="Disallow Hugging Face network downloads.")
    args = parser.parse_args()

    export_q8 = args.all or args.q8 or not args.q4_fp16
    export_q4 = args.all or args.q4_fp16

    OUT.mkdir(parents=True, exist_ok=True)
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    torch_model = AutoModelForMaskedLM.from_pretrained(
        MODEL_ID,
        revision=args.revision,
        local_files_only=args.local_files_only,
    )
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

        manifest: dict[str, object] = {
            "model": MODEL_ID,
            "revision": args.revision,
            "license": "Apache-2.0",
            "version": "validator-v2",
            "perChannel": args.per_channel,
            "tokenizer": {
                "path": "distilbert/tokenizer.json",
                "sha256": sha256(TOKENIZER_DIR / "tokenizer.json"),
                "bytes": (TOKENIZER_DIR / "tokenizer.json").stat().st_size,
            },
        }

        if export_q8:
            enc_q8 = tmp / "enc_q8.onnx"
            quantize_dynamic(
                str(enc_fp32),
                str(enc_q8),
                weight_type=QuantType.QInt8,
                per_channel=args.per_channel,
            )
            head_q8 = tmp / "head_q8.onnx"
            quantize_dynamic(
                str(head_fp32),
                str(head_q8),
                weight_type=QuantType.QInt8,
                per_channel=args.per_channel,
            )
            q8_path = OUT / "model_quantized.onnx"
            build_v2_q8_graph(enc_q8, head_q8, q8_path)
            manifest["q8Bytes"] = q8_path.stat().st_size
            manifest["q8Sha256"] = sha256(q8_path)
            manifest["q8StaticEmbedMaxAbsDiffVsFp32"] = verify_static_embeddings(q8_path, torch_model)
            manifest["cpuSingleThreadTimings"] = profile_modes(q8_path)
            if args.publish:
                (PUBLIC / "onnx").mkdir(parents=True, exist_ok=True)
                (PUBLIC / "onnx" / "model_quantized.onnx").write_bytes(q8_path.read_bytes())

        if export_q4:
            q4_path = OUT / "model_q4_fp16.onnx"
            build_v2_q4_fp16_graph(enc_fp32, head_fp32, q4_path)
            manifest["q4Fp16Bytes"] = q4_path.stat().st_size
            manifest["q4Fp16Sha256"] = sha256(q4_path)
            manifest["q4Fp16StaticEmbedMaxAbsDiffVsFp32"] = verify_static_embeddings(q4_path, torch_model)
            if args.publish:
                (PUBLIC / "onnx").mkdir(parents=True, exist_ok=True)
                (PUBLIC / "onnx" / "model_q4_fp16.onnx").write_bytes(q4_path.read_bytes())

    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    if args.publish:
        PUBLIC.mkdir(parents=True, exist_ok=True)
        (PUBLIC / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
