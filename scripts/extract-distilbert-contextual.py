#!/usr/bin/env python3
"""Extract DistilBERT contextual hidden states for substitute validation.

Uses the matching distilbert-base-uncased checkpoint and the local production
tokenizer. The current ONNX graphs expose logits only, so this stays an offline
development path. Static input embeddings are not used.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch
from transformers import AutoModel, AutoTokenizer

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MODEL = "distilbert-base-uncased"
TOKENIZER_DIR = ROOT / "public" / "mlm" / "distilbert"
VOCAB = TOKENIZER_DIR / "vocab.txt"


def positive_int(value: str) -> int:
    parsed = int(value)
    if parsed <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return parsed


def utf16_to_index(text: str, offset: int) -> int:
    encoded = text.encode("utf-16-le")
    if offset < 0 or offset * 2 > len(encoded):
        raise ValueError(f"UTF-16 offset {offset} is outside the text")
    return len(encoded[: offset * 2].decode("utf-16-le"))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--jobs", required=True, help="JSONL of validation jobs")
    parser.add_argument("--out", required=True, help="Output JSONL path")
    parser.add_argument("--batch-size", type=positive_int, default=16)
    parser.add_argument("--max-length", type=int, default=256)
    parser.add_argument("--device", default="auto")
    parser.add_argument("--resume", action="store_true")
    return parser.parse_args()


def resolve_device(requested: str) -> str:
    if requested != "auto":
        return requested
    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


def cosine(left: np.ndarray | None, right: np.ndarray | None) -> float | None:
    if left is None or right is None:
        return None
    denom = float(np.linalg.norm(left) * np.linalg.norm(right))
    if denom == 0:
        return None
    return float(np.dot(left, right) / denom)


def mean_rows(matrix: np.ndarray, indices: list[int]) -> np.ndarray | None:
    if not indices:
        return None
    return matrix[indices].mean(axis=0)


def content_indices(offsets: list[tuple[int, int]]) -> list[int]:
    return [
        index
        for index, (start, end) in enumerate(offsets)
        if end > start
    ]


def token_span(offsets: list[tuple[int, int]], start: int, end: int) -> list[int]:
    indices = []
    for index, (tok_start, tok_end) in enumerate(offsets):
        if tok_end <= tok_start:
            continue
        if tok_start < end and tok_end > start:
            indices.append(index)
    return indices


def neighbor_indices(
    offsets: list[tuple[int, int]],
    span: list[int],
    window: int = 4,
) -> list[int]:
    content = content_indices(offsets)
    if not span or not content:
        return []
    positions = {index: order for order, index in enumerate(content)}
    start_order = positions[span[0]]
    end_order = positions[span[-1]]
    chosen = []
    for order, index in enumerate(content):
        if start_order - window <= order < start_order or end_order < order <= end_order + window:
            chosen.append(index)
    return chosen


def attention_pool(
    hidden: np.ndarray,
    attention: np.ndarray,
    span: list[int],
    offsets: list[tuple[int, int]],
) -> np.ndarray | None:
    content = content_indices(offsets)
    if not span or not content:
        return None
    weights = attention[span].mean(axis=0)
    selected = np.array([weights[index] for index in content], dtype=np.float32)
    total = float(selected.sum())
    if total <= 0:
        selected = np.ones(len(content), dtype=np.float32) / len(content)
    else:
        selected = selected / total
    return (hidden[content] * selected[:, None]).sum(axis=0)


def concat_layers(layers: list[np.ndarray], indices: list[int]) -> np.ndarray | None:
    pieces = [mean_rows(layer, indices) for layer in layers]
    if any(piece is None for piece in pieces):
        return None
    return np.concatenate([piece for piece in pieces if piece is not None])


def representation_pack(
    hidden_states: tuple[torch.Tensor, ...],
    attentions: tuple[torch.Tensor, ...] | None,
    attention_mask: torch.Tensor,
    offsets: list[tuple[int, int]],
    start: int,
    end: int,
    batch_index: int,
) -> dict:
    length = int(attention_mask[batch_index].sum().item())
    offsets = offsets[:length]
    layers = [
        state[batch_index, :length].detach().cpu().float().numpy()
        for state in hidden_states
    ]
    last = layers[-1]
    top4_layers = layers[-4:]
    top4 = np.concatenate(top4_layers, axis=1)
    span = token_span(offsets, start, end)
    neighbors = neighbor_indices(offsets, span)
    others = [index for index in content_indices(offsets) if index not in span]
    attn = None
    if attentions is not None:
        attn = (
            attentions[-1][batch_index, :, :length, :length]
            .mean(dim=0)
            .detach()
            .cpu()
            .float()
            .numpy()
        )
    return {
        "span": span,
        "tokenCount": len(span),
        "aggregation": "missing"
        if not span
        else ("single" if len(span) == 1 else "mean-wordpiece"),
        "targetLast": mean_rows(last, span),
        "targetTop4": concat_layers(top4_layers, span),
        "surroundLast": mean_rows(last, neighbors),
        "contextLast": mean_rows(last, others),
        "attentionLast": attention_pool(last, attn, span, offsets)
        if attn is not None
        else None,
        "attentionTop4": attention_pool(top4, attn, span, offsets)
        if attn is not None
        else None,
        "offsets": offsets,
    }


def encode_batch(tokenizer, sentences: list[str], max_length: int, device: str):
    encoded = tokenizer(
        sentences,
        return_tensors="pt",
        padding=True,
        truncation=True,
        max_length=max_length,
        return_offsets_mapping=True,
    )
    offsets = encoded.pop("offset_mapping")
    encoded = {key: value.to(device) for key, value in encoded.items()}
    return encoded, offsets


def substitute(text: str, start: int, end: int, candidate: str) -> tuple[str, int, int]:
    replaced = text[:start] + candidate + text[end:]
    return replaced, start, start + len(candidate)


def percentile(values: list[float], p: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, math.ceil(p * len(ordered)) - 1))
    return ordered[index]


def main() -> None:
    args = parse_args()
    device = resolve_device(args.device)
    jobs = []
    for line in Path(args.jobs).read_text().splitlines():
        if not line.strip():
            continue
        job = json.loads(line)
        job["from"] = utf16_to_index(job["text"], int(job["from"]))
        job["to"] = utf16_to_index(job["text"], int(job["to"]))
        jobs.append(job)
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    model = AutoModel.from_pretrained(
        DEFAULT_MODEL,
        attn_implementation="eager",
    )
    model.eval()
    model.to(device)

    vocab = VOCAB.read_text().splitlines()
    if tokenizer.vocab_size != len(vocab):
        raise SystemExit(
            f"Tokenizer vocab size {tokenizer.vocab_size} != local vocab {len(vocab)}"
        )

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    done: set[tuple[str, str]] = set()
    if args.resume and out_path.exists():
        for line in out_path.read_text().splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            done.add((row["exampleId"], row["candidate"]))
    elif out_path.exists():
        out_path.unlink()

    pending = [
        job for job in jobs if (job["exampleId"], job["candidate"]) not in done
    ]
    needed_originals = {job["exampleId"] for job in pending}

    stats = {
        "jobs": len(jobs),
        "pending": len(pending),
        "skipped": len(jobs) - len(pending),
        "forwardPasses": 0,
        "sequences": 0,
        "tokens": 0,
        "batchSize": args.batch_size,
        "latenciesMs": [],
        "device": device,
        "model": DEFAULT_MODEL,
        "tokenizer": str(TOKENIZER_DIR),
        "missingSpans": 0,
        "multiTokenOriginals": 0,
        "multiTokenCandidates": 0,
        "parameterCount": sum(param.numel() for param in model.parameters()),
    }

    originals_by_id = {}
    example_meta = {}
    for job in jobs:
        example_meta.setdefault(job["exampleId"], job)

    started = time.perf_counter()
    mode = "a" if args.resume else "w"

    with out_path.open(mode) as handle, torch.inference_mode():
        original_jobs = [
            example_meta[example_id]
            for example_id in needed_originals
        ]
        for offset in range(0, len(original_jobs), args.batch_size):
            batch = original_jobs[offset : offset + args.batch_size]
            sentences = [job["text"] for job in batch]
            encoded, offset_maps = encode_batch(
                tokenizer, sentences, args.max_length, device
            )
            if device == "mps":
                torch.mps.synchronize()
            t0 = time.perf_counter()
            output = model(
                **encoded,
                output_hidden_states=True,
                output_attentions=True,
            )
            if device == "mps":
                torch.mps.synchronize()
            stats["latenciesMs"].append((time.perf_counter() - t0) * 1000)
            stats["forwardPasses"] += 1
            stats["sequences"] += len(batch)
            stats["tokens"] += int(encoded["attention_mask"].sum().item())
            for index, job in enumerate(batch):
                pack = representation_pack(
                    output.hidden_states,
                    output.attentions,
                    encoded["attention_mask"],
                    [tuple(pair) for pair in offset_maps[index].tolist()],
                    job["from"],
                    job["to"],
                    index,
                )
                originals_by_id[job["exampleId"]] = pack
                if pack["tokenCount"] == 0:
                    stats["missingSpans"] += 1
                if pack["tokenCount"] > 1:
                    stats["multiTokenOriginals"] += 1

        for offset in range(0, len(pending), args.batch_size):
            batch = pending[offset : offset + args.batch_size]
            sentences = []
            spans = []
            for job in batch:
                sentence, start, end = substitute(
                    job["text"], job["from"], job["to"], job["candidate"]
                )
                sentences.append(sentence)
                spans.append((start, end, sentence))
            encoded, offset_maps = encode_batch(
                tokenizer, sentences, args.max_length, device
            )
            if device == "mps":
                torch.mps.synchronize()
            t0 = time.perf_counter()
            output = model(
                **encoded,
                output_hidden_states=True,
                output_attentions=True,
            )
            if device == "mps":
                torch.mps.synchronize()
            stats["latenciesMs"].append((time.perf_counter() - t0) * 1000)
            stats["forwardPasses"] += 1
            stats["sequences"] += len(batch)
            stats["tokens"] += int(encoded["attention_mask"].sum().item())
            for index, job in enumerate(batch):
                original = originals_by_id[job["exampleId"]]
                start, end, sentence = spans[index]
                pack = representation_pack(
                    output.hidden_states,
                    output.attentions,
                    encoded["attention_mask"],
                    [tuple(pair) for pair in offset_maps[index].tolist()],
                    start,
                    end,
                    index,
                )
                if pack["tokenCount"] == 0:
                    stats["missingSpans"] += 1
                if pack["tokenCount"] > 1:
                    stats["multiTokenCandidates"] += 1
                row = {
                    "exampleId": job["exampleId"],
                    "candidate": job["candidate"],
                    "originalSentence": job["text"],
                    "substitutedSentence": sentence,
                    "originalTarget": job["text"][job["from"] : job["to"]],
                    "substitutedTarget": sentence[start:end],
                    "originalTokens": original["tokenCount"],
                    "candidateTokens": pack["tokenCount"],
                    "originalAggregation": original["aggregation"],
                    "candidateAggregation": pack["aggregation"],
                    "targetLast": cosine(original["targetLast"], pack["targetLast"]),
                    "targetTop4": cosine(original["targetTop4"], pack["targetTop4"]),
                    "surroundLast": cosine(
                        original["surroundLast"], pack["surroundLast"]
                    ),
                    "contextLast": cosine(original["contextLast"], pack["contextLast"]),
                    "attentionLast": cosine(
                        original["attentionLast"], pack["attentionLast"]
                    ),
                    "attentionTop4": cosine(
                        original["attentionTop4"], pack["attentionTop4"]
                    ),
                }
                handle.write(json.dumps(row) + "\n")
            handle.flush()

    summary = {
        **{key: stats[key] for key in stats if key != "latenciesMs"},
        "elapsedMs": (time.perf_counter() - started) * 1000,
        "medianBatchMs": percentile(stats["latenciesMs"], 0.5),
        "p95BatchMs": percentile(stats["latenciesMs"], 0.95),
        "notes": [
            "Python/PyTorch DistilBERT contextual extraction, not browser latency.",
            "Each batch is one model invocation; sequences counts actual encoded sentences.",
            "Original-sentence representations are reused across candidates.",
            "Attentions require eager attention; current production ONNX graphs expose logits only.",
        ],
    }
    Path(str(out_path) + ".stats.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
