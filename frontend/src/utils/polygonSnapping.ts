import { geojsonRbush, lineString, point, polygon } from "@turf/turf";
import {
  bounds, isPolygonValid, openRing, polygonIntersectionArea, projectPointToSegment, type ImagePoint,
} from "./digitizingGeometry";

type Parcel = { id: number; pixel_points: ImagePoint[] };
type Segment = [ImagePoint, ImagePoint];
export type SnapIndicator = { points: ImagePoint[]; edge?: Segment; markers?: ImagePoint[] };
type SnapOption = SnapIndicator & { distance: number };
type AcceptPoint = (point: ImagePoint) => boolean;
type AcceptEdge = (endpoints: Segment) => boolean;

const MIN_CONTACT = 1e-7;
const MAX_ANGLE_SINE = Math.sin(12 * Math.PI / 180);
const distance = (a: ImagePoint, b: ImagePoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const near = (points: ImagePoint[], radius: number): ReturnType<typeof bounds> => {
  const [x1, y1, x2, y2] = bounds(points);
  return [x1 - radius, y1 - radius, x2 + radius, y2 + radius];
};
const nearestFirst = (a: SnapOption, b: SnapOption) => a.distance - b.distance;
const boxesOverlap = ([x1, y1, x2, y2]: number[], [a, b, c, d]: number[]) => x1 < c && x2 > a && y1 < d && y2 > b;

function contactOn([a, b]: Segment, [c, d]: Segment) {
  const length = distance(a, b);
  if (length <= MIN_CONTACT) return null;
  const ux = (b[0] - a[0]) / length, uy = (b[1] - a[1]) / length;
  const offset = ([x, y]: ImagePoint) => (x - a[0]) * uy - (y - a[1]) * ux;
  if (Math.abs(offset(c)) > MIN_CONTACT || Math.abs(offset(d)) > MIN_CONTACT) return null;
  const along = ([x, y]: ImagePoint) => (x - a[0]) * ux + (y - a[1]) * uy;
  const [t0, t1] = [along(c), along(d)];
  const start = Math.max(0, Math.min(t0, t1));
  const end = Math.min(length, Math.max(t0, t1));
  const at = (t: number): ImagePoint => [a[0] + t * ux, a[1] + t * uy];
  return end - start > MIN_CONTACT ? { start, end, segment: [at(start), at(end)] as Segment } : null;
}

function preservesContact(contact: Segment, nextEdges: Segment[]) {
  const intervals = nextEdges.flatMap((edge) => contactOn(contact, edge) ?? []).sort((a, b) => a.start - b.start);
  let covered = 0;
  for (const interval of intervals) {
    if (interval.start > covered + MIN_CONTACT) break;
    covered = Math.max(covered, interval.end);
  }
  return covered >= distance(...contact) - MIN_CONTACT;
}

// Check only changed edges. Existing shared spans should not be pulled away by a snap to another parcel.
function preservesSharedBorders(index: SnapIndex, before: ImagePoint[], excludeId: number | null, repairOvershoot: boolean) {
  const cached = new Map<number, Segment[]>();
  return (after: ImagePoint[]) => {
    const next: Segment[] = after.map((p, i) => [p, after[(i + 1) % after.length]]);
    const nextByStart = new Map(next);
    return before.every((a, i) => {
      const b = before[(i + 1) % before.length];
      if (nextByStart.get(a) === b) return true;
      let contacts = cached.get(i);
      if (!contacts) {
        contacts = index.edges.search(near([a, b], MIN_CONTACT)).features.flatMap(({ properties: { id, segment } }) => {
          // Detector rings have the same winding. Parallel, same-direction
          // collinear spans in an overlap are overshoots, not shared borders.
          const [p, q] = segment;
          if (repairOvershoot && (q[0] - p[0]) * (b[0] - a[0]) + (q[1] - p[1]) * (b[1] - a[1]) > 0) return [];
          const overlap = id !== excludeId ? contactOn([a, b], segment) : null;
          return overlap ? [overlap.segment] : [];
        });
        cached.set(i, contacts);
      }
      return contacts.every((contact) => preservesContact(contact, next));
    });
  };
}

export function createSnapIndex(parcels: Parcel[]) {
  const rings = parcels.flatMap(({ id, pixel_points }) => {
    const ring = openRing(pixel_points);
    return isPolygonValid(ring) ? [{ id, ring }] : [];
  });
  const vertices = rings.flatMap(({ id, ring }) => ring.map((p) => point(p, { id, p })));
  const edges = rings.flatMap(({ id, ring }) => ring.map((a, i) => {
    const segment: Segment = [a, ring[(i + 1) % ring.length]];
    return lineString(segment, { id, segment });
  }));
  const polygons = rings.map(({ id, ring }) => polygon([[...ring, ring[0]]], { id }));
  return {
    vertices: geojsonRbush<ReturnType<typeof point>["geometry"], { id: number; p: ImagePoint }>().load(vertices),
    edges: geojsonRbush<ReturnType<typeof lineString>["geometry"], { id: number; segment: Segment }>().load(edges),
    polygons: geojsonRbush<ReturnType<typeof polygon>["geometry"], { id: number }>().load(polygons),
  };
}

type SnapIndex = ReturnType<typeof createSnapIndex>;

function pointOnSegment(p: ImagePoint, segment: Segment) {
  const hit = projectPointToSegment(p, ...segment);
  return hit !== null && hit.distance <= MIN_CONTACT;
}

/** Freeze contact vertices; a junction inside a side also freezes that side's endpoints. */
export function sharedVertexIndices(index: SnapIndex, ring: ImagePoint[], id: number) {
  const shared = new Set<number>();
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    const edge: Segment = [ring[i], ring[j]];
    for (const { properties: { id: other, segment } } of index.edges.search(near(edge, MIN_CONTACT)).features) {
      if (other === id) continue;
      if (pointOnSegment(edge[0], segment)) shared.add(i);
      if (pointOnSegment(edge[1], segment)) shared.add(j);
      if (segment.some((p) => pointOnSegment(p, edge) && edge.every((v) => distance(p, v) > MIN_CONTACT))) {
        shared.add(i);
        shared.add(j);
      }
    }
  }
  return shared;
}

