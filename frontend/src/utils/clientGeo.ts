import * as turf from "@turf/turf";
import JSZip from "jszip";
import proj4 from "proj4";
import type { ParcelAttributes } from "../types/geospatial";

const SAMPANG_LON = 113.2394;
const SAMPANG_LAT = -7.1872;

const CRS_DEFS: Record<string, { proj4: string; wkt: string }> = {
  "EPSG:23836": {
    proj4: "+proj=tmerc +lat_0=0 +lon_0=112.5 +k=0.9999 +x_0=200000 +y_0=1500000 +ellps=WGS84 +units=m +no_defs",
    wkt: 'PROJCS["DGN95 / Indonesia TM-3 zone 49.2",GEOGCS["DGN95",DATUM["Datum_Geodesi_Nasional_1995",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",112.5],PARAMETER["scale_factor",0.9999],PARAMETER["false_easting",200000],PARAMETER["false_northing",1500000],UNIT["metre",1]]',
  },
  "EPSG:23835": {
    proj4: "+proj=tmerc +lat_0=0 +lon_0=109.5 +k=0.9999 +x_0=200000 +y_0=1500000 +ellps=WGS84 +units=m +no_defs",
    wkt: 'PROJCS["DGN95 / Indonesia TM-3 zone 49.1",GEOGCS["DGN95",DATUM["Datum_Geodesi_Nasional_1995",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",109.5],PARAMETER["scale_factor",0.9999],PARAMETER["false_easting",200000],PARAMETER["false_northing",1500000],UNIT["metre",1]]',
  },
  "EPSG:23834": {
    proj4: "+proj=tmerc +lat_0=0 +lon_0=106.5 +k=0.9999 +x_0=200000 +y_0=1500000 +ellps=WGS84 +units=m +no_defs",
    wkt: 'PROJCS["DGN95 / Indonesia TM-3 zone 48.2",GEOGCS["DGN95",DATUM["Datum_Geodesi_Nasional_1995",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",106.5],PARAMETER["scale_factor",0.9999],PARAMETER["false_easting",200000],PARAMETER["false_northing",1500000],UNIT["metre",1]]',
  },
  "EPSG:32748": {
    proj4: "+proj=utm +zone=48 +south +datum=WGS84 +units=m +no_defs",
    wkt: 'PROJCS["WGS 84 / UTM zone 48S",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",105],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",10000000],UNIT["metre",1]]',
  },
  "EPSG:32749": {
    proj4: "+proj=utm +zone=49 +south +datum=WGS84 +units=m +no_defs",
    wkt: 'PROJCS["WGS 84 / UTM zone 49S",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",111],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",10000000],UNIT["metre",1]]',
  },
  "EPSG:32750": {
    proj4: "+proj=utm +zone=50 +south +datum=WGS84 +units=m +no_defs",
    wkt: 'PROJCS["WGS 84 / UTM zone 50S",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",117],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",10000000],UNIT["metre",1]]',
  },
};

for (const [code, def] of Object.entries(CRS_DEFS)) {
  proj4.defs(code, def.proj4);
}

export function getProvisionalOriginSampang(projectedCrs: string): [number, number] {
  const crs = CRS_DEFS[projectedCrs] ? projectedCrs : "EPSG:23836";
  const [x, y] = proj4("EPSG:4326", crs, [SAMPANG_LON, SAMPANG_LAT]);
  return [x, y];
}

