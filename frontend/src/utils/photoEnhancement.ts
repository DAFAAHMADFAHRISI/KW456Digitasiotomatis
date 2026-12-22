export interface PhotoScan {
  data: Uint8ClampedArray;
  w: number;
  h: number;
  originalWidth: number;
  originalHeight: number;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
// Accumulate the 8-bit channels exactly before dividing. In particular an
// achromatic stroke must retain its full contrast at the native-fit threshold.
export const luminance = (r: number, g: number, b: number) => (299 * r + 587 * g + 114 * b) / 1000;

function grayImage({ data, w, h }: PhotoScan) {
  return Uint8Array.from({ length: w * h }, (_, i) => Math.round(luminance(data[4 * i], data[4 * i + 1], data[4 * i + 2])));
}

function percentile(histogram: Uint32Array, fraction: number) {
  const target = Math.max(1, histogram.reduce((a, b) => a + b, 0) * fraction);
  let count = 0;
  for (let i = 0; i < histogram.length; i++) {
    count += histogram[i];
    if (count >= target) return i;
  }
  return 0;
}

function grid(gray: Uint8Array, w: number, h: number) {
  const columns = Math.ceil(w / 48), rows = Math.ceil(h / 48);
  const histograms = Array.from({ length: columns * rows }, () => new Uint32Array(256));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    histograms[Math.floor(y * rows / h) * columns + Math.floor(x * columns / w)][gray[y * w + x]]++;
  }
  return { columns, rows, histograms };
}

function tileWeights(length: number, tiles: number) {
  return Array.from({ length }, (_, i) => {
    const position = clamp((i + 0.5) * tiles / length - 0.5, 0, tiles - 1);
    const low = Math.floor(position);
    return { low, high: Math.min(tiles - 1, low + 1), fraction: position - low };
  });
}

function analyze(gray: Uint8Array, w: number, h: number) {
  const tiles = grid(gray, w, h);
  const paper = tiles.histograms.map((hist) => percentile(hist, 0.8));
  const paperHist = new Uint32Array(256);
  for (const level of paper) paperHist[level]++;
  const background = percentile(paperHist, 0.65);
  const uneven = percentile(paperHist, 0.9) - percentile(paperHist, 0.1) > 34;

  // A thin stroke is darker on both sides. A shadow step has only one bright
  // side; isolated impulses have no continuation in the perpendicular direction.
  const strokes = new Uint32Array(256);
  let soft = 0, impulses = 0, samples = 0;
  const radius = clamp(Math.round(Math.min(w, h) * 0.012), 4, 14);
  for (let y = radius; y < h - radius; y++) for (let x = radius; x < w - radius; x++) {
    const i = y * w + x, v = gray[i];
    const horizontal = Math.min(gray[i - radius], gray[i + radius]) - v;
    const vertical = Math.min(gray[i - radius * w], gray[i + radius * w]) - v;
    const across = horizontal > vertical ? 1 : w, along = across === 1 ? w : 1;
    const depth = Math.max(horizontal, vertical);
    samples++;
    if (depth < 4) continue;
    if (Math.min(gray[i - along], gray[i + along]) > v + 0.65 * depth) { impulses++; continue; }
    if (Math.min(gray[i - along], gray[i + along]) > v + 0.4 * depth) continue;
    strokes[depth]++;
    if (depth >= 8 && Math.min(gray[i - across], gray[i + across]) - v < 0.36 * depth) soft++;
  }
  const count = strokes.reduce((a, b) => a + b, 0);
  const depth = percentile(strokes, 0.75);
  const noisy = impulses > Math.max(10, samples * 0.0018);
  const faint = count >= Math.max(12, samples * 0.00035) && depth < 42;
  return { tiles, paper, background, uneven, noisy, faint, depth, soft: count > 12 && soft / count > 0.54 };
}

function removeSpecks(gray: Uint8Array, w: number, h: number) {
  const clean = gray.slice();
  const offsets = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, value = gray[i];
    let low = 255, high = 0;
    for (const offset of offsets) {
      low = Math.min(low, gray[i + offset]);
      high = Math.max(high, gray[i + offset]);
    }
    // Don't touch a connected one-pixel line, including diagonal runs.
    if (value < low - 12 || value > high + 12) clean[i] = Math.round((low + high) / 2);
  }
  return clean;
}

