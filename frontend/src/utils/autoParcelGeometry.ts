import { computePixelArea, isPolygonValid, openRing, projectPointToSegment, samePoint, type ImagePoint } from './digitizingGeometry';
import { createSnapGeometryCheck, createSnapIndex } from './polygonSnapping';
import { luminance } from './photoEnhancement';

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
  const minEdge = Math.max(2, Math.min(5, 2 + span * 0.012));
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
      const duplicate = Math.min(ab, bc) < minEdge && error <= Math.min(0.85, epsilon * 0.55);
      const spike = turn > 180 - SPIKE_DEG && ac <= Math.max(4, Math.min(2.5 * epsilon, Math.min(ab, bc) * 0.29))
        && (Math.min(ab, bc) < span * 0.24 || ac < 0.14 * Math.min(ab, bc));
      const cost = spike ? -1 : error;
      if (!(spike || duplicate || collinear) || cost >= best) continue;
      const next = points.filter((_, j) => j !== i);
      if (Math.abs(computePixelArea(next) - originalArea) > Math.max(2, originalArea * 0.004) || !usableAutoRing(next)) continue;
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

/** Align opposite edges only where both outlines trace the same continuous ink. */
export function alignDetectedBorders(ring: ImagePoint[], neighbors: ReturnType<typeof createSnapIndex>, ink: Uint8Array, w: number) {
  const radius = 4;
  const preservesContacts = createSnapGeometryCheck(neighbors, ring, null);
  let points = ring;
  const matches: { i: number; j: number; start: ImagePoint; end: ImagePoint; span: number }[] = [];
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % points.length;
    const a = points[i], b = points[j], len = length(a, b);
    if (len < 10) continue;
    const edges = neighbors.edges.search([
      Math.min(a[0], b[0]) - radius, Math.min(a[1], b[1]) - radius,
      Math.max(a[0], b[0]) + radius, Math.max(a[1], b[1]) + radius,
    ]).features;
    for (const { properties: { segment: [p, q] } } of edges) {
      const edgeLength = length(p, q), ux = (q[0] - p[0]) / edgeLength, uy = (q[1] - p[1]) / edgeLength;
      if ((b[0] - a[0]) * ux + (b[1] - a[1]) * uy > -0.99 * len) continue;
      if ([a, b].some(([x, y]) => Math.abs((x - p[0]) * uy - (y - p[1]) * ux) > radius)) continue;
      const along = ([x, y]: ImagePoint) => (x - p[0]) * ux + (y - p[1]) * uy;
      const at = (t: number): ImagePoint => [p[0] + t * ux, p[1] + t * uy];
      const start = Math.max(0, along(b)), end = Math.min(edgeLength, along(a));
      if (end - start < Math.max(8, 0.55 * Math.min(len, edgeLength))) continue;
      let supported = 0;
      for (let k = 0; k < 12; k++) {
        const anchor = at(start + (end - start) * (k + 0.5) / 12);
        const other = projectPointToSegment(anchor, a, b)!.point;
        const steps = Math.max(2, Math.ceil(length(anchor, other) * 2));
        let foundInk = false, foundGap = false, twoStrokes = false;
        for (let step = 0; step <= steps + 4; step++) {
          // Scan a pixel beyond both estimates; the real stroke centre may
          // lie just outside a simplified contour on a curved raster edge.
          const t = (step - 2) / steps, x = Math.round(anchor[0] + (other[0] - anchor[0]) * t);
          const y = Math.round(anchor[1] + (other[1] - anchor[1]) * t);
          if (ink[y * w + x]) {
            if (foundGap) twoStrokes = true;
            foundInk = true;
          } else if (foundInk) foundGap = true;
        }
        if (foundInk && !twoStrokes) supported++;
      }
      if (supported < 8) continue;
      const project = (v: ImagePoint) => length(v, p) <= radius ? p : length(v, q) <= radius ? q : at(along(v));
      matches.push({ i, j, start: project(a), end: project(b), span: end - start });
    }
  }
  const updates = new Map<number, ImagePoint>();
  for (const { i, j, start, end } of matches.sort((a, b) => b.span - a.span)) {
    if (!updates.has(i)) updates.set(i, start);
    if (!updates.has(j)) updates.set(j, end);
  }
  const allowed = (next: ImagePoint[]) => usableAutoRing(next) &&
    Math.abs(computePixelArea(next) - computePixelArea(ring)) <= Math.max(3, computePixelArea(ring) * 0.025) && preservesContacts(next);
  const all = ring.map((v, i) => updates.get(i) ?? v);
  if (updates.size && allowed(all)) return all;
  for (const { i, j, start, end } of matches) {
    const next = points.map((v, k) => k === i ? start : k === j ? end : v);
    if (allowed(next)) points = next;
  }
  return points;
}

export function removeRepairDoglegs(ring: ImagePoint[], band: number, maxGap: number) {
  let points = ring;
  const originalArea = computePixelArea(ring);
  const tolerance = Math.min(4, band);
  for (let i = 0; i < points.length && points.length > 3; i++) {
    const previous = (i + points.length - 1) % points.length;
    for (const count of [3, 2, 1]) {
      if (points.length - count < 3) continue;
      const end = (i + count) % points.length;
      const chord = length(points[previous], points[end]);
      if (chord < 24) continue;
      const indices = Array.from({ length: count }, (_, j) => (i + j) % points.length);
      if (length(points[i], points[indices[count - 1]]) > maxGap * 1.6) continue;
      if (indices.some((j) => distanceSq(points[j], points[previous], points[end]) > tolerance ** 2)) continue;
      const trimmed = points.filter((_, j) => !indices.includes(j));
      // A stitched gap can zigzag by several pixels. Its local area budget
      // comes from the removed chord and the maximum permitted deviation.
      const areaBudget = Math.max(2, originalArea * 0.004, chord * tolerance * 0.45);
      if (usableAutoRing(trimmed) && Math.abs(computePixelArea(trimmed) - originalArea) <= areaBudget) {
        points = trimmed;
        // A bridge can leave several nearby points; recheck the simplified
        // neighborhood instead of skipping the point now at this index.
        i = Math.max(-1, i - 2);
        break;
      }
    }
  }
  return points;
}

