export type ProjectStatus = "draft" | "processing" | "completed" | "archived";
export type ProcessingStatus =
  | "queued"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled";
export type LogLevel = "info" | "warning" | "error";

export type WorkflowStep =
  | "digitasi"
  | "pilih"
  | "editor"
  | "kalibrasi"
  | "export"
  | "hasil";

export interface HealthResponse {
  status: string;
  database: string;
  version: string;
}

export interface Project {
  id: number;
  user_id: number;
  project_code: string;
  project_name: string;
  description: string | null;
  map_type: string;
  coordinate_system: string | null;
  status: ProjectStatus;
  created_at: string;
  updated_at: string;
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
  file_id: number;
  job_id: number;
  job_code: string;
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

export interface PromoteFeatureResponse {
  feature_id: number;
  feature_code: string;
  feature_name: string | null;
  area_sqm: number | null;
  perimeter_m: number | null;
  coordinate_system: string;
}

export interface ExportResponse {
  export_id: number;
  requested_format: string;
  actual_format: string;
  filename: string;
  download_url: string;
  note?: string | null;
}

export interface ExportHistoryItem {
  id: number;
  project_id: number;
  user_id: number;
  export_format: string;
  filename: string;
  download_url: string;
  export_status: string;
  created_at: string | null;
}

export interface ExportPreviewPolygon {
  label: string;
  area_sqm: number | null;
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

export interface FeatureProperties {
  feature_code: string;
  feature_name: string | null;
  feature_type: string;
  area_sqm: number | null;
  perimeter_m: number | null;
  coordinate_system: string;
  validation_status: string;
}

export interface GeoJSONFeature {
  type: "Feature";
  id: number;
  geometry: GeoJSONGeometry;
  properties: FeatureProperties;
}

export interface GeoJSONFeatureCollection {
  type: "FeatureCollection";
  features: GeoJSONFeature[];
}
