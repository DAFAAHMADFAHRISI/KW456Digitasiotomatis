import { useState, type ChangeEvent } from "react";
import { apiClient } from "../api/client";
import type { ExportPreviewResponse } from "../types/geospatial";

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
        <defs>
          <pattern
            id="cad-grid"
            width="32"
            height="32"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 32 0 L 0 0 0 32"
              fill="none"
              stroke="#1e293b"
              strokeWidth="1"
            />
          </pattern>
        </defs>
        <rect width={width} height={height} fill="#0b1120" />
        <rect width={width} height={height} fill="url(#cad-grid)" />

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
