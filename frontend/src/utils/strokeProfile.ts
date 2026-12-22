// Both sides of the same ink stroke share one pen width and one blur slope.
// This model is only appropriate for a resolved ramp on approximately uniform
// paper with bounded sensor/quantization noise. Other strokes keep their
// per-profile fit (including its correction for a varying background).
export type StrokeSamples = { paper: number[]; ink: number[]; widths: number[]; gradients: number[] };
type Sample = [along: number, across: number, intensity: number];

export const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

function level(samples: number[]) {
  const centre = median(samples), n = samples.length;
  const trim = Math.floor(0.1 * n);
  const value = samples.slice(trim, n - trim).reduce((sum, x) => sum + x, 0) / (n - 2 * trim);
  const spread = (samples[Math.floor(0.95 * n)] - samples[Math.floor(0.05 * n)]) / 2;
  const mad = median(samples.map((x) => Math.abs(x - centre)));
  return { value, spread, mad };
}

/** Refine the offset and tilt of a supported straight stroke using all native
 * samples on both flanks. Width and intensity gradient are nuisance variables,
 * not geometric constraints on the parcel. Return nothing for an ambiguous fit. */
export function fitNoisyStroke(stats: StrokeSamples, sample: () => Sample[], offset: number, tilt: number) {
  const paper = level(stats.paper);
  if (paper.mad < 1 || paper.spread > 3 * paper.mad) return;
  const ink = level(stats.ink), depth = ink.value - paper.value;
  const width = median(stats.widths);
  let gradient = median(stats.gradients);
  // Ink samples are less numerous than paper samples. Compare their median
  // deviations, so a few dark spots on the stroke cannot set the noise bound.
  if (depth < 6 || paper.mad > depth / 6 || ink.mad < 1 || Math.abs(ink.mad - paper.mad) > 1 + 1e-10 ||
      gradient < depth / 5 || gradient > 0.84 * depth) return;

  const samples = sample();
  const matrix = Array.from({ length: 4 }, () => new Float64Array(5));
  const row = new Float64Array(5);
  let centre = offset, slope = tilt, half = width / 2;
  // Start with least squares, discarding impulses. Then approximate minimax
  // on the bounded inliers by gradually increasing the residual norm p. This
  // reduces bias from uneven pixel phases and avoids chasing text or specks.
  const cap = 3 * paper.mad, bound = paper.spread + 0.5;
  const maxP = 32;
  for (let pass = 0; pass < maxP + 12; pass++) {
    const p = pass < 4 ? 2 : Math.min(pass, maxP);
    const cutoff = pass === 0 ? Math.max(cap, depth / 3) : p === 2 ? cap : Math.min(cap, bound + 0.5);
    for (const r of matrix) r.fill(0);
    let left = 0, right = 0, total = 0;
    for (const [t, d, value] of samples) {
      const x = d - centre - slope * t, arm = half - Math.abs(x);
      const prediction = depth / 2 + gradient * arm;
      if (prediction <= 0 || prediction >= depth) continue; // clipped ink or paper
      total++;
      const error = value - paper.value - prediction;
      if (Math.abs(error) > cutoff) continue;
      if (x < 0) left++; else right++;
      const weight = p === 2 ? 1 : Math.abs(error / bound) ** (p - 2);
      row[0] = Math.sign(x) * gradient; row[1] = row[0] * t;
      row[2] = gradient; row[3] = arm; row[4] = error;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) matrix[i][j] += weight * row[i] * row[j];
    }
    if (Math.min(left, right) < stats.ink.length / 2 || left + right < 1.5 * stats.ink.length ||
        (pass >= 4 && left + right < total * 0.9)) return;
    // Four unknowns. A small normal-equation pivot means the sampled ramp is
    // underdetermined; keep the robust centreline instead of extrapolating.
    for (let i = 0; i < 4; i++) {
      const pivot = matrix[i][i];
      if (!(pivot > 1e-6)) return;
      for (let k = i; k < 5; k++) matrix[i][k] /= pivot;
      for (let j = 0; j < 4; j++) if (i !== j) {
        const f = matrix[j][i];
        for (let k = i; k < 5; k++) matrix[j][k] -= f * matrix[i][k];
      }
    }
    const step = 1 / (p - 1);
    centre += step * matrix[0][4]; slope += step * matrix[1][4];
    half += step * matrix[2][4]; gradient += step * matrix[3][4];
    if (gradient < depth / 6 || gradient > 2 * depth || Math.abs(half - width / 2) > 0.5 ||
        Math.abs(centre - offset) + Math.abs(slope - tilt) / 2 > 0.2) return;
  }
  return [centre, slope];
}
