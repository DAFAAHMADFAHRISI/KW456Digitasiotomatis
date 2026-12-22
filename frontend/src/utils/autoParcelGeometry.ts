import { computePixelArea, isPolygonValid, openRing, projectPointToSegment, samePoint, signedPixelArea, type ImagePoint } from './digitizingGeometry';
import { createSnapGeometryCheck, createSnapIndex } from './polygonSnapping';
import { luminance } from './photoEnhancement';
import { fitNoisyStroke, median, type StrokeSamples } from './strokeProfile';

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
  return signedPixelArea(points) < 0 ? [points[0], ...points.slice(1).reverse()] : points;
}

function uniqueSamples(raw: ImagePoint[]) {
  return openRing(openRing(raw).filter((p, i, ring) => i === 0 || !samePoint(p, ring[i - 1])));
}

function tolerance(area: number) {
  // The pre-regression detector used parcel size in working-image pixels.
  return Math.max(1.25, Math.min(5, Math.sqrt(area) * 0.011)) * 1.025;
}

const SHARED_RADIUS = 4;

/** Match opposite edges only where both outlines trace the same continuous stroke. */
function borderMatches(ring: ImagePoint[], neighbors: ReturnType<typeof createSnapIndex>, ink: Uint8Array, w: number) {
  const radius = SHARED_RADIUS;
  const matches: { i: number; j: number; start: ImagePoint; end: ImagePoint; span: number; id: number; p: ImagePoint; q: ImagePoint }[] = [];
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    const a = ring[i], b = ring[j], len = length(a, b);
    if (len < 10) continue;
    const edges = neighbors.edges.search([
      Math.min(a[0], b[0]) - radius, Math.min(a[1], b[1]) - radius,
      Math.max(a[0], b[0]) + radius, Math.max(a[1], b[1]) + radius,
    ]).features;
    for (const { properties: { id, segment: [p, q] } } of edges) {
      const edgeLength = length(p, q), ux = (q[0] - p[0]) / edgeLength, uy = (q[1] - p[1]) / edgeLength;
      if ((b[0] - a[0]) * ux + (b[1] - a[1]) * uy > -0.99 * len) continue;
      if ([a, b].some(([x, y]) => Math.abs((x - p[0]) * uy - (y - p[1]) * ux) > radius)) continue;
      const along = ([x, y]: ImagePoint) => (x - p[0]) * ux + (y - p[1]) * uy;
      const at = (t: number): ImagePoint => [p[0] + t * ux, p[1] + t * uy];
      const start = Math.max(0, along(b)), end = Math.min(edgeLength, along(a));
      // Two staggered T junctions may share only a short middle span. In
      // that case require subpixel agreement of both extrapolated lines.
      const shortOverlap = end - start < 0.55 * Math.min(len, edgeLength);
      if (end - start < 8 || (shortOverlap && [a, b].some(([x, y]) => Math.abs((x - p[0]) * uy - (y - p[1]) * ux) > 0.5))) continue;
      let supported = 0;
      for (let k = 0; k < 12; k++) {
        const anchor = at(start + (end - start) * (k + 0.5) / 12);
        const other = projectPointToSegment(anchor, a, b)!.point;
        const offset = (other[0] - anchor[0]) * -uy + (other[1] - anchor[1]) * ux;
        const steps = Math.ceil((Math.abs(offset) + 2) * 2);
        let foundInk = false, foundGap = false, twoStrokes = false;
        for (let step = 0; step <= steps; step++) {
          // Scan a pixel beyond both estimates; the real stroke centre may
          // lie just outside a simplified contour on a curved raster edge.
          const d = Math.min(0, offset) - 1 + (Math.abs(offset) + 2) * step / steps;
          const x = Math.round(anchor[0] - uy * d), y = Math.round(anchor[1] + ux * d);
          if (x >= 0 && x < w && y >= 0 && y < ink.length / w && ink[y * w + x]) {
            if (foundGap) twoStrokes = true;
            foundInk = true;
          } else if (foundInk) foundGap = true;
        }
        if (foundInk && !twoStrokes) supported++;
      }
      if (supported < (shortOverlap ? 11 : 8)) continue;
      const join = (v: ImagePoint, flank: ImagePoint) => {
        if (length(v, p) <= radius) return p;
        if (length(v, q) <= radius) return q;
        // A T junction should stay on the incoming side as well as on the
        // shared line. Orthogonal projection can pull that side off the ink.
        const dx = flank[0] - v[0], dy = flank[1] - v[1];
        const cross = dx * uy - dy * ux;
        if (Math.abs(cross) > 0.14 * Math.hypot(dx, dy)) {
          const t = ((p[0] - v[0]) * dy - (p[1] - v[1]) * dx) / cross;
          const junction = at(t);
          if (length(v, junction) <= radius) return junction;
        }
        return at(along(v));
      };
      matches.push({ i, j, start: join(a, ring[(i + ring.length - 1) % ring.length]),
        end: join(b, ring[(j + 1) % ring.length]), span: end - start, id, p, q });
    }
  }
  return matches.sort((a, b) => b.span - a.span);
}

