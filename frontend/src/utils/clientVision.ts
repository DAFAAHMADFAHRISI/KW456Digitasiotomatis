import type {
  DetectedObjectItem,
  GeoJSONGeometry,
  UploadDigitizeResponse,
} from "../types/geospatial";

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 30; // OpenCV scale [0..180]
    if (h < 0) h += 180;
  }
  const s = max === 0 ? 0 : (d / max) * 255;
  const v = max * 255;
  return [h, s, v];
}

function dilateMask(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number
): Uint8Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return new Uint8Array(src);
  const horiz = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    const initEnd = Math.min(w - 1, r);
    for (let x = 0; x <= initEnd; x++) sum += src[row + x];
    for (let x = 0; x < w; x++) {
      if (sum > 0) horiz[row + x] = 1;
      const outX = x - r;
      const inX = x + r + 1;
      if (outX >= 0) sum -= src[row + outX];
      if (inX < w) sum += src[row + inX];
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    const initEnd = Math.min(h - 1, r);
    for (let y = 0; y <= initEnd; y++) sum += horiz[y * w + x];
    for (let y = 0; y < h; y++) {
      if (sum > 0) out[y * w + x] = 1;
      const outY = y - r;
      const inY = y + r + 1;
      if (outY >= 0) sum -= horiz[outY * w + x];
      if (inY < h) sum += horiz[inY * w + x];
    }
  }
  return out;
}

function fillClosedLoops(
  borderMask: Uint8Array,
  w: number,
  h: number
): Uint8Array {
  // Flood-fill from all 4 image edges to find exterior background;
  // anything NOT exterior and NOT border is an enclosed parcel interior!
  const exterior = new Uint8Array(w * h);
  const queue: number[] = [];

  for (let x = 0; x < w; x++) {
    if (!borderMask[x]) {
      exterior[x] = 1;
      queue.push(x);
    }
    const bot = (h - 1) * w + x;
    if (!borderMask[bot] && !exterior[bot]) {
      exterior[bot] = 1;
      queue.push(bot);
    }
  }
  for (let y = 1; y < h - 1; y++) {
    const left = y * w;
    if (!borderMask[left] && !exterior[left]) {
      exterior[left] = 1;
      queue.push(left);
    }
    const right = y * w + (w - 1);
    if (!borderMask[right] && !exterior[right]) {
      exterior[right] = 1;
      queue.push(right);
    }
  }

  for (let q = 0; q < queue.length; q++) {
    const idx = queue[q];
    const x = idx % w;
    if (x > 0 && !borderMask[idx - 1] && !exterior[idx - 1]) {
      exterior[idx - 1] = 1;
      queue.push(idx - 1);
    }
    if (x < w - 1 && !borderMask[idx + 1] && !exterior[idx + 1]) {
      exterior[idx + 1] = 1;
      queue.push(idx + 1);
    }
    if (idx >= w && !borderMask[idx - w] && !exterior[idx - w]) {
      exterior[idx - w] = 1;
      queue.push(idx - w);
    }
    if (idx + w < w * h && !borderMask[idx + w] && !exterior[idx + w]) {
      exterior[idx + w] = 1;
      queue.push(idx + w);
    }
  }

  const interior = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!exterior[i] && !borderMask[i]) {
      interior[i] = 1;
    }
  }
  return interior;
}

function erodeMask(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number
): Uint8Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return new Uint8Array(src);
  const horiz = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let zeros = 0;
    const initEnd = Math.min(w - 1, r);
    for (let x = 0; x <= initEnd; x++) {
      if (!src[row + x]) zeros++;
    }
    for (let x = 0; x < w; x++) {
      if (zeros === 0) horiz[row + x] = 1;
      const outX = x - r;
      const inX = x + r + 1;
      if (outX >= 0 && !src[row + outX]) zeros--;
      if (inX < w && !src[row + inX]) zeros++;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let zeros = 0;
    const initEnd = Math.min(h - 1, r);
    for (let y = 0; y <= initEnd; y++) {
      if (!horiz[y * w + x]) zeros++;
    }
    for (let y = 0; y < h; y++) {
      if (zeros === 0) out[y * w + x] = 1;
      const outY = y - r;
      const inY = y + r + 1;
      if (outY >= 0 && !horiz[outY * w + x]) zeros--;
      if (inY < h && !horiz[inY * w + x]) zeros++;
    }
  }
  return out;
}

function boxMean(
  src: Float32Array,
  w: number,
  h: number,
  radius: number
): Float32Array {
  const horiz = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let cnt = 0;
    const initEnd = Math.min(w - 1, radius);
    for (let x = 0; x <= initEnd; x++) {
      sum += src[row + x];
      cnt++;
    }
    for (let x = 0; x < w; x++) {
      horiz[row + x] = sum / Math.max(1, cnt);
      const outX = x - radius;
      const inX = x + radius + 1;
      if (outX >= 0) {
        sum -= src[row + outX];
        cnt--;
      }
      if (inX < w) {
        sum += src[row + inX];
        cnt++;
      }
    }
  }
  const out = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let cnt = 0;
    const initEnd = Math.min(h - 1, radius);
    for (let y = 0; y <= initEnd; y++) {
      sum += horiz[y * w + x];
      cnt++;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / Math.max(1, cnt);
      const outY = y - radius;
      const inY = y + radius + 1;
      if (outY >= 0) {
        sum -= horiz[outY * w + x];
        cnt--;
      }
      if (inY < h) {
        sum += horiz[inY * w + x];
        cnt++;
      }
    }
  }
  return out;
}

function isSimplePolygon(pts: [number, number][]): boolean {
  const n = pts.length;
  if (n < 3) return false;
  if (polygonArea(pts) < 1) return false;
  const ccw = (a: [number, number], b: [number, number], c: [number, number]) =>
    (c[1] - a[1]) * (b[0] - a[0]) > (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (ccw(a1, b1, b2) !== ccw(a2, b1, b2) && ccw(a1, a2, b1) !== ccw(a1, a2, b2)) {
        return false;
      }
    }
  }
  return true;
}

