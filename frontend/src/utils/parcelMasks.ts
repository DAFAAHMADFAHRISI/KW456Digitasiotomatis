import { luminance } from './photoEnhancement';
import type { ImagePoint } from './digitizingGeometry';

export function squareMorph(mask: Uint8Array, w: number, h: number, r: number, dilate: boolean) {
  if (r <= 0) return mask;
  const temp = new Uint8Array(mask.length), out = new Uint8Array(mask.length);
  // Separable running counts. Clip kernels at image edges; exterior regions are
  // rejected separately, so closing never invents a border along the crop.
  for (let axis = 0; axis < 2; axis++) {
    const [input, output] = axis === 0 ? [mask, temp] : [temp, out];
    const [outer, inner, step, rowStep] = axis === 0 ? [h, w, 1, w] : [w, h, w, 1];
    for (let i = 0; i < outer; i++) {
      let count = 0;
      const offset = i * rowStep;
      for (let j = 0; j < Math.min(r, inner); j++) count += input[offset + j * step];
      for (let j = 0; j < inner; j++) {
        if (j + r < inner) count += input[offset + (j + r) * step];
        if (j - r - 1 >= 0) count -= input[offset + (j - r - 1) * step];
        output[offset + j * step] = Number(dilate ? count > 0 : count === Math.min(inner - 1, j + r) - Math.max(0, j - r) + 1);
      }
    }
  }
  return out;
}

export const closeMask = (mask: Uint8Array, w: number, h: number, r: number) =>
  squareMorph(squareMorph(mask, w, h, r, true), w, h, r, false);

export const unionMasks = (a: Uint8Array, b: Uint8Array) => a.map((v, i) => v | b[i]);

/** Trace a padded component with a bounded Moore-neighborhood walk. */
export function traceContour(mask: Uint8Array, w: number): ImagePoint[] {
  const first = mask.indexOf(1);
  if (first < 0) return [];
  const directions = [-1, -w - 1, -w, -w + 1, 1, w + 1, w, w - 1];
  const seen = new Uint8Array(mask.length);
  const points: ImagePoint[] = [];
  let at = first, back = 0, initialStep = -1;
  for (;;) {
    const bit = 1 << back;
    if (seen[at] & bit) return at === first ? points : [];
    if (!seen[at]) points.push([at % w, Math.floor(at / w)]);
    seen[at] |= bit;
    let next = back;
    while (!mask[at + directions[next]]) {
      next = (next + 1) % 8;
      if (next === back) return [];
    }
    // On a diagonal apex we can return to the start with a different
    // backtrack direction. The first *outgoing* edge identifies the cycle;
    // otherwise the next sample repeats away from first and drops the face.
    if (at === first) {
      if (next === initialStep) return points;
      if (initialStep < 0) initialStep = next;
    }
    const previous = (next + 7) % 8;
    at += directions[next];
    back = directions.indexOf(directions[previous] - directions[next]);
  }
}

// Digital lines at several orientations: bridge short gaps between aligned
// runs, with enough original ink at both ends to exclude isolated marks.
export function bridgeDashes(mask: Uint8Array, w: number, h: number, maxGap: number, fine = false) {
  const result = mask.slice();
  for (const transposed of [false, true]) {
    const major = transposed ? h : w, minor = transposed ? w : h;
    const slopes = fine ? Array.from({ length: transposed ? 19 : 21 }, (_, i) => (i - (transposed ? 9 : 10)) / 10) :
      transposed ? [0, 0.2, -0.2, 0.414, -0.414, 0.67, -0.67] :
      [0, 0.2, -0.2, 0.414, -0.414, 0.67, -0.67, 1, -1];
    for (const slope of slopes) {
      const offsets = Int32Array.from({ length: major }, (_, x) => Math.round(x * slope));
      const last = offsets[major - 1], gap = Math.floor(maxGap / Math.hypot(1, slope));
      const minRun = fine ? Math.max(9, gap + 2) : 9;
      const index = (x: number, y: number) => transposed ? x * w + y : y * w + x;
      for (let intercept = -Math.max(0, last); intercept < minor - Math.min(0, last); intercept++) {
        let run = 0, prevEnd = -1, prevRun = 0;
        for (let x = 0; x < major; x++) {
          const y = intercept + offsets[x];
          if (y < 0 || y >= minor) continue;
          if (!mask[index(x, y)]) {
            if (run) { prevEnd = x - 1; prevRun = run; run = 0; }
            continue;
          }
          run++;
          if (run === minRun && prevRun >= minRun && x - prevEnd - run <= gap) {
            for (let j = prevEnd + 1; j <= x - run; j++) result[index(j, intercept + offsets[j])] = 1;
          }
        }
      }
    }
  }
  return result;
}

