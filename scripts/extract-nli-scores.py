#!/usr/bin/env python3
"""Offline NLI scoring of original and substituted sentences.

Development-only quality reference. Not a production dependency.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

DEFAULT_MODEL = "cross-encoder/nli-MiniLM2-L6-H768"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--jobs", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--device", default="auto")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    return parser.parse_args()


def resolve_device(requested: str) -> str:
    if requested != "auto":
        return requested
    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


def percentile(values: list[float], p: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, math.ceil(p * len(ordered)) - 1))
    return ordered[index]


def substitute(text: str, start: int, end: int, candidate: str) -> str:
    return text[:start] + candidate + text[end:]


def softmax(logits: torch.Tensor) -> torch.Tensor:
    return torch.softmax(logits, dim=-1)


def main() -> None:
    args = parse_args()
    device = resolve_device(args.device)
    jobs = [
        json.loads(line)
        for line in Path(args.jobs).read_text().splitlines()
        if line.strip()
    ]
    tokenizer = AutoTokenizer.from_pretrained(args.model)
    model = AutoModelForSequenceClassification.from_pretrained(args.model)
    model.eval()
    model.to(device)
    id2label = {
        int(key): value.lower()
        for key, value in model.config.id2label.items()
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    stats = {
        "jobs": len(jobs),
        "forwardPasses": 0,
        "sequences": 0,
        "tokens": 0,
        "batchSize": args.batch_size,
        "latenciesMs": [],
        "device": device,
        "model": args.model,
        "parameterCount": sum(param.numel() for param in model.parameters()),
        "labels": id2label,
    }
    started = time.perf_counter()

    def run_pairs(pairs: list[tuple[str, str]]) -> list[dict[str, float]]:
        encoded = tokenizer(
            [left for left, _ in pairs],
            [right for _, right in pairs],
            return_tensors="pt",
            padding=True,
            truncation=True,
            max_length=256,
        )
        encoded = {key: value.to(device) for key, value in encoded.items()}
        if device == "mps":
            torch.mps.synchronize()
        t0 = time.perf_counter()
        with torch.inference_mode():
            logits = model(**encoded).logits
        if device == "mps":
            torch.mps.synchronize()
        stats["latenciesMs"].append((time.perf_counter() - t0) * 1000)
        stats["forwardPasses"] += 1
        stats["sequences"] += len(pairs)
        stats["tokens"] += int(encoded["attention_mask"].sum().item())
        probs = softmax(logits).detach().cpu()
        rows = []
        for row in probs:
            mapped = {id2label[index]: float(row[index]) for index in range(len(row))}
            rows.append(mapped)
        return rows

    with out_path.open("w") as handle:
        for offset in range(0, len(jobs), args.batch_size):
            batch = jobs[offset : offset + args.batch_size]
            originals = [job["text"] for job in batch]
            substituted = [
                substitute(job["text"], job["from"], job["to"], job["candidate"])
                for job in batch
            ]
            forward = run_pairs(list(zip(originals, substituted)))
            backward = run_pairs(list(zip(substituted, originals)))
            for job, sentence, fwd, back in zip(
                batch, substituted, forward, backward
            ):
                row = {
                    "exampleId": job["exampleId"],
                    "candidate": job["candidate"],
                    "originalSentence": job["text"],
                    "substitutedSentence": sentence,
                    "forwardEntailment": fwd.get("entailment"),
                    "forwardContradiction": fwd.get("contradiction"),
                    "forwardNeutral": fwd.get("neutral"),
                    "backwardEntailment": back.get("entailment"),
                    "backwardContradiction": back.get("contradiction"),
                    "backwardNeutral": back.get("neutral"),
                    "minEntailment": min(
                        fwd.get("entailment") or 0, back.get("entailment") or 0
                    ),
                    "maxContradiction": max(
                        fwd.get("contradiction") or 0,
                        back.get("contradiction") or 0,
                    ),
                    "bidirectionalEntailment": (
                        (fwd.get("entailment") or 0) + (back.get("entailment") or 0)
                    )
                    / 2,
                }
                handle.write(json.dumps(row) + "\n")

    summary = {
        **{key: stats[key] for key in stats if key != "latenciesMs"},
        "elapsedMs": (time.perf_counter() - started) * 1000,
        "medianBatchMs": percentile(stats["latenciesMs"], 0.5),
        "p95BatchMs": percentile(stats["latenciesMs"], 0.95),
        "notes": [
            "Python/PyTorch NLI scoring, not browser latency.",
            "Each candidate requires two pair classifications: original-to-substituted and substituted-to-original.",
            "Whole-sentence NLI is a quality reference, not proof of lexical equivalence.",
        ],
    }
    Path(str(out_path) + ".stats.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
