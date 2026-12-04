import type { ExportPreviewResponse } from "../types/geospatial";

export function buildDxfFromPixels(
  pixelPoints: [number, number][],
  metersPerPixel: number
): string {
  const pts = pixelPoints.map(([x, y]) => [
    (x * metersPerPixel).toFixed(4),
    (-y * metersPerPixel).toFixed(4),
  ]);

  const lines: string[] = [
    "0",
    "SECTION",
    "2",
    "HEADER",
    "9",
    "$ACADVER",
    "1",
    "AC1024",
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "TABLES",
    "0",
    "TABLE",
    "2",
    "LAYER",
    "0",
    "LAYER",
    "2",
    "PARCEL_BOUNDARY",
    "70",
    "0",
    "62",
    "5",
    "6",
    "CONTINUOUS",
    "0",
    "ENDTAB",
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "ENTITIES",
    "0",
    "LWPOLYLINE",
    "8",
    "PARCEL_BOUNDARY",
    "62",
    "5",
    "90",
    String(pts.length),
    "70",
    "1",
  ];

  for (const [x, y] of pts) {
    lines.push("10", x, "20", y);
  }

  lines.push("0", "ENDSEC", "0", "EOF");
  return lines.join("\n");
}

export async function parseDxfFileInBrowser(
  file: File
): Promise<ExportPreviewResponse> {
  const text = await file.text();
  const tokens = text.split(/\r?\n/).map((l) => l.trim());
  const polygons: ExportPreviewResponse["polygons"] = [];

  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] === "0" && tokens[i + 1] === "LWPOLYLINE") {
      const pts: [number, number][] = [];
      let j = i + 2;
      while (j < tokens.length - 1 && !(tokens[j] === "0")) {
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
          area_sqm: null,
          points: pts,
        });
      }
    }
  }

  const allPts = polygons.flatMap((p) => p.points);
  const bounds =
    allPts.length > 0
      ? {
          min_x: Math.min(...allPts.map((p) => p[0])),
          min_y: Math.min(...allPts.map((p) => p[1])),
          max_x: Math.max(...allPts.map((p) => p[0])),
          max_y: Math.max(...allPts.map((p) => p[1])),
        }
      : { min_x: 0, min_y: 0, max_x: 1, max_y: 1 };

  return {
    filename: file.name,
    format: file.name.toLowerCase().endsWith(".dwg") ? "dwg" : "dxf",
    file_size_bytes: file.size,
    total_entities: polygons.length,
    bounds,
    polygons,
  };
}
