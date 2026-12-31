import { readFileSync } from "node:fs";

import {
  candidateFeatures,
  contextualPercentiles,
  featureVector,
  FEATURE_NAMES,
} from "../mlm/features.ts";
import type { LearnedRankerBundle } from "../mlm/learned-rankers.ts";
import { predictLogit, sigmoid, type LogisticModel } from "../mlm/logistic.ts";
import { rankCandidatePool } from "../mlm/ranking.ts";
import type { HybridCandidateTrace } from "../mlm/types.ts";
import { isUseful } from "./classify.ts";
import { judgmentKey } from "./metrics.ts";
import type { CandidateJudgment, EvaluationExample } from "./schema.ts";
import type { PreparedExample } from "./learned-report.ts";

export const SHORTLIST_SIZES = [3, 5, 8, 10, 20] as const;
export const ORACLE_LIMITS = [1, 3, 5] as const;

type RankedPool = {
  example: EvaluationExample;
  analysisFailed: boolean;
  ranked: HybridCandidateTrace[];
  usefulBySurface: Map<string, boolean>;
  fullUseful: number;
};

function loadFrozenBothRanker(): LogisticModel {
  const bundle = JSON.parse(
    readFileSync("src/lib/thesaurus/mlm/rankers/learned-rankers.json", "utf8"),
  ) as LearnedRankerBundle;
  const model = bundle.models.both;
  if (!model) throw new Error("Missing frozen Experiment 3 lr-both ranker.");
  return model;
}

function scoreLearned(
  traces: HybridCandidateTrace[],
  model: LogisticModel,
): HybridCandidateTrace[] {
  const percentiles = contextualPercentiles(traces);
  const means = Object.fromEntries(
    FEATURE_NAMES.both.map((name, index) => [
      name,
      model.standardizer.mean[index] ?? 0,
    ]),
  );
  return traces.map((trace, index) => {
    const features = candidateFeatures(trace, percentiles[index] ?? null);
    const raw = featureVector(features, "both", means);
    return {
      ...trace,
      usefulnessRaw: sigmoid(predictLogit({ ...model, platt: null }, raw)),
      usefulnessCalibrated: null,
      calibration: "uncalibrated",
    };
  });
}

function lookupUseful(
  judgments: Map<string, CandidateJudgment>,
  exampleId: string,
  surface: string,
) {
  const judgment = judgments.get(judgmentKey(exampleId, surface));
  return judgment ? isUseful(judgment.derivedClassification) : false;
}

function rankedPool(
  pool: PreparedExample,
  judgments: Map<string, CandidateJudgment>,
  method: "dual-source" | "lr-both",
  model: LogisticModel,
): RankedPool {
  const traces =
    method === "lr-both"
      ? scoreLearned(
          pool.poolTraces.length ? pool.poolTraces : pool.traces,
          model,
        )
      : pool.traces;
  const ranked = rankCandidatePool(traces, {
    method,
    suggestionLimit: 10_000,
  }).traces.filter((trace) => trace.exclusion == null);
  const usefulBySurface = new Map(
    pool.rows.map((row) => [row.surface, row.useful]),
  );
  for (const trace of ranked) {
    if (!usefulBySurface.has(trace.surface)) {
      usefulBySurface.set(
        trace.surface,
        lookupUseful(judgments, pool.example.id, trace.surface),
      );
    }
  }
  return {
    example: pool.example,
    analysisFailed: pool.analysisFailed,
    ranked,
    usefulBySurface,
    fullUseful: ranked.filter((trace) => usefulBySurface.get(trace.surface))
      .length,
  };
}

function richnessBucket(count: number) {
  if (count <= 0) return "0";
  if (count === 1) return "1";
  if (count === 2) return "2";
  if (count <= 4) return "3-4";
  return "5+";
}