function rdpOpen(
  pts: [number, number][],
  eps: number
): [number, number][] {
  if (pts.length <= 2) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const dx = last[0] - first[0];
  const dy = last[1] - first[1];
  const len = Math.hypot(dx, dy);

  let maxDist = -1;
  let index = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const dist =
      len < 1e-6
        ? Math.hypot(pts[i][0] - first[0], pts[i][1] - first[1])
        : Math.abs(dy * pts[i][0] - dx * pts[i][1] + last[0] * first[1] - last[1] * first[0]) /
          len;
    if (dist > maxDist) {
      maxDist = dist;
      index = i;
    }
  }
  if (maxDist > eps) {
    const left = rdpOpen(pts.slice(0, index + 1), eps);
    const right = rdpOpen(pts.slice(index), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function douglasPeucker(
  pts: [number, number][],
  eps: number
): [number, number][] {
  if (pts.length <= 3) return pts;
  const p0 = pts[0];
  let farIdx = 0;
  let farDist = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - p0[0], pts[i][1] - p0[1]);
    if (d > farDist) {
      farDist = d;
      farIdx = i;
    }
  }
  if (farIdx === 0 || farIdx === pts.length - 1) {
    return rdpOpen(pts, eps);
  }
  const firstHalf = rdpOpen(pts.slice(0, farIdx + 1), eps);
  const secondHalf = rdpOpen([...pts.slice(farIdx), pts[0]], eps);
  const combined = [...firstHalf.slice(0, -1), ...secondHalf.slice(0, -1)];
  return combined.length >= 3 ? combined : pts;
}

function polygonArea(pts: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

function polygonPerimeter(pts: [number, number][]): number {
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    p += Math.hypot(x2 - x1, y2 - y1);
  }
  return p;
}

function traceOuterBoundary(
  compMask: Uint8Array,
  w: number,
  h: number
): [number, number][] {
  // Find topmost-leftmost pixel
  let startX = -1;
  let startY = -1;
  for (let y = 0; y < h && startY === -1; y++) {
    for (let x = 0; x < w; x++) {
      if (compMask[y * w + x]) {
        startX = x;
        startY = y;
        break;
      }
    }
  }
  if (startX === -1) return [];

  // Moore-Neighbor boundary tracing
  const dirs: [number, number][] = [
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
  ];
  const boundary: [number, number][] = [];
  let cx = startX;
  let cy = startY;
  let dir = 2;
  const maxSteps = w * h * 2;

  for (let step = 0; step < maxSteps; step++) {
    boundary.push([cx, cy]);
    let found = false;
    const startDir = (dir + 5) % 8;
    for (let i = 0; i < 8; i++) {
      const d = (startDir + i) % 8;
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (nx >= 0 && nx < w && ny >= 0 && ny < h && compMask[ny * w + nx]) {
        if (
          boundary.length > 2 &&
          cx === startX &&
          cy === startY &&
          nx === boundary[1][0] &&
          ny === boundary[1][1]
        ) {
          return boundary;
        }
        cx = nx;
        cy = ny;
        dir = d;
        found = true;
        break;
      }
    }
    if (!found) {
      break;
    }
  }
  return boundary;
}

function simplifyParcelPolygon(
  pts: [number, number][],
  imgDiag: number,
  edgeRatio: number = 0.032,
  angleDeg: number = 16
): [number, number][] {
  if (pts.length <= 3) return pts;

  const minEdge = Math.max(7, imgDiag * edgeRatio);
  const merged: [number, number][] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - merged[merged.length - 1][0];
    const dy = pts[i][1] - merged[merged.length - 1][1];
    if (Math.hypot(dx, dy) >= minEdge) {
      merged.push(pts[i]);
    }
  }
  if (merged.length > 3) {
    const dx = merged[0][0] - merged[merged.length - 1][0];
    const dy = merged[0][1] - merged[merged.length - 1][1];
    if (Math.hypot(dx, dy) < minEdge) {
      merged.pop();
    }
  }
  if (merged.length <= 3) return merged;

  const cosThresh = Math.cos((angleDeg * Math.PI) / 180);
  const cleaned: [number, number][] = [];
  const n = merged.length;
  for (let i = 0; i < n; i++) {
    const pPrev = merged[(i - 1 + n) % n];
    const pCurr = merged[i];
    const pNext = merged[(i + 1) % n];
    const v1x = pCurr[0] - pPrev[0];
    const v1y = pCurr[1] - pPrev[1];
    const v2x = pNext[0] - pCurr[0];
    const v2y = pNext[1] - pCurr[1];
    const n1 = Math.hypot(v1x, v1y);
    const n2 = Math.hypot(v2x, v2y);
    if (n1 === 0 || n2 === 0) continue;
    const cosAng = (v1x * v2x + v1y * v2y) / (n1 * n2);
    if (cosAng < cosThresh) {
      cleaned.push(pCurr);
    }
  }
  return cleaned.length >= 3 ? cleaned : merged;
}

function fitLinePca(
  pts: [number, number][]
): [number, number, number] | null {
  if (pts.length < 6) return null;
  let active = pts;
  let a = 0;
  let b = 1;
  let c = 0;

  for (let iter = 0; iter < 2; iter++) {
    let mx = 0;
    let my = 0;
    for (const [x, y] of active) {
      mx += x;
      my += y;
    }
    mx /= active.length;
    my /= active.length;

    let cxx = 0;
    let cxy = 0;
    let cyy = 0;
    for (const [x, y] of active) {
      const dx = x - mx;
      const dy = y - my;
      cxx += dx * dx;
      cxy += dx * dy;
      cyy += dy * dy;
    }

    // Normal eigenvector for smallest eigenvalue of 2x2 symmetric covariance
    const trace = cxx + cyy;
    const det = cxx * cyy - cxy * cxy;
    const disc = Math.sqrt(Math.max(0, (trace * trace) / 4 - det));
    const lambdaMin = trace / 2 - disc;

    let nx = cxy;
    let ny = lambdaMin - cxx;
    if (Math.hypot(nx, ny) < 1e-9) {
      nx = lambdaMin - cyy;
      ny = cxy;
    }
    const norm = Math.hypot(nx, ny) || 1;
    a = nx / norm;
    b = ny / norm;
    c = -(a * mx + b * my);

    const dists = active.map(([x, y]) => Math.abs(a * x + b * y + c));
    const sorted = [...dists].sort((u, v) => u - v);
    const med = sorted[Math.floor(sorted.length / 2)] || 0;
    const tol = Math.max(2.5, med * 2.2);
    const inliers = active.filter((_, idx) => dists[idx] <= tol);
    if (inliers.length < 6) break;
    active = inliers;
  }
  return [a, b, c];
}

function intersectLines(
  l1: [number, number, number],
  l2: [number, number, number],
  minDet: number = 0.08
): [number, number] | null {
  const [a1, b1, c1] = l1;
  const [a2, b2, c2] = l2;
  const det = a1 * b2 - a2 * b1;
  if (Math.abs(det) < minDet) return null;
  return [(b1 * c2 - b2 * c1) / det, (c1 * a2 - c2 * a1) / det];
}

