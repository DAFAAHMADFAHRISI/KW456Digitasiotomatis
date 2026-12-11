import type { DetectedObjectItem } from "../types/geospatial";
import { computePixelArea, type ImagePoint } from "../utils/digitizingGeometry";

const outline = (ring: ImagePoint[]) => ring.map((p) => p.join(",")).join(" ");
const area = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });

export function AreaAdjustmentPreview({ imageUrl, width, height, original, proposed, scale }: {
  imageUrl: string; width: number; height: number;
  original: DetectedObjectItem[]; proposed: DetectedObjectItem[]; scale: number;
}) {
  const changed = proposed.flatMap((parcel, i) => parcel !== original[i] ? [{ before: original[i], after: parcel }] : []);
  return (
    <figure>
      <figcaption><strong>Pratinjau penyesuaian batas</strong> · Garis putus-putus: sebelum; garis utuh: usulan.</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Batas bidang sebelum dan sesudah usulan, di atas gambar peta">
        <image href={imageUrl} width={width} height={height} />
        {changed.map(({ before, after }) => (
          <g key={after.id}>
            <title>K{after.index}</title>
            <polygon points={outline(before.pixel_points)} className="area-preview-before" />
            <polygon points={outline(after.pixel_points)} className="area-preview-after" />
          </g>
        ))}
      </svg>
      <ul>
        {changed.map(({ before, after }) => (
          <li key={after.id}>K{after.index}: {area.format(computePixelArea(before.pixel_points) * scale ** 2)} → {area.format(computePixelArea(after.pixel_points) * scale ** 2)} m²</li>
        ))}
      </ul>
    </figure>
  );
}