function shortlistMetrics(pools: RankedPool[], size: number | null) {
  const examples = pools.length;
  let oracle = 0;
  let usefulTotal = 0;
  let missedUsefulLookups = 0;
  const richness: Record<string, number> = {
    "0": 0,
    "1": 0,
    "2": 0,
    "3-4": 0,
    "5+": 0,
  };
  const maxPrecision: Record<string, number> = {};
  for (const limit of ORACLE_LIMITS) maxPrecision[String(limit)] = 0;

  for (const pool of pools) {
    const shortlist =
      size == null ? pool.ranked : pool.ranked.slice(0, size);
    const useful = shortlist.filter((trace) =>
      pool.usefulBySurface.get(trace.surface),
    ).length;
    usefulTotal += useful;
    richness[richnessBucket(useful)] =
      (richness[richnessBucket(useful)] ?? 0) + 1;
    if (useful > 0) oracle += 1;
    if (pool.fullUseful > 0 && useful === 0) missedUsefulLookups += 1;
    for (const limit of ORACLE_LIMITS) {
      const returned = Math.min(limit, shortlist.length);
      const usefulReturned = Math.min(useful, returned);
      maxPrecision[String(limit)] =
        (maxPrecision[String(limit)] ?? 0) +
        (returned ? usefulReturned / returned : 0);
    }
  }

  return {
    size: size ?? "full",
    examples,
    oracleUsefulCoverage: examples ? oracle / examples : null,
    averageUsefulCandidates: examples ? usefulTotal / examples : null,
    richnessDistribution: richness,
    maxCyclingPrecision: Object.fromEntries(
      ORACLE_LIMITS.map((limit) => [
        String(limit),
        examples ? maxPrecision[String(limit)]! / examples : null,
      ]),
    ),
    usefulMissedByShortlist: missedUsefulLookups,
  };
}

export function analyzeShortlists(options: {
  pools: PreparedExample[];
  judgments: Map<string, CandidateJudgment>;
}) {
  const model = loadFrozenBothRanker();
  const methods = ["dual-source", "lr-both"] as const;
  return Object.fromEntries(
    methods.map((method) => {
      const ranked = options.pools.map((pool) =>
        rankedPool(pool, options.judgments, method, model),
      );
      const sizes = [...SHORTLIST_SIZES, null];
      return [
        method,
        {
          averageEligible: ranked.length
            ? ranked.reduce((sum, pool) => sum + pool.ranked.length, 0) /
              ranked.length
            : null,
          shortlists: sizes.map((size) => shortlistMetrics(ranked, size)),
        },
      ];
    }),
  );
}

export function recommendShortlist(
  analysis: ReturnType<typeof analyzeShortlists>,
) {
  const learned = analysis["lr-both"]?.shortlists ?? [];
  const full = learned.find((row) => row.size === "full");
  const fullCoverage = full?.oracleUsefulCoverage ?? 0;
  const fullUseful = full?.averageUsefulCandidates ?? 0;
  const candidates = learned.filter((row) => row.size !== "full");
  const coveragePick = candidates.find(
    (row) =>
      (row.oracleUsefulCoverage ?? 0) >= fullCoverage - 0.04 &&
      (row.usefulMissedByShortlist ?? Infinity) <= 12,
  );
  const richnessPick = candidates.find(
    (row) => (row.averageUsefulCandidates ?? 0) >= fullUseful * 0.9,
  );
  const recommended = coveragePick ?? candidates[candidates.length - 1];
  return {
    method: "lr-both",
    size: recommended?.size ?? 20,
    reason: richnessPick
      ? "Smallest learned-ranker shortlist that retains most oracle coverage and useful-candidate richness."
      : "No evaluated shortlist below the full pool retains 90% of average useful candidates. Top 20 is the smallest list that keeps validation oracle coverage within 4 points of the full pool and leaves few lookups with useful candidates only outside the shortlist.",
    coveragePick: coveragePick?.size ?? null,
    richnessPick: richnessPick?.size ?? "full",
  };
}