function snapPolygonToLines(
  pts: [number, number][],
  primaryMask: Uint8Array,
  w: number,
  h: number,
  fallbackMask?: Uint8Array,
  tightMode: boolean = false
): [number, number][] {
  const n = pts.length;
  if (n < 3) return pts;

  const diag = Math.hypot(w, h);
  const corridor = tightMode ? Math.max(5, Math.round(diag * 0.007)) : Math.max(6, Math.round(diag * 0.012));
  const maxShift = tightMode ? Math.max(8, diag * 0.018) : Math.max(12, diag * 0.03);
  const masksToTry = fallbackMask ? [primaryMask, fallbackMask] : [primaryMask];
  const lines: ([number, number, number] | null)[] = [];

  for (let i = 0; i < n; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const ex = p2[0] - p1[0];
    const ey = p2[1] - p1[1];
    const edgeLen = Math.hypot(ex, ey);
    if (edgeLen < 8) {
      lines.push(null);
      continue;
    }

    const trim = Math.min(0.18, 5 / edgeLen);
    const sx1 = p1[0] + trim * ex;
    const sy1 = p1[1] + trim * ey;
    const sx2 = p1[0] + (1 - trim) * ex;
    const sy2 = p1[1] + (1 - trim) * ey;
    const segX = sx2 - sx1;
    const segY = sy2 - sy1;
    const segLen = Math.hypot(segX, segY) || 1;
    const segLen2 = segLen * segLen;

    const x0 = Math.max(0, Math.floor(Math.min(sx1, sx2) - corridor));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(sx1, sx2) + corridor));
    const y0 = Math.max(0, Math.floor(Math.min(sy1, sy2) - corridor));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(sy1, sy2) + corridor));

    let fitted: [number, number, number] | null = null;
    for (const mask of masksToTry) {
      const inCorridor: [number, number][] = [];
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (!mask[row + xx]) continue;
          const dx = xx - sx1;
          const dy = yy - sy1;
          const t = (dx * segX + dy * segY) / segLen2;
          if (t < 0 || t > 1) continue;
          const perp = Math.abs(dx * segY - dy * segX) / segLen;
          if (perp <= corridor) {
            inCorridor.push([xx, yy]);
          }
        }
      }
      fitted = fitLinePca(inCorridor);
      if (fitted) break;
    }
    lines.push(fitted);
  }

  const snapped: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const lPrev = lines[(i - 1 + n) % n];
    const lCurr = lines[i];
    const orig = pts[i];
    if (lPrev && lCurr) {
      const inter = intersectLines(lPrev, lCurr);
      if (inter) {
        const [ix, iy] = inter;
        const shift = Math.hypot(ix - orig[0], iy - orig[1]);
        if (ix >= 0 && ix < w && iy >= 0 && iy < h && shift <= maxShift) {
          snapped.push([Math.round(ix), Math.round(iy)]);
          continue;
        }
      }
    }
    snapped.push(orig);
  }
  return snapped;
}

function autoEnhanceImageData(
  data: Uint8ClampedArray,
  w: number,
  h: number
): void {
  const lumHist = new Uint32Array(256);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < w * h; i += 2) {
    const l = Math.max(
      0,
      Math.min(255, Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]))
    );
    lumHist[l]++;
    sum += l;
    count++;
  }
  const meanLum = sum / Math.max(1, count);

  const pct = (q: number) => {
    const target = count * q;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += lumHist[v];
      if (acc >= target) return v;
    }
    return 255;
  };
  const p2 = pct(0.02);
  const p50 = pct(0.5);
  const p95 = pct(0.95);
  const p98 = pct(0.98);

  if (meanLum < 115) {
    const scale = 255 / Math.max(1, p98 - p2);
    const gamma = Math.max(0.55, Math.min(0.85, meanLum / 165));
    for (let i = 0; i < w * h; i++) {
      const idx = i * 4;
      for (let c = 0; c < 3; c++) {
        const s = Math.max(0, Math.min(255, (data[idx + c] - p2) * scale));
        data[idx + c] = Math.round(Math.pow(s / 255, gamma) * 255);
      }
    }
    return;
  }

  // Bright / genuinely washed-out low-contrast scan
  if (p95 - p2 < 40 && p50 > 225) {
    const lo = Math.max(0, p2 - 15);
    const hi = Math.max(lo + 1, p98);
    const scale = Math.min(2.8, 255 / (hi - lo));
    for (let i = 0; i < w * h; i++) {
      const idx = i * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      const newGray = Math.max(0, Math.min(255, 255 - (hi - gray) * scale));
      data[idx] = Math.max(0, Math.min(255, Math.round(newGray + (r - gray) * 1.35)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(newGray + (g - gray) * 1.35)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(newGray + (b - gray) * 1.35)));
    }
  }
}