export interface Component {
  pixels: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  mask: Uint8Array;
  width: number;
  height: number;
}

// Linear labeling. Build crop only for components that survive bounding checks.
export function* components(mask: Uint8Array, w: number, h: number, value: number,
  accept: (count: number, width: number, height: number, touchesEdge: boolean) => boolean,
  seed?: ImagePoint): Generator<Component> {
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  const xSeed = seed ? Math.round(seed[0]) : 0, ySeed = seed ? Math.round(seed[1]) : 0;
  if (xSeed < 0 || ySeed < 0 || xSeed >= w || ySeed >= h) return;
  const first = ySeed * w + xSeed;
  const stop = seed ? first + 1 : mask.length;
  for (let start = first; start < stop; start++) {
    if (visited[start] || mask[start] !== value) continue;
    queue[0] = start;
    visited[start] = 1;
    let end = 1, minX = start % w, maxX = minX, minY = Math.floor(start / w), maxY = minY;
    function enqueue(i: number) {
      if (!visited[i] && mask[i] === value) { visited[i] = 1; queue[end++] = i; }
    }
    for (let j = 0; j < end; j++) {
      const i = queue[j], x = i % w, y = (i - x) / w;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      if (seed && (x === 0 || y === 0 || x === w - 1 || y === h - 1)) break;
      if (x > 0) enqueue(i - 1);
      if (x + 1 < w) enqueue(i + 1);
      if (y > 0) enqueue(i - w);
      if (y + 1 < h) enqueue(i + w);
      if (value === 1) {
        if (x > 0 && y > 0) enqueue(i - w - 1);
        if (x + 1 < w && y > 0) enqueue(i - w + 1);
        if (x > 0 && y + 1 < h) enqueue(i + w - 1);
        if (x + 1 < w && y + 1 < h) enqueue(i + w + 1);
      }
    }
    const width = maxX - minX + 1, height = maxY - minY + 1;
    if (!accept(end, width, height, !minX || !minY || maxX === w - 1 || maxY === h - 1)) continue;
    const crop = new Uint8Array(width * height);
    for (let j = 0; j < end; j++) {
      const i = queue[j];
      crop[(Math.floor(i / w) - minY) * width + i % w - minX] = 1;
    }
    yield { pixels: end, minX, minY, maxX, maxY, mask: crop, width, height };
  }
}

function filterInk(mask: Uint8Array, w: number, h: number, minSpan: number) {
  const out = new Uint8Array(mask.length);
  for (const c of components(mask, w, h, 1, (count, a, b) => count >= 4 && Math.max(a, b) >= minSpan)) {
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        if (c.mask[y * c.width + x]) out[(y + c.minY) * w + x + c.minX] = 1;
      }
    }
  }
  return out;
}

export type InkMode = 'standard' | 'wide' | 'local' | 'multiscale';

