import type {
  ExportPreviewResponse,
  ExportResponse,
  HealthResponse,
  UploadDigitizeResponse,
} from "../types/geospatial";

export const API_BASE_URL: string =
  import.meta.env.VITE_API_BASE_URL ||
  (window.location.port === "5173" ? "http://127.0.0.1:8000" : "");

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, init);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export const apiClient = {
  getHealth: (): Promise<HealthResponse> =>
    requestJson<HealthResponse>("/health"),

  uploadAndDetect: (
    file: File,
    metersPerPixel: number
  ): Promise<UploadDigitizeResponse> => {
    const form = new FormData();
    form.append("file", file);
    form.append("meters_per_pixel", String(metersPerPixel));
    return requestJson<UploadDigitizeResponse>("/api/digitize/upload", {
      method: "POST",
      body: form,
    });
  },

  exportCad: (payload: {
    pixel_points: [number, number][];
    meters_per_pixel: number;
    projected_crs: string;
    custom_filename?: string;
    export_format?: "dwg" | "dxf" | "geojson";
  }): Promise<ExportResponse> =>
    requestJson<ExportResponse>("/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pixel_points: payload.pixel_points,
        meters_per_pixel: payload.meters_per_pixel,
        projected_crs: payload.projected_crs,
        custom_filename: payload.custom_filename?.trim() || null,
        export_format: payload.export_format ?? "dwg",
      }),
    }),

  previewUploadedCad: (file: File): Promise<ExportPreviewResponse> => {
    const form = new FormData();
    form.append("file", file);
    return requestJson<ExportPreviewResponse>("/api/exports/preview-upload", {
      method: "POST",
      body: form,
    });
  },
};