function sharedPointContacts(index: SnapIndex, ring: ImagePoint[], excludeId: number | null) {
  const contacts = new Set<ImagePoint>();
  for (let i = 0; i < ring.length; i++) {
    const edge: Segment = [ring[i], ring[(i + 1) % ring.length]];
    for (const { properties: { id, segment } } of index.edges.search(near(edge, MIN_CONTACT)).features) {
      if (id === excludeId) continue;
      for (const p of edge) if (pointOnSegment(p, segment)) contacts.add(p);
      for (const p of segment) if (pointOnSegment(p, edge)) contacts.add(p);
    }
  }
  return (after: ImagePoint[]) => [...contacts].every((p) =>
    after.some((a, i) => pointOnSegment(p, [a, after[(i + 1) % after.length]])));
}

function nearbyVertices(index: SnapIndex, at: ImagePoint, radius: number, excludeId: number | null) {
  return index.vertices.search(near([at], radius)).features.flatMap(({ properties: { id, p } }) => {
    const d = distance(at, p);
    return id !== excludeId && d <= radius ? [{ p, d }] : [];
  });
}

export function snapPoint(index: SnapIndex, at: ImagePoint, radius: number, excludeId: number | null, accept: AcceptPoint): SnapIndicator | null {
  for (const { p } of nearbyVertices(index, at, radius, excludeId).sort((a, b) => a.d - b.d)) {
    if (accept(p)) return { points: [p] };
  }
  const projections = index.edges.search(near([at], radius)).features.flatMap(({ properties: { id, segment } }) => {
    if (id === excludeId) return [];
    const hit = projectPointToSegment(at, ...segment);
    return hit && hit.distance <= radius ? [{ points: [hit.point], edge: segment, distance: hit.distance }] : [];
  });
  return projections.sort(nearestFirst).find((option) => accept(option.points[0])) ?? null;
}

