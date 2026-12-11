import { computePixelArea, isPolygonValid, openRing, samePoint, type ImagePoint } from './digitizingGeometry';
import { createSnapGeometryCheck, createSnapIndex } from './polygonSnapping';

const MIN_COMPACTNESS = 0.055;
const SPIKE_DEG = 20;
const length = (a: ImagePoint, b: ImagePoint) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const perimeter = (ring: ImagePoint[]) => ring.reduce((sum, p, i) => sum + length(p, ring[(i + 1) % ring.length]), 0);

function distanceSq(p: ImagePoint, a: ImagePoint, b: ImagePoint) {
  const x = b[0] - a[0], y = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1)));
  return (p[0] - a[0] - t * x) ** 2 + (p[1] - a[1] - t * y) ** 2;
}

function rdp(points: ImagePoint[], epsilon: number) {
  const keep = new Uint8Array(points.length);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    keep[a] = keep[b] = 1;
    let far = -1, max = epsilon ** 2;
    for (let i = a + 1; i < b; i++) {
      const d = distanceSq(points[i], points[a], points[b]);
      if (d > max) { max = d; far = i; }
    }
    if (far >= 0) stack.push([a, far], [far, b]);
  }
  return points.filter((_, i) => keep[i]);
}

function closedRdp(points: ImagePoint[], epsilon: number) {
  // Split into two arcs at separated anchors, including the closing arc.
  const farthest = (p: ImagePoint) => points.reduce((i, q, j) => length(p, q) > length(p, points[i]) ? j : i, 0);
  const a = farthest(points[0]), b = farthest(points[a]);
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return [...rdp(points.slice(lo, hi + 1), epsilon).slice(0, -1),
    ...rdp([...points.slice(hi), ...points.slice(0, lo + 1)], epsilon).slice(0, -1)];
}

export function usableAutoRing(ring: ImagePoint[]) {
  const area = computePixelArea(ring), p = perimeter(ring);
  return area >= 25 && 4 * Math.PI * area / (p * p) >= MIN_COMPACTNESS && isPolygonValid(ring);
}

export function cleanAutoRing(input: ImagePoint[], epsilon: number, turnDeg: number) {
  let points = [...openRing(input)];
  // Min edge in working pixels; never scale this by the entire scan diagonal.
  const originalArea = computePixelArea(points);
  const span = Math.sqrt(originalArea);
  const minEdge = Math.max(3, Math.min(9, 4 + span * 0.013));
  for (let pass = 0; pass < input.length && points.length > 3; pass++) {
    let candidate: ImagePoint[] | undefined;
    let best = Infinity;
    for (let i = 0; i < points.length; i++) {
      const a = points[(i + points.length - 1) % points.length], b = points[i], c = points[(i + 1) % points.length];
      const ab = length(a, b), bc = length(b, c), ac = length(a, c);
      const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
      const turn = Math.atan2(Math.abs(ux * vy - uy * vx), ux * vx + uy * vy) * 180 / Math.PI;
      const error = Math.sqrt(distanceSq(b, a, c));
      const collinear = turn <= turnDeg && error <= Math.min(epsilon * 1.8, 0.45 + ac * 0.025);
      const duplicate = Math.min(ab, bc) < minEdge && error <= minEdge * 0.85;
      const spike = turn > 180 - SPIKE_DEG && ac <= Math.max(4, Math.min(2.5 * epsilon, Math.min(ab, bc) * 0.29))
        && (Math.min(ab, bc) < span * 0.24 || ac < 0.14 * Math.min(ab, bc));
      const cost = spike ? -1 : error;
      if (!(spike || duplicate || collinear) || cost >= best) continue;
      const next = points.filter((_, j) => j !== i);
      if (Math.abs(computePixelArea(next) - originalArea) > Math.max(12, originalArea * 0.08) || !usableAutoRing(next)) continue;
      best = cost;
      candidate = next;
    }
    if (!candidate) break;
    points = candidate;
  }
  if (!usableAutoRing(points)) return [];
  const [x, y] = points[0];
  const signed = points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length];
    return sum + (p[0] - x) * (q[1] - y) - (p[1] - y) * (q[0] - x);
  }, 0);
  return signed < 0 ? [points[0], ...points.slice(1).reverse()] : points;
}

