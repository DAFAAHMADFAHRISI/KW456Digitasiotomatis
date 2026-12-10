import { useState, type ChangeEvent } from "react";
import { apiClient } from "../api/client";
import type { ExportPreviewResponse } from "../types/geospatial";
import {
  formatAreaM2,
  formatScaleMPerPx,
  formatSignedDiffM2,
} from "../utils/geospatialCalc";

export function ExportPreviewLayout() {
  const [preview, setPreview] = useState<ExportPreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSelectFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.previewUploadedCad(file);
      setPreview(data);
    } catch (err) {
      setPreview(null);
      setError(
        err instanceof Error ? err.message : "Gagal membaca file .dwg / .dxf."
      );
    } finally {
      setLoading(false);
    }
  }

  const renderSvgPreview = (data: ExportPreviewResponse) => {
    const width = 900;
    const height = 420;
    const pad = 36;
    const dx = Math.max(1e-9, data.bounds.max_x - data.bounds.min_x);
    const dy = Math.max(1e-9, data.bounds.max_y - data.bounds.min_y);
    const scale = Math.min((width - pad * 2) / dx, (height - pad * 2) / dy);

    const projectPt = (x: number, y: number): [number, number] => {
      const sx = pad + (x - data.bounds.min_x) * scale;
      const sy = height - pad - (y - data.bounds.min_y) * scale;
      return [sx, sy];
    };

    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="cad-svg"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Preview Hasil Export CAD"
      >
        {data.polygons.map((poly, idx) => {
          const pts = poly.points.map(([x, y]) => projectPt(x, y));
          const pointsAttr = pts.map(([x, y]) => `${x},${y}`).join(" ");

          return (
            <g key={`${poly.label}-${idx}`}>
              <polygon
                points={pointsAttr}
                fill="none"
                stroke="#3b82f6"
                strokeWidth="2.5"
              />
            </g>
          );
        })}
      </svg>
    );
  };

  return (
    <div className="export-layout-single">
      <div className="upload-bar">
        <label className="file-picker">
          <span>{loading ? "Membaca file..." : "Pilih File .DWG / .DXF"}</span>
          <input
            type="file"
            accept=".dwg,.dxf"
            onChange={handleSelectFile}
            disabled={loading}
          />
        </label>
        {preview && (
          <span className="muted-sm">
            {preview.filename} ({preview.format.toUpperCase()} ·{" "}
            {preview.total_entities} entitas ·{" "}
            {(preview.file_size_bytes / 1024).toFixed(1)} KB)
          </span>
        )}
      </div>

      {error && <div className="alert-err">{error}</div>}

      {preview && preview.polygons.length > 0 && preview.polygons[0].area_sqm !== null && (
        <div className="calibration-summary-box" style={{ marginBottom: 12 }}>
          <div className="cal-summary-row">
            <span>Luas terukur:</span>
            <strong>{formatAreaM2(preview.polygons[0].area_sqm)} m²</strong>
          </div>
          {preview.polygons[0].official_area_sqm != null && (
            <div className="cal-summary-row">
              <span>Luas resmi:</span>
              <strong>{formatAreaM2(preview.polygons[0].official_area_sqm)} m²</strong>
            </div>
          )}
          {preview.polygons[0].diff_sqm != null && (
            <div className="cal-summary-row">
              <span>Selisih:</span>
              <strong>{formatSignedDiffM2(preview.polygons[0].diff_sqm)} m²</strong>
            </div>
          )}
          {preview.polygons[0].scale_m_per_px != null && (
            <div className="cal-summary-row">
              <span>Skala:</span>
              <span>{formatScaleMPerPx(preview.polygons[0].scale_m_per_px, 4)} m/px</span>
            </div>
          )}
        </div>
      )}

      <div className="export-preview-pane">
        {preview ? (
          renderSvgPreview(preview)
        ) : (
          <div className="empty-preview">
            Silakan pilih file .dwg / .dxf hasil export untuk melihat hasilnya.
          </div>
        )}
      </div>
    </div>
  );
}
