import type {
  ExportCalibrationAttributes,
  ExportFormat,
  ExportPreviewResponse,
  ExportResponse,
  HealthResponse,
  ParcelAttributes,
  UploadDigitizeResponse,
} from "../types/geospatial";
import {
  buildCsvFromParcel,
  buildDxfFromPixels,
  parseDxfFileInBrowser,
} from "../utils/clientCad";
import { detectImageInBrowser } from "../utils/clientVision";

export const API_BASE_URL: string = "";

function buildBrowserGeoJson(
  pixelPoints: [number, number][],
  metersPerPixel: number,
  projectedCrs: string,
  anchorX?: number | null,
  anchorY?: number | null,
  attributes?: ParcelAttributes,
  calibrationAttributes?: ExportCalibrationAttributes,
  parcelLabel?: string
): string {
  const originX = anchorX ?? 747200; // Approx Sampang in EPSG:23836/32749 meters
  const originY = anchorY ?? 9205000;
  const [refX, refY] = pixelPoints[0] ?? [0, 0];
  const ring = pixelPoints.map(([px, py]) => [
    originX + (px - refX) * metersPerPixel,
    originY - (py - refY) * metersPerPixel,
  ]);
  if (ring.length > 0) ring.push(ring[0]);

  const props: Record<string, string | number | null> = {
    id: parcelLabel || "K1",
    crs: projectedCrs,
  };
  if (calibrationAttributes) {
    props.luas_m2 =
      calibrationAttributes.luas_m2 !== null
        ? Number(calibrationAttributes.luas_m2.toFixed(2))
        : null;
    props.luas_resmi_m2 =
      calibrationAttributes.luas_resmi_m2 !== null
        ? Number(calibrationAttributes.luas_resmi_m2.toFixed(2))
        : null;
    props.selisih_m2 =
      calibrationAttributes.selisih_m2 !== null
        ? Number(calibrationAttributes.selisih_m2.toFixed(2))
        : null;
    props.skala_m_per_px =
      calibrationAttributes.skala_m_per_px !== null
        ? Number(calibrationAttributes.skala_m_per_px.toFixed(6))
        : null;
  }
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
    return { status: "ok", mode: "browser" };
  },

  uploadAndDetect: async (
    file: File,
    metersPerPixel: number
  ): Promise<UploadDigitizeResponse> => {
    const browserRes = await detectImageInBrowser(file, metersPerPixel);
    let objs = browserRes.detected_objects.slice(0, 1);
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

  exportData: async (payload: {
    pixel_points: [number, number][];
    meters_per_pixel: number;
    projected_crs: string;
    custom_filename?: string;
    export_format: ExportFormat;
    anchor_x?: number | null;
    anchor_y?: number | null;
    attributes?: ParcelAttributes;
    calibration_attributes?: ExportCalibrationAttributes;
    parcel_label?: string;
  }): Promise<ExportResponse> => {
    const cleanName =
      (payload.custom_filename || "hasil_digitasi_bidang")
        .trim()
        .replace(/\.[^.]+$/, "")
        .replace(/[^A-Za-z0-9._-]+/g, "_") || "hasil_digitasi_bidang";

    if (payload.export_format === "dxf") {
      const dxfText = buildDxfFromPixels(
        payload.pixel_points,
        payload.meters_per_pixel,
        payload.calibration_attributes,
        payload.attributes
      );
      const blob = new Blob([dxfText], { type: "application/dxf" });
      return {
        requested_format: "dxf",
        actual_format: "dxf",
        filename: `${cleanName}.dxf`,
        download_url: URL.createObjectURL(blob),
      };
    }

    if (payload.export_format === "csv") {
      const csvText = buildCsvFromParcel({
        label: payload.parcel_label || "K1",
        pixelPoints: payload.pixel_points,
        metersPerPixel: payload.meters_per_pixel,
        projectedCrs: payload.projected_crs,
        calibrationAttrs: payload.calibration_attributes,
        parcelAttrs: payload.attributes,
      });
      const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
      return {
        requested_format: "csv",
        actual_format: "csv",
        filename: `${cleanName}.csv`,
        download_url: URL.createObjectURL(blob),
      };
    }

    const geojsonText = buildBrowserGeoJson(
      payload.pixel_points,
      payload.meters_per_pixel,
      payload.projected_crs,
      payload.anchor_x,
      payload.anchor_y,
      payload.attributes,
      payload.calibration_attributes,
      payload.parcel_label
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
          : "Mode frontend murni: diekspor sebagai GeoJSON lengkap dengan atribut kalibrasi.",
    };
  },

  previewUploadedCad: async (file: File): Promise<ExportPreviewResponse> => {
    return parseDxfFileInBrowser(file);
  },
};