// Try a coarser seed only when the contour contains several short fragments.
// The seed is never used as a measured outline without fitting its sides.
export function* coarseAutoContours(raw: ImagePoint[], epsilon: number, count: number) {
  const points = uniqueSamples(raw);
  for (const factor of [4, 3, 2]) {
    const ring = cleanAutoRing(closedRdp(points, epsilon * factor), epsilon, 12);
    if (ring.length >= 3 && ring.length < count && ring.every((p, i) => length(p, ring[(i + 1) % ring.length]) >= 12)) yield ring;
  }
}

function boundedAlignment(before: ImagePoint[], after: ImagePoint[]) {
  return usableAutoRing(after) && Math.abs(computePixelArea(after) - computePixelArea(before)) <= perimeter(before) * SHARED_RADIUS;
}

/** Complete opposite sides can share one line without privileging either face. */
export function reconcileDetectedBorder(ring: ImagePoint[], neighbors: ImagePoint[][], index: ReturnType<typeof createSnapIndex>,
  ink: Uint8Array, w: number, supported: (points: ImagePoint[]) => boolean) {
  const midpoint = (a: ImagePoint, b: ImagePoint): ImagePoint => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  for (const { i, j, start, end, id, p, q } of borderMatches(ring, index, ink, w)) {
    if (start !== q || end !== p || (samePoint(ring[i], q) && samePoint(ring[j], p))) continue;
    const sharedStart = midpoint(ring[i], q), sharedEnd = midpoint(ring[j], p);
    const other = neighbors[id];
    const first = ring.map((v, k) => k === i ? sharedStart : k === j ? sharedEnd : v);
    const second = other.map((v) => v === q ? sharedStart : v === p ? sharedEnd : v);
    if (!boundedAlignment(ring, first) || !boundedAlignment(other, second) || !supported(first) || !supported(second)) continue;
    const remaining = createSnapIndex(neighbors.flatMap((pixel_points, k) => k === id ? [] : [{ id: k, pixel_points }]));
    const noOverlap = createSnapGeometryCheck(remaining, [], null);
    if (!noOverlap(first) || !noOverlap(second) || !createSnapGeometryCheck(remaining, other, null)(second)) continue;
    const updated = createSnapIndex([{ id, pixel_points: second }]);
    if (createSnapGeometryCheck(updated, [], null)(first)) return { first, second, id };
  }
  return null;
}

