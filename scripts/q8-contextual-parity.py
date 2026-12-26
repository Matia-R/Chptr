#!/usr/bin/env python3
"""Compare quantized validator scores with the offline Python contextual cache."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer

ROOT = Path(__file__).resolve().parents[1]
TOKENIZER_DIR = ROOT / "public" / "mlm" / "distilbert"
MODEL = ROOT / "public" / "mlm" / "distilbert-validator" / "onnx" / "model_quantized.onnx"
CACHE = ROOT / ".cache" / "thesaurus-eval" / "contextual" / "validation.jsonl"
JOBS = ROOT / ".cache" / "thesaurus-eval" / "contextual" / "validation-top20-jobs.jsonl"
OUT = ROOT / ".cache" / "thesaurus-eval" / "contextual" / "validation-q8.jsonl"


def cosine(left: np.ndarray, right: np.ndarray) -> float:
    denom = float(np.linalg.norm(left) * np.linalg.norm(right))
    return 0.0 if denom == 0 else float(np.dot(left, right) / denom)


def token_span(offsets, start, end):
    return [
        index
        for index, (tok_start, tok_end) in enumerate(offsets)
        if tok_end > tok_start and tok_start < end and tok_end > start
    ]


def mean_rows(matrix, indices):
    return matrix[indices].mean(axis=0)


def encode(tokenizer, sentence):
    encoded = tokenizer(sentence, return_offsets_mapping=True, return_tensors="np")
    offsets = encoded.pop("offset_mapping")[0].tolist()
    return encoded, offsets


def hidden(session, encoded):
    feeds = {
        "input_ids": encoded["input_ids"].astype(np.int64),
        "attention_mask": encoded["attention_mask"].astype(np.int64),
    }
    outputs = session.run(["last_hidden_state", "top4_hidden_state"], feeds)
    return outputs[0][0], outputs[1][0]


def main() -> None:
    tokenizer = AutoTokenizer.from_pretrained(str(TOKENIZER_DIR), use_fast=True)
    session = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    cached = {}
    for line in CACHE.read_text().splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        cached[(row["exampleId"], row["candidate"])] = row
    jobs = [
        json.loads(line)
        for line in JOBS.read_text().splitlines()
        if line.strip()
    ]
    originals = {}
    rows = []
    last_deltas = []
    top4_deltas = []
    for job in jobs:
        key = (job["exampleId"], job["candidate"])
        reference = cached.get(key)
        if reference is None:
            continue
        example_id = job["exampleId"]
        original = job.get("originalSentence") or job["text"]
        start = job.get("originalFrom", job["from"])
        end = job.get("originalTo", job["to"])
        substituted = job.get("substitutedSentence") or (
            original[:start] + job["candidate"] + original[end:]
        )
        substituted_to = start + len(job["candidate"])
        if example_id not in originals:
            encoded, offsets = encode(tokenizer, original)
            last, top4 = hidden(session, encoded)
            span = token_span(offsets, start, end)
            originals[example_id] = {
                "last": mean_rows(last, span),
                "top4": mean_rows(top4, span),
            }
        encoded, offsets = encode(tokenizer, substituted)
        last, top4 = hidden(session, encoded)
        span = token_span(offsets, start, substituted_to)
        target_last = cosine(originals[example_id]["last"], mean_rows(last, span))
        target_top4 = cosine(originals[example_id]["top4"], mean_rows(top4, span))
        last_deltas.append(abs(target_last - (reference["targetLast"] or 0)))
        top4_deltas.append(abs(target_top4 - (reference["targetTop4"] or 0)))
        rows.append(
            {
                **reference,
                "targetLast": target_last,
                "targetTop4": target_top4,
                "pythonTargetLast": reference["targetLast"],
                "pythonTargetTop4": reference["targetTop4"],
            }
        )
    OUT.write_text("".join(json.dumps(row) + "\n" for row in rows))
    last_deltas.sort()
    top4_deltas.sort()
    def pct(values, p):
        if not values:
            return None
        return values[min(len(values) - 1, int(round((p / 100) * (len(values) - 1))))]
    summary = {
        "rows": len(rows),
        "targetLastMae": float(np.mean(last_deltas)) if last_deltas else None,
        "targetTop4Mae": float(np.mean(top4_deltas)) if top4_deltas else None,
        "targetLastP95": pct(last_deltas, 95),
        "targetTop4P95": pct(top4_deltas, 95),
        "targetLastMax": last_deltas[-1] if last_deltas else None,
        "targetTop4Max": top4_deltas[-1] if top4_deltas else None,
    }
    (OUT.with_suffix(".stats.json")).write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
