import JSZip from "jszip";
import proj4 from "proj4";
import type { BatchExportPayload } from "../types/geospatial";
import { computeCalibratedArea, computePixelArea, isPolygonValid } from "./digitizingGeometry";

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

type Point = [number, number];
export type ProjectedParcel = {
  ring: Point[];
  properties: Record<string, string | number> & { id: string; parcel_id: number; crs: string; luas_m2: number };
};

export function* projectParcels(payload: BatchExportPayload): Generator<ProjectedParcel> {
  const { anchor_x, anchor_y, meters_per_pixel: scale, projected_crs: crs, reference_pixel: [refX, refY] } = payload;
  if (!CRS_DEFS[crs] || !Number.isFinite(scale) || scale <= 0 || ![refX, refY].every(Number.isFinite) ||
      (anchor_x === null) !== (anchor_y === null) || (anchor_x !== null && ![anchor_x, anchor_y].every(Number.isFinite))) {
    throw new Error("CRS, skala, atau koordinat acuan tidak valid.");
  }
  const areaScale = payload.area_scale_factor ?? scale ** 2;
  if (!Number.isFinite(areaScale) || areaScale <= 0 || Math.abs(scale ** 2 / areaScale - 1) > 1e-12) {
    throw new Error("Faktor skala luas tidak sesuai dengan skala panjang.");
  }
  if (!payload.parcels.length) throw new Error("Pilih minimal satu bidang.");
  const [originX, originY] = anchor_x !== null && anchor_y !== null ? [anchor_x, anchor_y] : getProvisionalOriginSampang(crs);
  const ids = new Set<number>();
  const labels = new Set<string>();
  for (const parcel of payload.parcels) {
    const { k_id: id, parcel_id, pixel_points, official_area_m2 } = parcel;
    if (!Number.isSafeInteger(parcel_id) || parcel_id < 0 || !/^K\d{1,19}$/.test(id)) throw new Error("Identitas bidang tidak valid.");
    if (ids.has(parcel_id) || labels.has(id)) throw new Error(`Identitas bidang ${id} duplikat.`);
    if (!isPolygonValid(pixel_points)) throw new Error(`Geometri ${id} tidak valid.`);
    ids.add(parcel_id);
    labels.add(id);
    const ring: Point[] = pixel_points.map(([px, py]) => [originX + (px - refX) * scale, originY - (py - refY) * scale]);
    const area = computeCalibratedArea(pixel_points, areaScale);
    // The source ring was validated in pixel units. Check the precision of
    // its similarity transform without applying the editor's pixel tolerances in metres.
    const projectedArea = computePixelArea(ring);
    if (!Number.isFinite(projectedArea) || projectedArea <= 0 || !Number.isFinite(area) || area <= 0 ||
        ring.some(([x, y], i) => x === ring[(i + 1) % ring.length][0] && y === ring[(i + 1) % ring.length][1]) ||
        Math.abs(projectedArea - area) > Math.max(1e-6, area * 1e-9)) {
      throw new Error(`Geometri ${id} tidak valid atau kehilangan presisi saat ekspor.`);
    }
    if (official_area_m2 !== undefined && (!Number.isFinite(official_area_m2) || official_area_m2 <= 0)) {
      throw new Error(`Luas resmi ${id} tidak valid.`);
    }
    ring.push(ring[0]);
    const attrs = Object.fromEntries(Object.entries(parcel.attributes).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value));
    yield { ring, properties: {
      ...attrs, id, parcel_id, crs, geo_status: anchor_x === null ? "provisional_origin" : "single_anchor", luas_m2: area,
      ...(official_area_m2 === undefined ? {} : { luas_resmi_m2: official_area_m2 }),
    } };
  }
}

export function buildBrowserGeoJson(parcels: Iterable<ProjectedParcel>, crs: string, stem: string): Blob {
  const metadata = JSON.stringify({ type: "FeatureCollection", name: stem, crs: { type: "name", properties: { name: crs } } });
  const parts = [metadata.slice(0, -1), ',"features":['];
  let separator = "";
  for (const { ring, properties } of parcels) {
    parts.push(separator, JSON.stringify({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties }));
    separator = ",";
  }
  return new Blob([...parts, "]}"], { type: "application/geo+json" });
}

type Bounds = [number, number, number, number];
const emptyBounds = (): Bounds => [Infinity, Infinity, -Infinity, -Infinity];
function include(bounds: Bounds, x: number, y: number) {
  bounds[0] = Math.min(bounds[0], x);
  bounds[1] = Math.min(bounds[1], y);
  bounds[2] = Math.max(bounds[2], x);
  bounds[3] = Math.max(bounds[3], y);
}