export function simplifyAutoContour(raw: ImagePoint[]) {
  const points = uniqueSamples(raw);
  const area = computePixelArea(points);
  if (points.length < 3 || area < 25) return null;
  const epsilon = tolerance(area);
  const turnDeg = 12;
  const perimeterPixels = perimeter(points);
  for (const factor of [1.45, 1, 0.65, 0.4, 0.25]) {
    const ring = cleanAutoRing(closedRdp(points, epsilon * factor), epsilon, turnDeg);
    // Raw contours follow interior pixel centres. Allow their raster bias,
    // but back off if simplification changes the underlying face materially.
    if (ring.length && Math.abs(computePixelArea(ring) - area) <= Math.max(area * 0.004, perimeterPixels * 0.48)) {
      return { ring, epsilon };
    }
  }
  return null;
}

// Robust edge fit: bin ink along each edge, then use median slope/intercept.
// Discard poor longitudinal support, off-angle marks and implausible corner shifts.
export function restoreCorners(ring: ImagePoint[], ink: Uint8Array, w: number, h: number, epsilon: number, band: number,
  visible: Uint8Array = ink, raster?: Uint8ClampedArray) {
  function gray(x: number, y: number) {
    const left = Math.max(0, Math.min(w - 2, Math.floor(x))), top = Math.max(0, Math.min(h - 2, Math.floor(y)));
    const fx = Math.max(0, Math.min(1, x - left)), fy = Math.max(0, Math.min(1, y - top));
    const read = (px: number, py: number) => {
      const i = 4 * (py * w + px);
      return luminance(raster![i], raster![i + 1], raster![i + 2]);
    };
    return (read(left, top) * (1 - fx) + read(left + 1, top) * fx) * (1 - fy) +
      (read(left, top + 1) * (1 - fx) + read(left + 1, top + 1) * fx) * fy;
  }
  const lines = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const len = length(a, b);
    if (len < 12) return null;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    const samples: ImagePoint[] = [];
    const bins = Math.max(12, Math.min(30, Math.ceil(len / 7)));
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
        let centre = (sorted[lo] + sorted[k]) / 2;
        if (raster) {
          const from = sorted[lo] - 1.5, to = sorted[k] + 1.5;
          const read = (d: number) => gray(x - uy * d, y + ux * d);
          const paper = Math.min(read(from), read(to));
          let weight = 0, moment = 0;
          for (let d = from; d <= to; d += 0.5) {
            const dark = Math.max(0, paper - read(d));
            weight += dark;
            moment += dark * d;
          }
          if (weight >= 12 && Math.abs(moment / weight - centre) <= 0.85) centre = moment / weight;
        }
        samples.push([s, centre]);
      }
    }
    if (samples.length < bins * 0.5 || samples[samples.length - 1][0] - samples[0][0] < len * 0.45) return null;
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
    const p: ImagePoint = [(a[2] * b[1] - a[1] * b[2]) / det, (a[0] * b[2] - a[2] * b[0]) / det];
    if (p[0] < 0 || p[0] >= w || p[1] < 0 || p[1] >= h ||
      Math.max(length(p, ring[i]), length(p, ring[j])) > Math.max(band * 2, bevel * 1.35) ||
      !hasEvidence(ring[i], p) || !hasEvidence(p, ring[j])) continue;
    const repaired = ring.flatMap((q, k) => k === i ? [p] : k === j ? [] : [q]);
    if (usableAutoRing(repaired) && Math.abs(computePixelArea(repaired) / computePixelArea(ring) - 1) <= 0.06) {
      return restoreCorners(repaired, ink, w, h, epsilon, band, visible, raster);
    }
  }
  const next = ring.map((p, i): ImagePoint => {
    const a = lines[(i + ring.length - 1) % ring.length], b = lines[i];
    if (!a || !b) return p;
    const det = a[0] * b[1] - a[1] * b[0];
    if (Math.abs(det) < 0.14) return p;
    const x = (a[2] * b[1] - a[1] * b[2]) / det, y = (a[0] * b[2] - a[2] * b[0]) / det;
    const shift = Math.min(Math.max(band * 1.5, epsilon * 2.5), 0.4 * Math.min(length(p, ring[(i + ring.length - 1) % ring.length]), length(p, ring[(i + 1) % ring.length])));
    return x >= 0 && x < w && y >= 0 && y < h && Math.hypot(x - p[0], y - p[1]) <= shift ? [x, y] : p;
  });
  // Fitting moves the boundary from the inside of the ink to its centre.
  // Bound the expected change by stroke width and perimeter, not only area.
  const allowedChange = Math.min(computePixelArea(ring) * 0.17, perimeter(ring) * band * 0.75);
  return usableAutoRing(next) && Math.abs(computePixelArea(next) - computePixelArea(ring)) <= allowedChange ? next : ring;
}
