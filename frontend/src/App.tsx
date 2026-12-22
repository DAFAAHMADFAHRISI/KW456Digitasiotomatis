import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { apiClient } from "./api/client";
import kantahSampangLogo from "./assets/kantah-sampang.png";
import { DigitizationPreview } from "./components/DigitizationPreview";
import { InteractivePolygonOverlay } from "./components/InteractivePolygonOverlay";
import { MeasurementPanel } from "./components/MeasurementPanel";
import { usePhotoConversion } from "./hooks/usePhotoConversion";
import { computePixelArea, isDuplicateParcel, isPolygonValid, openRing, samePoint, signedPixelArea, type ImagePoint } from "./utils/digitizingGeometry";
import { buildMesh, checkTopology, moveSharedCorners, type XY } from "./utils/measurementTopology";
import { DEFAULT_SCALE, EMPTY_SETTINGS, exportMeasurement, involves, measure, type Measurement, type MeasurementSettings as AreaSettings } from "./utils/measurements";
import { createSnapGeometryCheck, createSnapIndex } from "./utils/polygonSnapping";
import type {
  DetectedObjectItem,
  ExportFormat,
  ExportResponse,
  ParcelAttributes,
  WorkflowStep,
} from "./types/geospatial";
import { computeAreaDiff, formatPercentId, formatSignedDiffM2 } from "./utils/geospatialCalc";

const STEPS: { id: WorkflowStep; label: string }[] = [
  { id: "digitasi", label: "Digitasi Otomatis" },
  { id: "kalibrasi", label: "Kalibrasi & CRS" },
  { id: "export", label: "Export Data" },
];

const CRS_OPTIONS = [
  {
    code: "EPSG:23836",
    label: "EPSG:23836 — TM-3 zona 49.2 (DGN95) — Jawa Timur / Sampang (bawaan BPN)",
  },
  {
    code: "EPSG:32749",
    label: "EPSG:32749 — WGS 84 / UTM zona 49S (Jawa Timur / Sampang)",
  },
  {
    code: "EPSG:23835",
    label: "EPSG:23835 — TM-3 zona 49.1 (DGN95)",
  },
  {
    code: "EPSG:23834",
    label: "EPSG:23834 — TM-3 zona 48.2 (DGN95)",
  },
  {
    code: "EPSG:32748",
    label: "EPSG:32748 — WGS 84 / UTM zona 48S",
  },
  {
    code: "EPSG:32750",
    label: "EPSG:32750 — WGS 84 / UTM zona 50S",
  },
];

const EXPORT_FORMATS: { value: ExportFormat; label: string }[] = [
  { value: "geojson", label: "GeoJSON (.geojson)" },
  { value: "shapefile", label: "Shapefile (.zip)" },
  { value: "geopackage", label: "GeoPackage (.gpkg)" },
  { value: "dxf", label: "DXF (.dxf)" },
];

const EMPTY_POINTS: ImagePoint[] = [];
const DEFAULT_EXPORT_NAME = "hasil_digitasi";
type History<T> = { undo: T[]; redo: T[] };
type EditorSnapshot = {
  candidates: DetectedObjectItem[]; activeId: number | null; settings: AreaSettings;
  initialPoints: Record<number, ImagePoint[]>; attributes: Record<number, ParcelAttributes>;
  areaDrafts: Record<number, string>; lockDrafts: Record<number, boolean>;
  exportSelection: Set<number> | null; referencePixel: ImagePoint | null;
  useCustomAnchor: boolean; anchorX: string; anchorY: string;
};
const EMPTY_HISTORY = { undo: [], redo: [] };
const areaFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 6 });
const traceCalibration = new URLSearchParams(window.location.search).get("digitasiTrace") === "1";
const EMPTY_ATTRIBUTES: ParcelAttributes = {
  nama_pemilik: "", no_hak: "", nib: "", desa: "", kecamatan: "", keterangan: "",
};

function withoutParcel<T>(values: Record<number, T>, id: number) {
  const next = { ...values };
  delete next[id];
  return next;
}

function createDetectedObjects(rings: ImagePoint[][], support: number[], existing: DetectedObjectItem[] = []): DetectedObjectItem[] {
  const usedIds = new Set(existing.map(({ id }) => id));
  let nextId = 1;
  return rings.map((pixel_points, i) => {
    while (usedIds.has(nextId)) nextId++;
    const id = nextId++;
    return {
      id, index: id, object_type: "land_parcel", confidence_score: support[i], pixel_points,
      pixel_area: computePixelArea(pixel_points), area_sqm: 0, perimeter_m: 0,
      geojson: { type: "Polygon", coordinates: [[]] }, validation_status: "ready"
    };
  });
}

function AreaLockStatus({ locked }: { locked: boolean }) {
  return <span className="area-lock-status"><span aria-hidden="true">{locked ? "🔒" : "🔓"}</span> {locked ? "Terkunci" : "Tidak terkunci"}</span>;
}