export async function detectParcelFromClick(
  imageUrl: string,
  clickX: number,
  clickY: number
): Promise<[number, number][]> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = "anonymous";
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Gagal memuat gambar untuk FloodFill."));
    el.src = imageUrl;
  });

  const origW = img.naturalWidth;
  const origH = img.naturalHeight;
  const maxDim = 1200;
  const scale = Math.min(1, maxDim / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  autoEnhanceImageData(data, w, h);

  const imgArea = w * h;
  const lums = new Float32Array(imgArea);
  const darkLine = new Uint8Array(imgArea);
  const barrier = new Uint8Array(imgArea);
  for (let i = 0; i < imgArea; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    lums[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  const localBg = boxMean(lums, w, h, 12);
  for (let i = 0; i < imgArea; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const [hh, ss, vv] = rgbToHsv(r, g, b);
    const yv = Math.min(r, g) - b;
    const isColoredLine = ss >= 22 && vv >= 90 && ((hh >= 12 && hh <= 54 && yv >= 12) || hh <= 12 || hh >= 160);
    const isBrightYellow = hh >= 14 && hh <= 54 && ss >= 30 && vv >= 145 && yv >= 12;
    if ((lums[i] < localBg[i] - 11 && !isBrightYellow) || lums[i] < 125) {
      darkLine[i] = 1;
    }
    if (darkLine[i] || isColoredLine) {
      barrier[i] = 1;
    }
  }

  const sx = Math.max(0, Math.min(w - 1, Math.round(clickX * scale)));
  const sy = Math.max(0, Math.min(h - 1, Math.round(clickY * scale)));
  const startIdx = sy * w + sx;
  const maxRegion = Math.floor(imgArea * 0.65);

  let region: Uint8Array | null = null;
  for (const rad of [2, 3, 5, 7]) {
    const sealed = dilateMask(barrier, w, h, rad);
    if (sealed[startIdx]) continue;

    const candidateRegion = new Uint8Array(imgArea);
    const queue = [startIdx];
    candidateRegion[startIdx] = 1;
    let leaked = false;

    for (let q = 0; q < queue.length; q++) {
      if (queue.length > maxRegion) {
        leaked = true;
        break;
      }
      const idx = queue[q];
      const x = idx % w;
      if (x > 0 && !sealed[idx - 1] && !candidateRegion[idx - 1]) {
        candidateRegion[idx - 1] = 1;
        queue.push(idx - 1);
      }
      if (x < w - 1 && !sealed[idx + 1] && !candidateRegion[idx + 1]) {
        candidateRegion[idx + 1] = 1;
        queue.push(idx + 1);
      }
      if (idx >= w && !sealed[idx - w] && !candidateRegion[idx - w]) {
        candidateRegion[idx - w] = 1;
        queue.push(idx - w);
      }
      if (idx + w < imgArea && !sealed[idx + w] && !candidateRegion[idx + w]) {
        candidateRegion[idx + w] = 1;
        queue.push(idx + w);
      }
    }

    if (!leaked && queue.length >= 40) {
      region = growAcrossYellowToDark(candidateRegion, darkLine, w, h);
      break;
    }
  }

  if (!region) {
    throw new Error(
      "Area terbuka (bocor keluar bidang). Coba klik di area lain di dalam bidang atau gunakan Klik Titik Manual."
    );
  }

  const rawBoundary = traceOuterBoundary(region, w, h);
  if (rawBoundary.length < 12) {
    throw new Error("Bidang terlalu kecil atau tidak valid.");
  }

  const peri = polygonPerimeter(rawBoundary);
  const eps = Math.max(2.5, Math.min(6.5, peri * 0.003));
  const dp = douglasPeucker(rawBoundary, eps);
  const imgDiag = Math.hypot(w, h);
  const simplified = simplifyParcelPolygon(dp, imgDiag, 0.011, 11);
  const snapped = snapPolygonToLines(simplified, darkLine, w, h, barrier, true);
  const cleaned = simplifyParcelPolygon(snapped, imgDiag, 0.012, 12);
  const finalPts = cleaned.length >= 3 && isSimplePolygon(cleaned) ? cleaned : snapped;
  return finalPts.map(([x, y]) => [Math.round(x / scale), Math.round(y / scale)]);
}

function pixelsToGeojson(
  pts: [number, number][],
  metersPerPixel: number
): GeoJSONGeometry {
  const originLon = 106.826;
  const originLat = -6.175;
  const degLat = 1 / 111320;
  const degLon = 1 / (111320 * Math.abs(Math.cos((originLat * Math.PI) / 180)));
  const ring = pts.map(([px, py]) => [
    Number((originLon + px * metersPerPixel * degLon).toFixed(7)),
    Number((originLat - py * metersPerPixel * degLat).toFixed(7)),
  ]);
  if (ring.length > 0) ring.push(ring[0]);
  return { type: "Polygon", coordinates: [ring] };
}

function erodeMask2x2(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      if (mask[i] && mask[i + 1] && mask[i + w] && mask[i + w + 1]) {
        out[i] = 1;
      }
    }
  }
  return out;
}

function dilateMask2x2(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      if (mask[y * w + x]) {
        const i = y * w + x;
        out[i] = 1;
        out[i + 1] = 1;
        out[i + w] = 1;
        out[i + w + 1] = 1;
      }
    }
  }
  return out;
}

function convexHull2D(pts: [number, number][]): [number, number][] {
  if (pts.length <= 3) return pts;
  const sorted = [...pts].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function scorePerEdgeThickness(
  pts: [number, number][],
  thickDark: Uint8Array,
  darkInk: Uint8Array,
  yellowMask: Uint8Array,
  w: number,
  h: number
): { minEdge: number; meanEdge: number } {
  if (pts.length < 3) return { minEdge: 0, meanEdge: 0 };
  const half = Math.max(3, Math.round(Math.min(w, h) * 0.009));
  const scores: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 6) continue;
    const samples = Math.max(8, Math.floor(len / 3));
    let hits = 0;
    for (let s = 1; s < samples; s++) {
      const t = s / samples;
      const sx = Math.round(x1 + t * (x2 - x1));
      const sy = Math.round(y1 + t * (y2 - y1));
      const x0 = Math.max(0, sx - half);
      const xEnd = Math.min(w - 1, sx + half);
      const y0 = Math.max(0, sy - half);
      const yEnd = Math.min(h - 1, sy + half);
      let hasThick = false;
      let darkCount = 0;
      let total = 0;
      for (let yy = y0; yy <= yEnd; yy++) {
        for (let xx = x0; xx <= xEnd; xx++) {
          const idx = yy * w + xx;
          total++;
          if (thickDark[idx] || yellowMask[idx]) hasThick = true;
          if (darkInk[idx]) darkCount++;
        }
      }
      if (hasThick) hits += 1;
      else if (total > 0 && darkCount / total > 0.22) hits += 0.4;
    }
    scores.push(hits / Math.max(1, samples - 1));
  }
  if (scores.length === 0) return { minEdge: 0, meanEdge: 0 };
  return {
    minEdge: Math.min(...scores),
    meanEdge: scores.reduce((a, b) => a + b, 0) / scores.length,
  };
}

