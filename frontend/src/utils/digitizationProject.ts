import JSZip from "jszip";
import type { DetectedObjectItem, ParcelAttributes } from "../types/geospatial";
import { isPolygonValid, type ImagePoint } from "./digitizingGeometry";
import { buildMesh, checkTopology } from "./measurementTopology";
import type { Measurement, MeasurementSettings } from "./measurements";

type Project = {
  image: { name: string; type: string; width: number; height: number };
  candidates: Pick<DetectedObjectItem, "id" | "confidence_score" | "pixel_points">[];
  initialPoints: Record<number, ImagePoint[]>;
  referencePixel: ImagePoint;
  activeId: number;
  settings: MeasurementSettings;
  attributes: Record<number, ParcelAttributes>;
  exportSelection: number[] | null;
  projectedCrs: string; verifiedCrs: boolean;
  useCustomAnchor: boolean; anchorX: string; anchorY: string;
};

export async function saveProject(file: File, project: Project, measurement?: Measurement) {
  const zip = new JSZip();
  zip.file("photo", file);
  zip.file("project.json", JSON.stringify({
    version: 1, ...project,
    candidates: project.candidates.map(({ id, pixel_points, confidence_score }) => ({ id, pixel_points, confidence_score })),
    // Audit snapshot only. Loading always recomputes from the editor pixels and observations.
    measurement: measurement && { ...measurement, parcels: [...measurement.parcels.values()] },
  }));
  const blob = await zip.generateAsync({ type: "blob" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${file.name.replace(/\.[^.]+$/, "")}.digitasi.zip`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export async function readProject(input: File) {
  const zip = await JSZip.loadAsync(input, { checkCRC32: true });
  const manifest = zip.file("project.json"), photo = zip.file("photo");
  if (!manifest || !photo) throw new Error("Arsip proyek tidak lengkap.");
  const p: Project & { version: number } = JSON.parse(await manifest.async("string"));
  const { image, candidates, settings } = p;
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  const point = (v: ImagePoint) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
  const inImage = (v: ImagePoint) => point(v) && v[0] >= 0 && v[1] >= 0 && v[0] <= image.width && v[1] <= image.height;
  if (p.version !== 1 || !positive(image.width) || !positive(image.height) || typeof image.name !== "string" ||
      typeof image.type !== "string" || !inImage(p.referencePixel) || !Array.isArray(candidates) ||
      typeof p.projectedCrs !== "string" || typeof p.verifiedCrs !== "boolean" || typeof p.useCustomAnchor !== "boolean" ||
      typeof p.anchorX !== "string" || typeof p.anchorY !== "string") throw new Error("Format proyek tidak valid.");
  const counts = new Map(candidates.map((c) => [c.id, c.pixel_points.length]));
  for (const { id, pixel_points, confidence_score } of candidates) {
    const initial = p.initialPoints[id];
    if (!Number.isFinite(confidence_score) || !pixel_points.every(inImage) || !initial.every(inImage) || !isPolygonValid(initial)) {
      throw new Error(`Geometri foto K${id} tidak valid.`);
    }
  }
  const mesh = buildMesh(candidates);
  checkTopology(mesh.faces, mesh.pixels.map(([x, y]) => [x, -y]));
  const { areas, locks, calibration, mapScale, observations } = settings;
  if (!counts.has(p.activeId) || (p.exportSelection !== null && !p.exportSelection.every((id) => counts.has(id))) ||
      Object.entries(p.attributes).some(([key, attrs]) => !counts.has(Number(key)) || !attrs || typeof attrs !== "object" ||
        Object.values(attrs).some((value) => typeof value !== "string")) ||
      Object.entries(areas).some(([key, a]) => !counts.has(Number(key)) || !positive(a)) ||
      Object.entries(locks).some(([key, a]) => areas[Number(key)] !== a) ||
      (mapScale !== undefined && !positive(mapScale)) || !Array.isArray(observations) ||
      (calibration !== null && (!positive(calibration.areaFactor) ||
        (calibration.parcelId !== null && !positive(areas[calibration.parcelId]))))) throw new Error("Data kalibrasi proyek tidak valid.");
  const corner = (id: number, i: number) => Number.isInteger(i) && i >= 0 && i < (counts.get(id) ?? 0);
  for (const o of observations) {
    const valid = o.kind === "equalArea" ? counts.has(o.other) : corner(o.parcel, o.at) && (
      o.kind === "equalLength" ? corner(o.other, o.otherAt) :
      o.kind === "length" || o.kind === "angle" ? positive(o.value) :
      (o.kind === "control" || o.kind === "fixed") && point(o.xy));
    if (!valid || !counts.has(o.parcel) || typeof o.source !== "string" || !o.source.trim()) throw new Error("Referensi proyek tidak valid.");
  }
  const file = new File([await photo.async("arraybuffer")], image.name, { type: image.type });
  return { project: p, file };
}
