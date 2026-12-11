import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { apiClient } from "./api/client";
import { DigitizationPreview } from "./components/DigitizationPreview";
import { InteractivePolygonOverlay } from "./components/InteractivePolygonOverlay";
import { computePixelArea, isDuplicateParcel, isPolygonValid, openRing, type ImagePoint } from "./utils/digitizingGeometry";
import { AUTO_TOLERANCE } from "./utils/autoParcelGeometry";
import type {
  DetectedObjectItem,
  ExportFormat,
  ExportResponse,
  ParcelAttributes,
  UploadDigitizeResponse,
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
const DEFAULT_SCALE_M_PER_PX = 0.25;
const areaFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });
const EMPTY_ATTRIBUTES: ParcelAttributes = {
  nama_pemilik: "", no_hak: "", nib: "", desa: "", kecamatan: "", keterangan: "",
};

export function App() {
  const [step, setStep] = useState<WorkflowStep>("digitasi");

  // Upload & candidates
  const [uploading, setUploading] = useState(false);
  const [autoTolerance, setAutoTolerance] = useState<number>(AUTO_TOLERANCE.initial);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<UploadDigitizeResponse | null>(null);
  const [candidates, setCandidates] = useState<DetectedObjectItem[]>([]);
  const [initialPointsMap, setInitialPointsMap] = useState<Record<number, [number, number][]>>({});
  const [activeId, setActiveId] = useState<number | null>(null);
  const nextParcelId = useRef(1);

  // Calibration & CRS
  const [savedAreasById, setSavedAreasById] = useState<Record<number, number>>({});
  const [areaDraftsById, setAreaDraftsById] = useState<Record<number, string>>({});
  const [projectedCrs, setProjectedCrs] = useState<string>("EPSG:23836");
  const [useCustomAnchor, setUseCustomAnchor] = useState<boolean>(false);
  const [anchorX, setAnchorX] = useState<string>("238000");
  const [anchorY, setAnchorY] = useState<string>("9228000");
  const [calibratedScale, setCalibratedScale] = useState<number | null>(null);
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
  const filenameBase = uploadResult?.original_filename.replace(/\.[^.]+$/, "") || "hasil_digitasi_bidang";
  const exporting = exportingCount !== null;

  function setAttribute(name: keyof ParcelAttributes, value: string) {
    if (!activeCandidate) return;
    setAttributesById((all) => ({ ...all, [activeCandidate.id]: { ...(all[activeCandidate.id] ?? EMPTY_ATTRIBUTES), [name]: value } }));
  }

  const activePixelArea = useMemo(
    () => (activeCandidate ? computePixelArea(activeCandidate.pixel_points) : 0),
    [activeCandidate]
  );

  const scaleToUse = calibratedScale ?? DEFAULT_SCALE_M_PER_PX;
  const savedArea = activeCandidate ? savedAreasById[activeCandidate.id] : undefined;
  const estimatedArea = Math.round(activePixelArea * scaleToUse ** 2 * 100) / 100;
  const areaDiff = savedArea === undefined ? null : computeAreaDiff(activePixelArea * scaleToUse ** 2, savedArea);
  const areaDraft = activeCandidate ? areaDraftsById[activeCandidate.id] : undefined;
  const areaInput = areaDraft ?? String(savedArea ?? (estimatedArea || ""));
  const enteredArea = Number(areaInput);
  const canSaveArea = enteredArea >= 0.01 && Number.isSafeInteger(Math.round(enteredArea * 100)) && enteredArea !== savedArea;
  const referenceScale = savedArea !== undefined && activePixelArea > 0 ? Math.sqrt(savedArea / activePixelArea) : null;

  function setAreaDraft(value: string) {
    if (!activeCandidate) return;
    setAreaDraftsById((all) => ({ ...all, [activeCandidate.id]: value }));
  }

  function saveActiveArea() {
    if (!activeCandidate || !canSaveArea) return;
    const area = Math.round(enteredArea * 100) / 100;
    setSavedAreasById((all) => ({ ...all, [activeCandidate.id]: area }));
    setAreaDraft(String(area));
    setLastExport(null);
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setUploadError(null);
    // Selecting the same file again should rerun with the new tolerance.
    e.target.value = "";
    try {
      const res = await apiClient.uploadAndDetect(file, DEFAULT_SCALE_M_PER_PX, autoTolerance);
      setUploadResult(res);
      setLastExport(null);
      setExportError(null);
      setCalibratedScale(null);
      setSavedAreasById({});
      setAreaDraftsById({});
      setAttributesById({});
      setExportSelection(null);
      const detected = res.detected_objects.map((item) => ({ ...item, pixel_points: openRing(item.pixel_points) }));
      setCandidates(detected);
      setReferencePixel(detected[0]?.pixel_points[0] ?? null);
      nextParcelId.current = detected.reduce((max, item) => Math.max(max, item.id, item.index), 0) + 1;
      const initMap: Record<number, [number, number][]> = {};
      for (const obj of detected) {
        initMap[obj.id] = obj.pixel_points.map(([x, y]) => [x, y]);
      }
      setInitialPointsMap(initMap);
      if (res.detected_objects.length > 0) {
        setActiveId(res.detected_objects[0].id);
      } else {
        setActiveId(null);
      }
      setCustomFilename("");
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Gagal memproses gambar.");
    } finally {
      setUploading(false);
    }
  }

  function handleUpdateActivePoints(nextPoints: [number, number][]) {
    if (!activeCandidate) return;
    setCandidates((prev) =>
      prev.map((item) =>
        item.id === activeCandidate.id ? { ...item, pixel_points: nextPoints, pixel_area: computePixelArea(nextPoints) } : item
      )
    );
  }

  function handleAddPickedPolygon(result: ImagePoint[]): "added" | "duplicate" {
    const pts = openRing(result);
    if (!isPolygonValid(pts)) throw new Error("Bidang tidak membentuk poligon yang valid.");
    if (candidates.some((c) => {
      const original = initialPointsMap[c.id];
      return isDuplicateParcel(pts, c.pixel_points) || (original && original !== c.pixel_points && isDuplicateParcel(pts, original));
    })) return "duplicate";
    const nextId = nextParcelId.current++;
    const areaPx = Math.round(computePixelArea(pts));
    const newItem: DetectedObjectItem = {
      id: nextId,
      index: nextId,
      object_type: "land_parcel",
      confidence_score: 0.95,
      pixel_points: pts,
      pixel_area: areaPx,
      area_sqm: 0,
      perimeter_m: 0,
      geojson: { type: "Polygon", coordinates: [[]] },
      validation_status: "ready",
    };
    setCandidates((prev) => [...prev, newItem]);
    setInitialPointsMap((prev) => ({
      ...prev,
      [nextId]: pts.map(([x, y]) => [x, y]),
    }));
    setActiveId(nextId);
    if (!referencePixel) setReferencePixel(pts[0]);
    return "added";
  }

  function handleDeleteActivePolygon() {
    if (!activeCandidate) return;
    const removedId = activeCandidate.id;
    const remaining = candidates.filter((c) => c.id !== removedId);
    setCandidates(remaining);
    setSavedAreasById((prev) => {
      const next = { ...prev };
      delete next[removedId];
      return next;
    });
    setAreaDraftsById((prev) => {
      const next = { ...prev };
      delete next[removedId];
      return next;
    });
    setActiveId(remaining.length > 0 ? remaining[0].id : null);
    if (exportSelection?.has(activeCandidate.id)) {
      const updated = new Set(exportSelection);
      updated.delete(activeCandidate.id);
      setExportSelection(updated);
    }
  }

  function handleApplyCalibration() {
    if (referenceScale === null || !activeCandidate || !isPolygonValid(activeCandidate.pixel_points)) return;
    setCalibratedScale(referenceScale);
    setLastExport(null);
  }

  async function handleExport(parcels: DetectedObjectItem[]) {
    if (!referencePixel || !parcels.length || exportInProgress.current || uploading) return;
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
      const scope = parcels.length === 1 ? `K${parcels[0].index}` : parcels.length === candidates.length ? "batch" : "pilihan";
      const res = await apiClient.exportData({
        parcels: parcels.map((c) => ({
          parcel_id: c.id,
          k_id: `K${c.index}`,
          pixel_points: c.pixel_points,
          official_area_m2: savedAreasById[c.id],
          attributes: attributesById[c.id] ?? EMPTY_ATTRIBUTES,
        })),
        reference_pixel: referencePixel,
        meters_per_pixel: scaleToUse,
        projected_crs: projectedCrs,
        custom_filename: customFilename.trim() || `${filenameBase}_${scope}`,
        export_format: exportFormat,
        anchor_x: useCustomAnchor ? Number(anchorX) : null,
        anchor_y: useCustomAnchor ? Number(anchorY) : null,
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

  const epsgNumber = projectedCrs.replace("EPSG:", "");
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-box">
          <div className="brand-icon" aria-hidden="true">
            KS
          </div>
          <div>
            <div className="brand-title">Kantah Sampang</div>
            <div className="brand-sub">Digitasi bidang tanah</div>
          </div>
        </div>

        <hr className="sidebar-divider" />

        <nav className="step-nav">
          {STEPS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`step-btn ${step === s.id ? "active" : ""}`}
              onClick={() => setStep(s.id)}
            >
              <span className="radio-dot" />
              <span>{s.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main className="main-content">
        {/* STEP 1: DIGITASI OTOMATIS */}
        {step === "digitasi" && (
          <div className="page-container">
            <h1 className="page-title">Digitasi Otomatis</h1>
            <p className="page-subtitle">
              Unggah gambar peta bidang tanah untuk mendeteksi garis batas dan kandidat polygon secara otomatis.
            </p>

            <div className="card">
              <label className="control-group">
                <span className="slider-header">
                  <span className="control-label">Toleransi penyederhanaan otomatis</span>
                  <span className="slider-val">{autoTolerance}%</span>
                </span>
                <input type="range" min={AUTO_TOLERANCE.min} max={AUTO_TOLERANCE.max} value={autoTolerance}
                  disabled={uploading} onChange={(e) => setAutoTolerance(Number(e.target.value))} className="brand-slider" />
                <small>Lebih tinggi: lebih sedikit vertex. Berlaku untuk Pilih Bidang dan unggah yang diproses di browser; tidak mengubah edit yang sudah ada.</small>
              </label>
              <div className="upload-zone">
                <label className="upload-label">
                  <input
                    type="file"
                    accept=".png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp"
                    onChange={handleFileChange}
                    disabled={uploading || exporting}
                    className="hidden-input"
                  />
                  <span className="primary-btn">
                    {uploading ? "Memproses gambar..." : "Pilih Gambar Peta"}
                  </span>
                </label>
                <span className="upload-hint">
                  Format didukung: PNG, JPG, JPEG, TIF, BMP, WEBP
                </span>
              </div>

              {uploadError && <div className="error-banner">{uploadError}</div>}
            </div>

            {uploadResult && (
              <div className="card" style={{ marginTop: 18 }}>
                {candidates.length === 0 && <p className="muted-text">Tidak ada batas tertutup yang terdeteksi. Gunakan Pilih Bidang atau Klik Titik Manual.</p>}
                <InteractivePolygonOverlay
                  key={uploadResult.original_image_url}
                  imageUrl={uploadResult.original_image_url}
                  overlayImageUrl={uploadResult.overlay_image_url}
                  imageWidth={uploadResult.image_width}
                  imageHeight={uploadResult.image_height}
                  candidates={candidates}
                  activeId={activeCandidate?.id ?? null}
                  onSelectActiveId={(id) => setActiveId(id)}
                  points={activeCandidate?.pixel_points ?? EMPTY_POINTS}
                  initialPoints={activeCandidate ? initialPointsMap[activeCandidate.id] ?? activeCandidate.pixel_points : EMPTY_POINTS}
                  onChangePoints={handleUpdateActivePoints}
                  onAddPolygon={handleAddPickedPolygon}
                  autoTolerance={autoTolerance}
                  onDeletePolygon={handleDeleteActivePolygon}
                  officialAreaM2={savedArea ?? null}
                  metersPerPixel={calibratedScale}
                  onNextStep={() => setStep("kalibrasi")}
                  onExport={() => setStep("export")}
                />
              </div>
            )}
          </div>
        )}

        {/* STEP 4: KALIBRASI & CRS */}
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
                        Pilih K1, K2, dan seterusnya untuk menyimpan luas masing-masing bidang.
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
                        <input id="official-area" type="number" inputMode="decimal" step="0.01" min="0.01"
                          className="form-input stepper-input" value={areaInput} required onChange={(e) => setAreaDraft(e.target.value)} />
                        <button type="button" className="stepper-btn" aria-label="Kurangi luas 10 meter persegi"
                          onClick={() => setAreaDraft(String(Math.max(1, Math.round((enteredArea - 10) * 100)) / 100))}>−</button>
                        <button type="button" className="stepper-btn" aria-label="Tambah luas 10 meter persegi"
                          onClick={() => setAreaDraft(String(Math.round((enteredArea + 10) * 100) / 100))}>+</button>
                      </div>
                      <button type="submit" className="primary-btn" disabled={!canSaveArea}>Simpan Luas {activeIndexLabel}</button>
                    </div>
                  </form>
                  <p className="caption-text" role="status">
                    {savedArea !== undefined
                      ? `Luas ${activeIndexLabel} tersimpan: ${areaFormat.format(savedArea)} m².${enteredArea !== savedArea ? " Perubahan belum disimpan." : ""}`
                      : `Belum ada luas resmi tersimpan. Luas hasil hitung: ${areaFormat.format(estimatedArea)} m².`}
                  </p>
                  <div className="scale-readout">
                    Skala bersama: <strong>{scaleToUse.toFixed(5)} m/px</strong>
                    {referenceScale !== null && <> · Skala acuan {activeIndexLabel}: <strong>{referenceScale.toFixed(5)} m/px</strong></>}
                  </div>
                </section>

                <section className="card">
                  <h2 className="section-heading">2. Lokasi (opsional)</h2>
                  <p className="caption-text">
                    Titik acuan piksel gambar: {referencePixel ? referencePixel.join(", ") : "—"}. Semua bidang memakai skala, CRS, dan titik acuan yang sama.
                  </p>

                  <div className="field-block">
                    <label className="field-label">Zona koordinat</label>
                    <select
                      className="form-select"
                      value={projectedCrs}
                      onChange={(e) => setProjectedCrs(e.target.value)}
                    >
                      {CRS_OPTIONS.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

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

                <div>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={handleApplyCalibration}
                    disabled={referenceScale === null || !isPolygonValid(activeCandidate.pixel_points)}
                  >
                    Terapkan {activeIndexLabel} sebagai acuan skala
                  </button>
                </div>

                <section className="card">
                  <h2 className="section-heading">Hasil</h2>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>ID</th>
                          <th className="text-right">Luas hasil hitung (m²)</th>
                          <th className="text-right">Luas tersimpan (m²)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {candidates.map((c) => (
                          <tr key={c.id}>
                            <td>{c.id === activeCandidate.id ? <strong>K{c.index}</strong> : `K${c.index}`}</td>
                            <td className="text-right">{areaFormat.format(computePixelArea(c.pixel_points) * scaleToUse ** 2)}</td>
                            <td className="text-right">{savedAreasById[c.id] === undefined ? "—" : areaFormat.format(savedAreasById[c.id])}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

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

        {/* STEP 5: EXPORT DATA */}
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
                          <td>{activeCandidate.pixel_points.length}</td>
                          <td>{areaFormat.format(estimatedArea)}</td>
                          <td>{savedArea === undefined ? "—" : areaFormat.format(savedArea)}</td>
                          <td>{areaDiff === null ? "—" : `${formatSignedDiffM2(areaDiff.diffM2)} m² (${formatPercentId(areaDiff.diffPercent)}%)`}</td>
                          <td>{uploadResult?.original_filename ?? "—"}</td>
                          <td>{scaleToUse.toFixed(4)}</td>
                          <td>{epsgNumber}</td>
                          <td>{useCustomAnchor ? "ANCHOR" : calibratedScale !== null ? "TERKALIBRASI" : "SKALA BAWAAN"}</td>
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
                     CRS: <strong>{projectedCrs}</strong>. Ekspor memakai luas tersimpan jika ada, atau luas hasil hitung dari geometri.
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
                  <DigitizationPreview parcels={selectedParcels} activeId={activeCandidate.id} attributes={attributes} />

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
                              <span className="muted-sm">{c.pixel_points.length} vertex</span>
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
                            onChange={(e) => setCustomFilename(e.target.value)} placeholder="Nama file tanpa ekstensi" />
                        </div>
                      </div>
                    </div>
                    <div className="export-download-actions">
                      <button type="button" className="primary-btn" disabled={!selectedParcels.length || exporting || uploading}
                        onClick={() => handleExport(selectedParcels)}>Unduh pilihan ({selectedParcels.length})</button>
                      {candidates.length > 1 && (
                        <button type="button" className="secondary-btn" disabled={exporting || uploading}
                          onClick={() => handleExport(candidates)}>Unduh semua bidang ({candidates.length})</button>
                      )}
                      <button type="button" className="secondary-btn" disabled={exporting || uploading}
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
                      Koordinat dalam <strong>meter</strong> pada {projectedCrs}. DXF mencatat EPSG sebagai teks karena format ini tidak memiliki CRS GIS yang setara.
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
