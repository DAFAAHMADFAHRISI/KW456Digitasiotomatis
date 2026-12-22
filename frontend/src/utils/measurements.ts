import { computePixelArea, type ImagePoint } from "./digitizingGeometry";
import { computeEdgePixelLengths } from "./geospatialCalc";
import { checkTopology, distance, edgeKey, type Mesh, type XY } from "./measurementTopology";
import { adjustNetwork, type Observation, type Residual } from "./networkAdjustment";
import type { BatchExportPayload, ExportParcel } from "../types/geospatial";

export type MeasurementSettings = {
  areas: Record<number, number>;
  locks: Record<number, number>;
  calibration: { parcelId: number | null; areaFactor: number } | null;
  observations: Observation[];
  mapScale?: number;
};
export type MeasuredParcel = {
  id: number; points: XY[]; nodes: number[]; starts: number[]; area: number; lengths: number[];
  baseline: XY[]; baselineArea: number; method: string; sources: string[]; verifiedSides: boolean[];
};
export type Measurement = {
  parcels: Map<number, MeasuredParcel>; scale: number; areaFactor: number; origin: XY;
  source: string; residuals: Residual[]; iterations: number; hasControlPair: boolean;
  controlPoints: NonNullable<BatchExportPayload["control_points"]>;
};
export const EMPTY_SETTINGS: MeasurementSettings = { areas: {}, locks: {}, calibration: null, observations: [] };
export const DEFAULT_SCALE = 0.25;
export const involves = (ref: Observation, id: number) => ref.parcel === id || ("other" in ref && ref.other === id);

export function exportMeasurement(parcel: MeasuredParcel, constrained: boolean): ExportParcel["measurement"] {
  const { points, nodes, starts, lengths, area, method, sources } = parcel;
  return { points, nodes, starts, lengths, area, method, sources, constrained };
}

/** A calibration is always rebuilt from source pixels. Neither a previous
 * solution nor a rounded display value is an input to the next solve. */