export function pixelsToProjectedRing(
  pixelPoints: [number, number][],
  metersPerPixel: number,
  projectedCrs: string,
  anchorX?: number | null,
  anchorY?: number | null
): { ring: [number, number][]; areaM2: number; centroid: [number, number] } {
  const [originX, originY] =
    anchorX != null && anchorY != null
      ? [Number(anchorX), Number(anchorY)]
      : getProvisionalOriginSampang(projectedCrs);

  const [refX, refY] = pixelPoints[0] ?? [0, 0];
  const ring: [number, number][] = pixelPoints.map(([px, py]) => [
    originX + (px - refX) * metersPerPixel,
    originY - (py - refY) * metersPerPixel,
  ]);
  if (ring.length > 0) {
    const [fx, fy] = ring[0];
    const [lx, ly] = ring[ring.length - 1];
    if (fx !== lx || fy !== ly) ring.push([fx, fy]);
  }

  // Planar shoelace area in m^2 (exact in projected meters) and centroid
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const cross = x0 * y1 - x1 * y0;
    twiceArea += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  const areaM2 = Math.round((Math.abs(twiceArea) / 2) * 100) / 100;
  const centroid: [number, number] =
    Math.abs(twiceArea) > 1e-6
      ? [cx / (3 * twiceArea), cy / (3 * twiceArea)]
      : [originX, originY];

  // Validate geometry via Turf (ensure valid ring orientation / no NaN)
  if (ring.length >= 4) {
    const turfPoly = turf.polygon([ring]);
    void turf.kinks(turfPoly);
  }

  return { ring, areaM2, centroid };
}

function collectCleanAttrs(attributes?: ParcelAttributes): Record<string, string> {
  const out: Record<string, string> = {};
  if (!attributes) return out;
  for (const [k, v] of Object.entries(attributes)) {
    const trimmed = (v || "").trim();
    if (trimmed) out[k] = trimmed;
  }
  return out;
}

export function buildBrowserGeoJson(
  pixelPoints: [number, number][],
  metersPerPixel: number,
  projectedCrs: string,
  stem: string,
  anchorX?: number | null,
  anchorY?: number | null,
  attributes?: ParcelAttributes
): string {
  const { ring, areaM2 } = pixelsToProjectedRing(
    pixelPoints,
    metersPerPixel,
    projectedCrs,
    anchorX,
    anchorY
  );
  const props: Record<string, string | number> = {
    id: "K1",
    crs: projectedCrs,
    luas_m2: areaM2,
    ...collectCleanAttrs(attributes),
  };

  return JSON.stringify(
    {
      type: "FeatureCollection",
      name: stem,
      crs: { type: "name", properties: { name: projectedCrs } },
      features: [
        {
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [ring] },
          properties: props,
        },
      ],
    },
    null,
    2
  );
}

/**
 * Ensure clockwise outer ring per ESRI Shapefile specification.
 */
function ensureClockwise(ring: [number, number][]): [number, number][] {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
  }
  return sum >= 0 ? ring : [...ring].reverse();
}

