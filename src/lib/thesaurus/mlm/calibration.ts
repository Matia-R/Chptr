export type ReliabilityBin = {
  lower: number;
  upper: number;
  count: number;
  meanPredicted: number | null;
  observed: number | null;
};

export function brierScore(probabilities: number[], labels: number[]): number | null {
  if (!probabilities.length) return null;
  let sum = 0;
  for (let i = 0; i < probabilities.length; i += 1) {
    const delta = (probabilities[i] ?? 0) - (labels[i] ?? 0);
    sum += delta * delta;
  }
  return sum / probabilities.length;
}

export function expectedCalibrationError(
  probabilities: number[],
  labels: number[],
  bins = 10,
): number | null {
  if (!probabilities.length) return null;
  const reliability = reliabilityCurve(probabilities, labels, bins);
  let ece = 0;
  for (const bin of reliability) {
    if (!bin.count || bin.meanPredicted == null || bin.observed == null) continue;
    ece += (bin.count / probabilities.length) * Math.abs(bin.meanPredicted - bin.observed);
  }
  return ece;
}

export function reliabilityCurve(
  probabilities: number[],
  labels: number[],
  bins = 10,
): ReliabilityBin[] {
  const out: ReliabilityBin[] = [];
  for (let i = 0; i < bins; i += 1) {
    const lower = i / bins;
    const upper = (i + 1) / bins;
    const selected: number[] = [];
    const observed: number[] = [];
    for (let j = 0; j < probabilities.length; j += 1) {
      const p = probabilities[j]!;
      const inBin = i === bins - 1 ? p >= lower && p <= upper : p >= lower && p < upper;
      if (!inBin) continue;
      selected.push(p);
      observed.push(labels[j] ?? 0);
    }
    out.push({
      lower,
      upper,
      count: selected.length,
      meanPredicted: selected.length
        ? selected.reduce((sum, value) => sum + value, 0) / selected.length
        : null,
      observed: observed.length
        ? observed.reduce((sum, value) => sum + value, 0) / observed.length
        : null,
    });
  }
  return out;
}
