import type {
  ExportPreviewResponse,
  ExportResponse,
  HealthResponse,
  UploadDigitizeResponse,
} from "../types/geospatial";
import { buildDxfFromPixels, parseDxfFileInBrowser } from "../utils/clientCad";
import { detectImageInBrowser } from "../utils/clientVision";

export const API_BASE_URL: string = "";

export const apiClient = {
  getHealth: async (): Promise<HealthResponse> => ({
    status: "ok",
    database: "none",
    version: "unified",
  }),

  uploadAndDetect: async (
    file: File,
    metersPerPixel: number
  ): Promise<UploadDigitizeResponse> => detectImageInBrowser(file, metersPerPixel),

  exportCad: async (payload: {
    pixel_points: [number, number][];
    meters_per_pixel: number;
    projected_crs: string;
    custom_filename?: string;
    export_format?: "dwg" | "dxf" | "geojson";
  }): Promise<ExportResponse> => {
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
  },

  previewUploadedCad: async (file: File): Promise<ExportPreviewResponse> =>
    parseDxfFileInBrowser(file),
};
