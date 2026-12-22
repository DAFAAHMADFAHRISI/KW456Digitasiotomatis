import type { BatchExportPayload, ExportResponse } from "../types/geospatial";
import { buildDxfFromProjected } from "./parcelDxf";
import { buildBrowserGeoJson, buildBrowserShapefileZip, projectParcels } from "./clientGeo";

export type BrowserExportResult = Omit<ExportResponse, "download_url"> & { blob: Blob };

export function normalizeExportStem(customFilename: string | null | undefined): string {
  let name = (customFilename ?? "").trim().replace(/\\/g, "/").split("/").pop() ?? "";
  name = name.replace(/(?:_shp\.zip|\.geojson|\.gpkg|\.dxf|\.dwg|\.shp|\.zip)+$/i, "");
  return name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "").slice(0, 100)
    .replace(/[._-]+$/g, "") || "hasil_digitasi";
}

export async function exportInBrowser(payload: BatchExportPayload): Promise<BrowserExportResult> {
  const { export_format: format } = payload;
  const crs = payload.georeferenced ? payload.projected_crs : "LOCAL_M";
  const stem = normalizeExportStem(payload.custom_filename);
  const parcels = projectParcels(payload);
  if (format === "shapefile") return {
    requested_format: format, actual_format: format, filename: `${stem}_shp.zip`,
    blob: await buildBrowserShapefileZip(Array.from(parcels), crs, stem),
  };
  if (format === "dxf") return {
    requested_format: format, actual_format: format, filename: `${stem}.dxf`, blob: buildDxfFromProjected(parcels),
  };
  return {
    requested_format: format, actual_format: "geojson", filename: `${stem}.geojson`,
    blob: buildBrowserGeoJson(parcels, crs, stem),
    note: format === "geopackage" ? "GeoPackage memerlukan backend lokal. Pilihan Anda diunduh sebagai satu file GeoJSON." : null,
  };
}