export function measure(mesh: Mesh, settings: MeasurementSettings, reference: ImagePoint, anchor?: XY): Measurement {
  const { faces, pixels, junctions } = mesh;
  const { areas, locks, calibration, observations, mapScale } = settings;
  const refId = calibration?.parcelId;
  const byId = new Map(faces.map((f) => [f.id, f]));
  const referenceFace = refId == null ? undefined : byId.get(refId);
  if (refId != null && !referenceFace) throw new Error("Bidang acuan tidak ditemukan.");
  const targets = { ...locks };
  for (const [key, value] of Object.entries(locks)) {
    const id = Number(key);
    if (!byId.has(id) || areas[id] !== value) throw new Error(`Kunci luas K${id} berbeda dari luas tersimpan.`);
  }
  if (referenceFace) targets[referenceFace.id] = areas[referenceFace.id];
  const controls: { node: number; xy: XY }[] = [];
  const dimensions = new Map<string, Set<string>>();
  const globalSources = new Set<string>();
  let lengthsProduct = 0, lengthsSquare = 0;
  for (const obs of observations) {
    if (obs.kind === "equalArea") continue;
    const corners = byId.get(obs.parcel)?.corners;
    if (!corners || corners[obs.at] === undefined) throw new Error("Titik referensi tidak ditemukan.");
    const node = corners[obs.at], next = corners[(obs.at + 1) % corners.length];
    if (obs.kind === "control") {
      if (!controls.some((c) => c.node === node)) controls.push({ node, xy: obs.xy });
      globalSources.add(obs.source);
    }
    if (obs.kind === "length") {
      const key = edgeKey(node, next);
      if (!dimensions.has(key)) {
        const px = distance(pixels[node], pixels[next]);
        lengthsProduct += px * obs.value;
        lengthsSquare += px * px;
        dimensions.set(key, new Set());
      }
      dimensions.get(key)!.add(obs.source);
    }
  }
  if (anchor && controls.length) throw new Error("Gunakan titik kontrol atau penempatan satu titik, pilih salah satu.");
  // Fit only a similarity for initialization. Verified controls are also
  // exact equations below. Subtract the survey origin before all products.
  const origin: XY = controls[0]?.xy ?? anchor ?? [0, 0];
  const pivot = controls.length ? pixels[controls[0].node] : reference;
  const offsets: XY[] = pixels.map(([x, y]) => [x - pivot[0], pivot[1] - y]);
  let dot = 0, cross = 0, square = 0;
  for (const { node, xy } of controls) {
    const [x, y] = offsets[node], u = xy[0] - origin[0], v = xy[1] - origin[1];
    dot += x * u + y * v;
    cross += x * v - y * u;
    square += x * x + y * y;
  }
  const magnitude = Math.hypot(dot, cross);
  const hasControlPair = square > 0 && magnitude > 0;
  const cos = hasControlPair ? dot / magnitude : 1, sin = hasControlPair ? cross / magnitude : 0;
  // Without an explicit scale, use each distinct verified side once. If only
  // area locks remain, initialize from a single least-squares area factor.
  let source: string, areaFactor: number;
  if (referenceFace) {
    source = `luas K${referenceFace.id}`;
    areaFactor = areas[referenceFace.id] / computePixelArea(referenceFace.corners.map((n) => pixels[n]));
  } else if (calibration) {
    source = "skala terakhir"; areaFactor = calibration.areaFactor;
  } else if (mapScale !== undefined) {
    if (!(mapScale > 0)) throw new Error("Skala peta tidak valid.");
    source = "skala peta"; areaFactor = mapScale ** 2;
  } else if (hasControlPair) {
    source = "titik kontrol"; areaFactor = (magnitude / square) ** 2;
  } else if (lengthsSquare) {
    source = "panjang terverifikasi"; areaFactor = (lengthsProduct / lengthsSquare) ** 2;
    for (const refs of dimensions.values()) for (const ref of refs) globalSources.add(ref);
  } else if (Object.keys(locks).length) {
    let product = 0, square = 0;
    for (const { id, corners } of faces) if (locks[id] !== undefined) {
      const px = computePixelArea(corners.map((n) => pixels[n]));
      product += px * locks[id]; square += px * px;
    }
    source = "luas terkunci"; areaFactor = product / square;
  } else {
    source = "bawaan"; areaFactor = DEFAULT_SCALE ** 2;
  }
  const scale = Math.sqrt(areaFactor);
  if (!Number.isFinite(scale) || scale <= 0 || !origin.every(Number.isFinite)) throw new Error("Skala atau titik acuan tidak valid.");
  const baseline: XY[] = offsets.map(([x, y]) => [scale * (cos * x - sin * y), scale * (sin * x + cos * y)]);
  const xy = baseline.slice();
  const local: Observation[] = observations.map((o) => "xy" in o ? { ...o, xy: [o.xy[0] - origin[0], o.xy[1] - origin[1]] } : o);
  if (anchor) {
    const node = pixels.findIndex((p) => distance(p, reference) <= 1e-7);
    const face = faces.find((f) => f.corners.includes(node));
    if (!face) throw new Error("Titik awal sudah dipindahkan. Gunakan koordinat kontrol pada vertex aktif.");
    local.push({ kind: "fixed", parcel: face.id, at: face.corners.indexOf(node), xy: [0, 0], source: "titik acuan" });
  }
  checkTopology(faces, baseline);
  const { residuals, iterations } = adjustNetwork(faces, junctions, xy, targets, local);
  if (iterations) checkTopology(faces, xy);
  const parcels = new Map<number, MeasuredParcel>();
  for (const { id, nodes, corners, starts } of faces) {
    const points = nodes.map((node) => xy[node]);
    const moved = nodes.some((node) => distance(xy[node], baseline[node]) > 1e-10);
    const refs = observations.filter((o) => involves(o, id));
    const sources = new Set([source, ...globalSources, ...refs.map((o) => o.source)]);
    if (anchor) sources.add("titik acuan");
    if (locks[id] !== undefined) sources.add(`luas terkunci K${id}`);
    if (moved) sources.add("jaringan bersama");
    const method = moved ? "rekonstruksi" : source === "bawaan" ? "belum dikalibrasi" : "kalibrasi global";
    const lengths = computeEdgePixelLengths(points);
    const sides = starts.map((start, i) => lengths.slice(start, starts[i + 1] ?? nodes.length).reduce((a, b) => a + b, 0));
    const verifiedSides = corners.map((a, i) => {
      const evidence = dimensions.get(edgeKey(a, corners[(i + 1) % corners.length]));
      if (evidence) for (const name of evidence) sources.add(name);
      return !!evidence;
    });
    parcels.set(id, { id, points, nodes, starts, lengths: sides, area: computePixelArea(points), method, sources: [...sources],
      verifiedSides, baseline: nodes.map((node) => baseline[node]), baselineArea: computePixelArea(nodes.map((node) => pixels[node])) * areaFactor });
  }
  const controlPoints = controls.map(({ node, xy }) => ({ node, pixel: pixels[node], xy }));
  return { parcels, scale, areaFactor, source, residuals, iterations, origin, hasControlPair, controlPoints };
}
