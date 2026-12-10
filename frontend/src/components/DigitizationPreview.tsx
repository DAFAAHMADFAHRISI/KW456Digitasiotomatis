import { useMemo } from "react";
import { pointOnFeature, polygon } from "@turf/turf";
import type { DetectedObjectItem, ParcelAttributes } from "../types/geospatial";
import { openRing, type ImagePoint } from "../utils/digitizingGeometry";

const WIDTH = 720;
const HEIGHT = 280;
const PADDING = 28;

function fitParcels(parcels: DetectedObjectItem[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const drawable = parcels.flatMap(({ id, index, pixel_points }) => {
    const ring = openRing(pixel_points);
    if (ring.length < 3 || ring.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return [];
    for (const [x, y] of ring) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    return [{ id, index, ring }];
  });
  if (!drawable.length) return [];

  // Use one transform for every parcel so shared vertices and relative positions stay aligned.
  const dx = maxX - minX;
  const dy = maxY - minY;
  const scale = Math.min((WIDTH - 2 * PADDING) / Math.max(1, dx), (HEIGHT - 2 * PADDING) / Math.max(1, dy));
  const left = (WIDTH - dx * scale) / 2;
  const top = (HEIGHT - dy * scale) / 2;
  return drawable.map(({ id, index, ring }) => {
    const points: ImagePoint[] = ring.map(([x, y]) => [left + (x - minX) * scale, top + (y - minY) * scale]);
    const [labelX, labelY] = pointOnFeature(polygon([[...points, points[0]]])).geometry.coordinates;
    return { id, label: `K${index}`, labelX, labelY, points, outline: points.map((p) => p.join(",")).join(" ") };
  });
}

export function DigitizationPreview({ parcels, activeId, attributes }: {
  parcels: DetectedObjectItem[];
  activeId: number;
  attributes: ParcelAttributes;
}) {
  const shapes = useMemo(() => fitParcels(parcels), [parcels]);
  const active = shapes.find((shape) => shape.id === activeId);
  const attrLines = [
    attributes.nama_pemilik && `Pemilik: ${attributes.nama_pemilik}`,
    attributes.no_hak && `No. Hak: ${attributes.no_hak}`,
    attributes.nib && `NIB: ${attributes.nib}`,
    attributes.desa && `Desa: ${attributes.desa}`,
    attributes.kecamatan && `Kec: ${attributes.kecamatan}`,
    attributes.keterangan && `Ket: ${attributes.keterangan}`,
  ].filter(Boolean);

  return (
    <div className="digitization-preview">
      <h2 className="section-heading" aria-live="polite">Pratinjau Hasil Digitasi ({parcels.length} bidang dipilih)</h2>
      <p className="caption-text digitization-preview-caption">
        Pratinjau mengikuti daftar bidang untuk Unduh pilihan.{active && <> Bidang aktif: <strong>{active.label}</strong>.</>}
      </p>
      <div className="export-preview-pane digitization-preview-pane">
        {shapes.length ? (
          <svg className="digitization-preview-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img"
            aria-label={`Pratinjau ${shapes.length} bidang${active ? `, bidang aktif ${active.label}` : ""}`}>
            {shapes.filter((shape) => shape.id !== activeId).map((shape) => (
              <polygon key={shape.id} className="digitization-preview-outline" points={shape.outline} />
            ))}
            {active && (
              <g className="digitization-preview-active">
                <polygon className="digitization-preview-outline" points={active.outline} />
                {active.points.map(([x, y], index) => <circle key={index} cx={x} cy={y} r={3} />)}
              </g>
            )}
            {shapes.map((shape) => (
              <text key={shape.id} className={shape.id === activeId ? "digitization-preview-label is-active" : "digitization-preview-label"}
                x={shape.labelX} y={shape.labelY} textAnchor="middle" dominantBaseline="central">{shape.label}</text>
            ))}
          </svg>
        ) : <p className="empty-preview">{parcels.length ? "Belum ada poligon yang dapat ditampilkan." : "Belum ada bidang dipilih. Centang bidang untuk melihat pratinjau."}</p>}
      </div>
      {active && attrLines.length > 0 && (
        <p className="caption-text"><strong>{active.label}:</strong> {attrLines.join(" · ")}</p>
      )}
    </div>
  );
}