export function prepareParcelMasks(data: Uint8ClampedArray, w: number, h: number, original = data,
  mode: InkMode = 'standard', workingShort = Math.min(w, h)) {
  const size = w * h, gray = new Uint8Array(size), sat = new Uint8Array(size), hist = new Uint32Array(256);
  const sum = new Float64Array((w + 1) * (h + 1));
  const adaptive = mode === 'local' || mode === 'multiscale';
  const squares = adaptive ? new Float64Array(sum.length) : undefined;
  const stride = w + 1;
  for (let y = 0; y < h; y++) {
    let row = 0, squareRow = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, j = 4 * i;
      gray[i] = Math.round(luminance(data[j], data[j + 1], data[j + 2]));
      row += gray[i];
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + row;
      if (squares) {
        squareRow += gray[i] ** 2;
        squares[(y + 1) * stride + x + 1] = squares[y * stride + x + 1] + squareRow;
      }
      const r = original[j], g = original[j + 1], b = original[j + 2];
      const max = Math.max(r, g, b);
      sat[i] = max ? Math.round(255 * (max - Math.min(r, g, b)) / max) : 0;
      hist[sat[i]]++;
    }
  }
  let median = 0, seen = hist[0];
  while (seen < size / 2 && median < 255) seen += hist[++median];
  const yellow = new Uint8Array(size), rawInk = new Uint8Array(size);
  const half = Math.max(8, Math.min(34, Math.round(workingShort * 0.027))) * (mode === 'multiscale' ? 2 : 1);
  const span = Math.max(3, Math.min(16, Math.round(workingShort * 0.012))) * (mode === 'wide' || mode === 'multiscale' ? 2 : 1);
  const crossContrast = (read: (x: number, y: number) => number, x: number, y: number, distance: number) => {
    const x0 = Math.max(0, x - distance), x1 = Math.min(w - 1, x + distance);
    const y0 = Math.max(0, y - distance), y1 = Math.min(h - 1, y + distance);
    return Math.max(Math.min(read(x0, y), read(x1, y)), Math.min(read(x, y0), read(x, y1)),
      Math.min(read(x0, y0), read(x1, y1)), Math.min(read(x1, y0), read(x0, y1))) - read(x, y);
  };
  const readGray = (x: number, y: number) => gray[y * w + x];
  const readSource = (x: number, y: number) => {
    const p = (y * w + x) * 4;
    return luminance(original[p], original[p + 1], original[p + 2]);
  };
  const boxMean = (table: Float64Array, l: number, t: number, r: number, b: number) =>
    (table[b * stride + r] - table[t * stride + r] - table[b * stride + l] + table[t * stride + l]) / ((r - l) * (b - t));
  for (let y = 0; y < h; y++) {
    const top = Math.max(0, y - half), bottom = Math.min(h, y + half + 1);
    for (let x = 0; x < w; x++) {
      const i = y * w + x, j = i * 4;
      const r = original[j], g = original[j + 1], b = original[j + 2];
      const max = Math.max(r, g), delta = max - b;
      // Hue 15..45 in OpenCV units, limited to yellow-green rather than red ink.
      if (b < Math.min(r, g) && max >= 110 && sat[i] >= Math.max(32, median + 21) && 2 * Math.abs(r - g) <= delta) yellow[i] = 1;
      const l = Math.max(0, x - half), rEdge = Math.min(w, x + half + 1);
      let windowLeft = l, windowTop = top, windowRight = rEdge, windowBottom = bottom;
      let mean = boxMean(sum, l, top, rEdge, bottom);
      let cross: number | undefined;
      if (adaptive && mean - gray[i] < 5) {
        cross = crossContrast(readGray, x, y, span);
        if (cross < 3) continue;
        // At a weak-to-strong junction the darker crossing can dominate the
        // full window. Estimate paper and variance on the brighter half.
        for (const [a, b, c, d] of [[l, top, x, bottom], [x + 1, top, rEdge, bottom],
          [l, top, rEdge, y], [l, y + 1, rEdge, bottom]]) {
          if (c - a < 3 || d - b < 3) continue;
          const side = boxMean(sum, a, b, c, d);
          if (side > mean) {
            mean = side;
            [windowLeft, windowTop, windowRight, windowBottom] = [a, b, c, d];
          }
        }
      }
      const drop = mean - gray[i];
      if (drop < (adaptive ? 2.5 : 7)) continue;
      // Require brighter paper on opposite sides of the stroke. A one-sided
      // step from a cast shadow cannot form a parcel edge on its own.
      const variance = squares ? boxMean(squares, windowLeft, windowTop, windowRight, windowBottom) - mean ** 2 : 0;
      const floor = adaptive ? Math.max(3, Math.min(9, Math.sqrt(Math.max(0, variance)) * 0.55)) : 8;
      if (drop < floor * 0.8) continue;
      // Each accepted sample must be a two-sided ridge. The larger window
      // and probes in the second pass cover thicker and less sharp strokes.
      cross ??= crossContrast(readGray, x, y, span);
      if (cross < Math.max(floor, Math.min(22, drop * 0.28))) continue;
      if (original !== data) {
        // Illumination correction may leave a narrow halo near a shadow step.
        // A real ink pixel must also have a (possibly very faint) source trace.
        if (crossContrast(readSource, x, y, span) < 3) continue;
      }
      rawInk[i] = 1;
    }
  }
  const highlight = filterInk(yellow, w, h, 6);
  const highlightCount = highlight.reduce((n, v) => n + v, 0);
  if (highlightCount < size * 0.0006 || highlightCount > size * 0.28) highlight.fill(0);
  const ink = filterInk(rawInk, w, h, Math.max(12, Math.round(Math.min(w, h) * 0.028)));
  return { highlight, ink };
}
