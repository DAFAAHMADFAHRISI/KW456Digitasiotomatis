import type {
  BatchExportPayload,
  ExportPreviewResponse,
  ExportResponse,
  HealthResponse,
  UploadDigitizeResponse,
} from "../types/geospatial";
import { parseDxfFileInBrowser } from "../utils/clientCad";
import type { BrowserExportResult } from "../utils/browserExport";

export const API_BASE_URL: string = "";

function isLocalBackend(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1";
}

function isJsonResponse(res: Response): boolean {
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json");
}

export const apiClient = {
  getHealth: async (): Promise<HealthResponse> => {
    if (isLocalBackend()) {
      try {
        const res = await fetch(`${API_BASE_URL}/health`);
        if (res.ok && isJsonResponse(res)) return res.json();
      } catch {
        // Static hosting fallback
      }
    }
    return { status: "ok", mode: "browser" };
  },

  uploadAndDetect: async (
    file: File,
    metersPerPixel: number
  ): Promise<UploadDigitizeResponse> => {
    if (isLocalBackend()) {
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
        if (
          err instanceof Error &&
          err.message !== "Failed to fetch" &&
          !err.message.includes("NetworkError")
        ) {
          throw err;
        }
      }
    }

    // Browser-side processing for Netlify / static hosting
    const { detectImageInBrowser } = await import("../utils/clientVision");
    const browserRes = await detectImageInBrowser(file, metersPerPixel);
    let objs = browserRes.detected_objects.slice(0, 5);
    if (objs.length === 0) {
      const w = browserRes.image_width;
      const h = browserRes.image_height;
      const pts: [number, number][] = [
        [Math.round(w * 0.25), Math.round(h * 0.25)],
        [Math.round(w * 0.75), Math.round(h * 0.25)],
        [Math.round(w * 0.75), Math.round(h * 0.75)],
        [Math.round(w * 0.25), Math.round(h * 0.75)],
      ];
      objs = [
        {
          id: 1,
          index: 1,
          object_type: "land_parcel",
          confidence_score: 0.5,
          pixel_points: pts,
          pixel_area: Math.round(w * h * 0.25),
          area_sqm: 0,
          perimeter_m: 0,
          geojson: { type: "Polygon", coordinates: [[]] },
          validation_status: "ready",
        },
      ];
    }
    return {
      ...browserRes,
      detected_objects: objs,
    };
  },

  exportData: async (payload: BatchExportPayload): Promise<ExportResponse> => {
    if (isLocalBackend()) {
      let res: Response | undefined;
      try {
        res = await fetch(`${API_BASE_URL}/api/export/batch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
      }
      if (res?.ok && isJsonResponse(res)) return res.json();
      if (res && !res.ok && ![404, 405].includes(res.status)) {
        const err = await res.json().catch(() => null);
        const detail = err?.detail;
        const message = Array.isArray(detail) ? detail.map((item) => item.msg).join("; ") : detail;
        throw new Error(typeof message === "string" ? message : `Server gagal mengekspor data (HTTP ${res.status}).`);
      }
    }

    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("../utils/browserExport.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<BrowserExportResult | { error: string }>) => {
        worker.terminate();
        if ("error" in e.data) { reject(new Error(e.data.error)); return; }
        const { blob, ...file } = e.data;
        resolve({ ...file, download_url: URL.createObjectURL(blob) });
      };
      worker.onerror = () => { worker.terminate(); reject(new Error("Pemrosesan ekspor di browser gagal dimulai.")); };
      worker.onmessageerror = () => { worker.terminate(); reject(new Error("Browser tidak dapat membaca hasil ekspor.")); };
      try { worker.postMessage(payload); }
      catch { worker.terminate(); reject(new Error("Data bidang tidak dapat dikirim ke pemroses ekspor.")); }
    });
  },

  previewUploadedCad: async (file: File): Promise<ExportPreviewResponse> => {
    if (isLocalBackend()) {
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
    }
    return parseDxfFileInBrowser(file);
  },
};