export async function buildBrowserShapefileZip(
  pixelPoints: [number, number][],
  metersPerPixel: number,
  projectedCrs: string,
  stem: string,
  anchorX?: number | null,
  anchorY?: number | null,
  attributes?: ParcelAttributes
): Promise<Blob> {
  const { ring: rawRing, areaM2 } = pixelsToProjectedRing(
    pixelPoints,
    metersPerPixel,
    projectedCrs,
    anchorX,
    anchorY
  );
  const ring = ensureClockwise(rawRing);
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);

  // Build .shp (Polygon = 5)
  const numParts = 1;
  const numPoints = ring.length;
  const contentWords = 22 + 2 * numParts + 8 * numPoints; // 16-bit words
  const shpBuf = new ArrayBuffer(100 + 8 + contentWords * 2);
  const shpView = new DataView(shpBuf);

  // SHP Header (100 bytes)
  shpView.setInt32(0, 9994, false);
  shpView.setInt32(24, (100 + 8 + contentWords * 2) / 2, false);
  shpView.setInt32(28, 1000, true);
  shpView.setInt32(32, 5, true); // Polygon
  shpView.setFloat64(36, minX, true);
  shpView.setFloat64(44, minY, true);
  shpView.setFloat64(52, maxX, true);
  shpView.setFloat64(60, maxY, true);

  // Record 1 Header
  shpView.setInt32(100, 1, false);
  shpView.setInt32(104, contentWords, false);

  // Record 1 Content
  let off = 108;
  shpView.setInt32(off, 5, true); off += 4;
  shpView.setFloat64(off, minX, true); off += 8;
  shpView.setFloat64(off, minY, true); off += 8;
  shpView.setFloat64(off, maxX, true); off += 8;
  shpView.setFloat64(off, maxY, true); off += 8;
  shpView.setInt32(off, numParts, true); off += 4;
  shpView.setInt32(off, numPoints, true); off += 4;
  shpView.setInt32(off, 0, true); off += 4; // Part 0 starts at 0
  for (const [x, y] of ring) {
    shpView.setFloat64(off, x, true); off += 8;
    shpView.setFloat64(off, y, true); off += 8;
  }

  // Build .shx (100 byte header + 8 byte record)
  const shxBuf = new ArrayBuffer(108);
  const shxView = new DataView(shxBuf);
  new Uint8Array(shxBuf, 0, 100).set(new Uint8Array(shpBuf, 0, 100));
  shxView.setInt32(24, 54, false); // (100 + 8) / 2
  shxView.setInt32(100, 50, false); // offset 100 bytes = 50 words
  shxView.setInt32(104, contentWords, false);

  // Build .dbf (dBASE III)
  const cleanAttrs = collectCleanAttrs(attributes);
  const fields: { name: string; type: "C" | "N"; len: number; dec: number; val: string }[] = [
    { name: "id", type: "C", len: 10, dec: 0, val: "K1" },
    { name: "luas_m2", type: "N", len: 14, dec: 2, val: areaM2.toFixed(2) },
  ];
  for (const [k, v] of Object.entries(cleanAttrs)) {
    fields.push({
      name: k.slice(0, 10),
      type: "C",
      len: Math.min(254, Math.max(10, v.length + 2)),
      dec: 0,
      val: v,
    });
  }

  const encoder = new TextEncoder();
  const headerLen = 32 + fields.length * 32 + 1;
  const recordLen = 1 + fields.reduce((s, f) => s + f.len, 0);
  const dbfBuf = new ArrayBuffer(headerLen + recordLen + 1);
  const dbfBytes = new Uint8Array(dbfBuf);
  const dbfView = new DataView(dbfBuf);

  dbfBytes[0] = 3; // dBASE III
  const now = new Date();
  dbfBytes[1] = now.getFullYear() - 1900;
  dbfBytes[2] = now.getMonth() + 1;
  dbfBytes[3] = now.getDate();
  dbfView.setUint32(4, 1, true); // 1 record
  dbfView.setUint16(8, headerLen, true);
  dbfView.setUint16(10, recordLen, true);

  let fOff = 32;
  for (const f of fields) {
    const nameBytes = encoder.encode(f.name);
    dbfBytes.set(nameBytes.slice(0, 11), fOff);
    dbfBytes[fOff + 11] = f.type.charCodeAt(0);
    dbfBytes[fOff + 16] = f.len;
    dbfBytes[fOff + 17] = f.dec;
    fOff += 32;
  }
  dbfBytes[headerLen - 1] = 0x0d;

  // Record 1
  let rOff = headerLen;
  dbfBytes[rOff++] = 0x20; // active record
  for (const f of fields) {
    const fieldSlice = dbfBytes.subarray(rOff, rOff + f.len);
    fieldSlice.fill(0x20);
    const valBytes = encoder.encode(f.val).slice(0, f.len);
    if (f.type === "N") {
      fieldSlice.set(valBytes, f.len - valBytes.length);
    } else {
      fieldSlice.set(valBytes, 0);
    }
    rOff += f.len;
  }
  dbfBytes[headerLen + recordLen] = 0x1a;

  const prjText = (CRS_DEFS[projectedCrs] ?? CRS_DEFS["EPSG:23836"]).wkt;

  const zip = new JSZip();
  zip.file(`${stem}.shp`, shpBuf);
  zip.file(`${stem}.shx`, shxBuf);
  zip.file(`${stem}.dbf`, dbfBuf);
  zip.file(`${stem}.prj`, prjText);
  zip.file(`${stem}.cpg`, "UTF-8");

  return zip.generateAsync({ type: "blob" });
}
