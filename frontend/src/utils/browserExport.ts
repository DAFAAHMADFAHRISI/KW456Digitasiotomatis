import type { BatchExportPayload, ExportResponse } from "../types/geospatial";
import { buildDxfFromProjected } from "./parcelDxf";
import { buildBrowserGeoJson, buildBrowserShapefileZip, projectParcels } from "./clientGeo";

export type BrowserExportResult = Omit<ExportResponse, "download_url"> & { blob: Blob };

export async function exportInBrowser(payload: BatchExportPayload): Promise<BrowserExportResult> {
  const { export_format: format, projected_crs: crs } = payload;
  const stem = payload.custom_filename.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "").slice(0, 100) || "hasil_digitasi_bidang";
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
