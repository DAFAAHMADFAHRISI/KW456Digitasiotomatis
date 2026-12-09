import { Mask, fromMask } from "image-js";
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
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let hit = 0;
      for (let yy = y0; yy <= y1 && !hit; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (src[row + xx]) {
            hit = 1;
            break;
          }
        }
      }
      out[y * w + x] = hit;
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
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let all = 1;
      for (let yy = y0; yy <= y1 && all; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (!src[row + xx]) {
            all = 0;
            break;
          }
        }
      }
      out[y * w + x] = all;
    }
  }
  return out;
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
  let dir = 0;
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
        cx = nx;
        cy = ny;
        dir = d;
        found = true;
        break;
      }
    }
    if (!found || (cx === startX && cy === startY && boundary.length > 4)) {
      break;
    }
  }
  return boundary;
}

function simplifyParcelPolygon(
  pts: [number, number][],
  imgDiag: number,
  edgeRatio: number = 0.020,
  angleDeg: number = 12
): [number, number][] {
  if (pts.length <= 3) return pts;

  const minEdge = Math.max(6, imgDiag * edgeRatio);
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
  l2: [number, number, number]
): [number, number] | null {
  const [a1, b1, c1] = l1;
  const [a2, b2, c2] = l2;
  const det = a1 * b2 - a2 * b1;
  if (Math.abs(det) < 1e-4) return null;
  return [(b1 * c2 - b2 * c1) / det, (c1 * a2 - c2 * a1) / det];
}