export function snapEdge(index: SnapIndex, raw: Segment, radius: number, excludeId: number | null, accept: AcceptEdge): SnapIndicator | null {
  const [a, b] = raw;
  const length = distance(a, b);
  if (!length) return null;
  const vertices = raw.map((p) => nearbyVertices(index, p, radius, excludeId));
  const anchored: SnapOption[] = [];
  const aligned: SnapOption[] = [];
  for (const { properties: { id, segment } } of index.edges.search(near(raw, radius)).features) {
    if (id === excludeId) continue;
    const [p, q] = segment;
    const targetLength = distance(p, q);
    const ux = (q[0] - p[0]) / targetLength;
    const uy = (q[1] - p[1]) / targetLength;
    if (Math.abs((b[0] - a[0]) * uy - (b[1] - a[1]) * ux) > length * MAX_ANGLE_SINE) continue;
    const along = ([x, y]: ImagePoint) => (x - p[0]) * ux + (y - p[1]) * uy;
    const at = (t: number): ImagePoint => t === 0 ? p : t === targetLength ? q : [p[0] + t * ux, p[1] + t * uy];
    const aAlong = along(a), bAlong = along(b);
    const signedLength = bAlong >= aAlong ? length : -length;
    const center = (aAlong + bAlong) / 2;
    function add(options: SnapOption[], t0: number, t1: number) {
      // Keep length; endpoints may extend past the target, but the segments must share a span.
      const start = Math.max(Math.min(t0, t1), 0);
      const end = Math.min(Math.max(t0, t1), targetLength);
      if (end - start <= MIN_CONTACT) return;
      const points: Segment = [at(t0), at(t1)];
      const d = Math.max(distance(a, points[0]), distance(b, points[1]));
      if (d <= radius) options.push({ points, edge: segment, markers: [at(start), at(end)], distance: d });
    }
    add(aligned, center - signedLength / 2, center + signedLength / 2);
    for (const t of [0, targetLength]) {
      if (distance(a, at(t)) <= radius) add(anchored, t, t + signedLength);
      if (distance(b, at(t)) <= radius) add(anchored, t - signedLength, t);
    }
  }
  const translated = vertices.flatMap((nearby, i) => nearby.map(({ p, d }) => {
    const dx = p[0] - raw[i][0], dy = p[1] - raw[i][1];
    const points: Segment = i === 0 ? [p, [b[0] + dx, b[1] + dy]] : [[a[0] + dx, a[1] + dy], p];
    return { points, distance: d };
  }));
  for (const options of [anchored, translated, aligned]) {
    const match = options.sort(nearestFirst).find(({ points }) => accept([points[0], points[1]]));
    if (match) return match;
  }
  return null;
}

/** Reject snaps that open shared borders or introduce or increase overlap. */
export function createSnapGeometryCheck(index: SnapIndex, original: ImagePoint[], excludeId: number | null,
  { preservePointContacts = true, repairOvershoot = false } = {}) {
  const preserveBorders = preservesSharedBorders(index, original, excludeId, repairOvershoot);
  let preservePoints: ReturnType<typeof sharedPointContacts> | undefined;
  const before = isPolygonValid(original) ? polygon([[...original, original[0]]]) : null;
  const originalBox = before ? bounds(original) : null;
  const cached = new Map<number, number>();
  return (next: ImagePoint[]) => {
    if (!preserveBorders(next) || (preservePointContacts && !(preservePoints ??= sharedPointContacts(index, original, excludeId))(next))) return false;
    const box = bounds(next);
    const neighbors = index.polygons.search(box).features.filter(({ properties, bbox }) =>
      properties.id !== excludeId && (!bbox || boxesOverlap(box, bbox)));
    if (!neighbors.length) return true;
    const after = polygon([[...next, next[0]]]);
    try {
      return neighbors.every((target) => {
        // A clean snap needs no intersection of the *old* pair. Near-coincident
        // unsnapped strokes can make polygon clipping of that pair singular.
        const overlap = polygonIntersectionArea(after, target);
        if (overlap <= 1e-6) return true;
        const id = target.properties.id;
        let previous = cached.get(id);
        if (previous === undefined) {
          const b = target.bbox;
          previous = before && originalBox && (!b || boxesOverlap(originalBox, b)) ? polygonIntersectionArea(before, target) : 0;
          cached.set(id, previous);
        }
        return overlap <= previous + 1e-6;
      });
    } catch {
      // If clipping cannot establish that this edit is safe, skip the snap.
      return false;
    }
  };
}
