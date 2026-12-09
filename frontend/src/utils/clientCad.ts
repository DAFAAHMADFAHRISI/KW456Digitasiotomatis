import type {
  ExportCalibrationAttributes,
  ExportPreviewResponse,
  ParcelAttributes,
} from "../types/geospatial";

function roundOptional(val: number | null | undefined, decimals: number): number | null {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function buildDxfFromPixels(
  pixelPoints: [number, number][],
  metersPerPixel: number,
  calibrationAttrs?: ExportCalibrationAttributes,
  parcelAttrs?: ParcelAttributes
): string {
  const pts = pixelPoints.map(([x, y]) => [
    Number((x * metersPerPixel).toFixed(4)),
    Number((-y * metersPerPixel).toFixed(4)),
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
    "LAYER",
    "2",
    "PARCEL_ATTRS",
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
    String(pts.length),
    "70",
    "1",
  ];

  for (const [x, y] of pts) {
    lines.push("10", String(x), "20", String(y));
  }

  const textRows: string[] = [];
  if (calibrationAttrs) {
    const luasM2 = roundOptional(calibrationAttrs.luas_m2, 2);
    const luasResmi = roundOptional(calibrationAttrs.luas_resmi_m2, 2);
    const selisih = roundOptional(calibrationAttrs.selisih_m2, 2);
    const skala = roundOptional(calibrationAttrs.skala_m_per_px, 6);
    if (luasM2 !== null) textRows.push(`luas_m2=${luasM2}`);
    if (luasResmi !== null) textRows.push(`luas_resmi_m2=${luasResmi}`);
    if (selisih !== null) textRows.push(`selisih_m2=${selisih}`);
    if (skala !== null) textRows.push(`skala_m_per_px=${skala}`);
  }
  if (parcelAttrs) {
    if (parcelAttrs.nama_pemilik?.trim()) textRows.push(`Pemilik: ${parcelAttrs.nama_pemilik.trim()}`);
    if (parcelAttrs.no_hak?.trim()) textRows.push(`No. Hak: ${parcelAttrs.no_hak.trim()}`);
    if (parcelAttrs.nib?.trim()) textRows.push(`NIB: ${parcelAttrs.nib.trim()}`);
    if (parcelAttrs.desa?.trim()) textRows.push(`Desa: ${parcelAttrs.desa.trim()}`);
    if (parcelAttrs.kecamatan?.trim()) textRows.push(`Kecamatan: ${parcelAttrs.kecamatan.trim()}`);
    if (parcelAttrs.keterangan?.trim()) textRows.push(`Keterangan: ${parcelAttrs.keterangan.trim()}`);
  }

  if (textRows.length > 0 && pts.length > 0) {
    const cx = pts.reduce((acc, [x]) => acc + x, 0) / pts.length;
    const cy = pts.reduce((acc, [, y]) => acc + y, 0) / pts.length;
    const spanY = Math.max(
      1,
      Math.max(...pts.map(([, y]) => y)) - Math.min(...pts.map(([, y]) => y))
    );
    const textHeight = Math.max(0.2, Number((spanY * 0.04).toFixed(3)));

    textRows.forEach((txt, idx) => {
      const ty = cy - idx * textHeight * 1.6;
      lines.push(
        "0",
        "TEXT",
        "8",
        "PARCEL_ATTRS",
        "10",
        cx.toFixed(4),
        "20",
        ty.toFixed(4),
        "40",
        String(textHeight),
        "1",
        txt
      );
    });
  }

  lines.push("0", "ENDSEC", "0", "EOF");
  return lines.join("\n");
}

export function buildCsvFromParcel(params: {
  label: string;
  pixelPoints: [number, number][];
  metersPerPixel: number;
  projectedCrs: string;
  calibrationAttrs?: ExportCalibrationAttributes;
  parcelAttrs?: ParcelAttributes;
}): string {
  const { label, pixelPoints, metersPerPixel, projectedCrs, calibrationAttrs, parcelAttrs } = params;
  const [refX, refY] = pixelPoints[0] ?? [0, 0];
  const metricCoords = pixelPoints.map(([px, py]) => [
    Number(((px - refX) * metersPerPixel).toFixed(4)),
    Number((-(py - refY) * metersPerPixel).toFixed(4)),
  ]);

  const headers = [
    "id",
    "vertex",
    "crs",
    "luas_m2",
    "luas_resmi_m2",
    "selisih_m2",
    "skala_m_per_px",
    "nama_pemilik",
    "no_hak",
    "nib",
    "desa",
    "kecamatan",
    "keterangan",
    "koordinat_meter_wkt",
  ];

  const ring = metricCoords.length > 0 ? [...metricCoords, metricCoords[0]] : [];
  const wkt =
    ring.length >= 4
      ? `POLYGON ((${ring.map(([x, y]) => `${x} ${y}`).join(", ")}))`
      : "";

  const escapeCsv = (val: string | number | null | undefined): string => {
    if (val === null || val === undefined) return "";
    const str = String(val);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const row = [
    label,
    pixelPoints.length,
    projectedCrs,
    roundOptional(calibrationAttrs?.luas_m2, 2),
    roundOptional(calibrationAttrs?.luas_resmi_m2, 2),
    roundOptional(calibrationAttrs?.selisih_m2, 2),
    roundOptional(calibrationAttrs?.skala_m_per_px, 6),
    parcelAttrs?.nama_pemilik?.trim() ?? "",
    parcelAttrs?.no_hak?.trim() ?? "",
    parcelAttrs?.nib?.trim() ?? "",
    parcelAttrs?.desa?.trim() ?? "",
    parcelAttrs?.kecamatan?.trim() ?? "",
    parcelAttrs?.keterangan?.trim() ?? "",
    wkt,
  ];

  return `${headers.join(",")}\n${row.map(escapeCsv).join(",")}\n`;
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