function snapPolygonToLines(
  pts: [number, number][],
  boundaryMask: Uint8Array,
  w: number,
  h: number
): [number, number][] {
  const n = pts.length;
  if (n < 3) return pts;

  const diag = Math.hypot(w, h);
  const corridor = Math.max(6, Math.round(diag * 0.012));
  const lines: ([number, number, number] | null)[] = [];

  for (let i = 0; i < n; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const ex = p2[0] - p1[0];
    const ey = p2[1] - p1[1];
    const edgeLen = Math.hypot(ex, ey);
    if (edgeLen < 12) {
      lines.push(null);
      continue;
    }

    const sx1 = p1[0] + 0.12 * ex;
    const sy1 = p1[1] + 0.12 * ey;
    const sx2 = p1[0] + 0.88 * ex;
    const sy2 = p1[1] + 0.88 * ey;
    const segX = sx2 - sx1;
    const segY = sy2 - sy1;
    const segLen = Math.hypot(segX, segY) || 1;
    const segLen2 = segLen * segLen;

    const x0 = Math.max(0, Math.floor(Math.min(sx1, sx2) - corridor));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(sx1, sx2) + corridor));
    const y0 = Math.max(0, Math.floor(Math.min(sy1, sy2) - corridor));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(sy1, sy2) + corridor));

    const inCorridor: [number, number][] = [];
    for (let yy = y0; yy <= y1; yy++) {
      const row = yy * w;
      for (let xx = x0; xx <= x1; xx++) {
        if (!boundaryMask[row + xx]) continue;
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
    lines.push(fitLinePca(inCorridor));
  }

  const maxShift = Math.max(12, diag * 0.03);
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
  let sum = 0;
  let count = 0;
  for (let i = 0; i < w * h; i += 4) {
    sum += 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    count++;
  }
  const meanLum = sum / Math.max(1, count);

  // Only brighten genuinely dark scans; never stretch normal/cream paper (would create false yellow)
  if (meanLum >= 115) return;

  const gamma = Math.max(0.55, Math.min(0.8, meanLum / 150));
  for (let i = 0; i < w * h; i++) {
    const idx = i * 4;
    data[idx] = Math.round(Math.pow(data[idx] / 255, gamma) * 255);
    data[idx + 1] = Math.round(Math.pow(data[idx + 1] / 255, gamma) * 255);
    data[idx + 2] = Math.round(Math.pow(data[idx + 2] / 255, gamma) * 255);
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
  const maxDim = 800;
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

  // Estimate paper background luminance so faint grey/red/yellow lines are caught
  const lumSamples: number[] = [];
  for (let i = 0; i < w * h; i += 8) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    lumSamples.push(0.299 * r + 0.587 * g + 0.114 * b);
  }
  lumSamples.sort((a, b) => a - b);
  const bgLum = lumSamples[Math.floor(lumSamples.length * 0.75)] || 245;
  const lineLumThresh = Math.min(234, bgLum - 11);

  const lums = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    lums[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }

  const barrier = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const lum = lums[i];
      const [hh, ss, vv] = rgbToHsv(r, g, b);
      const isColoredLine =
        ss >= 16 && vv >= 85 && ((hh >= 12 && hh <= 50) || hh <= 12 || hh >= 160);
      // Local contrast check to catch faint gray parcel lines
      let maxNeighborLum = lum;
      if (x > 2) maxNeighborLum = Math.max(maxNeighborLum, lums[i - 2]);
      if (x < w - 3) maxNeighborLum = Math.max(maxNeighborLum, lums[i + 2]);
      if (y > 2) maxNeighborLum = Math.max(maxNeighborLum, lums[i - 2 * w]);
      if (y < h - 3) maxNeighborLum = Math.max(maxNeighborLum, lums[i + 2 * w]);
      const isLocalEdge = maxNeighborLum - lum > 14;

      if (lum < lineLumThresh || isColoredLine || isLocalEdge) {
        barrier[i] = 1;
      }
    }
  }

  const sx = Math.max(0, Math.min(w - 1, Math.round(clickX * scale)));
  const sy = Math.max(0, Math.min(h - 1, Math.round(clickY * scale)));
  const maxRegion = Math.floor(w * h * 0.55);

  let region: Uint8Array | null = null;
  for (const rad of [2, 4, 7, 10]) {
    const sealed = dilateMask(barrier, w, h, rad);

    // If user clicked directly on text/watermark, find nearest open pixel within 20px
    let seedIdx = sy * w + sx;
    if (sealed[seedIdx]) {
      let foundSeed = -1;
      for (let rr = 1; rr <= 20 && foundSeed === -1; rr++) {
        for (let dy = -rr; dy <= rr && foundSeed === -1; dy++) {
          for (let dx = -rr; dx <= rr && foundSeed === -1; dx++) {
            const nx = sx + dx;
            const ny = sy + dy;
            if (nx >= 0 && nx < w && ny >= 0 && ny < h && !sealed[ny * w + nx]) {
              foundSeed = ny * w + nx;
            }
          }
        }
      }
      if (foundSeed === -1) continue;
      seedIdx = foundSeed;
    }

    const candidateRegion = new Uint8Array(w * h);
    const queue = [seedIdx];
    candidateRegion[seedIdx] = 1;
    let leaked = false;

    for (let q = 0; q < queue.length; q++) {
      if (queue.length > maxRegion) {
        leaked = true;
        break;
      }
      const idx = queue[q];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1) {
        leaked = true;
        break;
      }
      if (!sealed[idx - 1] && !candidateRegion[idx - 1]) {
        candidateRegion[idx - 1] = 1;
        queue.push(idx - 1);
      }
      if (!sealed[idx + 1] && !candidateRegion[idx + 1]) {
        candidateRegion[idx + 1] = 1;
        queue.push(idx + 1);
      }
      if (!sealed[idx - w] && !candidateRegion[idx - w]) {
        candidateRegion[idx - w] = 1;
        queue.push(idx - w);
      }
      if (!sealed[idx + w] && !candidateRegion[idx + w]) {
        candidateRegion[idx + w] = 1;
        queue.push(idx + w);
      }
    }

    if (!leaked && queue.length >= 25) {
      region = dilateMask(candidateRegion, w, h, rad);
      break;
    }
  }

  if (!region) {
    throw new Error(
      "Area terbuka (bocor keluar bidang). Coba klik di bagian dalam kotak yang tertutup garis."
    );
  }

  const regionMask = new Mask(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (region[y * w + x]) regionMask.setBit(x, y, 1);
    }
  }
  const filledRegion = regionMask.solidFill();
  const extPts = filledRegion.getExternalContour();
  const rawBoundary: [number, number][] = extPts.map((p) => [p.column, p.row]);
  if (rawBoundary.length < 6) {
    throw new Error("Bidang terlalu kecil atau tidak valid.");
  }

  const peri = polygonPerimeter(rawBoundary);
  const rawSimplified = douglasPeucker(rawBoundary, Math.max(3, peri * 0.012));
  const simplified = simplifyParcelPolygon(rawSimplified, Math.hypot(w, h), 0.020, 12);
  const snapped = snapPolygonToLines(simplified, barrier, w, h);
  return snapped.map(([x, y]) => [Math.round(x / scale), Math.round(y / scale)]);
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