function uniqueSamples(raw: ImagePoint[]) {
  return openRing(openRing(raw).filter((p, i, ring) => i === 0 || !samePoint(p, ring[i - 1])));
}

function tolerance(area: number) {
  // The pre-regression detector used parcel size in working-image pixels.
  return Math.max(1.25, Math.min(5, Math.sqrt(area) * 0.011)) * 1.025;
}

function validReduction(points: ImagePoint[], candidate: ImagePoint[], area: number, epsilon: number) {
  return candidate.length < points.length && isPolygonValid(candidate) &&
    Math.abs(computePixelArea(candidate) / area - 1) <= 0.025 &&
    points.every((p) => candidate.some((a, i) => distanceSq(p, a, candidate[(i + 1) % candidate.length]) <= epsilon ** 2));
}

export function detectedTopologyCheck(points: ImagePoint[], neighbors: ImagePoint[][]) {
  return neighbors.length ? createSnapGeometryCheck(
    createSnapIndex(neighbors.map((pixel_points, id) => ({ id, pixel_points }))), points, null,
  ) : () => true;
}

/** Simplify detected geometry without moving shared sides or junctions. */
export function simplifyDetectedRing(raw: ImagePoint[], neighbors: ImagePoint[][] = []): ImagePoint[] {
  const points = uniqueSamples(raw);
  if (!isPolygonValid(points)) return points;
  const area = computePixelArea(points);
  const epsilon = tolerance(area);
  const keepsTopology = detectedTopologyCheck(points, neighbors);
  for (const factor of [1, 0.65, 0.4]) {
    const budget = epsilon * factor;
    const rdpRing = closedRdp(points, budget);
    for (const candidate of [cleanAutoRing(rdpRing, budget, 8), rdpRing]) {
      if (validReduction(points, candidate, area, budget) && keepsTopology(candidate)) return candidate;
    }
  }
  // If a shortcut crosses a protected boundary, still remove exact straight-line
  // samples. This changes vertex count but not the geometric footprint.
  const collinear = points.filter((p, i) => distanceSq(p,
    points[(i + points.length - 1) % points.length], points[(i + 1) % points.length]) > 1e-16);
  return collinear.length < points.length && isPolygonValid(collinear) && keepsTopology(collinear) ? collinear : points;
}

export function simplifyAutoContour(raw: ImagePoint[]) {
  const points = uniqueSamples(raw);
  const area = computePixelArea(points);
  if (points.length < 3 || area < 25) return null;
  const epsilon = tolerance(area);
  const turnDeg = 8;
  for (const factor of [1, 0.65, 0.4]) {
    const ring = cleanAutoRing(closedRdp(points, epsilon * factor), epsilon, turnDeg);
    if (ring.length) return { ring, epsilon, turnDeg };
  }
  return null;
}