export async function buildBrowserShapefileZip(parcels: ProjectedParcel[], crs: string, stem: string): Promise<Blob> {
  // Polygon record: 48 bytes of shape metadata plus 16 bytes per point.
  const shp = new DataView(new ArrayBuffer(100 + parcels.reduce((n, p) => n + 56 + 16 * p.ring.length, 0)));
  const shx = new DataView(new ArrayBuffer(100 + 8 * parcels.length));
  const bounds = emptyBounds();
  let offset = 100;
  parcels.forEach(({ ring }, i) => {
    const local = emptyBounds();
    let winding = 0;
    for (let j = 1; j < ring.length; j++) {
      const [x, y] = ring[j];
      include(local, x, y);
      winding += (x - ring[j - 1][0]) * (y + ring[j - 1][1] - 2 * ring[0][1]);
    }
    include(bounds, local[0], local[1]);
    include(bounds, local[2], local[3]);
    const content = 48 + 16 * ring.length;
    shx.setInt32(100 + 8 * i, offset / 2);
    shx.setInt32(104 + 8 * i, content / 2);
    shp.setInt32(offset, i + 1);
    shp.setInt32(offset + 4, content / 2);
    shp.setInt32(offset + 8, 5, true);
    local.forEach((v, axis) => shp.setFloat64(offset + 12 + 8 * axis, v, true));
    shp.setInt32(offset + 44, 1, true);
    shp.setInt32(offset + 48, ring.length, true);
    let pointOffset = offset + 56;
    for (let j = 0; j < ring.length; j++) {
      const [x, y] = ring[winding >= 0 ? j : ring.length - 1 - j];
      shp.setFloat64(pointOffset, x, true);
      shp.setFloat64(pointOffset + 8, y, true);
      pointOffset += 16;
    }
    offset += 8 + content;
  });
  for (const view of [shp, shx]) {
    view.setInt32(0, 9994);
    view.setInt32(24, view.byteLength / 2);
    view.setInt32(28, 1000, true);
    view.setInt32(32, 5, true);
    bounds.forEach((v, axis) => view.setFloat64(36 + 8 * axis, v, true));
  }

  const dbf = buildDbf(parcels);
  const zip = new JSZip();
  zip.file(`${stem}.shp`, shp.buffer);
  zip.file(`${stem}.shx`, shx.buffer);
  zip.file(`${stem}.dbf`, dbf);
  zip.file(`${stem}.prj`, CRS_DEFS[crs].wkt);
  zip.file(`${stem}.cpg`, "UTF-8");
  return zip.generateAsync({ type: "blob", streamFiles: true, compression: "DEFLATE" });
}

function buildDbf(parcels: ProjectedParcel[]) {
  const encoder = new TextEncoder();
  const fields = new Map<string, { name: string; len: number; decimals: number; numeric: boolean }>();
  const format = (value: string | number, decimals: number) => typeof value === "number" ? value.toFixed(decimals) : value;
  for (const { properties } of parcels) {
    for (const [name, value] of Object.entries(properties)) {
      const decimals = name === "luas_m2" || name === "luas_resmi_m2" ? 8 : 0;
      const len = encoder.encode(format(value, decimals)).length;
      if (len > 254) throw new Error(`${properties.id}: atribut ${name} melebihi batas Shapefile (254 byte). Gunakan GeoJSON atau GeoPackage.`);
      const field = fields.get(name);
      if (field) field.len = Math.max(field.len, len);
      else fields.set(name, { name: name === "luas_resmi_m2" ? "resmi_m2" : name.slice(0, 10), len: Math.max(1, len), decimals, numeric: typeof value === "number" });
    }
  }
  const header = 33 + 32 * fields.size;
  const row = 1 + [...fields.values()].reduce((sum, f) => sum + f.len, 0);
  const buffer = new ArrayBuffer(header + row * parcels.length + 1);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const now = new Date();
  bytes.set([3, now.getFullYear() - 1900, now.getMonth() + 1, now.getDate()]);
  view.setUint32(4, parcels.length, true);
  view.setUint16(8, header, true);
  view.setUint16(10, row, true);
  let fieldOffset = 32;
  for (const field of fields.values()) {
    bytes.set(encoder.encode(field.name), fieldOffset);
    bytes[fieldOffset + 11] = field.numeric ? 78 : 67; // N or C
    bytes[fieldOffset + 16] = field.len;
    bytes[fieldOffset + 17] = field.decimals;
    fieldOffset += 32;
  }
  bytes[header - 1] = 0x0d;
  bytes.fill(0x20, header, bytes.length - 1);
  parcels.forEach(({ properties }, index) => {
    let off = header + index * row + 1;
    for (const [key, field] of fields) {
      const value = encoder.encode(format(properties[key] ?? "", field.decimals));
      bytes.set(value, field.numeric ? off + field.len - value.length : off);
      off += field.len;
    }
  });
  bytes[bytes.length - 1] = 0x1a;
  return buffer;
}