export function alignDetectedBorders(ring: ImagePoint[], neighbors: ReturnType<typeof createSnapIndex>, ink: Uint8Array, w: number,
  supported: (points: ImagePoint[]) => boolean, repairOverlap = false) {
  const matches = borderMatches(ring, neighbors, ink, w);
  if (!matches.length) return ring;
  const noOverlap = createSnapGeometryCheck(neighbors, [], null);
  let points = ring;
  const updates = new Map<number, ImagePoint>();
  for (const { i, j, start, end } of matches) {
    if (!updates.has(i)) updates.set(i, start);
    if (!updates.has(j)) updates.set(j, end);
  }
  // An overlapping estimate can cross the fixed outline at a false corner.
  // Keep established shared spans, but let an evidenced snap resolve the
  // crossing instead of preserving an isolated, incidental point contact.
  const overlapping = repairOverlap && !noOverlap(ring);
  const preserves = createSnapGeometryCheck(neighbors, ring, null, { preservePointContacts: !overlapping, repairOvershoot: overlapping });
  const allowed = (next: ImagePoint[]) => boundedAlignment(ring, next) && supported(next) && noOverlap(next) && preserves(next);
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

export type StrokeSignal = (x: number, y: number, highlighted: boolean) => number;
export type StrokeGrid = {
  scaleX: number; scaleY: number; offsetX: number; offsetY: number;
  width: number; height: number; read: StrokeSignal;
};

export function rasterStrokeSignal(read: (x: number, y: number, highlighted: boolean) => number, w: number, h: number): StrokeSignal {
  return (x, y, highlighted) => {
    const left = Math.max(0, Math.min(w - 2, Math.floor(x))), top = Math.max(0, Math.min(h - 2, Math.floor(y)));
    const fx = Math.max(0, Math.min(1, x - left)), fy = Math.max(0, Math.min(1, y - top));
    return (read(left, top, highlighted) * (1 - fx) + read(left + 1, top, highlighted) * fx) * (1 - fy) +
      (read(left, top + 1, highlighted) * (1 - fx) + read(left + 1, top + 1, highlighted) * fx) * fy;
  };
}

export function strokeStrength(r: number, g: number, b: number, highlighted: boolean) {
  // Average the two warm channels so quantization in a single channel does
  // not displace a highlighter edge. The guide mask already identifies yellow.
  return highlighted ? (r + g) / 2 - b : -luminance(r, g, b);
}

// Each end of the profile has three paper samples. Preserve a one-level
// quantization step; bound an isolated speck using the other two samples.
function paperLevel(a: number, b: number, c: number) {
  const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
  if (hi - lo <= 1 + 1e-10) return (a + b + c) / 3;
  const mid = a + b + c - lo - hi;
  return (mid + Math.min(hi, mid + 2 * (mid - lo)) + Math.max(lo, mid - 2 * (hi - mid))) / 3;
}

type RepeatedStroke = {
  line: number[]; peak: number; width: number; gradient: number; pairs: number; sensitivity: number;
};

// On a broad stroke with a repeated pixel profile, a single quantized flank
// gradient is the only independent observation, even across hundreds of rows.
// Pool that gradient only for strokes with matching ink, blur and width.
// Positions and directions still come from each line's own two flanks.
function poolStrokeGradients(strokes: RepeatedStroke[]) {
  for (const stroke of strokes) {
    const peers = strokes.filter((s) => s.peak === stroke.peak && Math.abs(s.width - stroke.width) < 0.1 &&
      Math.abs(s.gradient - stroke.gradient) <= 1 + 1e-10);
    if (peers.length < 3) continue;
    const gradient = peers.reduce((sum, s) => sum + s.gradient * s.pairs, 0) / peers.reduce((sum, s) => sum + s.pairs, 0);
    const correction = stroke.sensitivity * (1 / gradient - 1 / stroke.gradient);
    if (Math.abs(correction) <= 0.05) stroke.line[2] += correction;
  }
}

// A sparse, interpolated profile can put the centre of a sloping stroke on
// different sides of the ink depending on pixel phase. Refine a supported
// line on the original sample lattice, reading one row/column at a time.
function refineStroke(a: ImagePoint, b: ImagePoint, line: number[], width: number, grid: StrokeGrid, highlighted: boolean,
  repeated: RepeatedStroke[]) {
  const { scaleX, scaleY, offsetX, offsetY, width: w, height: h, read: signal } = grid;
  const vertical = Math.abs(line[0]) > Math.abs(line[1]);
  const [nx, ny, c] = line;
  const u = vertical ? ny : nx, v = vertical ? nx : ny;
  const sx = vertical ? scaleY : scaleX, sy = vertical ? scaleX : scaleY;
  const ox = vertical ? offsetY : offsetX, oy = vertical ? offsetX : offsetY;
  const start = a[vertical ? 1 : 0], end = b[vertical ? 1 : 0];
  const span = Math.abs(end - start), mid = (start + end) / 2;
  if (span * sx < 36) return line;
  const radius = Math.ceil(width * sy / (2 * Math.abs(v))) + 5;
  if (radius > 64) return line;
  const count = Math.min(256, Math.floor(span * sx * 0.76));
  const profiles: ImagePoint[] = [];
  const repeatPhase = Math.abs(u / v) * span * sy < 1e-6;
  let repeatedFit: Omit<RepeatedStroke, 'line'> | undefined, matching = 0;
  const values = new Float64Array(2 * radius + 1);
  const stats: StrokeSamples = { paper: [], ink: [], widths: [], gradients: [] };
  const raw = new Float64Array(values.length);
  function readProfile(j: number, n: number, fraction: number) {
    const x = Math.round(ox + sx * (mid + span * fraction * ((j + 0.5) / n - 0.5)));
    const along = (x - ox) / sx;
    const predicted = oy + sy * (c - u * along) / v, y = Math.round(predicted);
    if (x < 0 || x >= (vertical ? h : w) || y - radius < 0 || y + radius >= (vertical ? w : h)) return;
    for (let i = -radius; i <= radius; i++) {
      raw[radius + i] = vertical ? signal(y + i, x, highlighted) : signal(x, y + i, highlighted);
    }
    return { along, y, predicted };
  }
  for (let j = 0; j < count; j++) {
    const profile = readProfile(j, count, 0.76);
    if (!profile) continue;
    const { along, y, predicted } = profile;
    // Estimate the local paper gradient independently of ink width. Reject
    // incomplete profiles rather than treating a shadow or nearby text as ink.
    const last = values.length - 1;
    const left = paperLevel(raw[0], raw[1], raw[2]);
    const right = paperLevel(raw[last], raw[last - 1], raw[last - 2]);
    // Least-squares paper line at offsets ±(radius-1) and their neighbors.
    // Limit the leverage of spots on the within-triplet slope estimates.
    const trend = Math.max(-6, Math.min(6, raw[2] - raw[0])) + Math.max(-6, Math.min(6, raw[last] - raw[last - 2]));
    const gradient = (trend + 1.5 * (last - 2) * (right - left)) / (1.5 * (last - 2) ** 2 + 4);
    for (let i = 0; i <= last; i++) values[i] = raw[i] - ((left + right) / 2 + gradient * (i - radius));
    const peak = Math.max(values[radius - 1], values[radius], values[radius + 1]);
    if (peak < 6 || values[radius] < peak / 2 || Math.abs(right - left) > peak) continue;
    const half = peak / 2;
    let lo = radius, hi = radius;
    while (lo > 1 && values[lo] >= half) lo--;
    while (hi < last - 1 && values[hi] >= half) hi++;
    if (lo < 2 || hi > last - 2) continue;
    const l = lo + (half - values[lo]) / (values[lo + 1] - values[lo]);
    const r = hi - (half - values[hi]) / (values[hi - 1] - values[hi]);
    let centre = (l + r) / 2;
    // Where the flanks are well resolved, estimate their common slope from
    // unsaturated samples. Clipped paper/ink plateaus bias interpolation.
    let ss = 0, sd = 0;
    // A flat paper level and separate flanks resolve even very faint samples
    // at the ends of a broad stroke, down to one intensity quantization step.
    const flat = Math.abs(right - left) < 0.5 && Math.abs(values[1]) < 0.5 && Math.abs(values[last - 1]) < 0.5;
    const margin = r - l >= 4 && flat ? 0.5 : 0.025 * peak;
    const flanks = [];
    for (const sign of [-1, 1]) {
      const side = sign < 0 ? l : r;
      let n = 0, sum = 0, contrast = 0;
      for (let i = Math.ceil(side - 1.5); i <= side + 1.5; i++) {
        if (sign * (i - centre) <= 0 || values[i] < margin || values[i] > peak - margin) continue;
        n++; sum += i; contrast += sign * (values[i] - half);
        if (i > 0 && sign * (i - 1 - centre) > 0 && values[i - 1] >= margin && values[i - 1] <= peak - margin) {
          ss++; sd += sign * (values[i - 1] - values[i]);
        }
      }
      if (n) flanks.push({ position: sum / n, contrast: contrast / n });
    }
    if (flanks.length === 2 && ss && sd > 0.25 * peak * ss) {
      const fit = flanks.reduce((s, f) => s + f.position + f.contrast * ss / sd, 0) / 2;
      if (Math.abs(fit - centre) < 0.15) {
        centre = fit;
        if (repeatPhase && flat && r - l >= 4 && Math.abs(centre - radius + y - predicted) < 0.75) {
          const sensitivity = v * (flanks[0].contrast + flanks[1].contrast) / (2 * sy);
          repeatedFit ??= { peak, width: r - l, gradient: sd / ss, pairs: ss, sensitivity };
          if (repeatedFit.peak === peak && repeatedFit.gradient === sd / ss && repeatedFit.sensitivity === sensitivity) matching++;
        }
      }
    }
    // On a thin, parallel stroke every row samples the same pixel phase.
    // A single resolved slope should not displace a stable two-flank centroid
    // as strongly as independently sampled profiles on an oblique line.
    const shift = centre - radius + y - predicted;
    const thin = r - l < 4;
    const singleSoftFlank = ss === 1 && sd < peak / Math.SQRT2;
    const unresolved = !ss && (highlighted || (thin && Math.abs(shift) > 1 / 32));
    const ambiguous = repeatPhase && (unresolved || (thin && singleSoftFlank));
    const weight = ambiguous ? (highlighted && unresolved ? 0.5 : 1 / 3) : 1;
    if (Math.abs(shift) < 0.75) {
      profiles.push([(along - mid) / span, weight * shift]);
      stats.paper.push(raw[0], raw[1], raw[2], raw[last - 2], raw[last - 1], raw[last]);
      stats.ink.push(raw[radius]);
      stats.widths.push(r - l);
      stats.gradients.push(Math.max(values[lo + 1] - values[lo], values[hi - 1] - values[hi]));
    }
  }
  if (profiles.length < count * 0.65) return line;
  let offset = median(profiles.map(([, d]) => d)), slope = 0;
  for (let pass = 0; pass < 4; pass++) {
    const mad = median(profiles.map(([t, d]) => Math.abs(d - offset - slope * t)));
    if (mad > 0.2) return line;
    const cutoff = Math.max(0.06, 4 * mad);
    let total = 0, sx = 0, sy = 0, xx = 0, xy = 0;
    for (const [t, d] of profiles) {
      const weight = Math.max(0, 1 - ((d - offset - slope * t) / cutoff) ** 2) ** 2;
      total += weight; sx += weight * t; sy += weight * d; xx += weight * t * t; xy += weight * t * d;
    }
    if (total < count / 2 || xx * total - sx * sx < 0.02 * total * total) return line;
    slope = (xy * total - sx * sy) / (xx * total - sx * sx);
    offset = (sy - slope * sx) / total;
  }
  if (Math.abs(offset) + Math.abs(slope) / 2 > 0.5) return line;
  const noisyFit = fitNoisyStroke(stats, () => {
    // Extend the supported span toward the ends to better resolve tilt.
    const samples: [number, number, number][] = [];
    const n = Math.min(256, Math.floor(span * sx * 0.94));
    for (let j = 0; j < n; j++) {
      const profile = readProfile(j, n, 0.94);
      if (!profile) continue;
      const { along, y, predicted } = profile;
      for (let i = -radius; i <= radius; i++) samples.push([(along - mid) / span, y + i - predicted, raw[radius + i]]);
    }
    return samples;
  }, offset, slope);
  if (noisyFit) [offset, slope] = noisyFit;
  const normal = u - v * slope / (span * sy), norm = Math.hypot(normal, v);
  const intercept = (c + v * (offset - slope * mid / span) / sy) / norm;
  const refined = vertical ? [v / norm, normal / norm, intercept] : [normal / norm, v / norm, intercept];
  if (repeatedFit && matching >= count * 0.85) repeated.push({ ...repeatedFit, line: refined });
  return refined;
}

// Robust edge fit: bin stroke centres along each edge, then fit the inliers.
// Discard poor longitudinal support, off-angle marks and implausible corner shifts.
export function restoreCorners(ring: ImagePoint[], ink: Uint8Array, w: number, h: number, epsilon: number, band: number,
  visible: Uint8Array, signal: StrokeSignal, highlighted: boolean, grid: StrokeGrid, coarseSeed = false): ImagePoint[] {
  const sourceScale = Math.max(grid.scaleX, grid.scaleY);
  const repeated: RepeatedStroke[] = [];
  const lines = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const len = length(a, b);
    if (len < 12) return null;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    const samples: ImagePoint[] = [];
    const widths: number[] = [];
    const bins = Math.max(12, Math.min(30, Math.ceil(len / 7)));
    // A filtered highlighter can leave a wider interior contour than ink.
    const search = highlighted || coarseSeed ? band + 3 : band + 1;
    for (let j = 0; j < bins; j++) {
      const s = len * (0.12 + 0.76 * (j + 0.5) / bins);
      const x = a[0] + ux * s, y = a[1] + uy * s;
      const atInk = (d: number) => {
        const px = Math.round(x - uy * d), py = Math.round(y + ux * d);
        return px >= 0 && px < w && py >= 0 && py < h && ink[py * w + px] !== 0;
      };
      let nearest: number | undefined;
      for (let d = 0; d <= search && nearest === undefined; d++) {
        if (atInk(-d)) nearest = -d;
        else if (atInk(d)) nearest = d;
      }
      if (nearest === undefined) continue;
      // Find the two sides of one stroke. A run ending at the search limit
      // is incomplete evidence; its midpoint would depend on the contour side.
      const limit = Math.max(16, band * 3);
      let lo = nearest, hi = nearest;
      while (lo > -limit && atInk(lo - 1)) lo--;
      while (hi < limit && atInk(hi + 1)) hi++;
      if (lo === -limit || hi === limit) continue;
      let centre = (lo + hi) / 2;
      const read = (d: number) => signal(x - uy * d, y + ux * d, highlighted);
      const localLeft = read(lo - 1.5), localRight = read(hi + 1.5);
      const uneven = Math.abs(localLeft - localRight) > 1;
      const padding = highlighted || hi - lo >= 4 ? 3 : uneven ? 2.5 : 1.5;
      const from = lo - (atInk(lo - 2) ? 1 : padding), to = hi + (atInk(hi + 2) ? 1 : padding);
      const left = read(from), right = read(to);
      let weight = 0, moment = 0;
      // Sample both ends symmetrically. Native-resolution profiles need a
      // finer step than the detector grid, where a thin stroke may be one pixel.
      const samplesPerPixel = uneven ? 10 : highlighted ? 4 : 2;
      const steps = Math.ceil((to - from) * Math.min(32, samplesPerPixel * sourceScale));
      for (let k = 0; k <= steps; k++) {
        const d = from + (to - from) * k / steps;
        const background = highlighted || uneven ? left + (right - left) * (d - from) / (to - from) : Math.max(left, right);
        const strength = Math.max(0, read(d) - background);
        const quadratureWeight = k === 0 || k === steps ? 0.5 : 1;
        weight += strength * quadratureWeight;
        moment += strength * quadratureWeight * d;
      }
      if (weight * (to - from) / steps >= 6 && Math.abs(moment / weight - centre) <= 0.85) centre = moment / weight;
      samples.push([s, centre]);
      widths.push(hi - lo + 1);
    }
    if (samples.length < bins * 0.5 || samples[samples.length - 1][0] - samples[0][0] < len * 0.45) return null;
    const slopes = samples.flatMap(([s, d], i) => samples.slice(i + 1).filter(([t]) => t - s >= len * 0.22)
      .map(([t, e]) => (e - d) / (t - s)));
    if (!slopes.length) return null;
    const m = median(slopes);
    if (Math.abs(m) > 0.18) return null;
    const off = median(samples.map(([s, d]) => d - m * s));
    const residual = median(samples.map(([s, d]) => Math.abs(d - m * s - off)));
    if (residual > 1.8) return null;
    const cutoff = Math.max(0.35, Math.min(1.8, residual * 3));
    const inliers = samples.filter(([s, d]) => Math.abs(d - m * s - off) <= cutoff);
    if (inliers.length < bins * 0.5 || inliers[inliers.length - 1][0] - inliers[0][0] < len * 0.45) return null;
    // Downweight profiles far from the robust centreline, e.g. where a
    // speck or shadow deforms one side of the stroke without creating a gap.
    const noiseScale = Math.max(0.06, residual * 2);
    const weights = inliers.map(([s, d]) => 1 / (1 + ((d - m * s - off) / noiseScale) ** 2));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const s0 = inliers.reduce((sum, [s], i) => sum + s * weights[i], 0) / totalWeight;
    const d0 = inliers.reduce((sum, [, d], i) => sum + d * weights[i], 0) / totalWeight;
    let ss = 0, sd = 0, dd = 0;
    for (const [i, [s, d]] of inliers.entries()) {
      ss += weights[i] * (s - s0) ** 2;
      sd += weights[i] * (s - s0) * (d - d0);
      dd += weights[i] * (d - d0) ** 2;
    }
    // An exact majority on the robust line is stronger evidence than the
    // few noisy profiles at the ends of an otherwise uniform stroke.
    const exact = residual < 1e-9;
    const angle = exact ? Math.atan(m) : Math.atan2(2 * sd, ss - dd) / 2;
    const nx = -uy * Math.cos(angle) - ux * Math.sin(angle);
    const ny = ux * Math.cos(angle) - uy * Math.sin(angle);
    const intercept = exact ? off * Math.cos(angle) : -s0 * Math.sin(angle) + d0 * Math.cos(angle);
    const line = [nx, ny, nx * a[0] + ny * a[1] + intercept];
    return refineStroke(a, b, line, median(widths), grid, highlighted, repeated);
  });
  poolStrokeGradients(repeated);
  if (coarseSeed && lines.some((line) => !line)) return ring;
  function hasEvidence([ax, ay]: ImagePoint, [bx, by]: ImagePoint) {
    const n = Math.max(5, Math.ceil(Math.hypot(bx - ax, by - ay) / 3));
    let hits = 0;
    for (let i = 0; i <= n; i++) {
      const x = Math.round(ax + (bx - ax) * i / n), y = Math.round(ay + (by - ay) * i / n);
      hits += visible[y * w + x];
    }
    return hits >= 0.68 * (n + 1);
  }
  // A speck on the inside contour can split one continuous stroke into two
  // long segments. Intersecting near-parallel fits would leave the raw, inset
  // vertex in the measured outline. Propose a merge at matching joins, then
  // require agreement to a quarter source pixel over each observed segment.
  if (!coarseSeed && ring.length > 3 && lines.every((line) => line !== null)) {
    const keep = ring.map((_, i) => i).filter((i) => {
      const prev = (i + ring.length - 1) % ring.length;
      const a = lines[prev], b = lines[i];
      if (a[0] * b[0] + a[1] * b[1] < 0.99) return true;
      const [x, y] = ring[i];
      return Math.abs((a[0] - b[0]) * x + (a[1] - b[1]) * y - (a[2] - b[2])) * sourceScale > 0.25;
    });
    const merged = keep.map((i) => ring[i]);
    if (keep.length < ring.length && keep.length >= 3 && usableAutoRing(merged)) {
      const fit = restoreCorners(merged, ink, w, h, epsilon, band, visible, signal, highlighted, grid, true);
      if (fit !== merged && fit.length === keep.length && keep.every((from, i) => {
        const j = (i + 1) % keep.length, to = keep[j];
        if ((from + 1) % ring.length === to) return true;
        for (let k = from; k !== to; k = (k + 1) % ring.length) {
          const [nx, ny, c] = lines[k];
          for (const index of [k, (k + 1) % ring.length]) {
            const projection = projectPointToSegment(ring[index], fit[i], fit[j]);
            if (!projection || Math.abs(nx * projection.point[0] + ny * projection.point[1] - c) * sourceScale > 0.25) return false;
          }
        }
        return hasEvidence(fit[i], fit[j]);
      })) return fit;
    }
  }
  // Closing may bevel a true corner. Replace the short diagonal with the
  // intersection of its supported flanking lines, not by dropping an endpoint.
  for (let i = 0; i < ring.length && ring.length > 3; i++) {
    const j = (i + 1) % ring.length, prev = (i + ring.length - 1) % ring.length;
    const nextEdge = (i + 2) % ring.length;
    const a = lines[prev], b = lines[j];
    if (!a || !b) continue;
    const bevel = length(ring[i], ring[j]);
    if (bevel > Math.max(highlighted ? band * 4 : 9, epsilon * 4) ||
      bevel > (highlighted ? 0.45 : 0.3) * Math.min(length(ring[prev], ring[i]), length(ring[j], ring[nextEdge]))) continue;
    // A visible, deliberate chamfer is not a raster artifact.
    const chamfer = lines[i];
    const distinctLine = chamfer && [a, b].every(([nx, ny]) => Math.abs(nx * chamfer[1] - ny * chamfer[0]) > 0.15);
    if (bevel > 7 && (highlighted ? distinctLine : chamfer)) continue;
    const det = a[0] * b[1] - a[1] * b[0];
    if (Math.abs(det) < 0.42) continue;
    const p: ImagePoint = [(a[2] * b[1] - a[1] * b[2]) / det, (a[0] * b[2] - a[2] * b[0]) / det];
    if (p[0] < 0 || p[0] >= w || p[1] < 0 || p[1] >= h ||
      Math.max(length(p, ring[i]), length(p, ring[j])) > Math.max(band * (highlighted ? 3 : 2), bevel * 1.35) ||
      !hasEvidence(ring[i], p) || !hasEvidence(p, ring[j])) continue;
    const repaired = ring.flatMap((q, k) => k === i ? [p] : k === j ? [] : [q]);
    if (usableAutoRing(repaired) && Math.abs(computePixelArea(repaired) / computePixelArea(ring) - 1) <= 0.06) {
      return restoreCorners(repaired, ink, w, h, epsilon, band, visible, signal, highlighted, grid, coarseSeed);
    }
  }
  const next = ring.map((p, i): ImagePoint => {
    const a = lines[(i + ring.length - 1) % ring.length], b = lines[i];
    if (!a || !b) return p;
    const det = a[0] * b[1] - a[1] * b[0];
    if (Math.abs(det) < 0.14) return p;
    const x = (a[2] * b[1] - a[1] * b[2]) / det, y = (a[0] * b[2] - a[2] * b[0]) / det;
    const move = Math.hypot(x - p[0], y - p[1]);
    const nearby = move <= 0.4 * Math.min(length(p, ring[(i + ring.length - 1) % ring.length]), length(p, ring[(i + 1) % ring.length]));
    // Acute corners can be much further from the interior contour than the
    // stroke width. Check the two perpendicular shifts as well as edge length.
    const limit = Math.max(band * 1.5, epsilon * 2.5);
    const offset = Math.max(...[a, b].map(([nx, ny, c]) => Math.abs(nx * p[0] + ny * p[1] - c)));
    const corner: ImagePoint = [x, y];
    if (x < 0 || x >= w || y < 0 || y >= h || !nearby || offset > (coarseSeed ? Math.max(limit, band + 3) : limit)) return p;
    if (!highlighted && move > limit) {
      // At an acute angle, a small normal offset causes a much larger
      // intersection shift. Require visible ink on both extended sides.
      const previous = ring[(i + ring.length - 1) % ring.length], following = ring[(i + 1) % ring.length];
      if (![previous, following].every(([u, v]) => {
        const fraction = Math.min(0.5, (move + 2) / Math.hypot(u - x, v - y));
        return hasEvidence(corner, [x + (u - x) * fraction, y + (v - y) * fraction]);
      })) return p;
    }
    return corner;
  });
  if (coarseSeed && next.some((point, i) => point === ring[i])) return ring;
  // Fitting moves the boundary from the inside of the ink to its centre.
  // Bound the expected change by stroke width and perimeter, not only area.
  const allowedChange = Math.min(computePixelArea(ring) * 0.28, perimeter(ring) * band * (highlighted ? 2 : 1.5));
  return usableAutoRing(next) && Math.abs(computePixelArea(next) - computePixelArea(ring)) <= allowedChange ? next : ring;
}