function ParcelResults({ candidates, activeId, measurement, areas, locks, referenceId }: {
  candidates: DetectedObjectItem[]; activeId: number | null; measurement?: Measurement;
  areas: AreaSettings["areas"]; locks: AreaSettings["locks"];
  referenceId: number | null;
}) {
  useEffect(() => {
    if (!traceCalibration || !measurement || !candidates.length) return;
    console.info("[digitasi:calibration]", JSON.stringify({
      function: "measure", model: "joint-network", coordinateSource: "editor-original-image-px",
      areaFactor: measurement.areaFactor, linearScale: measurement.scale, origin: measurement.origin, residuals: measurement.residuals,
      referenceId: referenceId === null ? null : `K${referenceId}`,
      referenceAreaM2: referenceId === null ? null : areas[referenceId],
      parcels: candidates.map((parcel) => {
        const measured = measurement.parcels.get(parcel.id)!;
        return { ...measured, id: `K${parcel.index}`, vertices: parcel.pixel_points, pixelArea: computePixelArea(parcel.pixel_points),
          calculatedAreaM2: measured.area, displayedArea: areaFormat.format(measured.area) };
      }),
    }));
  }, [measurement, areas, referenceId, candidates]);
  return (
    <section className="card">
      <h2 className="section-heading">Hasil</h2>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>ID</th>
              <th className="text-right">Luas hasil hitung (m²)</th>
              <th className="text-right">Luas tersimpan (m²)</th>
              <th className="text-right">Selisih (m²)</th>
              <th>Status penguncian</th>
              <th>Metode</th>
            </tr>
          </thead>
          <tbody>
            {candidates.map((c) => {
              const measured = measurement?.parcels.get(c.id);
              const calculated = measured?.area;
              const official = areas[c.id];
              return <tr key={c.id}>
                <td>{c.id === activeId ? <strong>K{c.index}</strong> : `K${c.index}`}</td>
                <td className="text-right">{calculated === undefined ? "—" : areaFormat.format(calculated)}</td>
                <td className="text-right">{official === undefined ? "—" : areaFormat.format(official)}</td>
                <td className="text-right">{official === undefined || calculated === undefined ? "—" : formatSignedDiffM2(calculated - official)}</td>
                <td><AreaLockStatus locked={locks[c.id] !== undefined} /></td>
                <td>{measured?.method ?? "Tidak valid"}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function App() {
  const [step, setStep] = useState<WorkflowStep>("digitasi");

  // Upload & candidates
  const [photoProgress, setPhotoProgress] = useState<string | null>(null);
  const uploading = photoProgress !== null;
  const photoRequest = useRef<symbol | null>(null);
  const selectedFile = useRef<File | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [projectError, setProjectError] = useState("");
  const conversion = usePhotoConversion();
  const { photo } = conversion;
  const [candidates, setCandidates] = useState<DetectedObjectItem[]>([]);
  const [initialPointsMap, setInitialPointsMap] = useState<Record<number, [number, number][]>>({});
  const [activeId, setActiveId] = useState<number | null>(null);

  // Calibration & CRS
  const [areaSettings, setAreaSettings] = useState(EMPTY_SETTINGS);
  const { areas: savedAreasById, locks: areaLocks, calibration } = areaSettings;
  const [areaDraftsById, setAreaDraftsById] = useState<Record<number, string>>({});
  const [lockDrafts, setLockDrafts] = useState<Record<number, boolean>>({});
  const [areaMessage, setAreaMessage] = useState("");
  const [editorHistory, setEditorHistory] = useState<History<EditorSnapshot>>(EMPTY_HISTORY);
  const [projectedCrs, setProjectedCrs] = useState<string>("EPSG:23836");
  const [useCustomAnchor, setUseCustomAnchor] = useState<boolean>(false);
  const [verifiedCrs, setVerifiedCrs] = useState(false);
  const [anchorX, setAnchorX] = useState("");
  const [anchorY, setAnchorY] = useState("");
  const [referencePixel, setReferencePixel] = useState<ImagePoint | null>(null);

  // Parcel attributes
  const [attrsExpanded, setAttrsExpanded] = useState(true);
  const [attributesById, setAttributesById] = useState<Record<number, ParcelAttributes>>({});

  // Export state
  const [customFilename, setCustomFilename] = useState("");
  const [exportFormat, setExportFormat] = useState<ExportFormat>("dxf");
  const [exportingCount, setExportingCount] = useState<number | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastExport, setLastExport] = useState<(ExportResponse & { count: number }) | null>(null);
  const [exportSelection, setExportSelection] = useState<Set<number> | null>(null);
  const exportInProgress = useRef(false);

  useEffect(() => () => {
    if (lastExport?.download_url.startsWith("blob:")) URL.revokeObjectURL(lastExport.download_url);
  }, [lastExport]);

  const activeCandidate = useMemo(
    () => candidates.find((c) => c.id === activeId) ?? candidates[0] ?? null,
    [candidates, activeId]
  );

  const activeIndexLabel = `K${activeCandidate?.index ?? 1}`;
  const attributes = activeCandidate ? attributesById[activeCandidate.id] ?? EMPTY_ATTRIBUTES : EMPTY_ATTRIBUTES;
  const selectedParcels = useMemo(
    () => exportSelection === null ? candidates : candidates.filter((c) => exportSelection.has(c.id)),
    [candidates, exportSelection]
  );
  const exporting = exportingCount !== null;

  function setAttribute(name: keyof ParcelAttributes, value: string) {
    if (!activeCandidate) return;
    setAttributesById((all) => ({ ...all, [activeCandidate.id]: { ...(all[activeCandidate.id] ?? EMPTY_ATTRIBUTES), [name]: value } }));
  }

  const activePixelArea = useMemo(
    () => (activeCandidate ? computePixelArea(activeCandidate.pixel_points) : 0),
    [activeCandidate]
  );

  const network = useMemo(() => {
    try { return { mesh: buildMesh(candidates) }; }
    catch (e) { return { error: (e as Error).message }; }
  }, [candidates]);
  const solution = useMemo(() => {
    if (!network.mesh || !referencePixel || !candidates.length) return { error: network.error };
    try {
      const anchor: XY | undefined = useCustomAnchor ? [Number(anchorX), Number(anchorY)] : undefined;
      if (anchor && (!anchorX.trim() || !anchorY.trim() || !anchor.every(Number.isFinite))) throw new Error("Lengkapi koordinat titik acuan X dan Y.");
      return { measurement: measure(network.mesh, areaSettings, referencePixel, anchor) };
    } catch (e) { return { error: (e as Error).message }; }
  }, [network, areaSettings, referencePixel, candidates.length, useCustomAnchor, anchorX, anchorY]);
  const { measurement } = solution;
  const placed = useCustomAnchor || areaSettings.observations.some((o) => o.kind === "control");
  const georeferenced = verifiedCrs && !!measurement?.hasControlPair;
  const calibratedScale = measurement && measurement.source !== "bawaan" ? measurement.scale : null;
  const scaleToUse = measurement?.scale ?? Math.sqrt(calibration?.areaFactor ?? DEFAULT_SCALE ** 2);
  const activeMeasurement = activeCandidate ? measurement?.parcels.get(activeCandidate.id) : undefined;
  const calibrationParcel = candidates.find((c) => c.id === calibration?.parcelId);
  const referenceRemoved = calibration !== null && calibration.parcelId === null;
  const savedArea = activeCandidate ? savedAreasById[activeCandidate.id] : undefined;
  const estimatedArea = activeMeasurement?.area;
  const areaDiff = savedArea === undefined || estimatedArea === undefined ? null : computeAreaDiff(estimatedArea, savedArea);
  const areaDraft = activeCandidate ? areaDraftsById[activeCandidate.id] : undefined;
  const areaInput = areaDraft ?? String(savedArea ?? "");
  const enteredArea = Number(areaInput);
  const validArea = Number.isFinite(enteredArea) && enteredArea > 0;
  const validCalibrationGeometry = useMemo(() => step === "kalibrasi" && activeCandidate !== null &&
    Number.isFinite(activePixelArea) && isPolygonValid(activeCandidate.pixel_points), [step, activeCandidate, activePixelArea]);
  const nextAreaFactor = validArea && validCalibrationGeometry ? enteredArea / activePixelArea : null;
  const locked = activeCandidate !== null && areaLocks[activeCandidate.id] !== undefined;
  const lockRequested = activeCandidate !== null && (lockDrafts[activeCandidate.id] ?? locked);
  const hasLocks = Object.keys(areaLocks).length > 0;
  const canSaveArea = !uploading && !exporting && nextAreaFactor !== null && Number.isFinite(nextAreaFactor) && nextAreaFactor > 0 &&
    (enteredArea !== savedArea || locked !== lockRequested || !calibrationParcel);
  const topologyIndex = useMemo(() => step === "digitasi" ? createSnapIndex(candidates) : null, [step, candidates]);

  useEffect(() => { setLastExport(null); setExportError(null); }, [measurement, projectedCrs, georeferenced, attributesById]);

  function setAreaDraft(value: string) {
    if (!activeCandidate) return;
    setAreaDraftsById((all) => ({ ...all, [activeCandidate.id]: value }));
  }

  function editorSnapshot(): EditorSnapshot {
    return {
      candidates, activeId, settings: areaSettings, initialPoints: initialPointsMap, attributes: attributesById,
      areaDrafts: areaDraftsById, lockDrafts, exportSelection, referencePixel, useCustomAnchor, anchorX, anchorY
    };
  }

  function restoreEditor(snapshot: EditorSnapshot) {
    if (snapshot.settings.observations !== areaSettings.observations) setVerifiedCrs(false);
    setAreaSettings(snapshot.settings);
    setCandidates(snapshot.candidates);
    setActiveId(snapshot.activeId);
    setInitialPointsMap(snapshot.initialPoints);
    setAttributesById(Object.fromEntries(snapshot.candidates.flatMap(({ id }) => {
      // Keep metadata edits for the same parcel across geometry undo/redo, even when a number is reused elsewhere in history.
      const sameParcel = initialPointsMap[id] !== undefined && initialPointsMap[id] === snapshot.initialPoints[id];
      const attributes = sameParcel ? attributesById[id] : snapshot.attributes[id];
      return attributes ? [[id, attributes]] : [];
    })));
    setAreaDraftsById(snapshot.areaDrafts);
    setLockDrafts(snapshot.lockDrafts);
    setExportSelection(snapshot.exportSelection);
    setReferencePixel(snapshot.referencePixel);
    setUseCustomAnchor(snapshot.useCustomAnchor);
    setAnchorX(snapshot.anchorX); setAnchorY(snapshot.anchorY);
    setLastExport(null);
    setExportError(null);
  }

  function applyEditor(snapshot: EditorSnapshot) {
    setEditorHistory((history) => ({ undo: [...history.undo.slice(-19), editorSnapshot()], redo: [] }));
    restoreEditor(snapshot);
    setAreaMessage("");
  }

  function saveAreaSettings(settings: AreaSettings) {
    applyEditor({ ...editorSnapshot(), settings, areaDrafts: {}, lockDrafts: {} });
    setAreaMessage("Luas resmi dan status penguncian disimpan.");
  }

  function playEditorHistory(direction: "undo" | "redo") {
    const entries = editorHistory[direction];
    if (!entries.length || photoRequest.current || exporting) return;
    const other = direction === "undo" ? "redo" : "undo";
    setEditorHistory({ ...editorHistory, [direction]: entries.slice(0, -1), [other]: [...editorHistory[other], editorSnapshot()] });
    restoreEditor(entries[entries.length - 1]);
    setAreaMessage(direction === "undo" ? "Perubahan terakhir dibatalkan." : "Perubahan diterapkan kembali.");
  }

  function saveActiveArea() {
    if (!activeCandidate || !canSaveArea || nextAreaFactor === null) return;
    const id = activeCandidate.id;
    const locks = { ...areaLocks };
    if (lockRequested) locks[id] = enteredArea;
    else delete locks[id];
    const nextCalibration = !calibrationParcel || (calibrationParcel.id === id && enteredArea !== savedArea)
      ? { parcelId: id, areaFactor: nextAreaFactor } : calibration;
    saveAreaSettings({ ...areaSettings, areas: { ...savedAreasById, [id]: enteredArea }, locks, calibration: nextCalibration });
  }

  function setAllAreaLocks(enabled: boolean) {
    saveAreaSettings({ ...areaSettings, locks: enabled ? { ...savedAreasById } : {} });
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void convertPhoto(file);
  }

  async function downloadProject() {
    if (!photo || !referencePixel || !activeCandidate) throw new Error("Pilih foto dan bidang terlebih dahulu.");
    const { saveProject } = await import("./utils/digitizationProject");
    const { file, width, height } = photo;
    await saveProject(file, {
      image: { width, height, name: file.name, type: file.type },
      candidates, activeId: activeCandidate.id, referencePixel, settings: areaSettings,
      initialPoints: initialPointsMap, attributes: attributesById, exportSelection: exportSelection && [...exportSelection],
      projectedCrs, verifiedCrs: georeferenced, useCustomAnchor, anchorX, anchorY,
    }, measurement);
  }

  async function loadProject(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target.files?.[0];
    e.target.value = "";
    if (!input || photoRequest.current || exportInProgress.current) return;
    const request = Symbol();
    photoRequest.current = request;
    setPhotoProgress("Membuka proyek…");
    setProjectError("");
    try {
      const { readProject } = await import("./utils/digitizationProject");
      const { project, file } = await readProject(input);
      if (photoRequest.current !== request) return;
      if (!CRS_OPTIONS.some((option) => option.code === project.projectedCrs)) throw new Error("Zona proyek tidak dikenal.");
      const restored = createDetectedObjects(project.candidates.map((p) => p.pixel_points), project.candidates.map((p) => p.confidence_score))
        .map((item, i) => ({ ...item, id: project.candidates[i].id, index: project.candidates[i].id }));
      if (!await conversion.restore(file, project.image) || photoRequest.current !== request) return;
      selectedFile.current = file;
      setUploadError(null);
      setAreaMessage("");
      setCustomFilename("");
      setEditorHistory(EMPTY_HISTORY);
      restoreEditor({ ...project, candidates: restored, areaDrafts: {}, lockDrafts: {},
        exportSelection: project.exportSelection && new Set(project.exportSelection) });
      setProjectedCrs(project.projectedCrs);
      setVerifiedCrs(project.verifiedCrs);
    } catch (err) {
      if (photoRequest.current === request) setProjectError(`Gagal membuka proyek. ${(err as Error).message}`);
    } finally {
      if (photoRequest.current === request) {
        photoRequest.current = null;
        setPhotoProgress(null);
      }
    }
  }

  async function convertPhoto(file: File) {
    if (exportInProgress.current) return;
    const request = Symbol();
    photoRequest.current = request;
    selectedFile.current = file;
    setPhotoProgress("Memproses foto dan meningkatkan kualitas bila diperlukan…");
    setUploadError(null);
    setProjectError("");
    setLastExport(null);
    setExportError(null);
    setAreaSettings(EMPTY_SETTINGS);
    setUseCustomAnchor(false);
    setVerifiedCrs(false);
    setAnchorX(""); setAnchorY("");
    setAreaDraftsById({});
    setLockDrafts({});
    setEditorHistory(EMPTY_HISTORY);
    setAreaMessage("");
    setAttributesById({});
    setExportSelection(null);
    setCandidates([]);
    setInitialPointsMap({});
    setActiveId(null);
    setReferencePixel(null);
    setCustomFilename("");
    try {
      const result = await conversion.convert(file, () => {
        if (photoRequest.current === request) setPhotoProgress("Mendeteksi bidang…");
      });
      if (!result || photoRequest.current !== request) return;
      const next = createDetectedObjects(result.rings, result.support);
      setCandidates(next);
      setInitialPointsMap(Object.fromEntries(next.map(({ id, pixel_points }) => [id, pixel_points])));
      setActiveId(next[0]?.id ?? null);
      setReferencePixel(next[0]?.pixel_points[0] ?? null);
    } catch (err) {
      if (photoRequest.current === request) {
        const detail = err instanceof Error ? ` ${err.message}` : "";
        setUploadError(`Gagal memproses foto ${file.name}.${detail}`);
      }
    } finally {
      if (photoRequest.current === request) {
        photoRequest.current = null;
        setPhotoProgress(null);
      }
    }
  }

  function handleUpdateActivePoints(nextPoints: ImagePoint[], replaceRing: boolean): string | null {
    if (photoRequest.current) return "Tunggu hingga pemrosesan foto selesai.";
    if (!activeCandidate) return "Belum ada bidang aktif.";
    if (!isPolygonValid(nextPoints)) return "Geometri bidang tidak valid.";
    const before = activeCandidate.pixel_points;
    // Drawing from another corner can renumber every side without changing
    // the count. Only a drag guarantees the old vertex correspondence.
    const renumbered = replaceRing || before.length !== nextPoints.length;
    if (renumbered && areaSettings.observations.some((o) => o.kind !== "equalArea" && involves(o, activeCandidate.id))) {
      return "Hapus referensi sisi atau titik bidang ini sebelum mengubah penomoran vertex.";
    }
    let moved: Map<number, ImagePoint[]> | undefined;
    if (!renumbered && network.mesh) {
      try { moved = moveSharedCorners(network.mesh, activeCandidate.id, nextPoints); }
      catch (e) { return (e as Error).message; }
    } else if (topologyIndex && !createSnapGeometryCheck(topologyIndex, before, activeCandidate.id)(nextPoints)) {
      return "Perubahan memutus batas bersama atau menyebabkan tumpang tindih.";
    }
    const updated = candidates.map((item) => {
      const ring = moved?.get(item.id) ?? (item.id === activeCandidate.id ? nextPoints : item.pixel_points);
      if (ring.length === item.pixel_points.length && ring.every((p, i) => samePoint(p, item.pixel_points[i]))) return item;
      return { ...item, pixel_points: ring, pixel_area: computePixelArea(ring) };
    });
    if (updated.some((p, i) => p !== candidates[i] && (!isPolygonValid(p.pixel_points) ||
      (p.pixel_points.length === candidates[i].pixel_points.length &&
       signedPixelArea(p.pixel_points) * signedPixelArea(candidates[i].pixel_points) <= 0)))) return "Geometri tetangga tidak valid atau terbalik.";
    let nextOrigin = referencePixel;
    if (useCustomAnchor && referencePixel) {
      const host = candidates.find((c) => c.pixel_points.some((p) => samePoint(p, referencePixel)));
      if (host && moved) nextOrigin = moved.get(host.id)![host.pixel_points.findIndex((p) => samePoint(p, referencePixel))];
      else if (!updated.some((c) => c.pixel_points.some((p) => samePoint(p, referencePixel)))) {
        return "Nonaktifkan koordinat titik acuan sebelum mengganti titik tersebut.";
      }
    }
    const nextRef = updated.find((item) => item.id === calibration?.parcelId);
    const nextFactor = nextRef ? savedAreasById[nextRef.id] / nextRef.pixel_area : null;
    if (nextFactor !== null && (!Number.isFinite(nextFactor) || nextFactor <= 0)) return "Faktor skala luas tidak valid.";
    const settings = nextFactor === null ? areaSettings
      : { ...areaSettings, calibration: { parcelId: nextRef!.id, areaFactor: nextFactor } };
    try {
      const mesh = buildMesh(updated);
      checkTopology(mesh.faces, mesh.pixels.map(([x, y]) => [x, -y]));
    } catch (e) { return (e as Error).message; }
    applyEditor({ ...editorSnapshot(), settings, candidates: updated, referencePixel: nextOrigin });
    return null;
  }

  function handleAddPickedPolygon(result: ImagePoint[]): "added" | "duplicate" {
    if (photoRequest.current) throw new Error("Tunggu hingga pemrosesan foto selesai.");
    const pts = openRing(result);
    if (!isPolygonValid(pts)) throw new Error("Bidang tidak membentuk poligon yang valid.");
    if (candidates.some((c) => isDuplicateParcel(pts, c.pixel_points))) return "duplicate";
    if (topologyIndex && !createSnapGeometryCheck(topologyIndex, [], null)(pts)) {
      throw new Error("Bidang baru bertumpang tindih dengan bidang yang sudah ada.");
    }
    const [newItem] = createDetectedObjects([pts], [0.95], candidates);
    const next = [...candidates, newItem].sort((a, b) => a.id - b.id);
    applyEditor({
      ...editorSnapshot(), candidates: next, activeId: newItem.id,
      initialPoints: { ...initialPointsMap, [newItem.id]: pts }, referencePixel: referencePixel ?? pts[0]
    });
    return "added";
  }

  function handleDeletePolygon(removedId: number) {
    const parcel = candidates.find((c) => c.id === removedId);
    if (!parcel || photoRequest.current || exportInProgress.current) return false;
    const remaining = candidates.filter((c) => c.id !== removedId);
    const clearAll = remaining.length === 0;
    const isReference = calibration?.parcelId === removedId;
    const isLocked = areaLocks[removedId] !== undefined;
    const losesAnchor = useCustomAnchor && referencePixel && !remaining.some((c) => c.pixel_points.some((p) => samePoint(p, referencePixel)));
    if (isReference || isLocked || losesAnchor) {
      const label = `K${parcel.index}`;
      const lockMessage = isLocked ? ` Luas ${label} terkunci dan nilai tersimpannya akan dihapus.` : "";
      const referenceMessage = isReference ? ` ${label} adalah acuan kalibrasi. ${clearAll
        ? "Kalibrasi direset karena tidak ada bidang yang tersisa."
        : "Skala terakhir tetap dipakai sampai Anda menetapkan acuan baru."}` : "";
      if (!window.confirm(`Hapus bidang ${label}?${lockMessage}${referenceMessage}${losesAnchor ? " Penempatan satu titik juga akan dihapus." : ""}`)) return false;
    }
    // Retain the scale only while there are surviving parcels that use it.
    const settings = clearAll ? EMPTY_SETTINGS : {
      ...areaSettings, observations: areaSettings.observations.filter((o) => !involves(o, removedId)),
      areas: withoutParcel(savedAreasById, removedId), locks: withoutParcel(areaLocks, removedId),
      calibration: isReference ? { parcelId: null, areaFactor: savedAreasById[removedId] / computePixelArea(parcel.pixel_points) } : calibration,
    };
    applyEditor({
      candidates: remaining, activeId: activeCandidate?.id === removedId ? remaining[0]?.id ?? null : activeId,
      initialPoints: withoutParcel(initialPointsMap, removedId), attributes: withoutParcel(attributesById, removedId),
      settings,
      areaDrafts: withoutParcel(areaDraftsById, removedId), lockDrafts: withoutParcel(lockDrafts, removedId),
      exportSelection: clearAll || exportSelection === null ? null : new Set([...exportSelection].filter((id) => id !== removedId)),
      referencePixel: clearAll ? null : referencePixel,
      useCustomAnchor: clearAll || losesAnchor ? false : useCustomAnchor,
      anchorX: clearAll || losesAnchor ? "" : anchorX, anchorY: clearAll || losesAnchor ? "" : anchorY,
    });
    return true;
  }

  async function handleExport(parcels: DetectedObjectItem[]) {
    if (!measurement || !referencePixel || !parcels.length || exportInProgress.current || uploading) return;
    exportInProgress.current = true;
    setExportingCount(parcels.length);
    setExportError(null);
    setLastExport(null);
    try {
      const invalid = parcels.find((c) => !isPolygonValid(c.pixel_points));
      if (invalid) throw new Error(`Geometri K${invalid.index} tidak valid. Perbaiki di editor sebelum mengekspor.`);
      if (useCustomAnchor && (!anchorX.trim() || !anchorY.trim() || ![Number(anchorX), Number(anchorY)].every(Number.isFinite))) {
        throw new Error("Isi koordinat acuan X dan Y yang valid di Kalibrasi & CRS.");
      }
      const res = await apiClient.exportData({
        parcels: parcels.map((c) => ({
          parcel_id: c.id,
          k_id: `K${c.index}`,
          pixel_points: c.pixel_points,
          measurement: exportMeasurement(measurement.parcels.get(c.id)!, areaLocks[c.id] !== undefined || calibration?.parcelId === c.id),
          official_area_m2: savedAreasById[c.id],
          attributes: attributesById[c.id] ?? EMPTY_ATTRIBUTES,
        })),
        reference_pixel: referencePixel,
        meters_per_pixel: scaleToUse,
        area_scale_factor: measurement.areaFactor,
        projected_crs: projectedCrs,
        georeferenced,
        control_points: georeferenced ? measurement.controlPoints : undefined,
        custom_filename: customFilename.trim() || DEFAULT_EXPORT_NAME,
        export_format: exportFormat,
        anchor_x: placed ? measurement.origin[0] : null,
        anchor_y: placed ? measurement.origin[1] : null,
      });
      setLastExport({ ...res, count: parcels.length });

      const link = document.createElement("a");
      link.href = res.download_url;
      link.download = res.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Gagal mengekspor data.");
    } finally {
      exportInProgress.current = false;
      setExportingCount(null);
    }
  }

  const epsgNumber = georeferenced ? projectedCrs.replace("EPSG:", "") : "Lokal (m)";
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-box">
          <img className="brand-icon" src={kantahSampangLogo} alt="" width={34} height={34} />
          <div>
            <div className="brand-title">Kantah Sampang</div>
            <div className="brand-sub">Digitasi Otomatis Bidang Tanah</div>
          </div>
        </div>

        <hr className="sidebar-divider" />

        <nav className="step-nav">
          {STEPS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`step-btn ${step === s.id ? "active" : ""}`}
              disabled={uploading || exporting}
              onClick={() => setStep(s.id)}
            >
              <span className="radio-dot" />
              <span>{s.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main className="main-content">
        {solution.error && <div className="error-banner" role="alert">{solution.error} Ekspor dinonaktifkan sampai konflik diselesaikan.</div>}
        {/* STEP 1: DIGITASI OTOMATIS */}
        {step === "digitasi" && (
          <div className="page-container">
            <h1 className="page-title">Digitasi Otomatis</h1>
            <p className="page-subtitle">
              Unggah gambar peta bidang tanah untuk mendeteksi garis batas dan kandidat polygon secara otomatis.
            </p>

            <div className="card">
              <div className="upload-zone">
                <label className="upload-label">
                  <input
                    type="file"
                    accept=".png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp"
                    onChange={handleFileChange}
                    disabled={exporting}
                    className="hidden-input"
                  />
                  <span className="primary-btn">
                    Pilih Gambar Peta
                  </span>
                </label>
                <span className="upload-hint">
                  Format didukung: PNG, JPG, JPEG, TIF, BMP, WEBP
                </span>
                <label className="upload-label">
                  <input id="open-project" type="file" accept=".zip" className="hidden-input" disabled={uploading || exporting} onChange={loadProject} />
                  <span className="secondary-btn">Buka Proyek</span>
                </label>
              </div>

              {photoProgress && <p className="caption-text" role="status">{photoProgress}</p>}
              {projectError && <div className="error-banner" role="alert">{projectError}</div>}
              {uploadError && <>
                <div className="error-banner" role="alert">{uploadError}</div>
                <button type="button" className="secondary-btn" onClick={() => {
                  if (selectedFile.current) void convertPhoto(selectedFile.current);
                }}>Coba Lagi</button>
              </>}
            </div>

            {photo && !uploading && (
              <div className="stack-cards" style={{ marginTop: 18 }}>
                <div className="card">
                  {candidates.length === 0 && <p className="muted-text">{editorHistory.undo.length
                    ? "Belum ada bidang aktif. Gunakan Undo untuk mengembalikan penghapusan atau tambahkan bidang baru."
                    : "Tidak ada batas tertutup yang terdeteksi. Gunakan Pilih Bidang atau Klik Titik Manual."}</p>}
                  <fieldset className="photo-editor">
                    <InteractivePolygonOverlay
                      key={photo.url}
                      imageUrl={photo.url}
                      imageWidth={photo.width}
                      imageHeight={photo.height}
                      onPick={async (point) => {
                        const result = await conversion.detect(point, candidates.map((parcel) => parcel.pixel_points));
                        if (!result.rings.length) {
                          const message = {
                            outside: "Klik di dalam foto untuk memilih bidang.",
                            duplicate: "Bidang ini sudah ditambahkan. Klik bidang lain untuk melanjutkan.",
                            overlap: "Bidang yang terdeteksi bertumpang tindih dengan bidang yang sudah ada.",
                            invalid: "Kontur yang terdeteksi belum membentuk poligon bidang yang valid.",
                            "weak-boundary": "Sebagian batas bidang tidak memiliki dukungan garis yang cukup.",
                            "open-boundary": "Batas tertutup tidak ditemukan di sekitar titik yang dipilih.",
                          };
                          throw new Error(message[result.failure ?? "open-boundary"]);
                        }
                        return result.rings[0];
                      }}
                      candidates={candidates}
                      activeId={activeCandidate?.id ?? null}
                      onSelectActiveId={setActiveId}
                      points={activeCandidate?.pixel_points ?? EMPTY_POINTS}
                      initialPoints={activeCandidate ? initialPointsMap[activeCandidate.id] ?? activeCandidate.pixel_points : EMPTY_POINTS}
                      onChangePoints={handleUpdateActivePoints}
                      onAddPolygon={handleAddPickedPolygon}
                      areaLocked={locked}
                      onDeletePolygon={handleDeletePolygon}
                      canUndo={editorHistory.undo.length > 0}
                      canRedo={editorHistory.redo.length > 0}
                      onHistory={playEditorHistory}
                      officialAreaM2={savedArea ?? null}
                      measurement={activeMeasurement}
                      onSaveProject={downloadProject}
                      metersPerPixel={calibratedScale}
                      onNextStep={() => setStep("kalibrasi")}
                      onExport={() => setStep("export")}
                    />
                  </fieldset>
                </div>
                {referenceRemoved && <p className="caption-text" role="status">Acuan kalibrasi dihapus. Skala terakhir dipertahankan sampai Anda menetapkan acuan baru di Kalibrasi &amp; CRS.</p>}
                <ParcelResults candidates={candidates} activeId={activeCandidate?.id ?? null} measurement={measurement} areas={savedAreasById} locks={areaLocks} referenceId={calibration?.parcelId ?? null} />
              </div>
            )}
          </div>
        )}

        {/* STEP 2: KALIBRASI & CRS */}
        {step === "kalibrasi" && (
          <div className="page-container">
            <h1 className="page-title">Kalibrasi &amp; CRS</h1>

            {!activeCandidate ? (
              <div className="card">
                <p className="muted-text">
                  Belum ada polygon aktif untuk dikalibrasi.
                </p>
              </div>
            ) : (
              <div className="stack-cards">
                <section className="card">
                  <div className="filter-k-row">
                    <div>
                      <label className="field-label" htmlFor="calibration-parcel" style={{ marginBottom: 2 }}>
                        Bidang yang diedit
                      </label>
                      <span className="muted-sm">
                        Pilih bidang untuk menyimpan atau mengunci luas resminya.
                      </span>
                    </div>
                    <select
                      id="calibration-parcel"
                      className="form-select"
                      style={{ maxWidth: 220 }}
                      value={activeCandidate.id}
                      onChange={(e) => setActiveId(Number(e.target.value))}
                    >
                      {candidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          K{c.index} ({c.pixel_points.length} vertex ·{" "}
                          {Math.round(computePixelArea(c.pixel_points)).toLocaleString("en-US")} px²)
                        </option>
                      ))}
                    </select>
                  </div>
                </section>

                <section className="card">
                  <h2 className="section-heading">1. Luas &amp; Skala ({activeIndexLabel})</h2>
                  <form onSubmit={(e) => { e.preventDefault(); saveActiveArea(); }}>
                    <label className="field-label" htmlFor="official-area">Luas resmi {activeIndexLabel} (m²)</label>
                    <div className="parcel-area-form">
                      <div className="stepper-input-row">
                        <input id="official-area" type="number" inputMode="decimal" step="any" min="0"
                          className="form-input stepper-input" value={areaInput} required disabled={locked && lockRequested} onChange={(e) => setAreaDraft(e.target.value)} />
                        <button type="button" className="stepper-btn" aria-label="Kurangi luas 10 meter persegi"
                          disabled={locked && lockRequested} onClick={() => setAreaDraft(String(Math.max(1, enteredArea - 10)))}>−</button>
                        <button type="button" className="stepper-btn" aria-label="Tambah luas 10 meter persegi"
                          disabled={locked && lockRequested} onClick={() => setAreaDraft(String(enteredArea + 10))}>+</button>
                      </div>
                      <button type="submit" className="primary-btn" disabled={!canSaveArea}>
                        {referenceRemoved ? `Tetapkan ${activeIndexLabel} sebagai acuan` : `Simpan Luas ${activeIndexLabel}`}
                      </button>
                    </div>
                    <label className="radio-option" style={{ marginTop: 12 }}>
                      <input type="checkbox" checked={lockRequested}
                        onChange={(e) => setLockDrafts((all) => ({ ...all, [activeCandidate.id]: e.target.checked }))} />
                      Kunci luas (berlaku setelah disimpan)
                    </label>
                  </form>
                  <p className="caption-text" role="status">
                    <AreaLockStatus locked={locked} /> · Luas geometri ukur: <strong>{estimatedArea === undefined ? "—" : `${areaFormat.format(estimatedArea)} m²`}</strong>
                    {areaDiff && <> · Selisih dari luas resmi: <strong>{formatSignedDiffM2(areaDiff.diffM2)} m²</strong></>}
                    {!validCalibrationGeometry && " · Geometri tidak valid; perbaiki di editor sebelum menyimpan."}
                  </p>
                  <div className="scale-readout">
                    Skala bersama: <strong>{measurement ? `${measurement.scale.toPrecision(10)} m/px · ${measurement.areaFactor.toPrecision(10)} m²/px²` : "—"}</strong>
                    {calibrationParcel ? ` · Acuan K${calibrationParcel.index}` : calibration
                      ? " · Skala terakhir dipertahankan; tetapkan acuan baru jika diperlukan."
                      : calibratedScale ? ` · ${measurement?.source}` : " (bawaan, belum dikalibrasi)"}
                  </div>
                  <p className="caption-text">Luas acuan menentukan skala semua bidang dan selalu dipenuhi. Luas lain menjadi pembanding sampai dikunci. Penyesuaian geometri ukur tidak menggeser garis foto.</p>
                  <div className="area-lock-actions">
                    {calibrationParcel && calibrationParcel.id !== activeCandidate.id && savedArea !== undefined &&
                      <button type="button" className="secondary-btn" disabled={!validCalibrationGeometry || areaDraft !== undefined}
                        onClick={() => saveAreaSettings({ ...areaSettings, calibration: { parcelId: activeCandidate.id, areaFactor: savedArea / activePixelArea } })}>
                        Jadikan {activeIndexLabel} acuan skala
                      </button>}
                    {calibration && <button type="button" className="secondary-btn" onClick={() => applyEditor({ ...editorSnapshot(),
                      settings: { ...areaSettings, calibration: null } })}>Lepas acuan skala</button>}
                    <button type="button" className="secondary-btn" disabled={uploading || exporting || !Object.keys(savedAreasById).some((id) => areaLocks[Number(id)] === undefined)}
                      onClick={() => setAllAreaLocks(true)}>Kunci semua luas tersimpan</button>
                    <button type="button" className="secondary-btn" disabled={uploading || exporting || !hasLocks}
                      onClick={() => setAllAreaLocks(false)}>Buka semua kunci</button>
                    <button type="button" className="secondary-btn" disabled={!editorHistory.undo.length}
                      onClick={() => playEditorHistory("undo")}>Undo</button>
                    <button type="button" className="secondary-btn" disabled={!editorHistory.redo.length}
                      onClick={() => playEditorHistory("redo")}>Redo</button>
                  </div>
                  {areaMessage && !solution.error && <p className="caption-text" role="status">{areaMessage}</p>}
                  <MeasurementPanel key={`${activeCandidate.id}-${activeCandidate.pixel_points.length}`} active={activeCandidate} candidates={candidates} settings={areaSettings}
                    measurement={measurement} onSave={(settings) => applyEditor({ ...editorSnapshot(), settings })} />
                </section>

                <section className="card">
                  <h2 className="section-heading">2. Lokasi (opsional)</h2>
                  <p className="caption-text">
                    Titik acuan piksel gambar: {referencePixel ? referencePixel.join(", ") : "—"}. Ekspor memakai meter lokal. Satu titik hanya mengatur posisi. EPSG memerlukan setidaknya dua titik kontrol berbeda dan verifikasi zona.
                  </p>

                  <div className="field-block">
                    <label className="field-label">Zona koordinat</label>
                    <select
                      className="form-select"
                      value={projectedCrs}
                      onChange={(e) => { setProjectedCrs(e.target.value); setVerifiedCrs(false); }}
                    >
                      {CRS_OPTIONS.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="radio-option"><input type="checkbox" disabled={!measurement?.hasControlPair}
                    checked={georeferenced} onChange={(e) => setVerifiedCrs(e.target.checked)} />Titik kontrol dan orientasi terverifikasi dalam {projectedCrs}</label>

                  <div className="field-block">
                    <label className="radio-option">
                      <input
                        type="checkbox"
                        checked={useCustomAnchor}
                        onChange={(e) => setUseCustomAnchor(e.target.checked)}
                        style={{ accentColor: "#003C77", width: 15, height: 15 }}
                      />
                      <span>Isi koordinat titik acuan (X / Y)</span>
                    </label>
                  </div>

                  {useCustomAnchor && (
                    <div className="grid-2-col" style={{ marginTop: 12 }}>
                      <div>
                        <label className="field-label">X / Easting (meter)</label>
                        <input
                          type="number"
                          className="form-input"
                          value={anchorX}
                          onChange={(e) => setAnchorX(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label">Y / Northing (meter)</label>
                        <input
                          type="number"
                          className="form-input"
                          value={anchorY}
                          onChange={(e) => setAnchorY(e.target.value)}
                        />
                      </div>
                    </div>
                  )}
                </section>

                <ParcelResults candidates={candidates} activeId={activeCandidate.id} measurement={measurement} areas={savedAreasById} locks={areaLocks} referenceId={calibration?.parcelId ?? null} />

                <div>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() => setStep("export")}
                  >
                    Lanjut ke Export →
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 3: EXPORT DATA */}
        {step === "export" && (
          <div className="page-container">
            {!activeCandidate ? (
              <div className="card">
                <h1 className="page-title">Export Data</h1>
                <p className="muted-text">
                  Belum ada polygon final. Silakan digitasi dan kalibrasi polygon terlebih dahulu.
                </p>
              </div>
            ) : (
              <div className="stack-cards">
                <section className="card">
                  <div className="table-wrap">
                    <table className="data-table compact">
                      <thead>
                        <tr>
                          <th>ID</th>
                          <th>Vertex</th>
                          <th>Luas hasil hitung (m²)</th>
                          <th>Luas resmi (m²)</th>
                          <th>Selisih</th>
                          <th>Sumber</th>
                          <th>Skala (m/px)</th>
                          <th>EPSG</th>
                          <th>Status</th>
                          <th>Nama pemilik</th>
                          <th>No. Hak</th>
                          <th>NIB</th>
                          <th>Desa/Kelurahan</th>
                          <th>Kecamatan</th>
                          <th>Keterangan</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>{activeIndexLabel}</td>
                          <td>{activeMeasurement?.points.length ?? "—"}</td>
                          <td>{estimatedArea === undefined ? "—" : areaFormat.format(estimatedArea)}</td>
                          <td>{savedArea === undefined ? "—" : areaFormat.format(savedArea)}</td>
                          <td>{areaDiff === null ? "—" : `${formatSignedDiffM2(areaDiff.diffM2)} m² (${formatPercentId(areaDiff.diffPercent)}%)`}</td>
                          <td>{photo?.file.name ?? "—"}</td>
                          <td>{measurement?.scale.toPrecision(10) ?? "—"}</td>
                          <td>{epsgNumber}</td>
                          <td>{activeMeasurement?.method ?? "Konflik"}</td>
                          <td>{attributes.nama_pemilik || "—"}</td>
                          <td>{attributes.no_hak || "—"}</td>
                          <td>{attributes.nib || "—"}</td>
                          <td>{attributes.desa || "—"}</td>
                          <td>{attributes.kecamatan || "—"}</td>
                          <td>{attributes.keterangan || "—"}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p className="caption-text">
                    Koordinat: <strong>{georeferenced ? projectedCrs : "lokal (meter)"}</strong>. Luas geometri dan luas resmi diekspor terpisah. Rekonstruksi bukan hasil survei.
                  </p>
                </section>

                <section className="card">
                  <button
                    type="button"
                    className="expander-header"
                    aria-expanded={attrsExpanded}
                    onClick={() => setAttrsExpanded((v) => !v)}
                  >
                    <span>{attrsExpanded ? "▾" : "▸"}</span>
                    <span>Keterangan bidang (opsional)</span>
                  </button>

                  {attrsExpanded && (
                    <div className="expander-body">
                      {candidates.length > 1 && (
                        <div className="parcel-attributes-picker">
                          <label className="field-label" htmlFor="parcel-attributes-id">Bidang untuk diedit</label>
                          <select id="parcel-attributes-id" className="form-select" value={activeCandidate.id} disabled={exporting}
                            onChange={(e) => setActiveId(Number(e.target.value))}>
                            {candidates.map((c) => <option key={c.id} value={c.id}>K{c.index}</option>)}
                          </select>
                        </div>
                      )}
                      <p className="caption-text parcel-attributes-caption">Keterangan disimpan khusus untuk {activeIndexLabel}.</p>
                      <div className="grid-2-col">
                        <div>
                          <label className="field-label">Nama pemilik</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.nama_pemilik}
                            onChange={(e) => setAttribute("nama_pemilik", e.target.value)}
                            placeholder="Contoh: maman"
                          />
                        </div>
                        <div>
                          <label className="field-label">No. Hak</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.no_hak}
                            onChange={(e) => setAttribute("no_hak", e.target.value)}
                            placeholder="Contoh: 651651"
                          />
                        </div>
                        <div>
                          <label className="field-label">NIB</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.nib}
                            onChange={(e) => setAttribute("nib", e.target.value)}
                            placeholder="Contoh: 561651651651"
                          />
                        </div>
                        <div>
                          <label className="field-label">Desa/Kelurahan</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.desa}
                            onChange={(e) => setAttribute("desa", e.target.value)}
                            placeholder="Contoh: mf"
                          />
                        </div>
                        <div>
                          <label className="field-label">Kecamatan</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.kecamatan}
                            onChange={(e) => setAttribute("kecamatan", e.target.value)}
                            placeholder="Contoh: cilimus"
                          />
                        </div>
                        <div>
                          <label className="field-label">Keterangan</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.keterangan}
                            onChange={(e) => setAttribute("keterangan", e.target.value)}
                            placeholder="Contoh: kw1"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </section>

                <section className="card" aria-labelledby="digitization-export-heading">
                  <h1 id="digitization-export-heading" className="section-heading-lg">Ekspor hasil digitasi</h1>
                  {measurement && <DigitizationPreview parcels={selectedParcels.map((c) => measurement.parcels.get(c.id)!)} activeId={activeCandidate.id} attributes={attributes} />}

                  <div className="export-download-panel">
                    <div className="export-download-grid">
                      <fieldset className="export-parcel-picker" disabled={exporting}>
                        <legend>Bidang yang akan diekspor</legend>
                        <div className="export-picker-header">
                          <span className="muted-sm" aria-live="polite">{selectedParcels.length} dari {candidates.length} bidang dipilih</span>
                          <div className="export-picker-actions">
                            <button type="button" className="secondary-btn" disabled={selectedParcels.length === candidates.length}
                              onClick={() => setExportSelection(null)}>Pilih semua</button>
                            <button type="button" className="secondary-btn" disabled={!selectedParcels.length}
                              onClick={() => setExportSelection(new Set())}>Kosongkan pilihan</button>
                          </div>
                        </div>
                        <div className="export-parcel-list">
                          {candidates.map((c) => (
                            <label key={c.id} className="export-parcel-option">
                              <input type="checkbox" checked={exportSelection === null || exportSelection.has(c.id)}
                                onChange={(e) => {
                                  const next = new Set(exportSelection ?? candidates.map((item) => item.id));
                                  if (e.target.checked) next.add(c.id);
                                  else next.delete(c.id);
                                  setExportSelection(next);
                                }} />
                              <strong>K{c.index}</strong>
                      <span className="muted-sm">{measurement?.parcels.get(c.id)?.points.length ?? "—"} vertex</span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      <div className="export-file-options">
                        <div>
                          <label className="field-label" htmlFor="export-format">Format ekspor</label>
                          <select id="export-format" className="form-select" value={exportFormat} disabled={exporting}
                            onChange={(e) => setExportFormat(e.target.value as ExportFormat)}>
                            {EXPORT_FORMATS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="field-label" htmlFor="export-filename">Nama file (opsional)</label>
                          <input id="export-filename" type="text" className="form-input" value={customFilename} disabled={exporting}
                            onChange={(e) => setCustomFilename(e.target.value)} placeholder={DEFAULT_EXPORT_NAME} />
                        </div>
                      </div>
                    </div>
                    <div className="export-download-actions">
                          <button type="button" className="primary-btn" disabled={!measurement || !selectedParcels.length || exporting || uploading}
                        onClick={() => handleExport(selectedParcels)}>Unduh pilihan ({selectedParcels.length})</button>
                      {candidates.length > 1 && (
                          <button type="button" className="secondary-btn" disabled={!measurement || exporting || uploading}
                          onClick={() => handleExport(candidates)}>Unduh semua bidang ({candidates.length})</button>
                      )}
                        <button type="button" className="secondary-btn" disabled={!measurement || exporting || uploading}
                        onClick={() => handleExport([activeCandidate])}>Unduh bidang aktif ({activeIndexLabel})</button>
                    </div>
                  </div>

                  {exporting && <p className="caption-text" role="status">Memproses {exportingCount} bidang…</p>}
                  {exportError && <div className="error-banner" role="alert" style={{ marginTop: 12 }}>{exportError}</div>}

                  {lastExport && (
                    <div className="success-banner" role="status" style={{ marginTop: 12 }}>
                      <span>
                        <strong>{lastExport.count} bidang</strong> berhasil diekspor ke <strong>{lastExport.filename}</strong>.{" "}
                        <a href={lastExport.download_url} download={lastExport.filename} className="download-link">Unduh ulang</a>
                      </span>
                      {lastExport.note && <p className="caption-text">{lastExport.note}</p>}
                      {lastExport.output_path && <p className="caption-text">Salinan server: <code>{lastExport.output_path}</code></p>}
                    </div>
                  )}

                  <details className="format-guide-box">
                    <summary className="format-guide-title">Panduan Format untuk Software Pemetaan &amp; CAD</summary>
                    <ul>
                      <li>
                        <strong>QGIS:</strong> Gunakan <strong>GeoPackage (.gpkg)</strong>, <strong>GeoJSON (.geojson)</strong>, atau <strong>Shapefile (.zip)</strong>. Disarankan <em>GeoPackage</em> agar semua kolom keterangan bidang tetap utuh.
                      </li>
                      <li>
                        <strong>ArcGIS:</strong> Gunakan <strong>Shapefile (.zip)</strong> (ekstrak <code>.zip</code> lalu buka file <code>.shp</code>) atau <strong>GeoPackage (.gpkg)</strong>.
                      </li>
                      <li>
                        <strong>AutoCAD / Civil 3D:</strong> Buka <strong>DXF (.dxf)</strong> pada tab Model. Jika bidang belum terlihat, jalankan <code>_ZOOM</code>, tekan Enter, lalu <code>_Extents</code> dan Enter.
                      </li>
                    </ul>
                    <p className="caption-text">
                      {georeferenced ? `Koordinat kontrol dalam ${projectedCrs}.` : "Meter lokal tanpa EPSG. GeoJSON lokal untuk perangkat GIS yang dapat membaca koordinat planar; bukan lintang/bujur."}
                    </p>
                  </details>
                </section>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
