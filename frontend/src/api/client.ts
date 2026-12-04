import type {
  ExportPreviewResponse,
  ExportResponse,
  HealthResponse,
  UploadDigitizeResponse,
} from "../types/geospatial";
import { buildDxfFromPixels, parseDxfFileInBrowser } from "../utils/clientCad";
import { detectImageInBrowser } from "../utils/clientVision";

export const API_BASE_URL: string =
  import.meta.env.VITE_API_BASE_URL ||
  (window.location.port === "5173" ? "http://127.0.0.1:8000" : "");

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, init);
  const contentType = response.headers.get("content-type") || "";
  if (!response.ok || !contentType.includes("application/json")) {
    throw new Error(`HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export const apiClient = {
  getHealth: async (): Promise<HealthResponse> => {
    try {
      return await requestJson<HealthResponse>("/health");
    } catch {
      return { status: "ok", database: "none", version: "browser" };
    }
  },

  uploadAndDetect: async (
    file: File,
    metersPerPixel: number
  ): Promise<UploadDigitizeResponse> => {
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("meters_per_pixel", String(metersPerPixel));
      return await requestJson<UploadDigitizeResponse>("/api/digitize/upload", {
        method: "POST",
        body: form,
      });
    } catch {
      return detectImageInBrowser(file, metersPerPixel);
    }
  },

  exportCad: async (payload: {
    pixel_points: [number, number][];
    meters_per_pixel: number;
    projected_crs: string;
    custom_filename?: string;
    export_format?: "dwg" | "dxf" | "geojson";
  }): Promise<ExportResponse> => {
    try {
      return await requestJson<ExportResponse>("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pixel_points: payload.pixel_points,
          meters_per_pixel: payload.meters_per_pixel,
          projected_crs: payload.projected_crs,
          custom_filename: payload.custom_filename?.trim() || null,
          export_format: payload.export_format ?? "dwg",
        }),
      });
    } catch {
      const cleanName =
        (payload.custom_filename || "hasil_digitasi_bidang")
          .trim()
          .replace(/\.[^.]+$/, "")
          .replace(/[^A-Za-z0-9._-]+/g, "_") || "hasil_digitasi_bidang";
      const dxfText = buildDxfFromPixels(
        payload.pixel_points,
        payload.meters_per_pixel
      );
      const blob = new Blob([dxfText], { type: "application/dxf" });
      const blobUrl = URL.createObjectURL(blob);
      return {
        export_id: 1,
        requested_format: "dwg",
        actual_format: "dxf",
        filename: `${cleanName}.dxf`,
        download_url: blobUrl,
        note: null,
      };
    }
  },

  previewUploadedCad: async (file: File): Promise<ExportPreviewResponse> => {
    try {
      const form = new FormData();
      form.append("file", file);
      return await requestJson<ExportPreviewResponse>(
        "/api/exports/preview-upload",
        {
          method: "POST",
          body: form,
        }
      );
    } catch {
      return parseDxfFileInBrowser(file);
    }
  },
};
