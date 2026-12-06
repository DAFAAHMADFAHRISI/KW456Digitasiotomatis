import type {
  ExportFormat,
  ExportPreviewResponse,
  ExportResponse,
  HealthResponse,
  ParcelAttributes,
  UploadDigitizeResponse,
} from "../types/geospatial";
import { buildDxfFromPixels, parseDxfFileInBrowser } from "../utils/clientCad";
import { detectImageInBrowser } from "../utils/clientVision";

export const API_BASE_URL: string = "";

function isJsonResponse(res: Response): boolean {
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json");
}

function buildBrowserGeoJson(
  pixelPoints: [number, number][],
  metersPerPixel: number,
  projectedCrs: string,
  anchorX?: number | null,
  anchorY?: number | null,
  attributes?: ParcelAttributes
): string {
  const originX = anchorX ?? 747200; // Approx Sampang in EPSG:23836/32749 meters
  const originY = anchorY ?? 9205000;
  const [refX, refY] = pixelPoints[0] ?? [0, 0];
  const ring = pixelPoints.map(([px, py]) => [
    originX + (px - refX) * metersPerPixel,
    originY - (py - refY) * metersPerPixel,
  ]);
  if (ring.length > 0) ring.push(ring[0]);

  const props: Record<string, string | number> = {
    id: "K1",
    crs: projectedCrs,
  };
  if (attributes) {
    for (const [k, v] of Object.entries(attributes)) {
      if (v && v.trim()) props[k] = v.trim();
    }
  }

  return JSON.stringify(
    {
      type: "FeatureCollection",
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

export const apiClient = {
  getHealth: async (): Promise<HealthResponse> => {
    try {
      const res = await fetch(`${API_BASE_URL}/health`);
      if (res.ok && isJsonResponse(res)) return res.json();
    } catch {
      // Static hosting fallback
    }
    return { status: "ok", mode: "browser" };
  },

  uploadAndDetect: async (
    file: File,
    metersPerPixel: number
  ): Promise<UploadDigitizeResponse> => {
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("meters_per_pixel", String(metersPerPixel));
      const res = await fetch(`${API_BASE_URL}/api/digitize/upload`, {
        method: "POST",
        body: formData,
      });
      if (res.ok && isJsonResponse(res)) {
        return res.json();
      }
      if (res.status !== 404 && res.status !== 405 && isJsonResponse(res)) {
        const err = await res.json().catch(() => ({ detail: "Gagal memproses gambar." }));
        throw new Error(err.detail || "Gagal memproses gambar.");
      }
    } catch (err) {
      if (err instanceof Error && err.message !== "Failed to fetch" && !err.message.includes("NetworkError")) {
        throw err;
      }
    }

    // Browser-side fallback for Netlify static hosting
    const browserRes = await detectImageInBrowser(file, metersPerPixel);
    return {
      ...browserRes,
      detected_objects: browserRes.detected_objects.slice(0, 1),
    };
  },

  exportData: async (payload: {
    pixel_points: [number, number][];
    meters_per_pixel: number;
    projected_crs: string;
    custom_filename?: string;
    export_format: ExportFormat;
    anchor_x?: number | null;
    anchor_y?: number | null;
    attributes?: ParcelAttributes;
  }): Promise<ExportResponse> => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pixel_points: payload.pixel_points,
          meters_per_pixel: payload.meters_per_pixel,
          projected_crs: payload.projected_crs,
          custom_filename: payload.custom_filename,
          export_format: payload.export_format,
          anchor_x: payload.anchor_x ?? null,
          anchor_y: payload.anchor_y ?? null,
          nama_pemilik: payload.attributes?.nama_pemilik || "",
          no_hak: payload.attributes?.no_hak || "",
          nib: payload.attributes?.nib || "",
          desa: payload.attributes?.desa || "",
          kecamatan: payload.attributes?.kecamatan || "",
          keterangan: payload.attributes?.keterangan || "",
        }),
      });
      if (res.ok && isJsonResponse(res)) {
        return res.json();
      }
      if (res.status !== 404 && res.status !== 405 && isJsonResponse(res)) {
        const err = await res.json().catch(() => ({ detail: "Gagal mengekspor data." }));
        throw new Error(err.detail || "Gagal mengekspor data.");
      }
    } catch (err) {
      if (err instanceof Error && err.message !== "Failed to fetch" && !err.message.includes("NetworkError")) {
        throw err;
      }
    }

    // Browser-side fallback for Netlify static hosting
    const cleanName =
      (payload.custom_filename || "hasil_digitasi_bidang")
        .trim()
        .replace(/\.[^.]+$/, "")
        .replace(/[^A-Za-z0-9._-]+/g, "_") || "hasil_digitasi_bidang";

    if (payload.export_format === "dxf") {
      const dxfText = buildDxfFromPixels(payload.pixel_points, payload.meters_per_pixel);
      const blob = new Blob([dxfText], { type: "application/dxf" });
      return {
        requested_format: "dxf",
        actual_format: "dxf",
        filename: `${cleanName}.dxf`,
        download_url: URL.createObjectURL(blob),
      };
    }

    const geojsonText = buildBrowserGeoJson(
      payload.pixel_points,
      payload.meters_per_pixel,
      payload.projected_crs,
      payload.anchor_x,
      payload.anchor_y,
      payload.attributes
    );
    const blob = new Blob([geojsonText], { type: "application/geo+json" });
    return {
      requested_format: payload.export_format,
      actual_format: "geojson",
      filename: `${cleanName}.geojson`,
      download_url: URL.createObjectURL(blob),
      note:
        payload.export_format === "geojson"
          ? null
          : "Mode static Netlify: diekspor sebagai GeoJSON (jalankan server Python lokal untuk Shapefile/GeoPackage).",
    };
  },

  previewUploadedCad: async (file: File): Promise<ExportPreviewResponse> => {
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch(`${API_BASE_URL}/api/exports/preview-upload`, {
        method: "POST",
        body: formData,
      });
      if (res.ok && isJsonResponse(res)) {
        return res.json();
      }
    } catch {
      // Static hosting fallback
    }
    return parseDxfFileInBrowser(file);
  },
};