// Robust edge fit: bin ink along each edge, then use median slope/intercept.
// Discard poor longitudinal support, off-angle marks and implausible corner shifts.
export function restoreCorners(ring: ImagePoint[], ink: Uint8Array, w: number, h: number, epsilon: number, band: number,
  visible: Uint8Array = ink) {
  const lines = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const len = length(a, b);
    if (len < 12) return null;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    const samples: ImagePoint[] = [];
    const bins = 12;
    for (let j = 0; j < bins; j++) {
      const s = len * (0.12 + 0.76 * (j + 0.5) / bins);
      const x = a[0] + ux * s, y = a[1] + uy * s;
      const offsets = new Set<number>();
      for (let d = -band; d <= band; d++) {
        const px = Math.round(x - uy * d), py = Math.round(y + ux * d);
        if (px >= 0 && px < w && py >= 0 && py < h && ink[py * w + px]) offsets.add(d);
      }
      if (offsets.size) {
        const sorted = [...offsets];
        // Use the contiguous run nearest the contour, not neighboring parallel ink.
        let k = sorted.reduce((best, val, idx) => Math.abs(val) < Math.abs(sorted[best]) ? idx : best, 0);
        let lo = k;
        while (lo > 0 && sorted[lo] - sorted[lo - 1] === 1) lo--;
        while (k + 1 < sorted.length && sorted[k + 1] - sorted[k] === 1) k++;
        samples.push([s, (sorted[lo] + sorted[k]) / 2]);
      }
    }
    if (samples.length < 6 || samples[samples.length - 1][0] - samples[0][0] < len * 0.45) return null;
    const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)];
    const slopes = samples.flatMap(([s, d], i) => samples.slice(i + 1).filter(([t]) => t - s >= len * 0.22)
      .map(([t, e]) => (e - d) / (t - s)));
    if (!slopes.length) return null;
    const m = median(slopes);
    if (Math.abs(m) > 0.18) return null;
    const off = median(samples.map(([s, d]) => d - m * s));
    if (median(samples.map(([s, d]) => Math.abs(d - m * s - off))) > 1.8) return null;
    const nx = -uy - m * ux, ny = ux - m * uy;
    return [nx, ny, nx * a[0] + ny * a[1] + off];
  });
  function hasEvidence([ax, ay]: ImagePoint, [bx, by]: ImagePoint) {
    const n = Math.max(5, Math.ceil(Math.hypot(bx - ax, by - ay) / 3));
    let hits = 0;
    for (let i = 0; i <= n; i++) {
      const x = Math.round(ax + (bx - ax) * i / n), y = Math.round(ay + (by - ay) * i / n);
      hits += visible[y * w + x];
    }
    return hits >= 0.68 * (n + 1);
  }
  // Closing may bevel a true corner. Replace the short diagonal with the
  // intersection of its supported flanking lines, not by dropping an endpoint.
  for (let i = 0; i < ring.length && ring.length > 3; i++) {
    const j = (i + 1) % ring.length, prev = (i + ring.length - 1) % ring.length;
    const nextEdge = (i + 2) % ring.length;
    const a = lines[prev], b = lines[j];
    if (!a || !b) continue;
    const bevel = length(ring[i], ring[j]);
    if (bevel > Math.max(9, epsilon * 4.0) || bevel > 0.3 * Math.min(length(ring[prev], ring[i]), length(ring[j], ring[nextEdge]))) continue;
    // A visible, deliberate chamfer is not a raster artifact.
    if (lines[i] && bevel > 7) continue;
    const det = a[0] * b[1] - a[1] * b[0];
    if (Math.abs(det) < 0.42) continue;
    const p: ImagePoint = [Math.round((a[2] * b[1] - a[1] * b[2]) / det), Math.round((a[0] * b[2] - a[2] * b[0]) / det)];
    if (p[0] < 0 || p[0] >= w || p[1] < 0 || p[1] >= h ||
      Math.max(length(p, ring[i]), length(p, ring[j])) > Math.max(band * 2, bevel * 1.35) ||
      !hasEvidence(ring[i], p) || !hasEvidence(p, ring[j])) continue;
    const repaired = ring.flatMap((q, k) => k === i ? [p] : k === j ? [] : [q]);
    if (usableAutoRing(repaired) && Math.abs(computePixelArea(repaired) / computePixelArea(ring) - 1) <= 0.06) {
      return restoreCorners(repaired, ink, w, h, epsilon, band, visible);
    }
  }
  const next = ring.map((p, i): ImagePoint => {
    const a = lines[(i + ring.length - 1) % ring.length], b = lines[i];
    if (!a || !b) return p;
    const det = a[0] * b[1] - a[1] * b[0];
    if (Math.abs(det) < 0.14) return p;
    const x = Math.round((a[2] * b[1] - a[1] * b[2]) / det), y = Math.round((a[0] * b[2] - a[2] * b[0]) / det);
    const shift = Math.min(Math.max(band * 1.5, epsilon * 2.5), 0.4 * Math.min(length(p, ring[(i + ring.length - 1) % ring.length]), length(p, ring[(i + 1) % ring.length])));
    return x >= 0 && x < w && y >= 0 && y < h && Math.hypot(x - p[0], y - p[1]) <= shift ? [x, y] : p;
  });
  return usableAutoRing(next) && Math.abs(computePixelArea(next) / computePixelArea(ring) - 1) <= 0.12 ? next : ring;
}
