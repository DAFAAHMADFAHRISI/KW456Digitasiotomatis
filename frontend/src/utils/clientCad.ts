

export function buildDxfFromProjected(
  pixelPoints: [number, number][],
  metersPerPixel: number,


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
    "LAYER",
    "2",

    "70",
    "0",
    "62",
    "7",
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
    String(openRing.length),
    "70",
    "1",
  ];

  }

  lines.push("0", "ENDSEC", "0", "EOF");
  return lines.join("\n");
}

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

  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] === "0" && tokens[i + 1] === "TEXT") {
      let j = i + 2;
      while (j < tokens.length - 1 && tokens[j] !== "0") {
        if (tokens[j] === "1") {
          const val = tokens[j + 1];
          if (val.startsWith("luas_m2=")) {
            const n = Number(val.slice("luas_m2=".length));
            if (Number.isFinite(n)) parsedArea = n;
          } else if (val.startsWith("luas_resmi_m2=")) {
            const n = Number(val.slice("luas_resmi_m2=".length));
            if (Number.isFinite(n)) parsedOfficialArea = n;
          } else if (val.startsWith("selisih_m2=")) {
            const n = Number(val.slice("selisih_m2=".length));
            if (Number.isFinite(n)) parsedDiff = n;
          } else if (val.startsWith("skala_m_per_px=")) {
            const n = Number(val.slice("skala_m_per_px=".length));
            if (Number.isFinite(n)) parsedScale = n;
          }
        }
        j += 2;
      }
    }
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
          area_sqm: parsedArea,
          official_area_sqm: parsedOfficialArea,
          diff_sqm: parsedDiff,
          scale_m_per_px: parsedScale,
          points: pts,
        });
      }
    }
  }

  for (const poly of polygons) {
    if (poly.area_sqm === null && parsedArea !== null) poly.area_sqm = parsedArea;
    if (poly.official_area_sqm == null && parsedOfficialArea !== null) poly.official_area_sqm = parsedOfficialArea;
    if (poly.diff_sqm == null && parsedDiff !== null) poly.diff_sqm = parsedDiff;
    if (poly.scale_m_per_px == null && parsedScale !== null) poly.scale_m_per_px = parsedScale;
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
