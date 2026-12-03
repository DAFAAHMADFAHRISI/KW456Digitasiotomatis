import { useRef, useState, type PointerEvent } from "react";

interface InteractivePolygonOverlayProps {
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  points: [number, number][];
  onChangePoints: (nextPoints: [number, number][]) => void;
  onSaveEdits: () => void;
  saving: boolean;
  savedMessage: string | null;
}

export function InteractivePolygonOverlay({
  imageUrl,
  imageWidth,
  imageHeight,
  points,
  onChangePoints,
  onSaveEdits,
  saving,
  savedMessage,
}: InteractivePolygonOverlayProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);

  const strokeWidth = Math.max(3, Math.round(imageWidth * 0.0028));
  const vertexRadius = Math.max(8, Math.round(imageWidth * 0.0065));
  const midRadius = Math.max(6, Math.round(imageWidth * 0.0045));

  function clientToImageCoords(
    clientX: number,
    clientY: number
  ): [number, number] | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = Math.round(((clientX - rect.left) / rect.width) * imageWidth);
    const y = Math.round(((clientY - rect.top) / rect.height) * imageHeight);
    return [
      Math.max(0, Math.min(imageWidth, x)),
      Math.max(0, Math.min(imageHeight, y)),
    ];
  }

  function handlePointerMove(e: PointerEvent<SVGSVGElement>) {
    if (draggingIdx === null) return;
    const coords = clientToImageCoords(e.clientX, e.clientY);
    if (!coords) return;
    const updated = points.map((pt, idx) =>
      idx === draggingIdx ? coords : pt
    );
    onChangePoints(updated);
  }

  function handlePointerUp() {
    setDraggingIdx(null);
  }

  function handleAddMidpoint(afterIdx: number) {
    const p1 = points[afterIdx];
    const p2 = points[(afterIdx + 1) % points.length];
    const mid: [number, number] = [
      Math.round((p1[0] + p2[0]) / 2),
      Math.round((p1[1] + p2[1]) / 2),
    ];
    const next = [...points];
    next.splice(afterIdx + 1, 0, mid);
    onChangePoints(next);
  }

  function handleRemoveVertex(idx: number) {
    if (points.length <= 3) return;
    onChangePoints(points.filter((_, i) => i !== idx));
  }

  const pointsAttr = points.map(([x, y]) => `${x},${y}`).join(" ");

  return (
    <div className="interactive-overlay-wrap">
      <div className="overlay-toolbar">
        <span className="muted-sm">
          Geser titik biru untuk edit garis · Klik titik (+) untuk tambah sudut · Klik kanan titik untuk hapus
        </span>
        <div className="overlay-actions">
          {savedMessage && <span className="saved-pill">{savedMessage}</span>}
          <button
            type="button"
            className="primary-btn"
            onClick={onSaveEdits}
            disabled={saving || points.length < 3}
          >
            {saving ? "Menyimpan..." : "Simpan Garis"}
          </button>
        </div>
      </div>

      <div className="svg-stage">
        <img src={imageUrl} alt="Deteksi Poligon Biru" className="stage-img" />
        <svg
          ref={svgRef}
          viewBox={`0 0 ${imageWidth} ${imageHeight}`}
          className="stage-svg"
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
        >
          {points.length >= 3 && (
            <polygon
              points={pointsAttr}
              fill="rgba(37, 99, 235, 0.14)"
              stroke="#2563eb"
              strokeWidth={strokeWidth}
            />
          )}

          {points.map((pt, idx) => {
            const nextPt = points[(idx + 1) % points.length];
            const mx = (pt[0] + nextPt[0]) / 2;
            const my = (pt[1] + nextPt[1]) / 2;
            return (
              <circle
                key={`mid-${idx}`}
                cx={mx}
                cy={my}
                r={midRadius}
                fill="#ffffff"
                stroke="#2563eb"
                strokeWidth={Math.max(2, strokeWidth * 0.6)}
                className="mid-handle"
                onClick={() => handleAddMidpoint(idx)}
              />
            );
          })}

          {points.map(([x, y], idx) => (
            <circle
              key={`v-${idx}`}
              cx={x}
              cy={y}
              r={vertexRadius}
              fill="#2563eb"
              stroke="#ffffff"
              strokeWidth={Math.max(2, strokeWidth * 0.7)}
              className="vertex-handle"
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.target as Element).setPointerCapture?.(e.pointerId);
                setDraggingIdx(idx);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                handleRemoveVertex(idx);
              }}
            />
          ))}
        </svg>
      </div>
    </div>
  );
}
