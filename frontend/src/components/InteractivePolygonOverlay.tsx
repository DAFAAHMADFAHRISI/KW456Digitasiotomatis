import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
} from "react";
import type { DetectedObjectItem } from "../types/geospatial";
import { detectParcelFromClick } from "../utils/clientVision";

type EditMode = "move" | "add" | "delete" | "pick" | "draw" | "view";

interface InteractivePolygonOverlayProps {
  imageUrl: string;
  overlayImageUrl?: string;
  imageWidth: number;
  imageHeight: number;
  candidates: DetectedObjectItem[];
  activeId: number | null;
  onSelectActiveId: (id: number) => void;
  points: [number, number][];
  initialPoints: [number, number][];
  onChangePoints: (nextPoints: [number, number][]) => void;
  onAddPolygon: (pts: [number, number][]) => void;
  onDeletePolygon: () => void;
  onNextStep: () => void;
}

export function computePixelArea(pts: [number, number][]): number {
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function segmentsIntersect(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number]
): boolean {
  const ccw = (p1: [number, number], p2: [number, number], p3: [number, number]) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) > (p2[1] - p1[1]) * (p3[0] - p1[0]);
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}

function isPolygonValid(pts: [number, number][]): boolean {
  if (pts.length < 3) return false;
  if (computePixelArea(pts) < 1) return false;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (segmentsIntersect(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

function distancePointToSegment(
  p: [number, number],
  a: [number, number],
  b: [number, number]
): { dist: number; proj: [number, number] } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return { dist: Math.hypot(p[0] - a[0], p[1] - a[1]), proj: a };
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const proj: [number, number] = [Math.round(a[0] + t * dx), Math.round(a[1] + t * dy)];
  return { dist: Math.hypot(p[0] - proj[0], p[1] - proj[1]), proj };
}

function autoFixPolygon(pts: [number, number][]): [number, number][] {
  if (pts.length <= 3) return pts;
  const deduped: [number, number][] = [];
  for (const pt of pts) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 3) {
      deduped.push(pt);
    }
  }
  if (
    deduped.length > 3 &&
    Math.hypot(
      deduped[0][0] - deduped[deduped.length - 1][0],
      deduped[0][1] - deduped[deduped.length - 1][1]
    ) < 3
  ) {
    deduped.pop();
  }
  return deduped.length >= 3 ? deduped : pts;
}

