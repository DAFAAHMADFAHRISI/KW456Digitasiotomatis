
import type { ExportPreviewResponse } from "../types/geospatial";
import { computePixelArea, isPolygonValid, openRing, type ImagePoint } from "./digitizingGeometry";
import { computeEdgePixelLengths } from "./geospatialCalc";

/** Only closed, straight model-space boundaries in explicitly declared metres.
 * Never infer units, a closing edge or coordinates from annotation text. */
export function readMetricDxf(text: string) {
  const tags = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((s) => s.trim());
  let section = "", units = 0;
  const polygons: { layer: string; points: ImagePoint[]; lengths: number[]; area: number }[] = [];
  for (let i = 0; i < tags.length - 1; i += 2) {
    const code = tags[i], value = tags[i + 1];
    if (code === "0" && value === "SECTION" && tags[i + 2] === "2") section = tags[i + 3];
    if (code === "0" && value === "ENDSEC") section = "";
    if (section === "HEADER" && code === "9" && value === "$INSUNITS" && tags[i + 2] === "70") units = Number(tags[i + 3]);
    if (section !== "ENTITIES" || code !== "0" || value !== "LWPOLYLINE") continue;
    let flags = 0, layer = "0", valid = true, count = 0;
    const vertices: ImagePoint[] = [];
    for (let j = i + 2; j < tags.length - 1 && tags[j] !== "0"; j += 2) {
      const key = tags[j], v = Number(tags[j + 1]);
      if (key === "8") layer = tags[j + 1];
      if (key === "70") flags = v;
      if (key === "90") count = v;
      if (key === "10") vertices.push([v, NaN]);
      if (key === "20" && vertices.length) vertices[vertices.length - 1][1] = v;
      if ((["42", "67", "210", "220"].includes(key) && v !== 0) || (key === "230" && v !== 1)) valid = false;
    }
    const points = openRing(vertices);
    if (valid && (flags & 1) && vertices.length === count && isPolygonValid(points, 1e-12)) {
      polygons.push({ layer, points, lengths: computeEdgePixelLengths(points), area: computePixelArea(points) });
    }
  }
  if (units !== 6) throw new Error("DXF harus menyatakan satuan meter ($INSUNITS = 6).");
  if (!polygons.length) throw new Error("DXF tidak berisi LWPOLYLINE tertutup dengan sisi lurus yang valid.");
  return polygons;
}

export async function parseDxfFileInBrowser(
  file: File
): Promise<ExportPreviewResponse> {
  const text = await file.text();
  const tokens = text.split(/\r?\n/).map((l) => l.trim());
  const polygons: ExportPreviewResponse["polygons"] = [];
  let parsedArea: number | null = null;
  let parsedOfficialArea: number | null = null;
  let parsedDiff: number | null = null;
  let parsedScale: number | null = null;

  for (let i = 0; i < tokens.length - 1; i += 2) {
    if (tokens[i] === "0" && tokens[i + 1] === "LWPOLYLINE") {
      const pts: [number, number][] = [];
      let j = i + 2;
      while (j < tokens.length - 1 && tokens[j] !== "0") {
        if (tokens[j] === "10" && tokens[j + 2] === "20") {
          const x = parseFloat(tokens[j + 1]);
          const y = parseFloat(tokens[j + 3]);
          if (!Number.isNaN(x) && !Number.isNaN(y)) {
            pts.push([x, y]);
          }
          j += 4;
        } else {
          j += 2;
        }
      }
      if (pts.length > 0) {
        pts.push(pts[0]);
        polygons.push({
          label: `CAD-${polygons.length + 1}`,
          area_sqm: parsedArea,
          official_area_sqm: parsedOfficialArea,
          diff_sqm: parsedDiff,
          scale_m_per_px: parsedScale,
          points: pts,
        });
      }
    }
  }


  const bounds = polygons.length ? { min_x: Infinity, min_y: Infinity, max_x: -Infinity, max_y: -Infinity }
    : { min_x: 0, min_y: 0, max_x: 1, max_y: 1 };
  for (const { points } of polygons) {
    for (const [x, y] of points) {
      bounds.min_x = Math.min(bounds.min_x, x);
      bounds.min_y = Math.min(bounds.min_y, y);
      bounds.max_x = Math.max(bounds.max_x, x);
      bounds.max_y = Math.max(bounds.max_y, y);
    }
  }

  return {
    filename: file.name,
    format: file.name.toLowerCase().endsWith(".dwg") ? "dwg" : "dxf",
    file_size_bytes: file.size,
    total_entities: polygons.length,
    bounds,
    polygons,
  };
}
