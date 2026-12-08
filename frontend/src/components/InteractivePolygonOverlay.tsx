import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { DetectedObjectItem } from "../types/geospatial";
import { detectParcelFromClick } from "../utils/clientVision";

type EditMode = "move" | "add" | "delete" | "draw" | "flood" | "view";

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

function drawCanvasPath(
  ctx: CanvasRenderingContext2D,
  pts: [number, number][],
  color: string,
  width: number,
  close: boolean,
  dashed: boolean,
  dashPattern?: number[]
) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  if (close) ctx.closePath();

  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  if (dashed) ctx.setLineDash(dashPattern || [width * 5, width * 5]);
  else ctx.setLineDash([]);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawCrosshairPoint(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  r: number,
  lw: number
) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 255, 255, 0.75)";
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x - r * 0.6, y);
  ctx.lineTo(x + r * 0.6, y);
  ctx.moveTo(x, y - r * 0.6);
  ctx.lineTo(x, y + r * 0.6);
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.stroke();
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
  onDeletePolygon,
  onNextStep,
}: InteractivePolygonOverlayProps) {
  const leftContainerRef = useRef<HTMLDivElement | null>(null);
  const rightContainerRef = useRef<HTMLDivElement | null>(null);
  const leftCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const zoomBadgeRef = useRef<HTMLSpanElement | null>(null);

  const [editMode, setEditMode] = useState<EditMode>("move");
  const [tolerancePx, setTolerancePx] = useState<number>(14);
  const [history, setHistory] = useState<[number, number][][]>([]);
  const [draftPoints, setDraftPoints] = useState<[number, number][]>([]);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [zoomDisplay, setZoomDisplay] = useState(1);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [floodBusy, setFloodBusy] = useState(false);
  const [floodError, setFloodError] = useState<string | null>(null);
  const [showDetectedOverlay, setShowDetectedOverlay] = useState(false);
  const [showCandidates, setShowCandidates] = useState(true);
  const [showFinalPolygon, setShowFinalPolygon] = useState(true);
  const [showRoi, setShowRoi] = useState(true);

  // Loaded HTMLImageElement refs for fast canvas drawing
  const origImgRef = useRef<HTMLImageElement | null>(null);
  const overlayImgRef = useRef<HTMLImageElement | null>(null);

  // High-frequency interaction refs (mirroring digitasibidang.html for 60fps zero-lag)
  const zoomRef = useRef(1.0);
  const panRef = useRef({ x: 0, y: 0 });
  const fitScaleRef = useRef(1.0);
  const isPanningRef = useRef(false);
  const isDraggingPointRef = useRef(false);
  const draggedIdxRef = useRef<number | null>(null);
  const dragSnapshotRef = useRef<[number, number][] | null>(null);
  const potentialDragRef = useRef<{ type: "vertex" | "mid"; idx: number } | null>(null);
  const clickStartRef = useRef({ x: 0, y: 0 });
  const lastPanRef = useRef({ x: 0, y: 0 });
  const snapTargetRef = useRef<[number, number] | null>(null);

  // State mirror refs for event handlers
  const pointsRef = useRef<[number, number][]>(points);
  const draftPointsRef = useRef<[number, number][]>(draftPoints);
  const editModeRef = useRef<EditMode>(editMode);
  const toleranceRef = useRef<number>(tolerancePx);
  const candidatesRef = useRef<DetectedObjectItem[]>(candidates);
  const activeIdRef = useRef<number | null>(activeId);
  const showCandidatesRef = useRef(showCandidates);
  const showFinalPolygonRef = useRef(showFinalPolygon);
  const showRoiRef = useRef(showRoi);
  const showDetectedOverlayRef = useRef(showDetectedOverlay);
  const brightnessRef = useRef(brightness);
  const contrastRef = useRef(contrast);
  const floodBusyRef = useRef(floodBusy);

  if (!isDraggingPointRef.current) {
    pointsRef.current = points;
  }
  draftPointsRef.current = draftPoints;
  editModeRef.current = editMode;
  toleranceRef.current = tolerancePx;
  candidatesRef.current = candidates;
  activeIdRef.current = activeId;
  showCandidatesRef.current = showCandidates;
  showFinalPolygonRef.current = showFinalPolygon;
  showRoiRef.current = showRoi;
  showDetectedOverlayRef.current = showDetectedOverlay;
  brightnessRef.current = brightness;
  contrastRef.current = contrast;
  floodBusyRef.current = floodBusy;

  const commitWithHistory = useCallback(
    (nextPts: [number, number][]) => {
      setHistory((prev) => [...prev.slice(-29), pointsRef.current]);
      pointsRef.current = nextPts;
      setSavedMsg(null);
      onChangePoints(nextPts);
    },
    [onChangePoints]
  );

  const drawCanvases = useCallback(() => {
    const filterStr = `brightness(${brightnessRef.current}%) contrast(${contrastRef.current}%)`;
    const z = zoomRef.current;
    const p = panRef.current;
    const totalScale = fitScaleRef.current * z;

    const renderBase = (canvas: HTMLCanvasElement | null, img: HTMLImageElement | null) => {
      if (!canvas) return null;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);
      if (!img || !img.complete || img.naturalWidth === 0) return ctx;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(totalScale, totalScale);
      ctx.filter = filterStr;
      ctx.drawImage(img, 0, 0, imageWidth, imageHeight);
      ctx.filter = "none";
      ctx.restore();
      return ctx;
    };

    renderBase(leftCanvasRef.current, origImgRef.current);

    const rightImg =
      showDetectedOverlayRef.current && overlayImgRef.current?.complete
        ? overlayImgRef.current
        : origImgRef.current;
    const rCtx = renderBase(rightCanvasRef.current, rightImg);
    if (!rCtx) return;

    const lw = 1 / totalScale;
    const ptSize = 5 / totalScale;
    const midSize = 3.5 / totalScale;

    rCtx.save();
    rCtx.translate(p.x, p.y);
    rCtx.scale(totalScale, totalScale);

    const activePts =
      editModeRef.current === "draw" ? draftPointsRef.current : pointsRef.current;

    // ROI bounding box
    if (showRoiRef.current && activePts.length >= 3) {
      const minX = Math.max(0, Math.min(...activePts.map((pt) => pt[0])) - 18);
      const minY = Math.max(0, Math.min(...activePts.map((pt) => pt[1])) - 18);
      const maxX = Math.min(imageWidth, Math.max(...activePts.map((pt) => pt[0])) + 18);
      const maxY = Math.min(imageHeight, Math.max(...activePts.map((pt) => pt[1])) + 18);
      rCtx.beginPath();
      rCtx.rect(minX, minY, maxX - minX, maxY - minY);
      rCtx.strokeStyle = "#7c3aed";
      rCtx.lineWidth = lw;
      rCtx.setLineDash([6 * lw, 4 * lw]);
      rCtx.stroke();
      rCtx.setLineDash([]);
    }

    // Other candidate contours
    if (showCandidatesRef.current) {
      candidatesRef.current
        .filter((c) => c.id !== activeIdRef.current)
        .forEach((c) => {
          drawCanvasPath(rCtx, c.pixel_points, "#f59e0b", lw, true, true, [
            5 * lw,
            3 * lw,
          ]);
          rCtx.fillStyle = "rgba(245, 158, 11, 0.08)";
          rCtx.fill();
        });
    }

    // Active / draft polygon
    if (showFinalPolygonRef.current && activePts.length > 0) {
      const isDrawing = editModeRef.current === "draw";
      const polyColor = isDrawing ? "#ef4444" : "#2563eb";

      if (isDrawing) {
        drawCanvasPath(rCtx, activePts, polyColor, lw, false, false);
        if (activePts.length > 2) {
          rCtx.beginPath();
          rCtx.moveTo(activePts[activePts.length - 1][0], activePts[activePts.length - 1][1]);
          rCtx.lineTo(activePts[0][0], activePts[0][1]);
          rCtx.strokeStyle = "rgba(239, 68, 68, 0.55)";
          rCtx.lineWidth = lw;
          rCtx.setLineDash([5 * lw, 5 * lw]);
          rCtx.stroke();
          rCtx.setLineDash([]);
        }
      } else if (activePts.length >= 3) {
        drawCanvasPath(rCtx, activePts, polyColor, lw, true, false);
        rCtx.fillStyle = "rgba(37, 99, 235, 0.14)";
        rCtx.fill();
      }

      // Midpoint handles in move mode
      if (editModeRef.current === "move" && activePts.length >= 3) {
        for (let i = 0; i < activePts.length; i++) {
          const p1 = activePts[i];
          const p2 = activePts[(i + 1) % activePts.length];
          const mx = (p1[0] + p2[0]) / 2;
          const my = (p1[1] + p2[1]) / 2;
          rCtx.beginPath();
          rCtx.arc(mx, my, midSize, 0, Math.PI * 2);
          rCtx.fillStyle = "rgba(255, 255, 255, 0.85)";
          rCtx.fill();
          rCtx.strokeStyle = "#2563eb";
          rCtx.lineWidth = lw;
          rCtx.stroke();
        }
      }

      // Vertex crosshair points + index labels
      const fontPx = 11 / totalScale;
      rCtx.font = `600 ${fontPx}px sans-serif`;
      rCtx.textBaseline = "bottom";
      activePts.forEach(([x, y], idx) => {
        drawCrosshairPoint(rCtx, x, y, polyColor, ptSize, lw);
        const label = String(idx + 1);
        const tx = x + ptSize + 2 / totalScale;
        const ty = y - ptSize;
        rCtx.lineWidth = 2.5 * lw;
        rCtx.strokeStyle = "#ffffff";
        rCtx.strokeText(label, tx, ty);
        rCtx.fillStyle = "#0f172a";
        rCtx.fillText(label, tx, ty);
      });
    }

    // Green snap ring (digitasibidang.html style)
    if (snapTargetRef.current && !isPanningRef.current) {
      const [sx, sy] = snapTargetRef.current;
      rCtx.strokeStyle = "#00ff00";
      rCtx.lineWidth = 2 * lw;
      rCtx.beginPath();
      rCtx.arc(sx, sy, 10 * lw, 0, Math.PI * 2);
      rCtx.stroke();
    }

    rCtx.restore();
  }, [imageWidth, imageHeight]);

  // Resize canvases cleanly to match container width & aspect ratio
  const resizeCanvases = useCallback(() => {
    const pairs: [HTMLDivElement | null, HTMLCanvasElement | null][] = [
      [leftContainerRef.current, leftCanvasRef.current],
      [rightContainerRef.current, rightCanvasRef.current],
    ];
    const dpr = window.devicePixelRatio || 1;
    const aspect = imageHeight > 0 && imageWidth > 0 ? imageHeight / imageWidth : 0.75;

    pairs.forEach(([container, canvas]) => {
      if (!container || !canvas) return;
      const w = container.clientWidth;
      if (w <= 0) return;
      const maxH = Math.round(window.innerHeight * 0.7);
      const h = Math.min(Math.round(w * aspect), maxH);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (container === rightContainerRef.current) {
        fitScaleRef.current = Math.min(w / Math.max(1, imageWidth), h / Math.max(1, imageHeight));
      }
    });
    drawCanvases();
  }, [imageWidth, imageHeight, drawCanvases]);

  // Load images & auto-brighten dark images
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      origImgRef.current = img;
      try {
        const c = document.createElement("canvas");
        c.width = 32;
        c.height = 32;
        const ctx = c.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, 32, 32);
          const { data } = ctx.getImageData(0, 0, 32, 32);
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) {
            sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          }
          if (sum / (32 * 32) < 115) {
            setBrightness(155);
            setContrast(120);
          }
        }
      } catch {
        // Ignore cross-origin pixel read
      }
      resizeCanvases();
    };
    img.src = imageUrl;

    if (overlayImageUrl) {
      const ov = new Image();
      ov.crossOrigin = "anonymous";
      ov.onload = () => {
        if (!cancelled) {
          overlayImgRef.current = ov;
          drawCanvases();
        }
      };
      ov.src = overlayImageUrl;
    } else {
      overlayImgRef.current = null;
    }

    return () => {
      cancelled = true;
    };
  }, [imageUrl, overlayImageUrl, resizeCanvases, drawCanvases]);

  // Reset editor state when activeId or imageUrl changes
  useEffect(() => {
    setBrightness(100);
    setContrast(100);
    zoomRef.current = 1.0;
    panRef.current = { x: 0, y: 0 };
    setZoomDisplay(1.0);
    if (zoomBadgeRef.current) zoomBadgeRef.current.textContent = "1.0x";
    setEditMode("move");
    setDraftPoints([]);
    setHistory([]);
    isDraggingPointRef.current = false;
    draggedIdxRef.current = null;
    dragSnapshotRef.current = null;
    potentialDragRef.current = null;
    snapTargetRef.current = null;
    setSavedMsg(null);
    setFloodError(null);
    setFloodBusy(false);
    resizeCanvases();
  }, [activeId, imageUrl, resizeCanvases]);

  // Redraw when visual states change
  useEffect(() => {
    drawCanvases();
  }, [
    points,
    draftPoints,
    editMode,
    brightness,
    contrast,
    showDetectedOverlay,
    showCandidates,
    showFinalPolygon,
    showRoi,
    drawCanvases,
  ]);

  // Window resize listener
  useEffect(() => {
    window.addEventListener("resize", resizeCanvases);
    return () => window.removeEventListener("resize", resizeCanvases);
  }, [resizeCanvases]);

  // Keyboard shortcuts ('Z' = Undo, 'Enter' = Finish Draw) just like digitasibidang.html
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "z" || e.key === "Z") {
        if (editModeRef.current === "draw") {
          setDraftPoints((prev) => {
            if (prev.length === 0) return prev;
            const next = prev.slice(0, -1);
            if (next.length >= 3) onChangePoints(next);
            return next;
          });
        } else {
          setHistory((prev) => {
            if (prev.length === 0) return prev;
            const last = prev[prev.length - 1];
            onChangePoints(last);
            return prev.slice(0, -1);
          });
        }
      } else if (e.key === "Enter" && editModeRef.current === "draw") {
        const dp = draftPointsRef.current;
        if (dp.length >= 3) {
          commitWithHistory(dp);
          setDraftPoints([]);
          setEditMode("move");
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [commitWithHistory, onChangePoints]);

  function toWorld(sx: number, sy: number): [number, number] {
    const totalScale = fitScaleRef.current * zoomRef.current;
    return [
      Math.max(0, Math.min(imageWidth, Math.round((sx - panRef.current.x) / totalScale))),
      Math.max(0, Math.min(imageHeight, Math.round((sy - panRef.current.y) / totalScale))),
    ];
  }

  function findHitPoint(
    worldX: number,
    worldY: number,
    pts: [number, number][],
    excludeIdx?: number
  ): { idx: number; pt: [number, number] } | null {
    const totalScale = fitScaleRef.current * zoomRef.current;
    const hitDist = Math.max(8, toleranceRef.current) / totalScale;
    let bestIdx = -1;
    let bestDist = Infinity;
    pts.forEach((pt, idx) => {
      if (idx === excludeIdx) return;
      const d = Math.hypot(pt[0] - worldX, pt[1] - worldY);
      if (d < hitDist && d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    return bestIdx >= 0 ? { idx: bestIdx, pt: pts[bestIdx] } : null;
  }

  function findHitMidpoint(worldX: number, worldY: number, pts: [number, number][]): number | null {
    if (pts.length < 3) return null;
    const totalScale = fitScaleRef.current * zoomRef.current;
    const hitDist = 8 / totalScale;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i];
      const p2 = pts[(i + 1) % pts.length];
      const mx = (p1[0] + p2[0]) / 2;
      const my = (p1[1] + p2[1]) / 2;
      if (Math.hypot(mx - worldX, my - worldY) < hitDist) {
        return i;
      }
    }
    return null;
  }

  function findCandidateSnap(worldX: number, worldY: number): [number, number] | null {
    const totalScale = fitScaleRef.current * zoomRef.current;
    const hitDist = 10 / totalScale;
    if (showCandidatesRef.current) {
      for (const c of candidatesRef.current) {
        if (c.id === activeIdRef.current) continue;
        for (const pt of c.pixel_points) {
          if (Math.hypot(pt[0] - worldX, pt[1] - worldY) < hitDist) return pt;
        }
      }
    }
    return null;
  }

  // Attach native wheel + pointer interaction (exact digitasibidang.html behavior)
  useEffect(() => {
    const leftCanvas = leftCanvasRef.current;
    const rightCanvas = rightCanvasRef.current;
    if (!rightCanvas) return;

    function applyZoom(clientX: number, clientY: number, targetCanvas: HTMLCanvasElement, factor: number) {
      const rect = targetCanvas.getBoundingClientRect();
      const mouseX = clientX - rect.left;
      const mouseY = clientY - rect.top;
      const oldScale = fitScaleRef.current * zoomRef.current;
      const worldBeforeX = (mouseX - panRef.current.x) / oldScale;
      const worldBeforeY = (mouseY - panRef.current.y) / oldScale;

      const nextZoom = Math.max(0.1, Math.min(50, zoomRef.current * factor));
      zoomRef.current = nextZoom;
      const newScale = fitScaleRef.current * nextZoom;

      panRef.current = {
        x: mouseX - worldBeforeX * newScale,
        y: mouseY - worldBeforeY * newScale,
      };

      if (zoomBadgeRef.current) zoomBadgeRef.current.textContent = `${nextZoom.toFixed(1)}x`;
      setZoomDisplay(nextZoom);
      drawCanvases();
    }

    function onWheel(e: globalThis.WheelEvent) {
      e.preventDefault();
      const target = e.currentTarget as HTMLCanvasElement;
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      applyZoom(e.clientX, e.clientY, target, factor);
    }

    function onLeftMouseDown(e: MouseEvent) {
      if (e.button !== 0) return;
      isPanningRef.current = true;
      lastPanRef.current = { x: e.clientX, y: e.clientY };
      if (leftCanvas) leftCanvas.style.cursor = "grabbing";
    }

    function onRightMouseDown(e: MouseEvent) {
      if (e.button === 2) return; // handled by contextmenu
      if (!rightCanvas) return;
      const rect = rightCanvas.getBoundingClientRect();
      clickStartRef.current = { x: e.clientX, y: e.clientY };
      lastPanRef.current = { x: e.clientX, y: e.clientY };

      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const [wx, wy] = toWorld(mouseX, mouseY);
      const mode = editModeRef.current;

      if (mode === "move") {
        const hit = findHitPoint(wx, wy, pointsRef.current);
        if (hit) {
          potentialDragRef.current = { type: "vertex", idx: hit.idx };
          return;
        }
        const midIdx = findHitMidpoint(wx, wy, pointsRef.current);
        if (midIdx !== null) {
          potentialDragRef.current = { type: "mid", idx: midIdx };
          return;
        }
      }

      // Otherwise start panning immediately (just like digitasibidang.html!)
      isPanningRef.current = true;
      rightCanvas.style.cursor = "grabbing";
    }

    function onWindowMouseMove(e: MouseEvent) {
      if (isPanningRef.current) {
        const dx = e.clientX - lastPanRef.current.x;
        const dy = e.clientY - lastPanRef.current.y;
        panRef.current = {
          x: panRef.current.x + dx,
          y: panRef.current.y + dy,
        };
        lastPanRef.current = { x: e.clientX, y: e.clientY };
        drawCanvases();
        return;
      }

      if (!rightCanvas) return;
      const rect = rightCanvas.getBoundingClientRect();
      if (
        !isDraggingPointRef.current &&
        !potentialDragRef.current &&
        (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      ) {
        return;
      }

      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const [wx, wy] = toWorld(mouseX, mouseY);

      if (potentialDragRef.current && !isDraggingPointRef.current) {
        const moveDist = Math.hypot(
          e.clientX - clickStartRef.current.x,
          e.clientY - clickStartRef.current.y
        );
        if (moveDist > 4) {
          const pot = potentialDragRef.current;
          potentialDragRef.current = null;
          isDraggingPointRef.current = true;
          dragSnapshotRef.current = [...pointsRef.current];

          if (pot.type === "vertex") {
            draggedIdxRef.current = pot.idx;
          } else {
            // Insert midpoint and drag it immediately
            const p1 = pointsRef.current[pot.idx];
            const p2 = pointsRef.current[(pot.idx + 1) % pointsRef.current.length];
            const mid: [number, number] = [
              Math.round((p1[0] + p2[0]) / 2),
              Math.round((p1[1] + p2[1]) / 2),
            ];
            const next = [...pointsRef.current];
            next.splice(pot.idx + 1, 0, mid);
            pointsRef.current = next;
            draggedIdxRef.current = pot.idx + 1;
          }
          rightCanvas.style.cursor = "grabbing";
        }
      }

      if (isDraggingPointRef.current && draggedIdxRef.current !== null) {
        const idx = draggedIdxRef.current;
        const snapPt =
          findHitPoint(wx, wy, pointsRef.current, idx)?.pt ?? findCandidateSnap(wx, wy);
        const targetPt: [number, number] = snapPt ? [snapPt[0], snapPt[1]] : [wx, wy];
        snapTargetRef.current = snapPt;
        pointsRef.current = pointsRef.current.map((p, i) => (i === idx ? targetPt : p));
        drawCanvases();
        return;
      }

      // Hover cursor & snap ring feedback
      const activePts =
        editModeRef.current === "draw" ? draftPointsRef.current : pointsRef.current;
      const hit = findHitPoint(wx, wy, activePts) ?? null;
      const candSnap = hit ? null : findCandidateSnap(wx, wy);
      const nextSnap = hit ? hit.pt : candSnap;
      const snapChanged =
        (snapTargetRef.current === null) !== (nextSnap === null) ||
        (snapTargetRef.current &&
          nextSnap &&
          (snapTargetRef.current[0] !== nextSnap[0] || snapTargetRef.current[1] !== nextSnap[1]));

      snapTargetRef.current = nextSnap;
      if (editModeRef.current === "draw" || editModeRef.current === "add" || editModeRef.current === "flood") {
        rightCanvas.style.cursor = hit ? "pointer" : "crosshair";
      } else if (editModeRef.current === "move") {
        const midHit = findHitMidpoint(wx, wy, pointsRef.current);
        rightCanvas.style.cursor = hit || midHit !== null ? "pointer" : "grab";
      } else {
        rightCanvas.style.cursor = hit ? "pointer" : "grab";
      }
      if (snapChanged) drawCanvases();
    }

    async function handleClickAction(clientX: number, clientY: number) {
      if (!rightCanvas) return;
      const rect = rightCanvas.getBoundingClientRect();
      const [wx, wy] = toWorld(clientX - rect.left, clientY - rect.top);
      const snapped = snapTargetRef.current ?? [wx, wy];
      const mode = editModeRef.current;

      if (mode === "draw") {
        const next = [...draftPointsRef.current, [snapped[0], snapped[1]] as [number, number]];
        setDraftPoints(next);
        if (next.length >= 3) onChangePoints(next);
        return;
      }

      if (mode === "flood") {
        if (floodBusyRef.current) return;
        setFloodBusy(true);
        setFloodError(null);
        try {
          const pts = await detectParcelFromClick(imageUrl, wx, wy);
          commitWithHistory(pts);
          setEditMode("move");
          setSavedMsg("Bidang terdeteksi dari klik");
        } catch (err) {
          setFloodError(
            err instanceof Error ? err.message : "Gagal mendeteksi bidang dari titik klik."
          );
        } finally {
          setFloodBusy(false);
        }
        return;
      }

      if (mode === "delete") {
        const hit = findHitPoint(wx, wy, pointsRef.current);
        if (hit && pointsRef.current.length > 3) {
          commitWithHistory(pointsRef.current.filter((_, i) => i !== hit.idx));
        }
        return;
      }

      if (mode === "add") {
        const pts = pointsRef.current;
        if (pts.length < 3) {
          commitWithHistory([...pts, [wx, wy]]);
          return;
        }
        let bestEdgeIdx = 0;
        let bestDist = Infinity;
        let bestProj: [number, number] = [wx, wy];
        for (let i = 0; i < pts.length; i++) {
          const { dist, proj } = distancePointToSegment(
            [wx, wy],
            pts[i],
            pts[(i + 1) % pts.length]
          );
          if (dist < bestDist) {
            bestDist = dist;
            bestEdgeIdx = i + 1;
            bestProj = proj;
          }
        }
        const nextPts = [...pts];
        nextPts.splice(bestEdgeIdx, 0, bestProj);
        commitWithHistory(nextPts);
      }
    }

    function onWindowMouseUp(e: MouseEvent) {
      if (leftCanvas) leftCanvas.style.cursor = "grab";
      const distMoved = Math.hypot(
        e.clientX - clickStartRef.current.x,
        e.clientY - clickStartRef.current.y
      );
      const isClick = distMoved < 5;

      if (potentialDragRef.current && !isDraggingPointRef.current) {
        const pot = potentialDragRef.current;
        potentialDragRef.current = null;
        if (isClick && e.target === rightCanvas && pot.type === "mid") {
          const p1 = pointsRef.current[pot.idx];
          const p2 = pointsRef.current[(pot.idx + 1) % pointsRef.current.length];
          const mid: [number, number] = [
            Math.round((p1[0] + p2[0]) / 2),
            Math.round((p1[1] + p2[1]) / 2),
          ];
          const next = [...pointsRef.current];
          next.splice(pot.idx + 1, 0, mid);
          commitWithHistory(next);
        }
        return;
      }

      if (isDraggingPointRef.current) {
        isDraggingPointRef.current = false;
        draggedIdxRef.current = null;
        snapTargetRef.current = null;
        if (rightCanvas) rightCanvas.style.cursor = "grab";
        if (dragSnapshotRef.current) {
          setHistory((prev) => [...prev.slice(-29), dragSnapshotRef.current!]);
          dragSnapshotRef.current = null;
        }
        setSavedMsg(null);
        onChangePoints(pointsRef.current);
        drawCanvases();
        return;
      }

      if (isPanningRef.current) {
        isPanningRef.current = false;
        if (rightCanvas) {
          rightCanvas.style.cursor =
            editModeRef.current === "draw" ||
            editModeRef.current === "add" ||
            editModeRef.current === "flood"
              ? "crosshair"
              : "grab";
        }
        if (isClick && e.target === rightCanvas) {
          void handleClickAction(e.clientX, e.clientY);
        }
      }
    }

    function onContextMenu(e: MouseEvent) {
      if (!rightCanvas) return;
      e.preventDefault();
      if (pointsRef.current.length <= 3) return;
      const rect = rightCanvas.getBoundingClientRect();
      const [wx, wy] = toWorld(e.clientX - rect.left, e.clientY - rect.top);
      const hit = findHitPoint(wx, wy, pointsRef.current);
      if (hit) {
        commitWithHistory(pointsRef.current.filter((_, i) => i !== hit.idx));
      }
    }

    leftCanvas?.addEventListener("wheel", onWheel, { passive: false });
    rightCanvas.addEventListener("wheel", onWheel, { passive: false });
    leftCanvas?.addEventListener("mousedown", onLeftMouseDown);
    rightCanvas.addEventListener("mousedown", onRightMouseDown);
    rightCanvas.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("mousemove", onWindowMouseMove);
    window.addEventListener("mouseup", onWindowMouseUp);

    return () => {
      leftCanvas?.removeEventListener("wheel", onWheel);
      rightCanvas.removeEventListener("wheel", onWheel);
      leftCanvas?.removeEventListener("mousedown", onLeftMouseDown);
      rightCanvas.removeEventListener("mousedown", onRightMouseDown);
      rightCanvas.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("mousemove", onWindowMouseMove);
      window.removeEventListener("mouseup", onWindowMouseUp);
    };
  }, [imageUrl, imageWidth, imageHeight, drawCanvases, commitWithHistory, onChangePoints]);

  function handleStepZoom(factor: number) {
    const rightCanvas = rightCanvasRef.current;
    const nextZoom = Math.max(0.1, Math.min(50, zoomRef.current * factor));
    if (rightCanvas) {
      const cx = rightCanvas.clientWidth / 2;
      const cy = rightCanvas.clientHeight / 2;
      const oldScale = fitScaleRef.current * zoomRef.current;
      const wx = (cx - panRef.current.x) / oldScale;
      const wy = (cy - panRef.current.y) / oldScale;
      const newScale = fitScaleRef.current * nextZoom;
      panRef.current = { x: cx - wx * newScale, y: cy - wy * newScale };
    }
    zoomRef.current = nextZoom;
    if (zoomBadgeRef.current) zoomBadgeRef.current.textContent = `${nextZoom.toFixed(1)}x`;
    setZoomDisplay(nextZoom);
    drawCanvases();
  }

  function handleResetView() {
    zoomRef.current = 1.0;
    panRef.current = { x: 0, y: 0 };
    if (zoomBadgeRef.current) zoomBadgeRef.current.textContent = "1.0x";
    setZoomDisplay(1.0);
    drawCanvases();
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

  const activePoints = editMode === "draw" ? draftPoints : points;
  const pixelArea = Math.round(computePixelArea(activePoints));
  const valid = isPolygonValid(activePoints);
  const canUndo = editMode === "draw" ? draftPoints.length > 0 : history.length > 0;

  return (
    <div className="editor-page" style={{ marginTop: 18 }}>
      <h2 className="section-heading">Polygon Editor</h2>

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
        <button
          type="button"
          className={`legend-toggle ${showRoi ? "active" : ""}`}
          onClick={() => setShowRoi((v) => !v)}
          title="Tampilkan/sembunyikan kotak ROI"
        >
          <span className="legend-swatch swatch-purple" /> ROI
        </button>
      </div>

      {/* Toolbar Kecerahan, Kontras, Zoom, Klik Titik Manual & Simpan */}
      <div className="interactive-overlay-wrap" style={{ marginBottom: 14 }}>
        <div className="overlay-toolbar">
          <span className="muted-sm">
            {editMode === "draw"
              ? `Klik titik sudut (${draftPoints.length} titik) · Tahan geser untuk pan · 'Z' Undo · 'Enter' Selesai`
              : editMode === "flood"
                ? floodBusy
                  ? "Mendeteksi bidang dari titik klik..."
                  : "Klik di area dalam bidang tanah untuk mengisi batas otomatis"
                : "Scroll: Zoom · Tahan klik: Geser · Geser titik untuk edit · Klik kanan: Hapus titik · 'Z': Undo"}
          </span>
          <div className="overlay-actions">
            {savedMsg && <span className="saved-pill">{savedMsg}</span>}
            <button
              type="button"
              className={editMode === "flood" ? "primary-btn" : "secondary-btn"}
              disabled={floodBusy}
              onClick={() => {
                setFloodError(null);
                setEditMode((m) => (m === "flood" ? "move" : "flood"));
              }}
            >
              {editMode === "flood" ? "Batal Klik Bidang" : "Klik Dalam Bidang"}
            </button>
            <button
              type="button"
              className={editMode === "draw" ? "primary-btn" : "secondary-btn"}
              onClick={() => {
                setFloodError(null);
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

        <div className="brightness-bar">
          {floodError && (
            <div className="error-banner" style={{ width: "100%", marginBottom: 8 }}>
              {floodError}
            </div>
          )}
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
              onClick={() => handleStepZoom(1 / 1.25)}
            >
              -
            </button>
            <span className="muted-sm">{Math.round(zoomDisplay * 100)}%</span>
            <button
              type="button"
              className="secondary-btn"
              title="Zoom In"
              onClick={() => handleStepZoom(1.25)}
            >
              +
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={handleResetView}
            >
              Reset
            </button>
          </div>
        </div>
      </div>

      <div className="editor-layout">
        <div className="editor-dual-canvas">
          <div className="editor-canvas-card">
            <div className="canvas-panel-label">Gambar Asli (Belum Didigitasi)</div>
            <div ref={leftContainerRef} className="svg-viewport" style={{ position: "relative" }}>
              <canvas
                ref={leftCanvasRef}
                style={{ display: "block", cursor: "grab", userSelect: "none" }}
              />
            </div>
          </div>

          <div className="editor-canvas-card">
            <div className="canvas-panel-label">Hasil Deteksi &amp; Editor Poligon</div>
            <div ref={rightContainerRef} className="svg-viewport" style={{ position: "relative" }}>
              <canvas
                ref={rightCanvasRef}
                style={{ display: "block", cursor: "grab", userSelect: "none" }}
              />
              <div
                style={{
                  position: "absolute",
                  bottom: 10,
                  left: 10,
                  background: "rgba(255,255,255,0.9)",
                  padding: "4px 10px",
                  borderRadius: 6,
                  fontSize: 11,
                  fontFamily: "monospace",
                  color: "#334155",
                  border: "1px solid #cbd5e1",
                  pointerEvents: "none",
                  userSelect: "none",
                }}
              >
                Zoom: <span ref={zoomBadgeRef}>1.0x</span> | Scroll: Zoom | Tahan Klik: Geser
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
