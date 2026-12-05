import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
} from "react";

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

type EditorMode = "edit" | "draw";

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
  const [dragStartSnapshot, setDragStartSnapshot] = useState<
    [number, number][] | null
  >(null);
  const [mode, setMode] = useState<EditorMode>("edit");
  const [draftPoints, setDraftPoints] = useState<[number, number][]>([]);
  const [history, setHistory] = useState<[number, number][][]>([]);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    setBrightness(100);
    setContrast(100);
    setZoom(1);
    setMode("edit");
    setDraftPoints([]);
    setHistory([]);
  }, [imageUrl]);

  const strokeWidth = Math.max(2, Math.round((imageWidth * 0.0028) / zoom));
  const vertexRadius = Math.max(5, Math.round((imageWidth * 0.0065) / zoom));
  const midRadius = Math.max(4, Math.round((imageWidth * 0.0045) / zoom));

  function handleImageLoad(e: SyntheticEvent<HTMLImageElement>) {
    try {
      const img = e.currentTarget;
      const c = document.createElement("canvas");
      c.width = 32;
      c.height = 32;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 32, 32);
      const { data } = ctx.getImageData(0, 0, 32, 32);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      }
      const avgLum = sum / (32 * 32);
      if (avgLum < 115) {
        setBrightness(155);
        setContrast(120);
      }
    } catch {
      // Ignore cross-origin canvas read errors
    }
  }

  function clientToImageCoords(
    clientX: number,
    clientY: number
  ): [number, number] | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (ctm) {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const svgPt = pt.matrixTransform(ctm.inverse());
      return [
        Math.max(0, Math.min(imageWidth, Math.round(svgPt.x))),
        Math.max(0, Math.min(imageHeight, Math.round(svgPt.y))),
      ];
    }
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = Math.round(((clientX - rect.left) / rect.width) * imageWidth);
    const y = Math.round(((clientY - rect.top) / rect.height) * imageHeight);
    return [
      Math.max(0, Math.min(imageWidth, x)),
      Math.max(0, Math.min(imageHeight, y)),
    ];
  }

  function commitPointsWithHistory(nextPts: [number, number][]) {
    setHistory((prev) => [...prev.slice(-29), points]);
    onChangePoints(nextPts);
  }

  function handleUndo() {
    if (mode === "draw") {
      if (draftPoints.length === 0) return;
      const nextDraft = draftPoints.slice(0, -1);
      setDraftPoints(nextDraft);
      if (nextDraft.length >= 3) {
        onChangePoints(nextDraft);
      }
      return;
    }
    if (history.length === 0) return;
    const prevPts = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    onChangePoints(prevPts);
  }

  function handleSvgClick(e: MouseEvent<SVGSVGElement>) {
    if (mode !== "draw") return;
    const coords = clientToImageCoords(e.clientX, e.clientY);
    if (!coords) return;

    const next = [...draftPoints, coords];
    setDraftPoints(next);
    if (next.length >= 3) {
      onChangePoints(next);
    }
  }

  function handlePointerMove(e: PointerEvent<SVGSVGElement>) {
    if (draggingIdx === null || mode !== "edit") return;
    const coords = clientToImageCoords(e.clientX, e.clientY);
    if (!coords) return;
    const updated = points.map((pt, idx) =>
      idx === draggingIdx ? coords : pt
    );
    onChangePoints(updated);
  }

  function handlePointerUp() {
    if (draggingIdx !== null && dragStartSnapshot) {
      setHistory((prev) => [...prev.slice(-29), dragStartSnapshot]);
    }
    setDraggingIdx(null);
    setDragStartSnapshot(null);
  }

  function handleAddMidpoint(afterIdx: number) {
    if (mode !== "edit") return;
    const p1 = points[afterIdx];
    const p2 = points[(afterIdx + 1) % points.length];
    const mid: [number, number] = [
      Math.round((p1[0] + p2[0]) / 2),
      Math.round((p1[1] + p2[1]) / 2),
    ];
    const next = [...points];
    next.splice(afterIdx + 1, 0, mid);
    commitPointsWithHistory(next);
  }

  function handleRemoveVertex(idx: number) {
    if (mode !== "edit" || points.length <= 3) return;
    commitPointsWithHistory(points.filter((_, i) => i !== idx));
  }

  const activePoints = mode === "draw" ? draftPoints : points;
  const pointsAttr = activePoints.map(([x, y]) => `${x},${y}`).join(" ");
  const canUndo =
    mode === "draw" ? draftPoints.length > 0 : history.length > 0;

  return (
    <div className="interactive-overlay-wrap">
      <div className="overlay-toolbar">
        <span className="muted-sm">
          {mode === "draw"
            ? `Klik titik sudut bidang (${draftPoints.length} titik), lalu klik Selesai Gambar`
            : "Geser titik biru untuk edit · Klik (+) tambah sudut · Klik kanan hapus sudut"}
        </span>
        <div className="overlay-actions">
          {savedMessage && <span className="saved-pill">{savedMessage}</span>}
          <button
            type="button"
            className="secondary-btn"
            onClick={handleUndo}
            disabled={!canUndo}
          >
            Undo
          </button>
          <button
            type="button"
            className={mode === "draw" ? "primary-btn" : "secondary-btn"}
            onClick={() => {
              if (mode === "draw") {
                if (draftPoints.length >= 3) {
                  commitPointsWithHistory(draftPoints);
                }
                setMode("edit");
                setDraftPoints([]);
              } else {
                setDraftPoints([]);
                setMode("draw");
              }
            }}
          >
            {mode === "draw" ? "Selesai Gambar" : "Klik Titik Manual"}
          </button>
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

      <div className="brightness-bar">
        <label className="slider-label">
          Kecerahan ({brightness}%)
          <input
            type="range"
            min={80}
            max={250}
            value={brightness}
            onChange={(e) => setBrightness(Number(e.target.value))}
          />
        </label>
        <label className="slider-label">
          Kontras ({contrast}%)
          <input
            type="range"
            min={80}
            max={200}
            value={contrast}
            onChange={(e) => setContrast(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          className="secondary-btn"
          onClick={() => {
            if (brightness > 110) {
              setBrightness(100);
              setContrast(100);
            } else {
              setBrightness(160);
              setContrast(125);
            }
          }}
        >
          {brightness > 110 ? "Reset Cahaya" : "Terangkan"}
        </button>

        <div className="zoom-controls">
          <button
            type="button"
            className="secondary-btn"
            title="Zoom Out"
            onClick={() => setZoom((z) => Math.max(1, Number((z - 0.25).toFixed(2))))}
            disabled={zoom <= 1}
          >
            -
          </button>
          <span className="muted-sm">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="secondary-btn"
            title="Zoom In"
            onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
            disabled={zoom >= 4}
          >
            +
          </button>
          {zoom > 1 && (
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setZoom(1)}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      <div className="svg-viewport">
        <div className="svg-stage" style={{ width: `${zoom * 100}%` }}>
          <img
            src={imageUrl}
            alt="Deteksi Poligon Biru"
            className="stage-img"
            crossOrigin="anonymous"
            onLoad={handleImageLoad}
            style={{
              filter: `brightness(${brightness}%) contrast(${contrast}%)`,
            }}
          />
          <svg
            ref={svgRef}
            viewBox={`0 0 ${imageWidth} ${imageHeight}`}
            preserveAspectRatio="none"
            className={`stage-svg ${mode !== "edit" ? "crosshair-mode" : ""}`}
            onClick={handleSvgClick}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
          >
            {activePoints.length >= 3 && (
              <polygon
                points={pointsAttr}
                fill="rgba(37, 99, 235, 0.14)"
                stroke="#2563eb"
                strokeWidth={strokeWidth}
              />
            )}

            {mode === "draw" && activePoints.length === 2 && (
              <polyline
                points={pointsAttr}
                fill="none"
                stroke="#2563eb"
                strokeWidth={strokeWidth}
              />
            )}

            {mode === "edit" &&
              activePoints.map((pt, idx) => {
                const nextPt = activePoints[(idx + 1) % activePoints.length];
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

            {activePoints.map(([x, y], idx) => (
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
                  if (mode !== "edit") return;
                  e.stopPropagation();
                  (e.target as Element).setPointerCapture?.(e.pointerId);
                  setDragStartSnapshot(points);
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
    </div>
  );
}