function localEqualization(gray: Uint8Array, w: number, h: number) {
  const { columns, rows, histograms } = grid(gray, w, h);
  const curves = histograms.map((hist) => {
    const count = hist.reduce((a, b) => a + b, 0), limit = Math.max(1, 3 * count / 256);
    const clipped = hist.map((n) => Math.min(n, limit));
    const extra = (count - clipped.reduce((a, b) => a + b, 0)) / 256;
    let cumulative = 0;
    return Float32Array.from(clipped, (n) => (cumulative += n + extra) * 255 / count);
  });
  const xs = tileWeights(w, columns), ys = tileWeights(h, rows);
  return gray.map((v, i) => {
    const x = xs[i % w], y = ys[Math.floor(i / w)];
    const top = curves[y.low * columns + x.low][v] * (1 - x.fraction) + curves[y.low * columns + x.high][v] * x.fraction;
    const bottom = curves[y.high * columns + x.low][v] * (1 - x.fraction) + curves[y.high * columns + x.high][v] * x.fraction;
    // Blend only a limited correction. CLAHE shouldn't change the ink position
    // or wash out delicate lines when a tile is almost entirely blank paper.
    return clamp(Math.round(v + clamp(top * (1 - y.fraction) + bottom * y.fraction - v, -32, 32) * 0.34), 0, 255);
  });
}

function normalizeIllumination(gray: Uint8Array, w: number, h: number, quality: ReturnType<typeof analyze>) {
  const { columns, rows } = quality.tiles;
  const xs = tileWeights(w, columns), ys = tileWeights(h, rows);
  const paper = quality.paper;
  return gray.map((v, i) => {
    const x = xs[i % w], y = ys[Math.floor(i / w)];
    const top = paper[y.low * columns + x.low] * (1 - x.fraction) + paper[y.low * columns + x.high] * x.fraction;
    const bottom = paper[y.high * columns + x.low] * (1 - x.fraction) + paper[y.high * columns + x.high] * x.fraction;
    const local = top * (1 - y.fraction) + bottom * y.fraction;
    return clamp(Math.round(v + clamp(quality.background - local, -60, 115) * 0.96), 0, 255);
  });
}

function sharpen(gray: Uint8Array, w: number, h: number, amount: number) {
  const out = gray.slice();
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const detail = gray[i] - (4 * gray[i] + 2 * (gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w]) +
      gray[i - w - 1] + gray[i - w + 1] + gray[i + w - 1] + gray[i + w + 1]) / 16;
    if (Math.abs(detail) >= 2) out[i] = clamp(Math.round(gray[i] + clamp(detail, -25, 25) * amount), 0, 255);
  }
  return out;
}

export function enhancePhoto(scan: PhotoScan) {
  const { data, w, h } = scan;
  const gray = grayImage(scan);
  const quality = analyze(gray, w, h);
  let adjusted = gray;
  const operations: string[] = [];
  if (quality.noisy) {
    adjusted = removeSpecks(adjusted, w, h);
    operations.push('Reduksi bintik');
  }
  if (quality.uneven) {
    adjusted = normalizeIllumination(adjusted, w, h, quality);
    adjusted = localEqualization(adjusted, w, h);
    operations.push('Normalisasi bayangan', 'CLAHE');
  }
  const { background, faint, depth, soft, noisy, uneven } = quality;
  const gamma = background < 176 ? clamp(Math.log(0.76) / Math.log(Math.max(1, background) / 255), 0.55, 0.9)
    : background > 247 && faint ? 1.28 : 1;
  const offset = background < 176 ? clamp((195 - 255 * (background / 255) ** gamma) * 0.65, 0, 36)
    : background > 247 && faint ? -10 : 0;
  const gain = faint ? clamp(35 / Math.max(5, depth), 1.16, 2.25) : 1;
  if (gamma !== 1) operations.push('Gamma adaptif');
  if (offset) operations.push('Kecerahan');
  if (gain !== 1) operations.push('Kontras');
  if (gamma !== 1 || offset || gain !== 1) {
    const curve = Uint8Array.from({ length: 256 }, (_, v) => {
      const contrasted = clamp(background + (v - background) * gain, 0, 255);
      return clamp(Math.round(255 * (contrasted / 255) ** gamma + offset), 0, 255);
    });
    adjusted = adjusted.map((v) => curve[v]);
  }
  if (!uneven && (faint && (!noisy || soft) || soft && !noisy && depth < 90)) {
    adjusted = sharpen(adjusted, w, h, faint ? 0.65 : 0.38);
    operations.push('Penajaman');
  }
  if (adjusted === gray) return { data, operations };

  // The common RGB offset preserves the hue of highlighted cadastral strokes.
  const enhanced = data.slice();
  for (let i = 0; i < gray.length; i++) {
    const j = i * 4, delta = adjusted[i] - gray[i];
    enhanced[j] += delta;
    enhanced[j + 1] += delta;
    enhanced[j + 2] += delta;
  }
  return { data: enhanced, operations };
}
