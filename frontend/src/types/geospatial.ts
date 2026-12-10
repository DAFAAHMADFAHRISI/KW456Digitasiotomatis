export type WorkflowStep =
  | "digitasi"
  | "kalibrasi"
  | "export";

export type ExportFormat = "geojson" | "shapefile" | "geopackage" | "dxf" | "csv";

export interface PolygonCalibration {
  officialAreaInput: string;
  officialAreaM2: number | null;
  metersPerPixel: number | null;
  isLocked: boolean;
}

export type AreaDiffStatus = "good" | "warn" | "bad";

export interface AreaDiffResult {
  diffM2: number;
  diffPercent: number;
  status: AreaDiffStatus;
}

export interface ParcelMetricSummary {
  pixelArea: number;
  areaM2: number | null;
  officialAreaM2: number | null;
  diffM2: number | null;
  diffPercent: number | null;
  diffStatus: AreaDiffStatus | null;
  metersPerPixel: number | null;
  isCalibrated: boolean;
  isLocked: boolean;
  sideLengthsM: number[];
}

export interface ExportCalibrationAttributes {
  luas_m2: number | null;
  luas_resmi_m2: number | null;
  selisih_m2: number | null;
  skala_m_per_px: number | null;
}

export interface HealthResponse {
  status: string;
  mode?: string;
}

export interface GeoJSONGeometry {
  type: "Polygon" | "MultiPolygon" | "Point" | "LineString";
  coordinates: unknown;
}

export interface DetectedObjectItem {
  id: number;
  index: number;
  object_type: string;
  confidence_score: number;
  pixel_points: [number, number][];
  pixel_area: number;
  area_sqm: number;
  perimeter_m: number;
  geojson: GeoJSONGeometry;
  validation_status: string;
}

export interface UploadDigitizeResponse {
  file_id?: number;
  job_id?: number;
  job_code?: string;
  original_filename: string;
  total_pages: number;
  selected_page: number;
  source_mode: string;
  image_width: number;
  image_height: number;
  original_image_url: string;
  overlay_image_url: string;
  detected_objects: DetectedObjectItem[];
}

export interface ParcelAttributes {
  nama_pemilik: string;
  no_hak: string;
  nib: string;
  desa: string;
  kecamatan: string;
  keterangan: string;
}

export interface ExportParcel {
  parcel_id: number;
  k_id: string;
  pixel_points: [number, number][];
  official_area_m2?: number;
  attributes: ParcelAttributes;
}

export interface BatchExportPayload {
  parcels: ExportParcel[];
  reference_pixel: [number, number];
  meters_per_pixel: number;
  projected_crs: string;
  custom_filename: string;
  export_format: ExportFormat;
  anchor_x: number | null;
  anchor_y: number | null;
}

export interface ExportResponse {
  requested_format: string;
  actual_format: string;
  filename: string;
  download_url: string;
  output_path?: string;
  note?: string | null;
}

export interface ExportPreviewPolygon {
  label: string;
  area_sqm: number | null;
  official_area_sqm?: number | null;
  diff_sqm?: number | null;
  scale_m_per_px?: number | null;
  points: [number, number][];
}

export interface ExportPreviewResponse {
  filename: string;
  format: string;
  file_size_bytes: number;
  total_entities: number;
  bounds: {
    min_x: number;
    min_y: number;
    max_x: number;
    max_y: number;
  };
  polygons: ExportPreviewPolygon[];
}

export interface GeoJSONFeatureCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id?: number;
    geometry: GeoJSONGeometry;
    properties: Record<string, unknown>;
  }[];
}

export type PolygonSource = "auto" | "click" | "manual";

export interface DigitizedParcel {
  id: string;                         // "K1", "K2", ...
  label: string;
  points: [number, number][];         // koordinat piksel
  pixelArea: number;
  source: PolygonSource;              // dari upload, klik dalam bidang, atau manual
  calibration: PolygonCalibration;    // per bidang
  attributes: ParcelAttributes;       // per bidang (pemilik, no hak, NIB, dll.)
}