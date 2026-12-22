import { booleanPointInPolygon, centerOfMass, featureCollection, intersect, polygon } from "@turf/turf";

export type ImagePoint = [number, number];

export const DIGITIZING = {
  snapPx: 10,
  vertexPx: 3.5,
  hitPx: 12,
  hitRangePx: [6, 24],
  midpointPx: 3,
  strokePx: 1.1,
  selectedStrokePx: 1.5,
  snapMarkerPx: 7,
  clickSlopPx: 5,
  minZoom: 1,
  maxZoom: 8,
  zoomStep: 1.25,
  duplicateIoU: 0.85,
  historyLimit: 30,
} as const;

const EPSILON = 1e-8;
const cross = (a: ImagePoint, b: ImagePoint, c: ImagePoint) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

export function samePoint(a: ImagePoint, b: ImagePoint) {
  return a[0] === b[0] && a[1] === b[1];
}

export function openRing(points: ImagePoint[]) {
  return points.length > 1 && samePoint(points[0], points[points.length - 1])
    ? points.slice(0, -1)
    : points;
}

export function signedPixelArea(points: ImagePoint[]): number {
  // Translate before taking products, then compensate the sum for long/concave rings.
  let sum = 0, correction = 0;
  for (let i = 1; i + 1 < points.length; i++) {
    const term = cross(points[0], points[i], points[i + 1]) - correction;
    const next = sum + term;
    correction = (next - sum) - term;
    sum = next;
  }
  return sum / 2;
}

export function computePixelArea(points: ImagePoint[]): number {
  return Math.abs(signedPixelArea(points));
}

export function computeCalibratedArea(points: ImagePoint[], areaFactor: number): number {
  return computePixelArea(points) * areaFactor;
}

export function segmentsIntersect(a: ImagePoint, b: ImagePoint, c: ImagePoint, d: ImagePoint) {
  const direction = (x: number) => x > EPSILON ? 1 : x < -EPSILON ? -1 : 0;
  const inBounds = (p: ImagePoint, q: ImagePoint, r: ImagePoint) =>
    r.every((v, i) => v >= Math.min(p[i], q[i]) - EPSILON && v <= Math.max(p[i], q[i]) + EPSILON);
  const [ac, ad, ca, cb] = [cross(a, b, c), cross(a, b, d), cross(c, d, a), cross(c, d, b)].map(direction);
  return (ac * ad < 0 && ca * cb < 0) ||
    (ac === 0 && inBounds(a, b, c)) || (ad === 0 && inBounds(a, b, d)) ||
    (ca === 0 && inBounds(c, d, a)) || (cb === 0 && inBounds(c, d, b));
}

function backtracks(a: ImagePoint, b: ImagePoint, c: ImagePoint) {
  return Math.abs(cross(a, b, c)) <= EPSILON &&
    (a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1]) > 0;
}

export function isPolygonValid(points: ImagePoint[], minArea = 1) {
  const n = points.length;
  if (n < 3 || points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return false;
  const area = computePixelArea(points);
  if (!Number.isFinite(area) || area < minArea) return false;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (samePoint(a, b) || backtracks(a, b, points[(i + 2) % n])) return false;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersect(a, b, points[j], points[(j + 1) % n])) return false;
    }
  }
  return true;
}

export function canAppendVertex(points: ImagePoint[], next: ImagePoint) {
  if (points.some((p) => samePoint(p, next))) return false;
  if (points.length < 2) return true;
  const last = points[points.length - 1];
  if (backtracks(points[points.length - 2], last, next)) return false;
  for (let i = 0; i + 2 < points.length; i++) {
    if (segmentsIntersect(points[i], points[i + 1], last, next)) return false;
  }
  return true;
}

export function nearestVertex(points: ImagePoint[], target: ImagePoint, distanceInImage: number) {
  let index = -1;
  let min = distanceInImage ** 2;
  for (let i = 0; i < points.length; i++) {
    const distance = (points[i][0] - target[0]) ** 2 + (points[i][1] - target[1]) ** 2;
    if (distance < min || (distance === min && index === -1)) {
      index = i;
      min = distance;
    }
  }
  return index;
}

export function projectPointToSegment([x, y]: ImagePoint, a: ImagePoint, b: ImagePoint) {
  const [ax, ay] = a;
  const dx = b[0] - ax;
  const dy = b[1] - ay;
  const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return null;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared));
  const point: ImagePoint = t === 0 ? a : t === 1 ? b : [ax + t * dx, ay + t * dy];
  return { point, distance: Math.hypot(x - point[0], y - point[1]) };
}

export function closestEdge(points: ImagePoint[], target: ImagePoint) {
  let best: { index: number; point: ImagePoint; distance: number } | null = null;
  for (let i = 0; i < points.length; i++) {
    const hit = projectPointToSegment(target, points[i], points[(i + 1) % points.length]);
    if (hit && (!best || hit.distance < best.distance)) best = { ...hit, index: i + 1 };
  }
  return best;
}

export function bounds(points: ImagePoint[]): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

export function polygonLabelPoint(points: ImagePoint[]): ImagePoint | null {
  const ring = openRing(points);
  if (ring.length < 3 || !computePixelArea(ring)) return null;
  const shape = polygon([[...ring, ring[0]]]);
  const center = centerOfMass(shape).geometry.coordinates as ImagePoint;
  if (booleanPointInPolygon(center, shape, { ignoreBoundary: true })) return center;

  // A concave parcel's centroid can be outside. Look for an interior span
  // with enough clearance for the label, starting near the middle.
  const [, minY, , maxY] = bounds(ring);
  let best: ImagePoint | null = null;
  let clearance = 0;
  for (const fraction of [0.5, 0.375, 0.625, 0.25, 0.75, 0.125, 0.875]) {
    const y = minY + fraction * (maxY - minY);
    const crossings: number[] = [];
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[(i + 1) % ring.length];
      if ((ay > y) !== (by > y)) crossings.push(ax + (y - ay) * (bx - ax) / (by - ay));
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const point: ImagePoint = [(crossings[i] + crossings[i + 1]) / 2, y];
      const distance = closestEdge(ring, point)?.distance ?? 0;
      if (distance > clearance && booleanPointInPolygon(point, shape, { ignoreBoundary: true })) {
        best = point;
        clearance = distance;
      }
    }
  }
  return best;
}

export function isDuplicateParcel(points: ImagePoint[], other: ImagePoint[]) {
  points = openRing(points);
  other = openRing(other);
  const area = computePixelArea(points);
  const otherArea = computePixelArea(other);
  if (!area || !otherArea || Math.min(area, otherArea) / Math.max(area, otherArea) < DIGITIZING.duplicateIoU) return false;
  const [x1, y1, x2, y2] = bounds(points);
  const [u1, v1, u2, v2] = bounds(other);
  if (x2 <= u1 || u2 <= x1 || y2 <= v1 || v2 <= y1) return false;
  if (!isPolygonValid(other)) return false;
  try {
    const overlap = polygonIntersectionArea(polygon([[...points, points[0]]]), polygon([[...other, other[0]]]));
    return overlap / (area + otherArea - overlap) >= DIGITIZING.duplicateIoU;
  } catch {
    return false;
  }
}

export function polygonIntersectionArea(a: ReturnType<typeof polygon>, b: ReturnType<typeof polygon>) {
  const overlap = intersect(featureCollection([a, b]));
  if (!overlap) return 0;
  const geometry = overlap.geometry;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.reduce((sum, rings) => sum + rings.reduce((area, ring, index) =>
    area + (index ? -1 : 1) * computePixelArea(ring as ImagePoint[]), 0), 0);
}