export function InteractivePolygonOverlay({
  imageUrl,
  overlayImageUrl,
  imageWidth,
  imageHeight,
  candidates,
  activeId,
  onSelectActiveId,
  points,
  initialPoints,
  onChangePoints,
  onAddPolygon,
  onDeletePolygon,
  onNextStep,
}: InteractivePolygonOverlayProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [editMode, setEditMode] = useState<EditMode>("move");
  const [tolerancePx, setTolerancePx] = useState<number>(18);
  const [history, setHistory] = useState<[number, number][][]>([]);
  const [draftPoints, setDraftPoints] = useState<[number, number][]>([]);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [dragSnapshot, setDragSnapshot] = useState<[number, number][] | null>(null);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [zoom, setZoom] = useState(1);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [showDetectedOverlay, setShowDetectedOverlay] = useState(false);
  const [showCandidates, setShowCandidates] = useState(true);
  const [showFinalPolygon, setShowFinalPolygon] = useState(true);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);

  useEffect(() => {
    setBrightness(100);
    setContrast(100);
    setZoom(1);
    setEditMode("move");
    setDraftPoints([]);
    setHistory([]);
    setDraggingIdx(null);
    setDragSnapshot(null);
    setSavedMsg(null);
  }, [activeId, imageUrl]);

  const activePoints = editMode === "draw" ? draftPoints : points;
  const pixelArea = Math.round(computePixelArea(activePoints));
  const valid = isPolygonValid(activePoints);

  const strokeWidth = Math.max(2, Math.round((imageWidth * 0.0028) / zoom));
  const vertexRadius = Math.max(5, Math.round((imageWidth * 0.0065) / zoom));
  const midRadius = Math.max(4, Math.round((imageWidth * 0.0045) / zoom));
  const fontSize = Math.max(10, Math.round((imageWidth * 0.013) / zoom));

  const POLYGON_PALETTES = [
    { stroke: "#003C77", fill: "rgba(0, 60, 119, 0.14)", vertexFill: "#003C77", vertexRing: "#FFC217" },
    { stroke: "#047857", fill: "rgba(4, 120, 87, 0.16)", vertexFill: "#047857", vertexRing: "#ffffff" },
    { stroke: "#7c3aed", fill: "rgba(124, 58, 237, 0.16)", vertexFill: "#7c3aed", vertexRing: "#ffffff" },
    { stroke: "#c2410c", fill: "rgba(194, 65, 12, 0.16)", vertexFill: "#c2410c", vertexRing: "#ffffff" },
  ];
  const activeIdx = Math.max(0, candidates.findIndex((c) => c.id === activeId));
  const activePalette = POLYGON_PALETTES[activeIdx % POLYGON_PALETTES.length];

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

  function clientToImageCoords(clientX: number, clientY: number): [number, number] | null {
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

  function findNearestVertex(clientX: number, clientY: number): number | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    let bestIdx: number | null = null;
    let bestDist = Infinity;
    points.forEach(([px, py], idx) => {
      const sx = rect.left + (px / imageWidth) * rect.width;
      const sy = rect.top + (py / imageHeight) * rect.height;
      const d = Math.hypot(clientX - sx, clientY - sy);
      if (d <= tolerancePx && d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }

  function commitWithHistory(nextPts: [number, number][]) {
    setHistory((prev) => [...prev.slice(-29), points]);
    setSavedMsg(null);
    onChangePoints(nextPts);
  }

  async function handleSvgClick(e: MouseEvent<SVGSVGElement>) {
    if (editMode === "pick") {
      const coords = clientToImageCoords(e.clientX, e.clientY);
      if (!coords || picking) return;
      setPicking(true);
      setPickError(null);
      try {
        const pickedPts = await detectParcelFromClick(imageUrl, coords[0], coords[1]);
        onAddPolygon(pickedPts);
        setSavedMsg("Bidang terdeteksi");
        setEditMode("move");
      } catch (err) {
        setPickError(err instanceof Error ? err.message : "Gagal mendeteksi bidang di titik ini.");
      } finally {
        setPicking(false);
      }
      return;
    }
    if (editMode !== "draw") return;
    const coords = clientToImageCoords(e.clientX, e.clientY);
    if (!coords) return;
    const next = [...draftPoints, coords];
    setDraftPoints(next);
    if (next.length >= 3) {
      onChangePoints(next);
    }
  }

  function handlePointerDown(e: PointerEvent<SVGSVGElement>) {
    if (editMode === "view" || editMode === "draw" || editMode === "pick") return;

    if (editMode === "move") {
      const idx = findNearestVertex(e.clientX, e.clientY);
      if (idx !== null) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDraggingIdx(idx);
        setDragSnapshot(points);
      }
      return;
    }

    if (editMode === "delete") {
      const idx = findNearestVertex(e.clientX, e.clientY);
      if (idx !== null && points.length > 3) {
        commitWithHistory(points.filter((_, i) => i !== idx));
      }
      return;
    }

    if (editMode === "add") {
      const pt = clientToImageCoords(e.clientX, e.clientY);
      if (!pt) return;
      if (points.length < 3) {
        commitWithHistory([...points, pt]);
        return;
      }
      let bestEdgeIdx = 0;
      let bestDist = Infinity;
      let bestProj: [number, number] = pt;
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const { dist, proj } = distancePointToSegment(pt, a, b);
        if (dist < bestDist) {
          bestDist = dist;
          bestEdgeIdx = i + 1;
          bestProj = proj;
        }
      }
      const nextPts = [...points];
      nextPts.splice(bestEdgeIdx, 0, bestProj);
      commitWithHistory(nextPts);
    }
  }

  function handlePointerMove(e: PointerEvent<SVGSVGElement>) {
    if (editMode !== "move" || draggingIdx === null) return;
    const pt = clientToImageCoords(e.clientX, e.clientY);
    if (!pt) return;
    onChangePoints(points.map((p, idx) => (idx === draggingIdx ? pt : p)));
  }

  function handlePointerUp(e: PointerEvent<SVGSVGElement>) {
    if (draggingIdx !== null) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if not captured
      }
      if (dragSnapshot) {
        setHistory((prev) => [...prev.slice(-29), dragSnapshot]);
      }
      setDraggingIdx(null);
      setDragSnapshot(null);
      setSavedMsg(null);
    }
  }

  function handleAddMidpoint(afterIdx: number) {
    if (editMode !== "move") return;
    const p1 = points[afterIdx];
    const p2 = points[(afterIdx + 1) % points.length];
    const mid: [number, number] = [
      Math.round((p1[0] + p2[0]) / 2),
      Math.round((p1[1] + p2[1]) / 2),
    ];
    const next = [...points];
    next.splice(afterIdx + 1, 0, mid);
    commitWithHistory(next);
  }

  function handleRemoveVertex(idx: number) {
    if (points.length <= 3) return;
    commitWithHistory(points.filter((_, i) => i !== idx));
  }

  function handleUndo() {
    if (editMode === "draw") {
      if (draftPoints.length === 0) return;
      const nextDraft = draftPoints.slice(0, -1);
      setDraftPoints(nextDraft);
      if (nextDraft.length >= 3) onChangePoints(nextDraft);
      return;
    }
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    onChangePoints(prev);
  }

  function handleReset() {
    if (initialPoints.length < 3) return;
    commitWithHistory(initialPoints);
  }

  function handleAutoFix() {
    commitWithHistory(autoFixPolygon(points));
  }

  const canUndo = editMode === "draw" ? draftPoints.length > 0 : history.length > 0;
  const polygonPointsAttr = activePoints.map(([x, y]) => `${x},${y}`).join(" ");

  return (
    <div className="editor-page" style={{ marginTop: 18 }}>
      <div className="editor-header-row">
        <h2 className="section-heading" style={{ marginBottom: 0 }}>Polygon Editor</h2>
        <div className="detected-count-badge" title="Jumlah luas/bidang yang terdeteksi pada gambar ini">
          Bidang terdeteksi: <strong>{candidates.length}</strong>
        </div>
      </div>

      <div className="warning-banner">
        Koordinat dan luas dalam <strong>piksel</strong> gambar. Ini bukan koordinat geografis dan luasnya bukan meter persegi.
      </div>

      <div className="legend-row">
        <button
          type="button"
          className={`legend-toggle ${showDetectedOverlay ? "active" : ""}`}
          onClick={() => setShowDetectedOverlay((v) => !v)}
          title="Tampilkan/sembunyikan garis batas terdeteksi"
        >
          <span className="legend-swatch swatch-blue" /> Garis batas terdeteksi
        </button>
        <button
          type="button"
          className={`legend-toggle ${showCandidates ? "active" : ""}`}
          onClick={() => setShowCandidates((v) => !v)}
          title="Tampilkan/sembunyikan kontur kandidat"
        >
          <span className="legend-swatch swatch-orange" /> Kontur kandidat
        </button>
        <button
          type="button"
          className={`legend-toggle ${showFinalPolygon ? "active" : ""}`}
          onClick={() => setShowFinalPolygon((v) => !v)}
          title="Tampilkan/sembunyikan polygon final"
        >
          <span className="legend-swatch swatch-amber" /> Polygon final
        </button>
      </div>

      {/* Toolbar Kecerahan, Kontras, Zoom, Klik Titik Manual & Simpan */}
      <div className="interactive-overlay-wrap" style={{ marginBottom: 14 }}>
        <div className="overlay-toolbar">
          <span className="muted-sm">
            {editMode === "pick"
              ? picking
                ? "Mendeteksi kotak bidang..."
                : "Klik di dalam kotak/bidang mana saja (mis. 05709) untuk mendeteksi poligonnya otomatis"
              : editMode === "draw"
                ? `Klik titik sudut bidang (${draftPoints.length} titik), lalu klik Selesai Gambar`
                : "Geser titik biru untuk edit · Klik (+) tambah sudut · Klik kanan hapus sudut"}
          </span>
          <div className="overlay-actions">
            {savedMsg && <span className="saved-pill">{savedMsg}</span>}
            <button
              type="button"
              className={editMode === "pick" ? "primary-btn" : "secondary-btn"}
              onClick={() => {
                setPickError(null);
                setEditMode((m) => (m === "pick" ? "move" : "pick"));
              }}
              disabled={picking}
            >
              {editMode === "pick" ? "Batal Pilih Kotak" : "Klik Kotak Bidang"}
            </button>
            <button
              type="button"
              className={editMode === "draw" ? "primary-btn" : "secondary-btn"}
              onClick={() => {
                if (editMode === "draw") {
                  if (draftPoints.length >= 3) {
                    commitWithHistory(draftPoints);
                  }
                  setEditMode("move");
                  setDraftPoints([]);
                } else {
                  setDraftPoints([]);
                  setEditMode("draw");
                }
              }}
            >
              {editMode === "draw" ? "Selesai Gambar" : "Klik Titik Manual"}
            </button>
            <button
              type="button"
              className="primary-btn"
              onClick={() => setSavedMsg("Garis tersimpan")}
              disabled={points.length < 3}
            >
              Simpan Garis
            </button>
          </div>
        </div>
        {pickError && (
          <div className="error-banner" style={{ marginTop: 4 }}>
            {pickError}
          </div>
        )}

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
      </div>

      <div className="editor-layout">
        <div className="editor-dual-canvas">
          <div className="editor-canvas-card">
            <div className="canvas-panel-label">Gambar Asli (Belum Didigitasi)</div>
            <div className="svg-viewport">
              <div className="svg-stage" style={{ width: `${zoom * 100}%` }}>
                <img
                  src={imageUrl}
                  alt="Gambar Asli Belum Didigitasi"
                  className="stage-img"
                  draggable={false}
                  style={{
                    filter: `brightness(${brightness}%) contrast(${contrast}%)`,
                  }}
                />
              </div>
            </div>
          </div>

          <div className="editor-canvas-card">
            <div className="canvas-panel-label">Hasil Deteksi &amp; Editor Poligon</div>
            <div className="svg-viewport">
              <div className="svg-stage" style={{ width: `${zoom * 100}%` }}>
                <img
                  src={showDetectedOverlay && overlayImageUrl ? overlayImageUrl : imageUrl}
                  alt="Peta Bidang"
                  className="stage-img"
                  crossOrigin="anonymous"
                  onLoad={handleImageLoad}
                  draggable={false}
                  style={{
                    filter: `brightness(${brightness}%) contrast(${contrast}%)`,
                  }}
                />
                <svg
                  ref={svgRef}
                  className={`stage-svg mode-${editMode}`}
                  viewBox={`0 0 ${imageWidth} ${imageHeight}`}
                  preserveAspectRatio="none"
                  onClick={handleSvgClick}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerLeave={handlePointerUp}
                >
                  {/* Other digitized polygons (K2, K3, ...) with distinct colors & vertex labels */}
                  {showCandidates &&
                    candidates.map((c, idx) => {
                      if (c.id === activeId) return null;
                      const pal = POLYGON_PALETTES[idx % POLYGON_PALETTES.length];
                      return (
                        <g
                          key={c.id}
                          style={{ cursor: "pointer" }}
                          onClick={(e) => {
                            if (editMode === "pick" || editMode === "draw") return;
                            e.stopPropagation();
                            onSelectActiveId(c.id);
                          }}
                        >
                          <polygon
                            points={c.pixel_points.map(([x, y]) => `${x},${y}`).join(" ")}
                            fill={pal.fill}
                            stroke={pal.stroke}
                            strokeWidth={Math.max(1.8, strokeWidth * 0.85)}
                            strokeLinejoin="round"
                          />
                          {c.pixel_points.map(([x, y], vIdx) => (
                            <g key={`${c.id}-v-${vIdx}`}>
                              <circle
                                cx={x}
                                cy={y}
                                r={Math.max(4, vertexRadius * 0.8)}
                                fill={pal.vertexFill}
                                stroke={pal.vertexRing}
                                strokeWidth={Math.max(1.5, strokeWidth * 0.5)}
                              />
                              <text
                                x={x + vertexRadius + 2}
                                y={y - vertexRadius - 1}
                                fontSize={Math.max(9, fontSize * 0.85)}
                                fontWeight="700"
                                fill={pal.stroke}
                                stroke="#ffffff"
                                strokeWidth={Math.max(2, fontSize * 0.2)}
                                paintOrder="stroke"
                                style={{ pointerEvents: "none", userSelect: "none" }}
                              >
                                {`K${idx + 1}-${vIdx + 1}`}
                              </text>
                            </g>
                          ))}
                        </g>
                      );
                    })}

                  {/* Active polygon in its palette color */}
                  {showFinalPolygon && activePoints.length >= 3 && (
                    <polygon
                      points={polygonPointsAttr}
                      fill={activePalette.fill}
                      stroke={activePalette.stroke}
                      strokeWidth={strokeWidth}
                      strokeLinejoin="round"
                    />
                  )}

                  {showFinalPolygon && editMode === "draw" && activePoints.length === 2 && (
                    <polyline
                      points={polygonPointsAttr}
                      fill="none"
                      stroke={activePalette.stroke}
                      strokeWidth={strokeWidth}
                    />
                  )}

                  {/* Midpoint handles in move mode */}
                  {showFinalPolygon &&
                    editMode === "move" &&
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
                          stroke={activePalette.stroke}
                          strokeWidth={Math.max(2, strokeWidth * 0.6)}
                          className="mid-handle"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAddMidpoint(idx);
                          }}
                        />
                      );
                    })}

                  {/* Active polygon vertices + vertex index labels */}
                  {showFinalPolygon &&
                    activePoints.map(([x, y], idx) => (
                      <g key={`v-${idx}`}>
                        <circle
                          cx={x}
                          cy={y}
                          r={vertexRadius}
                          fill={activePalette.vertexFill}
                          stroke={activePalette.vertexRing}
                          strokeWidth={Math.max(2, strokeWidth * 0.7)}
                          className="vertex-handle"
                          onContextMenu={(e) => {
                            e.preventDefault();
                            handleRemoveVertex(idx);
                          }}
                        />
                        <text
                          x={x + vertexRadius + 3}
                          y={y - vertexRadius - 2}
                          fontSize={fontSize}
                          fontWeight="700"
                          fill={activePalette.stroke}
                          stroke="#ffffff"
                          strokeWidth={Math.max(2, fontSize * 0.22)}
                          paintOrder="stroke"
                          style={{ pointerEvents: "none", userSelect: "none" }}
                        >
                          {candidates.length > 1 ? `K${activeIdx + 1}-${idx + 1}` : `${idx + 1}`}
                        </text>
                      </g>
                    ))}
                </svg>
              </div>
            </div>
          </div>
        </div>

        <aside className="editor-controls-stack">
          <div className="editor-controls-card">
            <div className="control-group">
              <label className="control-label">Polygon aktif</label>
              <select
                className="form-select"
                value={activeId ?? ""}
                onChange={(e) => onSelectActiveId(Number(e.target.value))}
              >
                {candidates.map((c, idx) => (
                  <option key={c.id} value={c.id}>
                    K{idx + 1}
                  </option>
                ))}
              </select>
            </div>

            <div className="control-group">
              <label className="control-label">Mode edit</label>
              <div className="radio-stack">
                {(
                  [
                    ["move", "Geser vertex"],
                    ["add", "Tambah vertex"],
                    ["delete", "Hapus vertex"],
                    ["pick", "Pilih bidang (klik kotak)"],
                    ["view", "Hanya lihat"],
                  ] as const
                ).map(([val, label]) => (
                  <label key={val} className="radio-option">
                    <input
                      type="radio"
                      name="editMode"
                      checked={editMode === val}
                      onChange={() => setEditMode(val)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="control-group">
              <div className="slider-header">
                <label className="control-label">Toleransi klik vertex (px layar)</label>
                <span className="slider-val">{tolerancePx}</span>
              </div>
              <input
                type="range"
                min={6}
                max={40}
                value={tolerancePx}
                onChange={(e) => setTolerancePx(Number(e.target.value))}
                className="brand-slider"
              />
            </div>

            <div>
              <span className={valid ? "badge-valid" : "badge-invalid"}>
                {valid ? "VALID" : "TIDAK VALID"}
              </span>
            </div>

            <div className="metric-grid">
              <div className="metric-box">
                <div className="metric-label">Vertex</div>
                <div className="metric-value">{activePoints.length}</div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Luas (px²)</div>
                <div className="metric-value">{pixelArea.toLocaleString("en-US")}</div>
              </div>
            </div>
          </div>

          <div className="editor-controls-card">
            <div className="action-grid-2x2">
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
                className="secondary-btn"
                onClick={handleReset}
              >
                Reset polygon
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={handleAutoFix}
              >
                Perbaiki otomatis
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={onDeletePolygon}
              >
                Hapus polygon
              </button>
            </div>

            <button
              type="button"
              className="primary-btn full-width"
              onClick={onNextStep}
              disabled={!valid}
            >
              Lanjut ke Kalibrasi &amp; CRS →
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