function hasParcelNumberInside(
  darkInk: Uint8Array,
  mask: Uint8Array,
  w: number,
  h: number
): boolean {
  const inner = erodeMask(mask, w, h, Math.max(2, Math.round(Math.min(w, h) * 0.008)));
  const visited = new Uint8Array(w * h);
  let charCount = 0;
  for (let start = 0; start < w * h; start++) {
    if (!inner[start] || !darkInk[start] || visited[start]) continue;
    const q = [start];
    visited[start] = 1;
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const idx = q[qi];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (const n of [idx - 1, idx + 1, idx - w, idx + w]) {
        if (n >= 0 && n < w * h && inner[n] && darkInk[n] && !visited[n]) {
          if (Math.abs((n % w) - x) <= 1) {
            visited[n] = 1;
            q.push(n);
          }
        }
      }
    }
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (q.length >= 6 && q.length <= 300 && bw >= 2 && bw <= 26 && bh >= 4 && bh <= 30) {
      charCount++;
      if (charCount >= 4) return true;
    }
  }
  return false;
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

  const maxDim = 900;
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
  const sats = new Uint8Array(imgArea);
  const hues = new Float32Array(imgArea);
  const vals = new Float32Array(imgArea);
  const lums = new Float32Array(imgArea);
  for (let i = 0; i < imgArea; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    lums[i] = 0.299 * r + 0.587 * g + 0.114 * b;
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

  const darkInk = new Uint8Array(imgArea);
  const veryDark = new Uint8Array(imgArea);
  const yellowMaskGlobal = new Uint8Array(imgArea);
  const boundaryMask = new Uint8Array(imgArea);
  const ySatMin = Math.max(45, medianS + 22);
  for (let i = 0; i < imgArea; i++) {
    if (lums[i] < 120) darkInk[i] = 1;
    if (lums[i] < 105) veryDark[i] = 1;
    const isYellow = hues[i] >= 15 && hues[i] <= 45 && sats[i] >= ySatMin && vals[i] >= 110;
    if (isYellow) yellowMaskGlobal[i] = 1;
    if (lums[i] < 135 || isYellow) boundaryMask[i] = 1;
  }

  const thickDarkRaw =
    Math.min(w, h) < 600
      ? dilateMask2x2(erodeMask2x2(veryDark, w, h), w, h)
      : dilateMask(erodeMask(veryDark, w, h, 1), w, h, 1);

  // Remove small isolated text components (e.g. "04843", "05711") so they never split a parcel
  const thickDark = new Uint8Array(imgArea);
  {
    const visitedTd = new Uint8Array(imgArea);
    const minCompPx = Math.max(40, Math.floor(imgArea * 0.0015));
    const minSpan = Math.max(18, Math.round(Math.min(w, h) * 0.08));
    for (let start = 0; start < imgArea; start++) {
      if (!thickDarkRaw[start] || visitedTd[start]) continue;
      const q = [start];
      visitedTd[start] = 1;
      let minX = w, minY = h, maxX = 0, maxY = 0;
      for (let qi = 0; qi < q.length; qi++) {
        const idx = q[qi];
        const x = idx % w;
        const y = (idx - x) / w;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (const n of [idx - 1, idx + 1, idx - w, idx + w]) {
          if (n >= 0 && n < imgArea && thickDarkRaw[n] && !visitedTd[n]) {
            if (Math.abs((n % w) - x) <= 1) {
              visitedTd[n] = 1;
              q.push(n);
            }
          }
        }
      }
      if (q.length >= minCompPx || maxX - minX >= minSpan || maxY - minY >= minSpan) {
        for (const idx of q) thickDark[idx] = 1;
      }
    }
  }

  const allCandidates: { pts: [number, number][]; area: number; score: number }[] = [];

  // 1. Paper-relative yellow border detection (matching Python _detect_yellow_parcels)
  const stages: [number, number, number][] = [
    [Math.max(42, medianS + 28), 110, Math.max(2, Math.round(Math.min(w, h) * 0.006))],
    [Math.max(32, medianS + 18), 120, Math.max(3, Math.round(Math.min(w, h) * 0.011))],
  ];
  for (const [sMin, vMin, rad] of stages) {
    if (sMin >= 240) continue;
    const yMask = new Uint8Array(imgArea);
    let yCount = 0;
    for (let i = 0; i < imgArea; i++) {
      if (hues[i] >= 15 && hues[i] <= 45 && sats[i] >= sMin && vals[i] >= vMin) {
        yMask[i] = 1;
        yCount++;
      }
    }
    if (yCount < imgArea * 0.0012 || yCount > imgArea * 0.45) continue;

    // True morphological closing (dilate then erode) so nearby "jalan" lines are NOT bridged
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
      let yellowInside = 0;
      for (const p of compPixels) {
        compMask[p] = 1;
        if (yMask[p]) yellowInside++;
      }
      // Reject solid-filled yellow building boxes (only hollow yellow-border parcels allowed)
      if (yellowInside / Math.max(1, compPixels.length) > 0.42) continue;

      const rawBoundary = traceOuterBoundary(compMask, w, h);
      if (rawBoundary.length < 12) continue;
      const peri = polygonPerimeter(rawBoundary);
      const rawSimplified = douglasPeucker(rawBoundary, Math.max(3.5, peri * 0.014));
      if (rawSimplified.length < 3) continue;
      const simplified = simplifyParcelPolygon(rawSimplified, Math.hypot(w, h), 0.020, 12);
      const snapped = snapPolygonToLines(simplified, boundaryMask, w, h);
      const polyArea = polygonArea(snapped);
      if (polyArea < imgArea * 0.015) continue;

      const { minEdge, meanEdge } = scorePerEdgeThickness(
        snapped,
        thickDark,
        darkInk,
        yellowMaskGlobal,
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
    if (allCandidates.length === 0) {
      // Fallback for gapped/dashed yellow border: ConvexHull of largest yellow component
      const visitedC = new Uint8Array(imgArea);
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
        const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
        if (bboxArea < imgArea * 0.02 || bboxArea > imgArea * 0.75 || compPts.length < 12) continue;
        const hull = convexHull2D(compPts);
        const simp = simplifyParcelPolygon(
          douglasPeucker(hull, Math.max(6, Math.hypot(w, h) * 0.015)),
          Math.hypot(w, h),
          0.025,
          12
        );
        const snapped = snapPolygonToLines(simp, yMask, w, h);
        const polyArea = polygonArea(snapped);
        if (polyArea >= imgArea * 0.015) {
          allCandidates.push({
            pts: snapped.map(([x, y]) => [Math.round(x / scale), Math.round(y / scale)]),
            area: polyArea / (scale * scale),
            score: 180 * Math.pow(polyArea / imgArea, 0.18),
          });
        }
      }
    }
    if (allCandidates.length > 0) break;
  }

  // 2. Thick dark border detection via image-js ROI separation + solidFill()
  //    Each connected outer frame is its own ROI, so disconnected internal text ("04843", "05711")
  //    can NEVER split the parcel in half!
  const thickOrYellow = new Uint8Array(imgArea);
  for (let i = 0; i < imgArea; i++) {
    if (thickDark[i] || yellowMaskGlobal[i]) thickOrYellow[i] = 1;
  }

  const thickMaskIjs = new Mask(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (thickDark[y * w + x]) thickMaskIjs.setBit(x, y, 1);
    }
  }
  const thickRois = fromMask(thickMaskIjs).getRois({ kind: "white" });
  for (const roi of thickRois) {
    const bboxArea = roi.width * roi.height;
    if (bboxArea < imgArea * 0.015 || bboxArea > imgArea * 0.78) continue;

    // Close tiny 1px corner gaps ONLY on this isolated outer frame, then solidFill() its interior
    const frameMask = roi.getMask();
    const closedFrame = frameMask.close({
      kernel: [
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1],
      ],
    });
    const filledFrame = closedFrame.solidFill();
    // Skip if solidFill didn't fill a real hollow interior (i.e. not a closed loop)
    if (filledFrame.getNbNonZeroPixels() <= closedFrame.getNbNonZeroPixels() * 1.15) {
      continue;
    }

    const extPts = filledFrame.getExternalContour();
    if (extPts.length < 12) continue;

    const rawBoundary: [number, number][] = extPts.map((p) => [
      p.column + roi.origin.column,
      p.row + roi.origin.row,
    ]);
    const peri = polygonPerimeter(rawBoundary);
    const rawSimplified = douglasPeucker(rawBoundary, Math.max(4, peri * 0.015));
    if (rawSimplified.length < 3) continue;

    const simplified = simplifyParcelPolygon(rawSimplified, Math.hypot(w, h), 0.020, 12);
    const snapped = snapPolygonToLines(simplified, thickOrYellow, w, h);
    const polyArea = polygonArea(snapped);
    if (polyArea < imgArea * 0.004) continue;
    if (polyArea < imgArea * 0.015) {
      const fMask = new Uint8Array(imgArea);
      for (let ry = 0; ry < filledFrame.height; ry++) {
        for (let rx = 0; rx < filledFrame.width; rx++) {
          if (filledFrame.getBit(rx, ry)) {
            fMask[(ry + roi.origin.row) * w + (rx + roi.origin.column)] = 1;
          }
        }
      }
      if (!hasParcelNumberInside(darkInk, fMask, w, h)) continue;
    }

    const { minEdge, meanEdge } = scorePerEdgeThickness(
      snapped,
      thickDark,
      darkInk,
      yellowMaskGlobal,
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

  // 3. Fallback: closed interior regions from dark/yellow lines combined (handles dashed borders)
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
        const simplified = simplifyParcelPolygon(rawSimplified, Math.hypot(w, h), 0.025, 12);
        const snapped = snapPolygonToLines(simplified, boundaryMask, w, h);
        const polyArea = polygonArea(snapped);
        if (polyArea < imgArea * 0.015) continue;

        const { minEdge, meanEdge } = scorePerEdgeThickness(
          snapped,
          thickDark,
          darkInk,
          yellowMaskGlobal,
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

  allCandidates.sort((a, b) => b.score - a.score);
  const deduped: typeof allCandidates = [];
  for (const cand of allCandidates) {
    const cx = cand.pts.reduce((s, p) => s + p[0], 0) / cand.pts.length;
    const cy = cand.pts.reduce((s, p) => s + p[1], 0) / cand.pts.length;
    const isDup = deduped.some((k) => {
      const kx = k.pts.reduce((s, p) => s + p[0], 0) / k.pts.length;
      const ky = k.pts.reduce((s, p) => s + p[1], 0) / k.pts.length;
      const dist = Math.hypot(cx - kx, cy - ky);
      const radius = Math.sqrt(Math.min(cand.area, k.area) / Math.PI);
      return dist < radius * 0.75;
    });
    if (!isDup) deduped.push(cand);
  }

  const bestScore = deduped[0]?.score ?? 0;
  const filtered = deduped
    .filter((c, idx) => idx === 0 || (c.score >= bestScore * 0.55 && c.score >= 80))
    .slice(0, 5);

  const detected: DetectedObjectItem[] = filtered.map((c, idx) => {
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