function removeSmallComponents8(
  mask: Uint8Array,
  w: number,
  h: number,
  minSize: number
): Uint8Array {
  const imgArea = w * h;
  const out = new Uint8Array(imgArea);
  const visited = new Uint8Array(imgArea);
  const dirs = [-1, 1, -w, w, -w - 1, -w + 1, w - 1, w + 1];
  for (let start = 0; start < imgArea; start++) {
    if (!mask[start] || visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    for (let q = 0; q < queue.length; q++) {
      const idx = queue[q];
      const x = idx % w;
      for (const d of dirs) {
        const n = idx + d;
        if (n >= 0 && n < imgArea && mask[n] && !visited[n]) {
          if (Math.abs((n % w) - x) <= 1) {
            visited[n] = 1;
            queue.push(n);
          }
        }
      }
    }
    if (queue.length >= minSize) {
      for (const p of queue) out[p] = 1;
    }
  }
  return out;
}

function growAcrossYellowToDark(
  compMask: Uint8Array,
  darkLine: Uint8Array,
  w: number,
  h: number
): Uint8Array {
  const maxGrow = Math.max(9, Math.round(Math.min(w, h) * 0.020));
  const envelope = dilateMask(compMask, w, h, maxGrow);
  let rimTotal = 0;
  let rimDark = 0;
  const imgArea = w * h;
  for (let i = 0; i < imgArea; i++) {
    if (envelope[i] && !compMask[i]) {
      rimTotal++;
      if (darkLine[i]) rimDark++;
    }
  }
  if (rimTotal === 0 || rimDark / rimTotal < 0.02) {
    return compMask;
  }

  const stopWall = dilateMask(darkLine, w, h, 1);

  // Bounded BFS expansion from compMask pixels outward until blocked by stopWall or envelope
  const grown = new Uint8Array(compMask);
  const queue: number[] = [];
  for (let i = 0; i < imgArea; i++) {
    if (grown[i]) queue.push(i);
  }
  for (let q = 0; q < queue.length; q++) {
    const idx = queue[q];
    const x = idx % w;
    for (const n of [idx - 1, idx + 1, idx - w, idx + w]) {
      if (n < 0 || n >= imgArea) continue;
      if (Math.abs((n % w) - x) > 1) continue;
      if (!grown[n] && envelope[n] && !stopWall[n]) {
        grown[n] = 1;
        queue.push(n);
      }
    }
  }

  // Step 1 px onto dark_line center and seal tiny internal pinholes
  const onLine = dilateMask(grown, w, h, 1);
  for (let i = 0; i < imgArea; i++) {
    if (!envelope[i]) onLine[i] = 0;
  }
  const exterior = fillClosedLoops(onLine, w, h);
  for (let i = 0; i < imgArea; i++) {
    if (exterior[i]) onLine[i] = 1;
  }
  return onLine;
}

function scoreInnerYellowWall(
  pts: [number, number][],
  darkLine: Uint8Array,
  yellowWall: Uint8Array,
  w: number,
  h: number
): { innerYelMean: number; innerYelFrac: number; outerDarkMean: number; outerDarkMin: number } {
  const n = pts.length;
  if (n < 3) {
    return { innerYelMean: 0, innerYelFrac: 0, outerDarkMean: 0, outerDarkMin: 0 };
  }
  let signedArea = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % n];
    signedArea += x1 * y2 - x2 * y1;
  }
  const inSign = signedArea >= 0 ? 1 : -1;
  const maxInDepth = Math.max(10, Math.min(18, Math.round(Math.min(w, h) * 0.025)));

  const yelEdges: number[] = [];
  const darkEdges: number[] = [];
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % n];
    const elen = Math.hypot(x2 - x1, y2 - y1);
    if (elen < 8) continue;
    const ux = (x2 - x1) / elen;
    const uy = (y2 - y1) / elen;
    const nx = -uy * inSign;
    const ny = ux * inSign;
    const samples = Math.max(8, Math.floor(elen / 4));
    let yh = 0;
    let dh = 0;
    for (let s = 1; s < samples; s++) {
      const t = s / samples;
      const sx = x1 + t * (x2 - x1);
      const sy = y1 + t * (y2 - y1);
      let dHit = false;
      for (let k = -4; k <= 4; k++) {
        const px = Math.round(sx + k * nx);
        const py = Math.round(sy + k * ny);
        if (px >= 0 && px < w && py >= 0 && py < h && darkLine[py * w + px]) {
          dHit = true;
          break;
        }
      }
      if (dHit) dh++;

      let yHit = false;
      for (let k = 1; k <= maxInDepth; k++) {
        const px = Math.round(sx + k * nx);
        const py = Math.round(sy + k * ny);
        if (px >= 0 && px < w && py >= 0 && py < h && yellowWall[py * w + px]) {
          yHit = true;
          break;
        }
      }
      if (yHit) yh++;
    }
    const denom = Math.max(1, samples - 1);
    yelEdges.push(yh / denom);
    darkEdges.push(dh / denom);
  }

  if (yelEdges.length === 0) {
    return { innerYelMean: 0, innerYelFrac: 0, outerDarkMean: 0, outerDarkMin: 0 };
  }
  return {
    innerYelMean: yelEdges.reduce((a, b) => a + b, 0) / yelEdges.length,
    innerYelFrac: yelEdges.filter((v) => v >= 0.22).length / yelEdges.length,
    outerDarkMean: darkEdges.reduce((a, b) => a + b, 0) / darkEdges.length,
    outerDarkMin: Math.min(...darkEdges),
  };
}

