import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { booleanPointInPolygon } from "@turf/turf";
import { useDigitizingViewport } from "../hooks/useDigitizingViewport";
import type { DetectedObjectItem } from "../types/geospatial";
import {
  canAppendVertex, closestEdge, computePixelArea, DIGITIZING as UI,
  isPolygonValid, nearestVertex, polygonLabelPoint, samePoint, type ImagePoint,
} from "../utils/digitizingGeometry";
import { createSnapGeometryCheck, createSnapIndex, snapEdge, snapPoint, type SnapIndicator } from "../utils/polygonSnapping";
import {
  computeAreaDiff, formatAreaM2, formatMeter,
  formatPercentId, formatScaleMPerPx, formatSignedDiffM2,
} from "../utils/geospatialCalc";
import type { MeasuredParcel } from "../utils/measurements";


type EditMode = "move" | "add" | "delete" | "pick" | "delete-parcel" | "draw";
type AddResult = "added" | "duplicate";
type PointerSample = { client: ImagePoint; noSnap: boolean };
type GeometryDrag = { index: number; origin: ImagePoint; keepsTopology: (next: ImagePoint[]) => boolean };
type Gesture = { id: number; start: ImagePoint; moved: boolean } & (
  | (GeometryDrag & { kind: "vertex" })
  | (GeometryDrag & { kind: "edge"; insertOnClick: boolean })
  | { kind: "pan"; offset: ImagePoint; selectId?: number }
  | { kind: "click"; mode: EditMode; offset: ImagePoint; selectId?: number }
);
        
interface InteractivePolygonOverlayProps {
  imageUrl: string;
  onPick: (point: ImagePoint) => Promise<ImagePoint[]>;
  imageWidth: number;
  imageHeight: number;
  candidates: DetectedObjectItem[];
  activeId: number | null;
  onSelectActiveId: (id: number) => void;

  points: ImagePoint[];
  initialPoints: ImagePoint[];
  onChangePoints: (nextPoints: ImagePoint[], replaceRing: boolean) => string | null;
  onAddPolygon: (pts: ImagePoint[]) => AddResult;
  areaLocked: boolean;
  onDeletePolygon: (id: number) => boolean;
  canUndo: boolean;
  canRedo: boolean;
  onHistory: (direction: "undo" | "redo") => void;
  officialAreaM2: number | null;
  metersPerPixel: number | null;
  measurement?: MeasuredParcel;
  onSaveProject: () => Promise<void>;
  onNextStep: () => void;
  onExport: () => void;
}

const PALETTES = [
  { stroke: "#003c77", fill: "rgba(0, 60, 119, 0.14)" },
  { stroke: "#047857", fill: "rgba(4, 120, 87, 0.14)" },
  { stroke: "#7c3aed", fill: "rgba(124, 58, 237, 0.14)" },
  { stroke: "#c2410c", fill: "rgba(194, 65, 12, 0.14)" },
];
const DELETE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="white" stroke-width="6" stroke-linecap="round"/><path d="M6 6l12 12M18 6L6 18" stroke="#dc2626" stroke-width="3" stroke-linecap="round"/></svg>')}") 12 12, crosshair`;
const pointList = (points: ImagePoint[]) => points.map(([x, y]) => `${x},${y}`).join(" ");

function Vertex({ point: [x, y], unit, color, label, hovered, selected, deleting }: {
  point: ImagePoint; unit: number; color: string; label: string; hovered?: boolean; selected?: boolean; deleting?: boolean;
}) {
  return (
    <g pointerEvents="none" className="editor-vertex">
      <circle cx={x} cy={y} r={(UI.vertexPx + (deleting ? 2 : 0)) * unit}
        fill={deleting ? "#dc2626" : selected ? "#ffb800" : hovered ? "#dbeafe" : color}
        stroke={deleting ? "#fff" : selected || hovered ? color : "#fff"} strokeWidth={deleting ? 2 : selected || hovered ? 1.5 : 1}
        vectorEffect="non-scaling-stroke" />
      <text x={x + 6 * unit} y={y - 6 * unit} fontSize={10 * unit}
        fill={color} stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" paintOrder="stroke">
        {label}
      </text>
    </g>
  );
}

function ParcelLabel({ point, unit, color, index }: {
  point: ImagePoint | null; unit: number; color: string; index: number;
}) {
  if (!point) return null;
  return (
    <text x={point[0]} y={point[1]} fontSize={14 * unit} textAnchor="middle" dominantBaseline="central"
      className="editor-parcel-label" fill={color} stroke="#fff" strokeWidth={3} strokeLinejoin="round"
      vectorEffect="non-scaling-stroke" paintOrder="stroke" pointerEvents="none">
      K{index}
    </text>
  );
}

