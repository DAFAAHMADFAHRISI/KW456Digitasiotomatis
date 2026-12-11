// Raster thresholds in working pixels (input longest side capped at 1100 px).
const PAPER_WINDOW = 29;
const INK_CONTRAST = 23;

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

// Directional closing joins collinear dash runs without thickening everything.
// Require at least two ink pixels at each end to avoid linking isolated specks.
export function bridgeDashes(mask: Uint8Array, w: number, h: number, maxGap: number) {
  const result = mask.slice();
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) {
    const step = dy * w + dx;
    function scan(x0: number, y0: number) {
      let run = 0, prevEnd = -1, prevRun = 0, pos = 0;
      for (let x = x0, y = y0; x >= 0 && x < w && y < h; x += dx, y += dy, pos++) {
        const i = y * w + x;
        if (mask[i]) {
          run++;
          if (run === 2 && prevRun >= 2 && pos - prevEnd - 2 <= maxGap) {
            for (let j = 2; j <= pos - prevEnd - 1; j++) result[i - j * step] = 1;
          }
        } else if (run) {
          prevEnd = pos - 1;
          prevRun = run;
          run = 0;
        }
      }
    }
    if (dy) for (let x = 0; x < w; x++) scan(x, 0);
    if (dx) for (let y = dy ? 1 : 0; y < h; y++) scan(dx > 0 ? 0 : w - 1, y);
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
  accept: (count: number, width: number, height: number, touchesEdge: boolean) => boolean): Generator<Component> {
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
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

export function prepareParcelMasks(data: Uint8ClampedArray, w: number, h: number) {
  const size = w * h, gray = new Float32Array(size), sat = new Uint8Array(size), hist = new Uint32Array(256);
  const sum = new Float64Array((w + 1) * (h + 1));
  const stride = w + 1;
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, j = 4 * i;
      const r = data[j], g = data[j + 1], b = data[j + 2];
      gray[i] = r * 0.299 + g * 0.587 + b * 0.114;
      row += gray[i];
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + row;
      const max = Math.max(r, g, b);
      sat[i] = max ? Math.round(255 * (max - Math.min(r, g, b)) / max) : 0;
      hist[sat[i]]++;
    }
  }
  let median = 0, seen = hist[0];
  while (seen < size / 2 && median < 255) seen += hist[++median];
  const yellow = new Uint8Array(size), rawInk = new Uint8Array(size);
  const half = PAPER_WINDOW >> 1;
  for (let y = 0; y < h; y++) {
    const top = Math.max(0, y - half), bottom = Math.min(h, y + half + 1);
    for (let x = 0; x < w; x++) {
      const i = y * w + x, j = i * 4;
      const r = data[j], g = data[j + 1], b = data[j + 2];
      const max = Math.max(r, g), delta = max - b;
      // Hue 15..45 in OpenCV units, limited to yellow-green rather than red ink.
      if (b < Math.min(r, g) && max >= 110 && sat[i] >= Math.max(32, median + 21) && 2 * Math.abs(r - g) <= delta) yellow[i] = 1;
      const l = Math.max(0, x - half), rEdge = Math.min(w, x + half + 1);
      const mean = (sum[bottom * stride + rEdge] - sum[top * stride + rEdge] - sum[bottom * stride + l] + sum[top * stride + l]) / ((bottom - top) * (rEdge - l));
      rawInk[i] = Number(gray[i] < Math.min(193, mean - INK_CONTRAST) || (gray[i] < 125 && mean - gray[i] > 9));
    }
  }
  const highlight = filterInk(yellow, w, h, 6);
  const highlightCount = highlight.reduce((n, v) => n + v, 0);
  if (highlightCount < size * 0.0006 || highlightCount > size * 0.28) highlight.fill(0);
  const ink = filterInk(rawInk, w, h, Math.max(12, Math.round(Math.min(w, h) * 0.028)));
  // One 2×2 opening to protect narrow real lines. The adaptive mask remains a
  // fallback for scans where even the dominant stroke is only one pixel wide.
  const opened = new Uint8Array(size);
  for (let y = 0; y + 1 < h; y++) for (let x = 0; x + 1 < w; x++) {
    const i = y * w + x;
    if (rawInk[i] && rawInk[i + 1] && rawInk[i + w] && rawInk[i + w + 1]) {
      opened[i] = opened[i + 1] = opened[i + w] = opened[i + w + 1] = 1;
    }
  }
  const thick = filterInk(opened, w, h, Math.max(12, Math.round(Math.min(w, h) * 0.032)));
  return { highlight, ink, thick, hasHighlight: highlight.some(Boolean) };
}