export async function detectImageInBrowser(
  file: File,
  metersPerPixel: number
): Promise<UploadDigitizeResponse> {
  const imageUrl = URL.createObjectURL(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Gagal membaca file gambar."));
    el.src = imageUrl;
  });

  const origW = img.naturalWidth;
  const origH = img.naturalHeight;

  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  autoEnhanceImageData(data, w, h);

  const imgArea = w * h;
  const imgDiag = Math.hypot(w, h);
  const sats = new Uint8Array(imgArea);
  const hues = new Float32Array(imgArea);
  const vals = new Float32Array(imgArea);
  const lums = new Float32Array(imgArea);
  const yellowness = new Float32Array(imgArea);
  const yelHist = new Uint32Array(512);
  for (let i = 0; i < imgArea; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    lums[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const yv = Math.min(r, g) - b;
    yellowness[i] = yv;
    const bin = Math.max(0, Math.min(511, Math.round(yv) + 255));
    yelHist[bin]++;
    const [hh, ss, vv] = rgbToHsv(r, g, b);
    hues[i] = hh;
    sats[i] = Math.round(ss);
    vals[i] = vv;
  }

  const hist = new Uint32Array(256);
  for (let i = 0; i < imgArea; i++) hist[sats[i]]++;
  let acc = 0;
  let medianS = 0;
  for (let s = 0; s < 256; s++) {
    acc += hist[s];
    if (acc >= imgArea / 2) {
      medianS = s;
      break;
    }
  }
  let yAcc = 0;
  let medianY = 0;
  for (let b = 0; b < 512; b++) {
    yAcc += yelHist[b];
    if (yAcc >= imgArea / 2) {
      medianY = b - 255;
      break;
    }
  }

  const localBg = boxMean(lums, w, h, 12);
  const darkRaw = new Uint8Array(imgArea);
  const darkInk = new Uint8Array(imgArea);
  const veryDark = new Uint8Array(imgArea);
  const yellowStrong = new Uint8Array(imgArea);
  const yellowSoft = new Uint8Array(imgArea);
  const boundaryMask = new Uint8Array(imgArea);

  const sStrongMin = Math.max(42, medianS + 24);
  const sSoftMin = Math.max(36, medianS + 16);
  const yStrongMin = Math.max(16, medianY + 10);
  const ySoftMin = Math.max(14, medianY + 8);
  let yellowStrongCount = 0;
  for (let i = 0; i < imgArea; i++) {
    if (lums[i] < 120) darkInk[i] = 1;
    if (lums[i] < 105) veryDark[i] = 1;

    const hVal = hues[i];
    const sVal = sats[i];
    const vVal = vals[i];
    const yVal = yellowness[i];
    if (hVal >= 14 && hVal <= 52 && sVal >= sStrongMin && vVal >= 100 && yVal >= yStrongMin) {
      yellowStrong[i] = 1;
      yellowStrongCount++;
    }
    if (hVal >= 14 && hVal <= 54 && sVal >= sSoftMin && vVal >= 100 && yVal >= ySoftMin) {
      yellowSoft[i] = 1;
    }
    const isBrightYellow = yellowSoft[i] === 1 && vVal >= 120;
    if ((lums[i] < localBg[i] - 14 && !isBrightYellow) || lums[i] < 125) {
      darkRaw[i] = 1;
    }
  }
  const darkLine = removeSmallComponents8(darkRaw, w, h, 8);
  for (let i = 0; i < imgArea; i++) {
    if (darkLine[i] || yellowStrong[i]) boundaryMask[i] = 1;
  }

  const nearDarkRad = Math.min(14, Math.max(8, Math.round(Math.min(w, h) * 0.025)));
  const nearDark = dilateMask(darkLine, w, h, nearDarkRad);
  const yellowWall = new Uint8Array(imgArea);
  let yellowWallCount = 0;
  for (let i = 0; i < imgArea; i++) {
    if (yellowStrong[i] || (yellowSoft[i] && nearDark[i])) {
      yellowWall[i] = 1;
      yellowWallCount++;
    }
  }

  const darkOnly = new Uint8Array(imgArea);
  const combinedWall = new Uint8Array(imgArea);
  for (let i = 0; i < imgArea; i++) {
    if (darkLine[i] && !yellowWall[i]) darkOnly[i] = 1;
    if (darkLine[i] || yellowWall[i]) combinedWall[i] = 1;
  }

  const thickDark =
    Math.min(w, h) < 600
      ? dilateMask2x2(erodeMask2x2(veryDark, w, h), w, h)
      : dilateMask(erodeMask(veryDark, w, h, 1), w, h, 1);

  const allCandidates: { pts: [number, number][]; area: number; score: number }[] = [];

  // 1A. Yellow inner wall + outer dark boundary line (try yellowWall alone first to avoid fiber splits)
  if (yellowWallCount >= imgArea * 0.0008) {
    const minDim = Math.min(w, h);
    const radii = Array.from(
      new Set([
        1,
        Math.max(2, Math.min(5, Math.round(minDim * 0.004))),
        Math.max(3, Math.min(6, Math.round(minDim * 0.006))),
        Math.max(4, Math.min(7, Math.round(minDim * 0.008))),
        Math.max(6, Math.min(9, Math.round(minDim * 0.012))),
        Math.max(8, Math.min(11, Math.round(minDim * 0.016))),
      ])
    );

    for (const wallSrc of [yellowWall, combinedWall]) {
      let foundStrong = false;
      for (const rClose of radii) {
        const barrier = erodeMask(dilateMask(wallSrc, w, h, rClose), w, h, rClose);
        const interior = fillClosedLoops(barrier, w, h);
        const visited = new Uint8Array(imgArea);
        const stageCands: {
          pts: [number, number][];
          area: number;
          score: number;
          yf: number;
          dm: number;
        }[] = [];

        for (let start = 0; start < imgArea; start++) {
          if (!interior[start] || visited[start]) continue;
          const queue = [start];
          visited[start] = 1;
          const compPixels: number[] = [];
          let minX = w, minY = h, maxX = 0, maxY = 0;
          for (let q = 0; q < queue.length; q++) {
            const idx = queue[q];
            compPixels.push(idx);
            const x = idx % w;
            const y = (idx - x) / w;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            for (const n of [idx - 1, idx + 1, idx - w, idx + w]) {
              if (n >= 0 && n < imgArea && interior[n] && !visited[n]) {
                if (Math.abs((n % w) - x) <= 1) {
                  visited[n] = 1;
                  queue.push(n);
                }
              }
            }
          }
          if (compPixels.length < imgArea * 0.015 || compPixels.length > imgArea * 0.75) continue;
          const touches =
            Number(minX <= 2) + Number(minY <= 2) + Number(maxX >= w - 3) + Number(maxY >= h - 3);
          if (touches >= 3) continue;

          const compMask = new Uint8Array(imgArea);
          for (const p of compPixels) compMask[p] = 1;

          const grown = growAcrossYellowToDark(compMask, darkLine, w, h);
          const rawBoundary = traceOuterBoundary(grown, w, h);
          if (rawBoundary.length < 12) continue;

          const peri = polygonPerimeter(rawBoundary);
          const eps = Math.max(2.5, Math.min(6.5, peri * 0.003));
          const dp = douglasPeucker(rawBoundary, eps);
          if (dp.length < 3) continue;

          const simp = simplifyParcelPolygon(dp, imgDiag, 0.011, 11);
          const snapped = snapPolygonToLines(simp, darkOnly, w, h, combinedWall, true);
          const cleaned = simplifyParcelPolygon(snapped, imgDiag, 0.012, 12);
          const ptsFinal = cleaned.length >= 3 && isSimplePolygon(cleaned) ? cleaned : snapped;
          if (!isSimplePolygon(ptsFinal)) continue;

          const polyArea = polygonArea(ptsFinal);
          if (polyArea < imgArea * 0.015 || polyArea > imgArea * 0.78) continue;

          const { innerYelMean, innerYelFrac, outerDarkMean, outerDarkMin } = scoreInnerYellowWall(
            ptsFinal,
            darkLine,
            yellowWall,
            w,
            h
          );
          if (innerYelFrac < 0.15 && innerYelMean < 0.06 && outerDarkMean < 0.50) continue;

          const polyPeri = Math.max(1, polygonPerimeter(ptsFinal));
          const compactness = (4 * Math.PI * polyArea) / (polyPeri * polyPeri);
          const yellowBonus = innerYelFrac >= 0.30 || innerYelMean >= 0.14 ? 120 : 0;
          const score =
            (yellowBonus +
              innerYelMean * 260 +
              innerYelFrac * 220 +
              outerDarkMean * 180 +
              outerDarkMin * 140 +
              10 * compactness) *
            Math.pow(polyArea / imgArea, 0.16);

          stageCands.push({
            pts: ptsFinal.map(([x, y]) => [Math.round(x / scale), Math.round(y / scale)]),
            area: polyArea / (scale * scale),
            score,
            yf: innerYelFrac,
            dm: outerDarkMean,
          });
        }

        if (stageCands.length > 0) {
          for (const c of stageCands) {
            allCandidates.push({ pts: c.pts, area: c.area, score: c.score });
          }
          stageCands.sort((a, b) => b.score - a.score);
          if (stageCands[0].yf >= 0.55 && stageCands[0].dm >= 0.50) {
            foundStrong = true;
            break;
          }
        }
      }
      if (foundStrong || allCandidates.length > 0) break;
    }
  }

  // 1B. Pure-yellow closed loop fallback (when dark lines aren't helpful)
  if (allCandidates.length === 0) {
    const stages: [number, number, number][] = [
      [Math.max(42, medianS + 28), 110, Math.max(2, Math.round(Math.min(w, h) * 0.006))],
      [Math.max(32, medianS + 18), 120, Math.max(3, Math.round(Math.min(w, h) * 0.011))],
    ];
    for (const [sMin, vMin, rad] of stages) {
      if (sMin >= 240) continue;
      const yMask = new Uint8Array(imgArea);
      let yCount = 0;
      for (let i = 0; i < imgArea; i++) {
        if (hues[i] >= 14 && hues[i] <= 52 && sats[i] >= sMin && vals[i] >= vMin) {
          yMask[i] = 1;
          yCount++;
        }
      }
      if (yCount < imgArea * 0.0012 || yCount > imgArea * 0.45) continue;

      const closedYellow = erodeMask(dilateMask(yMask, w, h, rad), w, h, rad);
      const filledInteriors = fillClosedLoops(closedYellow, w, h);
      const targetYellow = erodeMask(filledInteriors, w, h, Math.max(1, Math.floor(rad / 2)));
      const visited = new Uint8Array(imgArea);
      for (let start = 0; start < imgArea; start++) {
        if (!targetYellow[start] || visited[start]) continue;
        const queue = [start];
        visited[start] = 1;
        const compPixels: number[] = [];
        let minX = w, minY = h, maxX = 0, maxY = 0;
        for (let q = 0; q < queue.length; q++) {
          const idx = queue[q];
          compPixels.push(idx);
          const x = idx % w;
          const y = (idx - x) / w;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          for (const n of [idx - 1, idx + 1, idx - w, idx + w]) {
            if (n >= 0 && n < imgArea && targetYellow[n] && !visited[n]) {
              if (Math.abs((n % w) - x) <= 1) {
                visited[n] = 1;
                queue.push(n);
              }
            }
          }
        }
        const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
        if (bboxArea < imgArea * 0.015 || bboxArea > imgArea * 0.70) continue;
        const touches =
          Number(minX <= 2) + Number(minY <= 2) + Number(maxX >= w - 3) + Number(maxY >= h - 3);
        if (touches >= 3) continue;

        const compMask = new Uint8Array(imgArea);
        for (const p of compPixels) compMask[p] = 1;
        const rawBoundary = traceOuterBoundary(compMask, w, h);
        if (rawBoundary.length < 12) continue;
        const peri = polygonPerimeter(rawBoundary);
        const rawSimplified = douglasPeucker(rawBoundary, Math.max(3.5, peri * 0.008));
        if (rawSimplified.length < 3) continue;
        const simplified = simplifyParcelPolygon(rawSimplified, imgDiag);
        const snapped = snapPolygonToLines(simplified, boundaryMask, w, h);
        const polyArea = polygonArea(snapped);
        if (polyArea < imgArea * 0.015) continue;

        const { minEdge, meanEdge } = scorePerEdgeThickness(
          snapped,
          thickDark,
          darkInk,
          yellowWall,
          w,
          h
        );
        const score = (40 + meanEdge * 180 + minEdge * 220) * Math.pow(polyArea / imgArea, 0.18);
        allCandidates.push({
          pts: snapped.map(([x, y]) => [Math.round(x / scale), Math.round(y / scale)]),
          area: polyArea / (scale * scale),
          score,
        });
      }
      if (allCandidates.length > 0) break;
    }
  }

  // 2. Thick dark border detection (e.g. parcel 05709) with text-dent smoothing
  const closeRad = Math.max(1, Math.round(Math.min(w, h) * 0.005));
  const sealedThick = dilateMask(thickDark, w, h, closeRad);
  const filledThick = fillClosedLoops(sealedThick, w, h);
  const smoothRad = Math.max(6, Math.round(Math.min(w, h) * 0.030));
  const thickOrYellow = new Uint8Array(imgArea);
  for (let i = 0; i < imgArea; i++) {
    if (thickDark[i] || yellowWall[i]) thickOrYellow[i] = 1;
  }

  const visitedT = new Uint8Array(imgArea);
  for (let start = 0; start < imgArea; start++) {
    if (!filledThick[start] || visitedT[start]) continue;
    const queue = [start];
    visitedT[start] = 1;
    const compPixels: number[] = [];
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (let q = 0; q < queue.length; q++) {
      const idx = queue[q];
      compPixels.push(idx);
      const x = idx % w;
      const y = (idx - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (const n of [idx - 1, idx + 1, idx - w, idx + w]) {
        if (n >= 0 && n < imgArea && filledThick[n] && !visitedT[n]) {
          if (Math.abs((n % w) - x) <= 1) {
            visitedT[n] = 1;
            queue.push(n);
          }
        }
      }
    }
    const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
    if (bboxArea < imgArea * 0.015 || bboxArea > imgArea * 0.70) continue;

    const compMask = new Uint8Array(imgArea);
    for (const p of compPixels) compMask[p] = 1;
    const smoothedMask = erodeMask(dilateMask(compMask, w, h, smoothRad), w, h, smoothRad);
    const rawBoundary = traceOuterBoundary(smoothedMask, w, h);
    if (rawBoundary.length < 12) continue;

    const peri = polygonPerimeter(rawBoundary);
    const rawSimplified = douglasPeucker(rawBoundary, Math.max(6, peri * 0.025));
    if (rawSimplified.length < 3) continue;

    const simplified = simplifyParcelPolygon(rawSimplified, imgDiag, 0.025, 12);
    const snapped = snapPolygonToLines(simplified, thickOrYellow, w, h);
    const polyArea = polygonArea(snapped);
    if (polyArea < imgArea * 0.015) continue;

    const { minEdge, meanEdge } = scorePerEdgeThickness(
      snapped,
      thickDark,
      darkInk,
      yellowWall,
      w,
      h
    );
    const score = (120 + meanEdge * 180 + minEdge * 220) * Math.pow(polyArea / imgArea, 0.18);
    allCandidates.push({
      pts: snapped.map(([x, y]) => [Math.round(x / scale), Math.round(y / scale)]),
      area: polyArea / (scale * scale),
      score,
    });
  }

  // 3. Fallback: closed interior regions from dark/yellow lines combined
  if (allCandidates.length === 0) {
    for (const fRad of [3, 5]) {
      const combinedLines = dilateMask(boundaryMask, w, h, fRad);
      const filledAll = fillClosedLoops(combinedLines, w, h);
      const targetAll = dilateMask(filledAll, w, h, Math.max(1, fRad - 1));
      const visitedF = new Uint8Array(imgArea);
      for (let start = 0; start < imgArea; start++) {
        if (!targetAll[start] || visitedF[start]) continue;
        const queue = [start];
        visitedF[start] = 1;
        const compPixels: number[] = [];
        let minX = w, minY = h, maxX = 0, maxY = 0;
        for (let q = 0; q < queue.length; q++) {
          const idx = queue[q];
          compPixels.push(idx);
          const x = idx % w;
          const y = (idx - x) / w;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          for (const n of [idx - 1, idx + 1, idx - w, idx + w]) {
            if (n >= 0 && n < imgArea && targetAll[n] && !visitedF[n]) {
              if (Math.abs((n % w) - x) <= 1) {
                visitedF[n] = 1;
                queue.push(n);
              }
            }
          }
        }
        const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
        if (bboxArea < imgArea * 0.015 || bboxArea > imgArea * 0.65) continue;
        if (minX <= 2 || minY <= 2 || maxX >= w - 3 || maxY >= h - 3) continue;

        const compMask = new Uint8Array(imgArea);
        for (const p of compPixels) compMask[p] = 1;
        const rawBoundary = traceOuterBoundary(compMask, w, h);
        if (rawBoundary.length < 12) continue;
        const peri = polygonPerimeter(rawBoundary);
        const rawSimplified = douglasPeucker(rawBoundary, Math.max(4, peri * 0.015));
        if (rawSimplified.length < 3) continue;
        const simplified = simplifyParcelPolygon(rawSimplified, imgDiag, 0.025, 12);
        const snapped = snapPolygonToLines(simplified, boundaryMask, w, h);
        const polyArea = polygonArea(snapped);
        if (polyArea < imgArea * 0.015) continue;

        const { minEdge, meanEdge } = scorePerEdgeThickness(
          snapped,
          thickDark,
          darkInk,
          yellowWall,
          w,
          h
        );
        const score = (meanEdge * 180 + minEdge * 220) * Math.pow(polyArea / imgArea, 0.18);
        allCandidates.push({
          pts: snapped.map(([x, y]) => [Math.round(x / scale), Math.round(y / scale)]),
          area: polyArea / (scale * scale),
          score,
        });
      }
      if (allCandidates.length > 0) break;
    }
  }

  // 4. Last-resort fallback for open gapped/dashed yellow border: ConvexHull of merged yellow fragments
  if (allCandidates.length === 0 && yellowStrongCount >= 20) {
    const rad = Math.max(2, Math.round(Math.min(w, h) * 0.008));
    const closedYellow = erodeMask(dilateMask(yellowStrong, w, h, rad), w, h, rad);
    const visitedC = new Uint8Array(imgArea);
    const mergedPts: [number, number][] = [];
    let mMinX = w, mMinY = h, mMaxX = 0, mMaxY = 0;
    for (let start = 0; start < imgArea; start++) {
      if (!closedYellow[start] || visitedC[start]) continue;
      const queue = [start];
      visitedC[start] = 1;
      const compPts: [number, number][] = [];
      let minX = w, minY = h, maxX = 0, maxY = 0;
      for (let q = 0; q < queue.length; q++) {
        const idx = queue[q];
        const x = idx % w;
        const y = (idx - x) / w;
        if (q % 2 === 0) compPts.push([x, y]);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (const n of [idx - 1, idx + 1, idx - w, idx + w]) {
          if (n >= 0 && n < imgArea && closedYellow[n] && !visitedC[n]) {
            if (Math.abs((n % w) - x) <= 1) {
              visitedC[n] = 1;
              queue.push(n);
            }
          }
        }
      }
      if (queue.length >= 18) {
        for (const pt of compPts) mergedPts.push(pt);
        if (minX < mMinX) mMinX = minX;
        if (minY < mMinY) mMinY = minY;
        if (maxX > mMaxX) mMaxX = maxX;
        if (maxY > mMaxY) mMaxY = maxY;
      }
    }
    const mergedBboxArea = (mMaxX - mMinX + 1) * (mMaxY - mMinY + 1);
    if (mergedPts.length >= 12 && mergedBboxArea >= imgArea * 0.02 && mergedBboxArea <= imgArea * 0.78) {
      const hull = convexHull2D(mergedPts);
      const simp = simplifyParcelPolygon(
        douglasPeucker(hull, Math.max(6, imgDiag * 0.015)),
        imgDiag,
        0.025,
        12
      );
      const snapped = snapPolygonToLines(simp, yellowStrong, w, h);
      const polyArea = polygonArea(snapped);
      if (polyArea >= imgArea * 0.015) {
        allCandidates.push({
          pts: snapped.map(([x, y]) => [Math.round(x / scale), Math.round(y / scale)]),
          area: polyArea / (scale * scale),
          score: 60 * Math.pow(polyArea / imgArea, 0.18),
        });
      }
    }
  }

  allCandidates.sort((a, b) => b.score - a.score);
  const detected: DetectedObjectItem[] = allCandidates.slice(0, 1).map((c, idx) => {
    const periPx = polygonPerimeter(c.pts);
    return {
      id: idx + 1,
      index: idx + 1,
      object_type: "land_parcel",
      confidence_score: 0.94,
      pixel_points: c.pts,
      pixel_area: Math.round(c.area),
      area_sqm: Number((c.area * metersPerPixel * metersPerPixel).toFixed(2)),
      perimeter_m: Number((periPx * metersPerPixel).toFixed(2)),
      geojson: pixelsToGeojson(c.pts, metersPerPixel),
      validation_status: "ready",
    };
  });

  return {
    file_id: 1,
    job_id: 1,
    job_code: "BROWSER-LOCAL",
    original_filename: file.name,
    total_pages: 1,
    selected_page: 1,
    source_mode: "browser_canvas",
    image_width: origW,
    image_height: origH,
    original_image_url: imageUrl,
    overlay_image_url: imageUrl,
    detected_objects: detected,
  };
}
