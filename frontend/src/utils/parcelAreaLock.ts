import { bounds, computePixelArea, isPolygonValid, type ImagePoint } from "./digitizingGeometry";
import { createSnapGeometryCheck, createSnapIndex, sharedVertexIndices } from "./polygonSnapping";

export const AREA_LOCK_TOLERANCE_M2 = 0.01;
// Adjust free vertices locally; never drag a boundary far from the digitized image.
const MAX_DISPLACEMENT_FRACTION = 0.15;
const MAX_ITERATIONS = 8;

type Parcel = { id: number; pixel_points: ImagePoint[]; pixel_area: number };
type AreaTargets = Record<number, number>;

export function areaLockError(points: ImagePoint[], scale: number, target: number): number {
  return computePixelArea(points) * scale ** 2 - target;
}

function signedArea(points: ImagePoint[]) {
  const [x, y] = points[0];
  let sum = 0;
  for (let i = 1; i + 1 < points.length; i++) {
    const [ax, ay] = points[i], [bx, by] = points[i + 1];
    sum += (ax - x) * (by - y) - (ay - y) * (bx - x);
  }
  return sum / 2;
}

/** Fit targets using bounded, area-gradient steps on free vertices only.
 * A failed fit never replaces a ring with a partial result.
 */
export function fitLockedAreas<T extends Parcel>(parcels: T[], targets: AreaTargets, scale: number,
  width: number, height: number, tolerance = AREA_LOCK_TOLERANCE_M2): T[] {
  let result = parcels;
  let index: ReturnType<typeof createSnapIndex> | undefined;
  for (const parcel of parcels) {
    const target = targets[parcel.id];
    const before = parcel.pixel_points;
    if (!(target > 0) || Math.abs(areaLockError(before, scale, target)) <= tolerance || !isPolygonValid(before)) continue;
    index ??= createSnapIndex(result);
    const frozen = sharedVertexIndices(index, before, parcel.id);
    if (frozen.size === before.length) continue;
    const keepsTopology = createSnapGeometryCheck(index, before, parcel.id);
    const [x1, y1, x2, y2] = bounds(before);
    const maxDistance = Math.hypot(x2 - x1, y2 - y1) * MAX_DISPLACEMENT_FRACTION;
    const targetSigned = Math.sign(signedArea(before)) * target / scale ** 2;
    if (!Number.isFinite(targetSigned)) continue;
    let points = before;
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      const currentArea = signedArea(points);
      const residual = targetSigned - currentArea;
      const direction = points.map((_, j): ImagePoint => {
        if (frozen.has(j)) return [0, 0];
        const a = points[(j + points.length - 1) % points.length], b = points[(j + 1) % points.length];
        return [(b[1] - a[1]) / 2, (a[0] - b[0]) / 2];
      });
      const norm = direction.reduce((n, [x, y]) => n + x * x + y * y, 0);
      if (!norm) break;
      let improved = false;
      for (const fraction of [1, 0.5, 0.25, 0.125]) {
        const step = fraction * residual / norm;
        const next = points.map((p, j): ImagePoint => {
          if (frozen.has(j)) return p;
          const [x, y] = p;
          return [Math.max(0, Math.min(width, x + step * direction[j][0])),
            Math.max(0, Math.min(height, y + step * direction[j][1]))];
        });
        if (next.some(([x, y], j) => Math.hypot(x - before[j][0], y - before[j][1]) > maxDistance)) continue;
        const area = signedArea(next);
        if (Math.sign(area) !== Math.sign(targetSigned) || Math.abs(targetSigned - area) >= Math.abs(residual) ||
            !isPolygonValid(next) || !keepsTopology(next)) continue;
        points = next;
        improved = true;
        break;
      }
      if (!improved || Math.abs(areaLockError(points, scale, target)) <= tolerance) break;
    }
    if (points !== before && Math.abs(areaLockError(points, scale, target)) <= tolerance) {
      result = result.map((p) => p.id === parcel.id ? { ...p, pixel_points: points, pixel_area: computePixelArea(points) } : p);
      index = undefined;
    }
  }
  return result;
}