const OtherParcels = memo(function OtherParcels({ candidates, activeId, unit, interiorOnly }: {
  candidates: DetectedObjectItem[]; activeId: number | null; unit: number; interiorOnly: boolean;
}) {
  const labelPoints = useMemo(() => candidates.map((c) => polygonLabelPoint(c.pixel_points)), [candidates]);
  return candidates.map((candidate, i) => {
    if (candidate.id === activeId) return null;
    const palette = PALETTES[(candidate.index - 1) % PALETTES.length];
    return (
      <g key={candidate.id}>
        <polygon data-parcel={candidate.id} className="editor-parcel" points={pointList(candidate.pixel_points)}
          pointerEvents={interiorOnly ? "fill" : undefined}
          fill={palette.fill} stroke={palette.stroke} strokeWidth={UI.strokePx} strokeLinejoin="round"
          vectorEffect="non-scaling-stroke" />
        {candidate.pixel_points.map((point, idx) => (
          <Vertex key={idx} point={point} unit={unit} color={palette.stroke} label={`K${candidate.index}-${idx + 1}`} />
        ))}
        <ParcelLabel point={labelPoints[i]} unit={unit} color={palette.stroke} index={candidate.index} />
      </g>
    );
  });
});

export function InteractivePolygonOverlay({
  imageUrl, onPick, imageWidth, imageHeight, candidates, activeId, onSelectActiveId,
  points, initialPoints, onChangePoints, onAddPolygon, areaLocked, onDeletePolygon, canUndo, canRedo, onHistory,
  officialAreaM2, metersPerPixel, measurement, onSaveProject, onNextStep, onExport,
}: InteractivePolygonOverlayProps) {
  const camera = useDigitizingViewport(imageWidth, imageHeight);
  const { viewportRef, zoomAt } = camera;
  const [editMode, setEditMode] = useState<EditMode>("move");
  const [tolerancePx, setTolerancePx] = useState<number>(UI.hitPx);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [draft, setDraft] = useState<ImagePoint[]>([]);
  const [redraw, setRedraw] = useState(false);
  const [draftRedo, setDraftRedo] = useState<ImagePoint[]>([]);
  const [hover, setHover] = useState(-1);
  const [selectedVertex, setSelectedVertex] = useState(-1);
  const [preview, setPreview] = useState<ImagePoint[] | null>(null);
  const [snap, setSnap] = useState<SnapIndicator | null>(null);
  const [hoverEdge, setHoverEdge] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [interaction, setInteraction] = useState<"pan" | "vertex" | "edge" | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCandidates, setShowCandidates] = useState(true);
  const [showFinalPolygon, setShowFinalPolygon] = useState(true);
  const [picking, setPicking] = useState(false);
  const pickRequest = useRef<symbol | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef(0);
  const space = useRef(false);
  const snapIndex = useMemo(() => createSnapIndex(candidates), [candidates]);
  const valid = useMemo(() => isPolygonValid(editMode === "draw" ? draft : points), [editMode, draft, points]);
  const displayPoints = editMode === "draw" ? draft : preview ?? points;
  const deletionValidity = useRef(new Map<number, boolean>());
  const activeLabelPoint = useMemo(() => editMode !== "draw" && showFinalPolygon ? polygonLabelPoint(displayPoints) : null,
    [editMode, showFinalPolygon, displayPoints]);
  const displayPixelArea = useMemo(() => computePixelArea(displayPoints), [displayPoints]);
  const estimatedArea = measurement?.area ?? null;
  const diffInfo = editMode !== "draw" && officialAreaM2 !== null && estimatedArea !== null
    ? computeAreaDiff(estimatedArea, officialAreaM2) : null;
  const sideLengthsM = measurement?.lengths ?? [];
  const unit = camera.scale ? 1 / camera.scale : 1;
  const midpoints = useMemo(() => {
    if (editMode !== "move" || !showFinalPolygon) return [];
    return points.flatMap(([x, y], idx) => {
      const next = points[(idx + 1) % points.length];
      const point: ImagePoint = [(x + next[0]) / 2, (y + next[1]) / 2];
      return nearestVertex(points, point, (tolerancePx + UI.midpointPx) * unit) < 0 ? [{ point, idx }] : [];
    });
  }, [editMode, points, showFinalPolygon, tolerancePx, unit]);
  const k = candidates.find((c) => c.id === activeId)?.index ?? 1;
  const palette = PALETTES[(k - 1) % PALETTES.length];

  useEffect(() => {
    setHover(-1);
    setSelectedVertex(-1);
    setSnap(null);
  }, [activeId]);

  useEffect(() => {
    deletionValidity.current.clear();
    setHover(-1);
    setHoverEdge(false);
  }, [points, showFinalPolygon, tolerancePx]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      if (gesture.current) return;
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1);
      setSnap(null);
      setHover(-1);
      setHoverEdge(false);
      zoomAt(Math.exp(-Math.max(-180, Math.min(180, delta)) * 0.0025), [e.clientX, e.clientY]);
    }
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => viewport.removeEventListener("wheel", wheel);
  }, [viewportRef, zoomAt]);

  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    pickRequest.current = null;
  }, []);

  function cancelGesture() {
    cancelAnimationFrame(frame.current);
    const id = gesture.current?.id;
    gesture.current = null;
    if (id !== undefined && viewportRef.current?.hasPointerCapture(id)) viewportRef.current.releasePointerCapture(id);
    setPreview(null);
    setSnap(null);
    setInteraction(null);
    setHover(-1);
    setHoverEdge(false);
  }

  function setMode(mode: EditMode, replace = false) {
    cancelGesture();
    pickRequest.current = null;
    setPicking(false);
    setSavedMsg(null);
    setError(null);
    setDraft([]);
    setDraftRedo([]);
    setSelectedVertex(-1);
    setRedraw(replace);
    setShowFinalPolygon(true);
    setEditMode(mode);
  }

  useEffect(() => {
    function setSpace(held: boolean) {
      space.current = held;
      setSpaceHeld(held);
      if (held) { setSnap(null); setHover(-1); }
    }
    function keydown(e: KeyboardEvent) {
      if (e.code === "Escape") {
        if (gesture.current) cancelGesture();
        else if (editMode === "pick" || editMode === "delete-parcel" || editMode === "draw") setMode("move");
        return;
      }
      const viewport = viewportRef.current;
      if (e.code !== "Space" || !viewport || (e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable]") ||
          (!viewport.matches(":hover") && !viewport.contains(document.activeElement))) return;
      e.preventDefault();
      setSpace(true);
    }
    const keyup = (e: KeyboardEvent) => { if (e.code === "Space") setSpace(false); };
    const blur = () => { setSpace(false); cancelGesture(); };
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", blur);
    };
  }, [editMode, viewportRef]);

  function commit(next: ImagePoint[], replaceRing = false) {
    if (activeId === null) return false;
    if (next.length === points.length && next.every((p, i) => samePoint(p, points[i]))) return true;
    if (!isPolygonValid(next)) {
      setError("Perubahan dibatalkan: poligon berpotongan, bertumpuk, atau luasnya terlalu kecil.");
      return false;
    }
    const rejection = onChangePoints(next, replaceRing);
    if (rejection) { setError(rejection); setSavedMsg(null); return false; }
    setSavedMsg(null);
    setError(null);
    return true;
  }

  function playHistory(direction: "undo" | "redo") {
    if (editMode === "draw") {
      if (direction === "undo" && draft.length) {
        setDraft(draft.slice(0, -1));
        setDraftRedo([...draftRedo, draft[draft.length - 1]]);
      } else if (direction === "redo" && draftRedo.length) {
        setDraft([...draft, draftRedo[draftRedo.length - 1]]);
        setDraftRedo(draftRedo.slice(0, -1));
      }
    } else {
      onHistory(direction);
      setSelectedVertex(-1);
    }
    setError(null);
    setSavedMsg(null);
    setSnap(null);
  }

  const inImage = ([x, y]: ImagePoint) => x >= 0 && x <= imageWidth && y >= 0 && y <= imageHeight;
  const clampImage = ([x, y]: ImagePoint): ImagePoint => [Math.max(0, Math.min(imageWidth, x)), Math.max(0, Math.min(imageHeight, y))];
  const sample = (e: PointerEvent<HTMLDivElement>): PointerSample => ({ client: [e.clientX, e.clientY], noSnap: e.altKey });
  const vertexAt = (pt: ImagePoint) => showFinalPolygon ? nearestVertex(points, pt, tolerancePx * unit) : -1;

  function snapTarget(pt: ImagePoint, noSnap: boolean, excludeId: number | null, accept: (point: ImagePoint) => boolean) {
    return snapEnabled && !noSnap ? snapPoint(snapIndex, pt, UI.snapPx * unit, excludeId, (p) => inImage(p) && accept(p)) : null;
  }

  function drawPoint(pt: ImagePoint, noSnap: boolean) {
    return snapTarget(pt, noSnap, redraw ? activeId : null, (p) => canAppendVertex(draft, p));
  }

  function moveGeometry(g: Gesture & GeometryDrag, input: PointerSample) {
    const image = camera.toImage(input.client);
    if (!image) return null;
    const dx = image[0] - g.origin[0], dy = image[1] - g.origin[1];
    const a = points[g.index];
    const bIndex = (g.index + 1) % points.length;
    const b = points[bIndex];
    const rawA = g.kind === "vertex" ? clampImage([a[0] + dx, a[1] + dy]) : [
      a[0] + Math.max(-Math.min(a[0], b[0]), Math.min(imageWidth - Math.max(a[0], b[0]), dx)),
      a[1] + Math.max(-Math.min(a[1], b[1]), Math.min(imageHeight - Math.max(a[1], b[1]), dy)),
    ] as ImagePoint;
    const rawB: ImagePoint = [b[0] + (rawA[0] - a[0]), b[1] + (rawA[1] - a[1])];
    const replace = ([first, second]: ImagePoint[]) => points.map((p, i) => i === g.index ? first : i === bIndex && second ? second : p);
    const accept = (endpoints: ImagePoint[]) => {
      if (!endpoints.every(inImage)) return false;
      const next = replace(endpoints);
      return isPolygonValid(next) && g.keepsTopology(next);
    };
    const snapped = g.kind === "vertex" ? snapTarget(rawA, input.noSnap, activeId, (p) => accept([p]))
      : snapEnabled && !input.noSnap ? snapEdge(snapIndex, [rawA, rawB], UI.snapPx * unit, activeId, accept) : null;
    return { next: replace(snapped?.points ?? (g.kind === "vertex" ? [rawA] : [rawA, rawB])), snapped };
  }

  function insertPoint(pt: ImagePoint, noSnap: boolean, index?: number) {
    const edge = index === undefined ? closestEdge(points, pt) : { index, point: pt, distance: 0 };
    if (!edge || edge.distance > tolerancePx * unit) return null;
    const replace = (point: ImagePoint) => {
      const next = [...points];
      next.splice(edge.index, 0, point);
      return next;
    };
    let keepsTopology: ReturnType<typeof createSnapGeometryCheck> | undefined;
    const target = snapTarget(pt, noSnap, activeId, (p) => {
      const next = replace(p);
      return isPolygonValid(next) && (keepsTopology ??= createSnapGeometryCheck(snapIndex, points, activeId))(next);
    });
    return { next: replace(target?.points[0] ?? edge.point), target };
  }

  function canRemoveVertex(index: number) {
    if (index < 0 || points.length < 3) return false;
    if (points.length === 3) return true;
    const cache = deletionValidity.current;
    if (!cache.has(index)) cache.set(index, isPolygonValid(points.filter((_, i) => i !== index)));
    return cache.get(index) ?? false;
  }

  function removeVertex(index: number) {
    if (points.length === 3 && activeId !== null) { deletePolygon(activeId); return; }
    if (commit(points.filter((_, i) => i !== index))) setSelectedVertex(-1);
  }

  function deletePolygon(id: number) {
    if (!picking && onDeletePolygon(id)) setMode(editMode === "delete-parcel" ? editMode : "move");
  }

  async function pickParcel(pt: ImagePoint) {
    if (pickRequest.current) return;
    const request = Symbol();
    pickRequest.current = request;
    setPicking(true);
    setError(null);
    setSavedMsg(null);
    try {
      const result = await onPick(pt);
      if (pickRequest.current !== request) return;
      if (onAddPolygon(result) === "duplicate") setError("Bidang ini sudah ditambahkan. Klik bidang lain untuk melanjutkan.");
      else setSavedMsg("Bidang ditambahkan · klik bidang berikutnya");
    } catch (err) {
      if (pickRequest.current === request) setError(err instanceof Error ? err.message : "Gagal mendeteksi bidang di titik ini.");
    } finally {
      if (pickRequest.current === request) {
        pickRequest.current = null;
        setPicking(false);
      }
    }
  }

  function finishDrawing() {
    if (!valid) return;
    if (redraw) {
      if (!commit(draft, true)) return;
    } else {
      try {
        if (onAddPolygon(draft) === "duplicate") { setError("Bidang ini sudah ada. Ubah gambar atau tekan Escape."); return; }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Gagal menambahkan bidang.");
        return;
      }
    }
    setMode("move");
    setSavedMsg(redraw ? "Poligon diperbarui" : "Bidang manual ditambahkan");
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (gesture.current || (e.button !== 0 && e.button !== 1)) return;
    const start: ImagePoint = [e.clientX, e.clientY];
    const position = camera.toImage(start);
    if (!position) return;
    const base = { id: e.pointerId, start, moved: false };
    const target = e.target as Element;
    const midpoint = target.closest("[data-midpoint]")?.getAttribute("data-midpoint");
    const parcelId = target.closest("[data-parcel]")?.getAttribute("data-parcel");
    const index = vertexAt(position);
    const edge = target.closest("[data-edge]")?.getAttribute("data-edge");
    if (e.button === 1 || space.current || (!inImage(position) && index < 0 && edge == null)) {
      gesture.current = { ...base, kind: "pan", offset: camera.offset };
    } else if (editMode === "move" && (index >= 0 || edge != null || midpoint != null)) {
      setSelectedVertex(index);
      const drag = { ...base, origin: position, keepsTopology: createSnapGeometryCheck(snapIndex, points, activeId) };
      gesture.current = index >= 0 ? { ...drag, kind: "vertex", index }
        : { ...drag, kind: "edge", index: Number(midpoint ?? edge), insertOnClick: midpoint != null };
    } else if (editMode === "move") {
      gesture.current = { ...base, kind: "pan", offset: camera.offset, selectId: parcelId != null ? Number(parcelId) : undefined };
    } else {
      gesture.current = { ...base, kind: "click", mode: editMode, offset: camera.offset,
        selectId: (editMode === "pick" || editMode === "delete-parcel") && parcelId != null ? Number(parcelId) : undefined };
    }
    cancelAnimationFrame(frame.current);
    // Keep the mode cursor until the screen-space drag threshold is crossed.
    setInteraction(null);
    if (gesture.current.kind === "pan") { setSnap(null); setHover(-1); }
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function trackGesture(g: Gesture, client: ImagePoint) {
    if (Math.hypot(client[0] - g.start[0], client[1] - g.start[1]) >= UI.clickSlopPx) g.moved = true;
  }

  function pan(g: Extract<Gesture, { kind: "pan" | "click" }>, client: ImagePoint) {
    camera.panTo([g.offset[0] + client[0] - g.start[0], g.offset[1] + client[1] - g.start[1]]);
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (g && g.id !== e.pointerId) return;
    const input = sample(e);
    const overEdge = !!(e.target as Element).closest("[data-edge]");
    if (g) trackGesture(g, input.client);
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (g) {
        if (gesture.current !== g || !g.moved) return;
        if (g.kind === "pan" || g.kind === "click") {
          setInteraction("pan");
          setSnap(null);
          setHover(-1);
          setHoverEdge(false);
          pan(g, input.client);
        }
        if (g.kind === "vertex" || g.kind === "edge") {
          setInteraction(g.kind);
          const move = moveGeometry(g, input);
          if (move) { setPreview(move.next); setSnap(move.snapped); }
        }
        return;
      }
      const pt = camera.toImage(input.client);
      if (!pt || space.current) return;
      const index = vertexAt(pt);
      setHover(editMode === "move" || (editMode === "delete" && canRemoveVertex(index)) ? index : -1);
      setHoverEdge(editMode === "move" && index < 0 && overEdge);
      const insertion = inImage(pt) && editMode === "add" && showFinalPolygon ? insertPoint(pt, input.noSnap) : null;
      setSnap(!inImage(pt) ? null : editMode === "draw" ? drawPoint(pt, input.noSnap) : insertion?.target ?? null);
    });
  }

  function handlePointerUp(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const input = sample(e);
    trackGesture(g, input.client);
    cancelGesture();
    if (g.kind === "pan") {
      if (g.moved) pan(g, input.client);
      else if (g.selectId !== undefined) { setError(null); setSavedMsg(null); onSelectActiveId(g.selectId); }
      return;
    }
    if (g.kind === "vertex" || g.kind === "edge") {
      const move = g.moved ? moveGeometry(g, input) : null;
      if (move) {
        // Validate the complete network on commit, including any neighbors
        // that moved with this corner, instead of testing against stale rings.
        commit(move.next);
      } else if (g.kind === "edge" && g.insertOnClick && !g.moved && !space.current) {
        const [a, b] = [points[g.index], points[(g.index + 1) % points.length]];
        const mid: ImagePoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const entry = insertPoint(mid, input.noSnap, g.index + 1);
        if (entry) commit(entry.next);
      }
      return;
    }
    if (g.moved) { pan(g, input.client); return; }
    if (space.current) return;
    const pt = camera.toImage(input.client);
    if (!pt) return;
    if (g.mode === "delete") {
      const index = vertexAt(pt);
      if (index >= 0) removeVertex(index);
    } else if (inImage(pt)) {
      if (g.mode === "delete-parcel" || g.mode === "pick") {
        const parcel = candidates.find(({ id }) => id === g.selectId);
        const inside = parcel && booleanPointInPolygon(pt, {
          type: "Polygon", coordinates: [[...parcel.pixel_points, parcel.pixel_points[0]]],
        }, { ignoreBoundary: true });
        if (g.mode === "delete-parcel") {
          if (inside) deletePolygon(parcel.id);
        } else if (inside) {
          pickRequest.current = null;
          setPicking(false);
          setError(null);
          setSavedMsg(null);
          onSelectActiveId(parcel.id);
        } else void pickParcel(pt);
      }
      if (g.mode === "draw") {
        const point = drawPoint(pt, input.noSnap)?.points[0] ?? pt;
        if (!canAppendVertex(draft, point)) { setError("Titik ini membuat garis menumpuk atau berpotongan."); return; }
        setDraft([...draft, point]);
        setDraftRedo([]);
        setError(null);
      }
      if (g.mode === "add" && showFinalPolygon) {
        const entry = insertPoint(pt, input.noSnap);
        if (entry) commit(entry.next);
        else setError("Klik lebih dekat ke sisi poligon untuk menambah vertex.");
      }
    }
  }

  const stageStyle = { width: imageWidth * camera.scale, height: imageHeight * camera.scale,
    transform: `translate3d(${camera.x}px, ${camera.y}px, 0)` };
  const hints: Record<EditMode, string> = {
    move: "Seret vertex atau sisi poligon aktif untuk menyambungkannya ke bidang lain. Klik (+) untuk menambah vertex, atau klik kanan pada vertex untuk menghapusnya.",
    add: "Klik dekat sisi poligon untuk menambah vertex.",
    delete: "Klik vertex yang disorot merah. Jika tersisa tiga vertex, bidang akan dihapus.",
    "delete-parcel": "Klik bagian dalam poligon yang ingin dihapus. Seret untuk menggeser tampilan.",
    draw: `Klik sudut bidang (${draft.length} titik), lalu pilih Selesai Gambar.`,
    pick: picking ? "Mendeteksi bidang…" : "Klik bidang yang terlihat untuk memilihnya, atau klik area yang belum ditandai untuk mendeteksi bidang baru.",
  };
  const cursor = interaction ? "grabbing" : spaceHeld ? "grab" : editMode === "move" ? (hover >= 0 || hoverEdge ? "move" : "grab")
    : editMode === "delete" || editMode === "delete-parcel" ? DELETE_CURSOR : "crosshair";

  return (
    <div className="editor-page">
      <header className="editor-header-row">
        <h2 className="section-heading">Polygon Editor</h2>
        <span className="detected-count-badge"><strong>{candidates.length}</strong> bidang</span>
      </header>
      <div className="interactive-overlay-wrap">
        <div className="overlay-toolbar">
          <div className="legend-row" role="group" aria-label="Lapisan gambar">
            <span className="legend-label">Lapisan</span>
            <div className="legend-options">
              <button type="button" className="legend-toggle" aria-pressed={showCandidates} onClick={() => setShowCandidates((v) => !v)}>
                <span className="legend-swatch swatch-candidate" aria-hidden="true" /> Bidang lain
              </button>
              <button type="button" className="legend-toggle" aria-pressed={showFinalPolygon} onClick={() => setShowFinalPolygon((v) => !v)}>
                <span className="legend-swatch swatch-final" aria-hidden="true" /> Poligon final
              </button>
            </div>
          </div>
          <div className="overlay-actions">
            <button type="button" className={editMode === "pick" ? "primary-btn" : "secondary-btn"}
              onClick={() => setMode(editMode === "pick" ? "move" : "pick")}>
              {editMode === "pick" ? "Selesai Pilih Bidang" : "Pilih Bidang"}
            </button>
            <button type="button" className={editMode === "draw" ? "primary-btn" : "secondary-btn"}
              disabled={editMode === "draw" && !valid} onClick={() => editMode === "draw" ? finishDrawing() : setMode("draw")}>
              {editMode === "draw" ? "Selesai Gambar" : "Klik Titik Manual"}
            </button>
            <button type="button" className="primary-btn" disabled={!valid || editMode === "draw" || activeId === null || saving || picking}
              title="Unduh proyek berisi foto, garis, atribut, dan referensi ukuran" onClick={async () => {
                setSaving(true); setError(null); setSavedMsg(null);
                try { await onSaveProject(); setSavedMsg("Unduhan proyek dimulai"); }
                catch (err) { setError(`Gagal menyimpan proyek. ${(err as Error).message}`); }
                finally { setSaving(false); }
              }}>{saving ? "Menyimpan…" : "Simpan Garis & Proyek"}</button>
          </div>
        </div>
        <div className="overlay-guide">
          <div className="overlay-guide-row">
            <p><strong>Petunjuk:</strong> {hints[editMode]}</p>
            {savedMsg && <span className="saved-pill" role="status">{savedMsg}</span>}
          </div>
          <ul className="overlay-shortcuts" aria-label="Pintasan editor">
            <li>Scroll untuk zoom</li>
            <li>Seret gambar di semua mode; gunakan <kbd>Space</kbd> + seret atau tombol tengah untuk selalu menggeser gambar</li>
            <li><kbd>Alt</kbd> lewati snapping</li>
            <li><kbd>Esc</kbd> batalkan mode</li>
          </ul>
        </div>
      </div>
      {error && <div className="error-banner" role="alert">{error}</div>}

      <div className="editor-layout">
          <div className="editor-canvas-card" style={{ "--image-ratio": `${imageWidth} / ${imageHeight}` } as CSSProperties}>
            <div className="canvas-panel-label">Hasil Deteksi &amp; Editor Poligon</div>
            <div className="svg-viewport editor-viewport" ref={viewportRef} tabIndex={0} aria-label="Area kerja digitasi"
              style={{ cursor }} onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp}
              onPointerCancel={(e) => { if (gesture.current?.id === e.pointerId) cancelGesture(); }}
              onLostPointerCapture={(e) => { if (gesture.current?.id === e.pointerId) cancelGesture(); }}
              onPointerLeave={() => { if (!gesture.current) cancelGesture(); }}
              onAuxClick={(e) => { if (e.button === 1) e.preventDefault(); }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (gesture.current || space.current || (editMode !== "move" && editMode !== "delete")) return;
                const p = camera.toImage([e.clientX, e.clientY]);
                const i = p ? vertexAt(p) : -1;
                if (i >= 0) removeVertex(i);
              }}>
              <div className="svg-stage" style={stageStyle}>
                 <img src={imageUrl} alt="Peta Bidang"
                   className="stage-img" draggable={false} />
                 {!!camera.scale && <svg className="stage-svg" viewBox={`0 0 ${imageWidth} ${imageHeight}`} preserveAspectRatio="none">
                    {showCandidates && <OtherParcels candidates={candidates} activeId={editMode === "draw" && !redraw ? null : activeId}
                      unit={unit} interiorOnly={editMode === "delete-parcel"} />}
                  {editMode === "move" && showFinalPolygon && !preview && points.length >= 3 && points.map(([x, y], i) => {
                    const [nx, ny] = points[(i + 1) % points.length];
                    return <line key={i} data-edge={i} x1={x} y1={y} x2={nx} y2={ny} stroke="transparent"
                      strokeWidth={UI.snapPx} vectorEffect="non-scaling-stroke" pointerEvents="stroke" />;
                  })}
                  {showFinalPolygon && <g pointerEvents="none">
                    {displayPoints.length >= 3 ? <polygon points={pointList(displayPoints)} fill={palette.fill}
                       data-parcel={editMode === "draw" ? undefined : activeId ?? undefined}
                       pointerEvents={editMode === "delete-parcel" ? "fill" : editMode === "pick" ? "visiblePainted" : undefined}
                      stroke={palette.stroke} strokeWidth={UI.selectedStrokePx} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                      : displayPoints.length === 2 && <polyline points={pointList(displayPoints)} fill="none"
                        stroke={palette.stroke} strokeWidth={UI.selectedStrokePx} vectorEffect="non-scaling-stroke" />}
                    {!preview && midpoints.map(({ point: [x, y], idx }) => (
                      <g key={idx} data-midpoint={idx} className={interaction || spaceHeld ? "" : "mid-handle"}>
                        <circle cx={x} cy={y} r={UI.midpointPx * unit} fill="#fff" stroke={palette.stroke} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                        <path d={`M ${x - unit * 1.5} ${y} h ${unit * 3} M ${x} ${y - unit * 1.5} v ${unit * 3}`}
                          stroke={palette.stroke} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                      </g>
                    ))}
                    {displayPoints.map((point, idx) => <Vertex key={idx} point={point} unit={unit} color={palette.stroke}
                      label={editMode === "draw" && !redraw ? `${idx + 1}` : `K${k}-${idx + 1}`}
                      hovered={editMode === "move" && idx === hover} selected={idx === selectedVertex}
                      deleting={editMode === "delete" && idx === hover} />)}
                    <ParcelLabel point={activeLabelPoint} unit={unit} color={palette.stroke} index={k} />
                  </g>}
                  {snap && <g className="snap-marker" pointerEvents="none" aria-hidden="true">
                    {snap.edge && <polyline points={pointList(snap.edge)} fill="none" stroke="#0f8a57"
                      strokeWidth={3} strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
                    {(snap.markers ?? snap.points).map(([x, y], i) => <circle key={i} cx={x} cy={y} r={UI.snapMarkerPx * unit}
                      fill="none" stroke="#0f8a57" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
                  </g>}
                </svg>}
              </div>
            </div>
          </div>
        <aside className="editor-controls-stack">
          <div className="editor-controls-card">
            <label className="control-group"><span className="control-label">Poligon aktif</span>
              <select className="form-select" value={activeId ?? ""} disabled={editMode === "draw" || picking || !candidates.length}
                onChange={(e) => { setError(null); setSavedMsg(null); onSelectActiveId(Number(e.target.value)); }}>
                {!candidates.length && <option value="">Belum ada bidang</option>}
                {candidates.map((c) => <option key={c.id} value={c.id}>K{c.index}</option>)}
              </select>
            </label>
            <div className="control-group">
              <span className="control-label">Mode edit</span>
              <div className="radio-stack">
                {([ ["move", "Geser vertex / sisi"], ["add", "Tambah vertex"], ["delete", "Hapus vertex"],
                   ["pick", "Pilih bidang"], ["delete-parcel", "Hapus bidang"] ] as const).map(([mode, label]) => (
                  <label key={mode} className="radio-option">
                     <input type="radio" name="editMode" checked={editMode === mode} disabled={activeId === null && (mode === "add" || mode === "delete" || mode === "delete-parcel")}
                      onChange={() => setMode(mode)} /> <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>
            <label className="control-group">
              <span className="slider-header"><span className="control-label">Toleransi klik vertex</span><span className="slider-val">{tolerancePx} px</span></span>
              <input type="range" min={UI.hitRangePx[0]} max={UI.hitRangePx[1]} value={tolerancePx}
                onChange={(e) => setTolerancePx(Number(e.target.value))} className="brand-slider" />
            </label>
            <label className="radio-option"><input type="checkbox" checked={snapEnabled}
              onChange={(e) => { setSnapEnabled(e.target.checked); setSnap(null); }} /> Snapping vertex dan sisi ({UI.snapPx} px)</label>
            <div><span className={valid ? "badge-valid" : "badge-invalid"}>{valid ? "VALID" : "TIDAK VALID"}</span></div>
            <div className="metric-grid">
              <div className="metric-box"><div className="metric-label">Vertex</div><div className="metric-value">{displayPoints.length}</div></div>
              <div className="metric-box"><div className="metric-label">Luas (px²)</div><div className="metric-value">{Math.round(displayPixelArea).toLocaleString("en-US")}</div></div>
            </div>

            {editMode !== "draw" && (preview ? <p className="caption-text">Ukuran diperbarui setelah dilepas.</p> : !measurement ? null : metersPerPixel === null ? (
              <div className="uncalibrated-note">
                Skala belum dikalibrasi. Tentukan bidang acuan di Kalibrasi &amp; CRS.
              </div>
            ) : (
              <div className="calibration-summary-box">
                <p className="caption-text">{measurement.method} · Sisi tanpa ukuran resmi adalah estimasi.</p>
                <div className="cal-summary-row">
                  <span>Luas hasil hitung:</span>
                  <strong>{estimatedArea === null ? "—" : `${formatAreaM2(estimatedArea)} m²`}</strong>
                </div>
                <div className="cal-summary-row">
                  <span>{areaLocked ? "Luas resmi (terkunci):" : "Luas resmi:"}</span>
                  <strong>{officialAreaM2 === null ? "—" : `${formatAreaM2(officialAreaM2)} m²`}</strong>
                </div>
                {diffInfo && (
                  <div className={`cal-summary-row cal-diff-${diffInfo.status}`}>
                    <span>Selisih:</span>
                    <strong>
                      {formatSignedDiffM2(diffInfo.diffM2)} m² (
                      {formatPercentId(diffInfo.diffPercent)}%)
                    </strong>
                  </div>
                )}
                <div className="cal-summary-row">
                  <span>Skala:</span>
                  <span>{formatScaleMPerPx(metersPerPixel, 4)} m/px</span>
                </div>
                {sideLengthsM.length > 0 && (
                  <div className="cal-sides-list">
                    <span>Panjang sisi:</span>
                    <div className="cal-sides-chips">
                      {sideLengthsM.map((lenM, idx) => (
                        <span key={idx} className="cal-side-chip">
                          S{idx + 1}: {formatMeter(lenM)} m{measurement.verifiedSides[idx] ? " ✓" : ""}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="editor-controls-card">
            <div className="action-grid-2x2">
              <button type="button" className="secondary-btn" onClick={() => playHistory("undo")} disabled={picking || (editMode === "draw" ? !draft.length : !canUndo)}>Undo</button>
              <button type="button" className="secondary-btn" onClick={() => playHistory("redo")} disabled={picking || (editMode === "draw" ? !draftRedo.length : !canRedo)}>Redo</button>
              <button type="button" className="secondary-btn" disabled={activeId === null || picking || editMode === "draw"} onClick={() => commit(initialPoints, true)}>Reset polygon</button>
              <button type="button" className="secondary-btn" disabled={activeId === null || picking || editMode === "draw"} onClick={() => {
                const next = points.filter((point, i) => !i || Math.hypot(point[0] - points[i - 1][0], point[1] - points[i - 1][1]) >= 3);
                if (next.length > 3 && Math.hypot(next[0][0] - next[next.length - 1][0], next[0][1] - next[next.length - 1][1]) < 3) next.pop();
                if (commit(next)) setSelectedVertex(-1);
              }}>Perbaiki otomatis</button>
              <button type="button" className="secondary-btn" disabled={activeId === null || picking || editMode === "draw"} onClick={() => setMode("draw", true)}>Gambar ulang</button>
              <button type="button" className="secondary-btn" disabled={activeId === null || picking || editMode === "draw"}
                 onClick={() => { if (activeId !== null) deletePolygon(activeId); }}>
                 <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                   strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: "text-bottom" }}>
                   <path d="M3 6h18M9 6V3h6v3m4 0-1 15H6L5 6m5 4v7m4-7v7" />
                 </svg>{" Hapus Bidang"}
               </button>
            </div>
            <button type="button" className="primary-btn full-width" disabled={!valid || editMode === "draw" || picking} onClick={onNextStep}>
              Lanjut ke Kalibrasi &amp; CRS →
            </button>
            <button type="button" className="secondary-btn full-width" disabled={!candidates.length || editMode === "draw" || picking} onClick={onExport}>
              Ekspor hasil digitasi ({candidates.length} bidang) →
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
