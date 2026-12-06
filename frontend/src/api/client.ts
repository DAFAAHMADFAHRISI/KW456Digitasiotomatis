import type {
  ExportFormat,
  ExportPreviewResponse,
  ExportResponse,
  HealthResponse,
  ParcelAttributes,
  UploadDigitizeResponse,
} from "../types/geospatial";

export const API_BASE_URL: string = "";

export const apiClient = {
  getHealth: async (): Promise<HealthResponse> => {
    const res = await fetch(`${API_BASE_URL}/health`);
    if (!res.ok) throw new Error("Server tidak merespons");
    return res.json();
  },

  uploadAndDetect: async (
    file: File,
    metersPerPixel: number
  ): Promise<UploadDigitizeResponse> => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("meters_per_pixel", String(metersPerPixel));
    const res = await fetch(`${API_BASE_URL}/api/digitize/upload`, {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: "Gagal memproses gambar." }));
      throw new Error(err.detail || "Gagal memproses gambar.");
    }
    return res.json();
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
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: "Gagal mengekspor data." }));
      throw new Error(err.detail || "Gagal mengekspor data.");
    }
    return res.json();
  },

  previewUploadedCad: async (file: File): Promise<ExportPreviewResponse> => {
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetch(`${API_BASE_URL}/api/exports/preview-upload`, {
      method: "POST",
      body: formData,
    });
    if (!res.ok) throw new Error("Gagal membaca file CAD.");
    return res.json();
  },
};
