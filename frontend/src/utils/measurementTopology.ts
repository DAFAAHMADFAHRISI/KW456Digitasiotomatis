import { booleanPointInPolygon, geojsonRbush, point, polygon } from "@turf/turf";
import { Matrix, solve } from "ml-matrix";
import { bounds, isPolygonValid, projectPointToSegment, segmentsIntersect, signedPixelArea, type ImagePoint } from "./digitizingGeometry";

export type XY = [number, number];
export type SourceParcel = { id: number; pixel_points: ImagePoint[]; confidence_score?: number };
export type Face = {
  id: number; corners: number[]; nodes: number[]; starts: number[]; sign: number; quality: number;
};
export type Junction = { a: number; b: number; node: number; t: number };
export type Mesh = { pixels: ImagePoint[]; faces: Face[]; junctions: Junction[] };

// Only floating point coincidence, never the screen's snapping radius. The
// detector/editor has already decided which strokes represent a common line.
const EPS = 1e-7;
const near = (points: XY[]): ReturnType<typeof bounds> => {
  const [x, y, u, v] = bounds(points);
  return [x - EPS, y - EPS, u + EPS, v + EPS];
};
export const distance = (p: XY, q: XY) => Math.hypot(p[0] - q[0], p[1] - q[1]);
export const edgeKey = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`;

/** Nodes are unique within a snapshot. `starts[i]` maps editor side i to
 * the start of its chain of shared segments, including T intersections. */
export function buildMesh(parcels: SourceParcel[]): Mesh {
  const pixels: ImagePoint[] = [], junctions: Junction[] = [];
  const vertices = geojsonRbush<ReturnType<typeof point>["geometry"], { node: number }>();
  const seen = new Set<number>();
  const faces: Face[] = parcels.map(({ id, pixel_points, confidence_score }) => {
    if (!Number.isSafeInteger(id) || id < 1 || seen.has(id) || !isPolygonValid(pixel_points)) {
      throw new Error(`Geometri atau ID K${id} tidak valid.`);
    }
    seen.add(id);
    const corners = pixel_points.map((p) => {
      for (const { properties: { node } } of vertices.search(near([p])).features) {
        if (distance(p, pixels[node]) <= EPS) return node;
      }
      const node = pixels.push(p) - 1;
      vertices.insert(point(p, { node }));
      return node;
    });
    return { id, corners, nodes: [], starts: [], sign: -Math.sign(signedPixelArea(pixel_points)),
      quality: Math.max(Number.EPSILON, Math.min(1, confidence_score ?? 1)) };
  });
  for (const { corners, starts, nodes } of faces) {
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % corners.length];
      const length = distance(pixels[a], pixels[b]);
      starts.push(nodes.length);
      nodes.push(a);
      const interior: Junction[] = [];
      for (const { properties: { node } } of vertices.search(near([pixels[a], pixels[b]])).features) {
        if (a === node || b === node) continue;
        const hit = projectPointToSegment(pixels[node], pixels[a], pixels[b]);
        if (hit && hit.distance <= EPS) interior.push({ a, b, node, t: distance(pixels[a], hit.point) / length });
      }
      for (const junction of interior.sort((x, y) => x.t - y.t)) {
        nodes.push(junction.node);
        junctions.push(junction);
      }
    });
  }
  return { pixels, faces, junctions };
}

/** Validate a planar subdivision, not just each ring. All legal contacts
 * must already have common node IDs. Also reject nested/identical faces. */
export function checkTopology(faces: Face[], xy: XY[]): void {
  const shapes = geojsonRbush<ReturnType<typeof polygon>["geometry"], { face: Face }>();
  for (const face of faces) {
    const { id, nodes, sign } = face;
    const ring = nodes.map((n) => xy[n]);
    if (!isPolygonValid(ring, 1e-12) || sign * signedPixelArea(ring) <= 0) {
      throw new Error(`K${id}: poligon terbalik, terpotong, atau berimpit.`);
    }
    // A junction may slide along the host edge, but never past an endpoint.
    face.starts.forEach((start, i) => {
      const end = face.starts[i + 1] ?? nodes.length;
      const a = ring[start], b = ring[end % nodes.length];
      let last = 0;
      for (let j = start + 1; j < end; j++) {
        const t = (ring[j][0] - a[0]) * (b[0] - a[0]) + (ring[j][1] - a[1]) * (b[1] - a[1]);
        if (t <= last || t >= distance(a, b) ** 2 || (projectPointToSegment(ring[j], a, b)?.distance ?? Infinity) > EPS) {
          throw new Error(`K${id}: urutan atau kelurusan batas bersama berubah.`);
        }
        last = t;
      }
    });
    const shape = polygon([[...ring, ring[0]]], { face });
    for (const neighbor of shapes.search(near(ring)).features) {
      const other = neighbor.properties.face;
      const conflict = () => { throw new Error(`K${id} dan K${other.id}: tumpang tindih atau kontak baru. Periksa batas bersama.`); };
      // An inscribed face can overlap even with every corner on the other
      // boundary, without any proper segment crossing or vertex inside.
      function checkInterior(source: number[], target: number[], outline: typeof shape) {
        for (const [i, a] of source.entries()) {
          if (!target.includes(a)) {
            if (booleanPointInPolygon(xy[a], outline)) conflict();
            continue;
          }
          const b = source[(i + 1) % source.length], j = target.indexOf(b);
          if (j < 0 || target[(j + 1) % target.length] === a || target[(j + target.length - 1) % target.length] === a) continue;
          if (booleanPointInPolygon([(xy[a][0] + xy[b][0]) / 2, (xy[a][1] + xy[b][1]) / 2], outline)) conflict();
        }
      }
      checkInterior(nodes, other.nodes, neighbor);
      checkInterior(other.nodes, nodes, shape);
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i], b = nodes[(i + 1) % nodes.length];
        for (let j = 0; j < other.nodes.length; j++) {
          const c = other.nodes[j], d = other.nodes[(j + 1) % other.nodes.length];
          if ((a === c && b === d) || (a === d && b === c)) {
            if ((a === c) === (sign === other.sign)) conflict();
          } else if (a !== c && a !== d && b !== c && b !== d && segmentsIntersect(xy[a], xy[b], xy[c], xy[d])) conflict();
        }
      }
    }
    shapes.insert(shape);
  }
}

/** Apply an explicit editor drag to every occurrence of a shared corner.
 * This is the only place (besides user drawing) that modifies image rings. */
export function moveSharedCorners(mesh: Mesh, id: number, next: ImagePoint[]): Map<number, ImagePoint[]> {
  const active = mesh.faces.find((f) => f.id === id)!;
  const pixels = mesh.pixels.slice();
  const dragged = new Set<number>();
  active.corners.forEach((node, i) => {
    if (distance(next[i], pixels[node]) > EPS) {
      dragged.add(node);
      pixels[node] = next[i];
    }
  });
  // Staggered T junctions can depend on each other. Solve their displacements
  // together, not in parcel order. Only the downstream junctions participate.
  const children = new Map<number, Junction[]>();
  for (const j of mesh.junctions) for (const end of [j.a, j.b]) {
    if (!children.has(end)) children.set(end, []);
    children.get(end)!.push(j);
  }
  const queue = [...dragged], index = new Map<number, number>(), rows: Junction[] = [];
  for (const end of queue) for (const j of children.get(end) ?? []) {
    if (dragged.has(j.node) || index.has(j.node)) continue;
    index.set(j.node, rows.length);
    rows.push(j);
    queue.push(j.node);
  }
  if (rows.length) {
    const coefficients = Matrix.eye(rows.length), displacement = Matrix.zeros(rows.length, 2);
    rows.forEach(({ a, b, t }, i) => {
      for (const [end, weight] of [[a, 1 - t], [b, t]]) {
        const k = index.get(end);
        if (k !== undefined) coefficients.set(i, k, -weight);
        else for (const axis of [0, 1]) displacement.set(i, axis, displacement.get(i, axis) +
          weight * (pixels[end][axis] - mesh.pixels[end][axis]));
      }
    });
    const delta = solve(coefficients, displacement);
    rows.forEach(({ node }, i) => { pixels[node] = [pixels[node][0] + delta.get(i, 0), pixels[node][1] + delta.get(i, 1)]; });
  }
  for (const face of mesh.faces) {
    for (const [i, start] of face.starts.entries()) {
      const end = face.starts[i + 1] ?? face.nodes.length;
      if (end === start + 1) continue;
      const a = pixels[face.nodes[start]], b = pixels[face.nodes[end % face.nodes.length]];
      let last = 0;
      for (let j = start + 1; j < end; j++) {
        const p = pixels[face.nodes[j]], along = distance(a, p);
        if (along <= last + EPS || along >= distance(a, b) - EPS || (projectPointToSegment(p, a, b)?.distance ?? Infinity) > EPS) {
          throw new Error("Simpang batas harus tetap berurutan pada sisi bersama. Geser sisi induknya.");
        }
        last = along;
      }
    }
  }
  return new Map(mesh.faces.map((face) => [face.id, face.corners.map((n) => pixels[n])]));
}
