import type {
  ExportHistoryItem,
  ExportPreviewResponse,
  ExportResponse,
  GeoJSONFeatureCollection,
  HealthResponse,
  Project,
  PromoteFeatureResponse,
  UploadDigitizeResponse,
} from "../types/geospatial";

export const API_BASE_URL: string =
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000";

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, init);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export const apiClient = {
  getHealth: (): Promise<HealthResponse> => requestJson<HealthResponse>("/health"),

  listProjects: (): Promise<Project[]> => requestJson<Project[]>("/api/projects"),

  uploadAndDetect: (
    file: File,
    projectId: number,
    metersPerPixel: number
  ): Promise<UploadDigitizeResponse> => {
    const form = new FormData();
    form.append("file", file);
    form.append("project_id", String(projectId));
    form.append("user_id", "1");
    form.append("meters_per_pixel", String(metersPerPixel));
    return requestJson<UploadDigitizeResponse>("/api/digitize/upload", {
      method: "POST",
      body: form,
    });
  },

  updateDetectedPixels: (
    detectedId: number,
    payload: {
      pixel_points: [number, number][];
      image_width: number;
      image_height: number;
      meters_per_pixel: number;
    }
  ): Promise<{
    id: number;
    pixel_points: [number, number][];
    area_sqm: number;
    perimeter_m: number;
    validation_status: string;
  }> =>
    requestJson(`/api/detected-objects/${detectedId}/pixels`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  promoteDetectedObject: (
    detectedId: number,
    payload: {
      project_id: number;
      feature_code: string;
      feature_name: string;
      projected_crs: string;
    }
  ): Promise<PromoteFeatureResponse> =>
    requestJson<PromoteFeatureResponse>(
      `/api/detected-objects/${detectedId}/promote`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    ),

  getProjectGeoJSON: (projectId: number): Promise<GeoJSONFeatureCollection> =>
    requestJson<GeoJSONFeatureCollection>(`/api/projects/${projectId}/geojson`),

  exportProject: (
    projectId: number,
    exportFormat: "dwg" | "dxf" | "geojson",
    projectedCrs: string,
    customFilename?: string,
    featureIds?: number[]
  ): Promise<ExportResponse> =>
    requestJson<ExportResponse>(`/api/projects/${projectId}/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: 1,
        export_format: exportFormat,
        projected_crs: projectedCrs,
        custom_filename: customFilename?.trim() || null,
        feature_ids: featureIds && featureIds.length > 0 ? featureIds : null,
      }),
    }),

  listProjectExports: (projectId: number): Promise<ExportHistoryItem[]> =>
    requestJson<ExportHistoryItem[]>(`/api/projects/${projectId}/exports`),

  getExportPreview: (filename: string): Promise<ExportPreviewResponse> =>
    requestJson<ExportPreviewResponse>(
      `/api/exports/preview/${encodeURIComponent(filename)}`
    ),

  previewUploadedCad: (file: File): Promise<ExportPreviewResponse> => {
    const form = new FormData();
    form.append("file", file);
    return requestJson<ExportPreviewResponse>("/api/exports/preview-upload", {
      method: "POST",
      body: form,
    });
  },
};
