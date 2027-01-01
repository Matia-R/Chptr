export type Standardizer = {
  mean: number[];
  scale: number[];
};

export type LogisticModel = {
  config: string;
  featureNames: string[];
  weights: number[];
  bias: number;
  standardizer: Standardizer;
  regularization: number;
  platt: { a: number; b: number } | null;
};

export function sigmoid(value: number): number {
  if (value >= 0) {
    const z = Math.exp(-value);
    return 1 / (1 + z);
  }
  const z = Math.exp(value);
  return z / (1 + z);
}

export function fitStandardizer(rows: number[][]): Standardizer {
  const dims = rows[0]?.length ?? 0;
  const mean = Array.from({ length: dims }, () => 0);
  const scale = Array.from({ length: dims }, () => 1);
  if (!rows.length) return { mean, scale };
  for (const row of rows) {
    for (let i = 0; i < dims; i += 1) mean[i]! += row[i] ?? 0;
  }
  for (let i = 0; i < dims; i += 1) mean[i]! /= rows.length;
  const variance = Array.from({ length: dims }, () => 0);
  for (const row of rows) {
    for (let i = 0; i < dims; i += 1) {
      const delta = (row[i] ?? 0) - mean[i]!;
      variance[i]! += delta * delta;
    }
  }
  for (let i = 0; i < dims; i += 1) {
    const std = Math.sqrt(variance[i]! / rows.length);
    scale[i] = std > 1e-8 ? std : 1;
  }
  return { mean, scale };
}

export function applyStandardizer(row: number[], standardizer: Standardizer): number[] {
  return row.map(
    (value, index) =>
      (value - (standardizer.mean[index] ?? 0)) / (standardizer.scale[index] ?? 1),
  );
}

function solve(matrix: number[][], vector: number[]): number[] {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]!]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    }
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const diag = a[col]![col]!;
    if (Math.abs(diag) < 1e-12) continue;
    for (let j = col; j <= n; j += 1) a[col]![j]! /= diag;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = a[row]![col]!;
      for (let j = col; j <= n; j += 1) a[row]![j]! -= factor * a[col]![j]!;
    }
  }
  return a.map((row) => row[n]!);
}

export function fitLogisticRegression(options: {
  rows: number[][];
  labels: number[];
  regularization: number;
  maxIter?: number;
}): { weights: number[]; bias: number } {
  const n = options.rows.length;
  const dims = options.rows[0]?.length ?? 0;
  const weights = Array.from({ length: dims }, () => 0);
  let bias = 0;
  const lambda = options.regularization;
  const maxIter = options.maxIter ?? 25;

  for (let iter = 0; iter < maxIter; iter += 1) {
    const size = dims + 1;
    const hessian = Array.from({ length: size }, () => Array.from({ length: size }, () => 0));
    const gradient = Array.from({ length: size }, () => 0);
    for (let i = 0; i < n; i += 1) {
      const row = options.rows[i]!;
      let score = bias;
      for (let j = 0; j < dims; j += 1) score += weights[j]! * (row[j] ?? 0);
      const p = sigmoid(score);
      const w = Math.max(p * (1 - p), 1e-6);
      const y = options.labels[i] ?? 0;
      const error = p - y;
      gradient[0]! += error;
      hessian[0]![0]! += w;
      for (let j = 0; j < dims; j += 1) {
        const xj = row[j] ?? 0;
        gradient[j + 1]! += error * xj;
        hessian[0]![j + 1]! += w * xj;
        hessian[j + 1]![0]! += w * xj;
        for (let k = 0; k < dims; k += 1) {
          hessian[j + 1]![k + 1]! += w * xj * (row[k] ?? 0);
        }
      }
    }
    for (let j = 0; j < dims; j += 1) {
      gradient[j + 1]! += lambda * weights[j]!;
      hessian[j + 1]![j + 1]! += lambda;
    }
    const delta = solve(
      hessian,
      gradient.map((value) => -value),
    );
    bias += delta[0] ?? 0;
    let maxStep = Math.abs(delta[0] ?? 0);
    for (let j = 0; j < dims; j += 1) {
      weights[j]! += delta[j + 1] ?? 0;
      maxStep = Math.max(maxStep, Math.abs(delta[j + 1] ?? 0));
    }
    if (maxStep < 1e-6) break;
  }
  return { weights, bias };
}

export function predictLogit(model: LogisticModel, raw: number[]): number {
  const row = applyStandardizer(raw, model.standardizer);
  let score = model.bias;
  for (let i = 0; i < model.weights.length; i += 1) {
    score += model.weights[i]! * (row[i] ?? 0);
  }
  return score;
}

export function predictProbability(model: LogisticModel, raw: number[]): number {
  const logit = predictLogit(model, raw);
  if (!model.platt) return sigmoid(logit);
  return sigmoid(model.platt.a * logit + model.platt.b);
}

export function fitPlatt(logits: number[], labels: number[]): { a: number; b: number } {
  const rows = logits.map((logit) => [logit]);
  const fitted = fitLogisticRegression({
    rows,
    labels,
    regularization: 1e-6,
    maxIter: 50,
  });
  return { a: fitted.weights[0] ?? 1, b: fitted.bias };
}

export function logLoss(probabilities: number[], labels: number[]): number {
  if (!probabilities.length) return 0;
  let sum = 0;
  for (let i = 0; i < probabilities.length; i += 1) {
    const p = Math.min(1 - 1e-12, Math.max(1e-12, probabilities[i]!));
    const y = labels[i] ?? 0;
    sum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
  }
  return sum / probabilities.length;
}
