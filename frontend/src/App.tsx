import { useMemo, useState, type ChangeEvent } from "react";
import { apiClient } from "./api/client";
import { ExportPreviewLayout } from "./components/ExportPreviewLayout";
import { InteractivePolygonOverlay } from "./components/InteractivePolygonOverlay";
import type {
  DetectedObjectItem,
  ExportFormat,
  ExportResponse,
  ParcelAttributes,
  PolygonCalibration,
  UploadDigitizeResponse,
  WorkflowStep,
} from "./types/geospatial";
import {
  computeAreaDiff,
  computeMetersPerPixel,
  computePixelArea,
  convertPixelAreaToM2,
  formatAreaM2,
  formatPercentId,
  formatScaleMPerPx,
  formatSignedDiffM2,
  parsePositiveDecimal,
} from "./utils/geospatialCalc";

const EMPTY_CALIBRATION: PolygonCalibration = {
  officialAreaInput: "",
  officialAreaM2: null,
  metersPerPixel: null,
  isLocked: false,
};

const STEPS: { id: WorkflowStep; label: string }[] = [
  { id: "digitasi", label: "Digitasi Otomatis" },
  { id: "kalibrasi", label: "Kalibrasi & CRS" },
  { id: "export", label: "Export Data" },
  { id: "hasil", label: "Hasil Export" },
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

export function App() {
  const [step, setStep] = useState<WorkflowStep>("digitasi");

  // Upload & candidates
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<UploadDigitizeResponse | null>(null);
  const [candidates, setCandidates] = useState<DetectedObjectItem[]>([]);
  const [initialPointsMap, setInitialPointsMap] = useState<Record<number, [number, number][]>>({});
  const [activeId, setActiveId] = useState<number | null>(null);
  const [approved, setApproved] = useState(false);

  // Calibration & CRS (per polygon id)
  const [calibrationsById, setCalibrationsById] = useState<
    Record<number, PolygonCalibration>
  >({});
  const [projectedCrs, setProjectedCrs] = useState<string>("EPSG:23836");
  const [locationMode, setLocationMode] = useState<"provisional" | "anchor">("provisional");
  const [anchorX, setAnchorX] = useState<string>("238000");
  const [anchorY, setAnchorY] = useState<string>("9228000");

  // Parcel attributes
  const [attrsExpanded, setAttrsExpanded] = useState(true);
  const [attributes, setAttributes] = useState<ParcelAttributes>({
    nama_pemilik: "",
    no_hak: "",
    nib: "",
    desa: "",
    kecamatan: "",
    keterangan: "",
  });

  // Export state
  const [customFilename, setCustomFilename] = useState<string>("hasil_digitasi_bidang");
  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastExport, setLastExport] = useState<ExportResponse | null>(null);

  const activeCandidate = useMemo(
    () => candidates.find((c) => c.id === activeId) ?? candidates[0] ?? null,
    [candidates, activeId]
  );

  const activeIndexLabel = useMemo(() => {
    if (!activeCandidate) return "K1";
    const idx = candidates.findIndex((c) => c.id === activeCandidate.id);
    return `K${idx >= 0 ? idx + 1 : 1}`;
  }, [candidates, activeCandidate]);

  const activePixelArea = useMemo(
    () => (activeCandidate ? computePixelArea(activeCandidate.pixel_points) : 0),
    [activeCandidate]
  );

  const activeCal: PolygonCalibration = useMemo(() => {
    if (!activeCandidate) return EMPTY_CALIBRATION;
    return calibrationsById[activeCandidate.id] ?? EMPTY_CALIBRATION;
  }, [activeCandidate, calibrationsById]);

  const activeScaleMPerPx = useMemo(() => {
    if (activeCal.isLocked && activeCal.metersPerPixel && activeCal.metersPerPixel > 0) {
      return activeCal.metersPerPixel;
    }
    if (activeCal.officialAreaM2 !== null && activePixelArea > 0) {
      return computeMetersPerPixel(activeCal.officialAreaM2, activePixelArea);
    }
    return null;
  }, [activeCal, activePixelArea]);

  const isActiveCalibrated =
    activeScaleMPerPx !== null &&
    activeScaleMPerPx > 0 &&
    activeCal.officialAreaM2 !== null &&
    activeCal.officialAreaM2 > 0 &&
    activePixelArea > 0;

  const activeAreaM2 = useMemo(() => {
    if (!isActiveCalibrated || activeScaleMPerPx === null) return null;
    return convertPixelAreaToM2(activePixelArea, activeScaleMPerPx);
  }, [isActiveCalibrated, activePixelArea, activeScaleMPerPx]);

  const activeDiffInfo = useMemo(() => {
    if (!isActiveCalibrated || activeAreaM2 === null || activeCal.officialAreaM2 === null) {
      return null;
    }
    return computeAreaDiff(activeAreaM2, activeCal.officialAreaM2);
  }, [isActiveCalibrated, activeAreaM2, activeCal.officialAreaM2]);

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setUploadError(null);
    setLastExport(null);
    setCalibrationsById({});
    setApproved(false);
    try {
      const res = await apiClient.uploadAndDetect(file, 0.25);
      setUploadResult(res);
      setCandidates(res.detected_objects);
      const initMap: Record<number, [number, number][]> = {};
      for (const obj of res.detected_objects) {
        initMap[obj.id] = obj.pixel_points.map(([x, y]) => [x, y]);
      }
      setInitialPointsMap(initMap);
      if (res.detected_objects.length > 0) {
        setActiveId(res.detected_objects[0].id);
      } else {
        setActiveId(null);
      }
      const stemBase = res.original_filename
        ? res.original_filename.replace(/\.[^.]+$/, "")
        : "hasil_digitasi_bidang";
      setCustomFilename(`${stemBase}_K1`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Gagal memproses gambar.");
    } finally {
      setUploading(false);
    }
  }

  function handleUpdateActivePoints(nextPoints: [number, number][]) {
    if (!activeCandidate) return;
    const targetId = activeCandidate.id;
    setCandidates((prev) =>
      prev.map((item) =>
        item.id === targetId ? { ...item, pixel_points: nextPoints } : item
      )
    );
    const nextPxArea = computePixelArea(nextPoints);
    setCalibrationsById((prev) => {
      const current = prev[targetId];
      if (!current || current.isLocked) return prev;
      const nextScale =
        current.officialAreaM2 !== null && nextPxArea > 0
          ? computeMetersPerPixel(current.officialAreaM2, nextPxArea)
          : null;
      return {
        ...prev,
        [targetId]: {
          ...current,
          metersPerPixel: nextScale,
        },
      };
    });
  }

  function handleDeleteActivePolygon() {
    if (!activeCandidate) return;
    const removedId = activeCandidate.id;
    const remaining = candidates.filter((c) => c.id !== removedId);
    setCandidates(remaining);
    setCalibrationsById((prev) => {
      const next = { ...prev };
      delete next[removedId];
      return next;
    });
    setActiveId(remaining.length > 0 ? remaining[0].id : null);
  }

  function handleAddPolygon(newPoints: [number, number][]) {
  const nextId = candidates.reduce((m, c) => Math.max(m, c.id), 0) + 1;
  const pxArea = computePixelArea(newPoints);

  const newItem: DetectedObjectItem = {
    id: nextId,
    index: candidates.length + 1,
    object_type: "parcel",
    confidence_score: 1,
    pixel_points: newPoints,
    pixel_area: pxArea,
    area_sqm: 0,
    perimeter_m: 0,
    geojson: { type: "Polygon", coordinates: [] },
    validation_status: "manual_click",
  };

  setCandidates((prev) => [...prev, newItem]);
  setInitialPointsMap((prev) => ({
    ...prev,
    [nextId]: newPoints.map(([x, y]) => [x, y] as [number, number]),
  }));

  // Saran awal: pakai luas resmi bidang sebelumnya (boleh diubah user)
  if (activeCal.officialAreaM2 !== null && pxArea > 0) {
    setCalibrationsById((prev) => ({
      ...prev,
      [nextId]: {
        officialAreaInput: activeCal.officialAreaInput,
        officialAreaM2: activeCal.officialAreaM2,
        metersPerPixel: computeMetersPerPixel(activeCal.officialAreaM2!, pxArea),
        isLocked: false,
      },
    }));
  }

  setActiveId(nextId);
  setApproved(false);
}

  function handleChangeOfficialAreaInput(nextInput: string) {
    if (!activeCandidate) return;
    const targetId = activeCandidate.id;
    const parsed = parsePositiveDecimal(nextInput);
    setCalibrationsById((prev) => {
      const current = prev[targetId] ?? EMPTY_CALIBRATION;
      const nextScale = current.isLocked
        ? current.metersPerPixel
        : parsed !== null && activePixelArea > 0
          ? computeMetersPerPixel(parsed, activePixelArea)
          : null;
      return {
        ...prev,
        [targetId]: {
          ...current,
          officialAreaInput: nextInput,
          officialAreaM2: parsed,
          metersPerPixel: nextScale,
        },
      };
    });
  }

  function handleLockScaleFromOfficialArea() {
    if (!activeCandidate) return;
    const targetId = activeCandidate.id;
    const parsed = parsePositiveDecimal(activeCal.officialAreaInput);
    if (parsed === null || activePixelArea <= 0) return;
    const lockedScale = computeMetersPerPixel(parsed, activePixelArea);
    if (lockedScale === null) return;
    setCalibrationsById((prev) => ({
      ...prev,
      [targetId]: {
        officialAreaInput: activeCal.officialAreaInput,
        officialAreaM2: parsed,
        metersPerPixel: lockedScale,
        isLocked: true,
      },
    }));
    setApproved(true);
  }

  async function handleExport(format: ExportFormat) {
    if (!activeCandidate) return;
    if (!isActiveCalibrated || activeScaleMPerPx === null) {
      setExportError(
        "Belum dikalibrasi. Silakan masukkan luas resmi (> 0 m²) pada Polygon Editor atau halaman Kalibrasi & CRS."
      );
      return;
    }
    setExportingFormat(format);
    setExportError(null);
    try {
      const stemBase = uploadResult?.original_filename
        ? uploadResult.original_filename.replace(/\.[^.]+$/, "")
        : "bidang_tanah";
      const customStem = customFilename.trim() || `${stemBase}_${activeIndexLabel}`;

      const res = await apiClient.exportData({
        pixel_points: activeCandidate.pixel_points,
        meters_per_pixel: activeScaleMPerPx,
        projected_crs: projectedCrs,
        custom_filename: customStem,
        export_format: format,
        anchor_x: locationMode === "anchor" ? Number(anchorX) || null : null,
        anchor_y: locationMode === "anchor" ? Number(anchorY) || null : null,
        attributes,
        parcel_label: activeIndexLabel,
        calibration_attributes: {
          luas_m2: activeAreaM2,
          luas_resmi_m2: activeCal.officialAreaM2,
          selisih_m2: activeDiffInfo ? activeDiffInfo.diffM2 : null,
          skala_m_per_px: activeScaleMPerPx,
        },
      });
      setLastExport(res);
      setApproved(true);

      const link = document.createElement("a");
      link.href = res.download_url;
      link.download = res.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Gagal mengekspor data.");
    } finally {
      setExportingFormat(null);
    }
  }

  const epsgNumber = projectedCrs.replace("EPSG:", "");
  const calibrationStatusText =
    isActiveCalibrated && activeScaleMPerPx !== null
      ? `${formatScaleMPerPx(activeScaleMPerPx, 4)} m/px${activeCal.isLocked ? " (terkunci)" : ""}`
      : "— (piksel)";
  const sessionAreaText =
    isActiveCalibrated && activeAreaM2 !== null
      ? `${formatAreaM2(activeAreaM2)} m²`
      : "—";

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

        <hr className="sidebar-divider" />

        <div className="session-card">
          <div className="session-title">Status sesi</div>
          <ul className="session-list">
            <li>
              Gambar:{" "}
              {uploadResult ? (
                <span>✅ {uploadResult.original_filename}</span>
              ) : (
                <span>—</span>
              )}
            </li>
            <li>Kandidat: {candidates.length}</li>
            <li>
              Polygon final: {candidates.length}
              {approved ? " (disetujui)" : ""}
            </li>
            <li>Kalibrasi: {calibrationStatusText}</li>
            <li>Luas: {sessionAreaText}</li>
          </ul>
        </div>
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
              <div className="upload-zone">
                <label className="upload-label">
                  <input
                    type="file"
                    accept=".png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp"
                    onChange={handleFileChange}
                    disabled={uploading}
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

              {uploadResult && (
                <div className="upload-result-box">
                  <div className="success-banner">
                    Berhasil mendeteksi <strong>{candidates.length}</strong> kandidat polygon dari{" "}
                    <strong>{uploadResult.original_filename}</strong> ({uploadResult.image_width} ×{" "}
                    {uploadResult.image_height} px).{" "}
                    {!isActiveCalibrated
                      ? "Silakan masukkan luas resmi pada surat ukur (m²) di panel kanan Polygon Editor untuk mengkalibrasi satuan meter persegi."
                      : "Luas sudah terkalibrasi dalam m²."}
                  </div>
                </div>
              )}
            </div>

            {uploadResult && activeCandidate && (
              <div className="card" style={{ marginTop: 18 }}>
                <InteractivePolygonOverlay
                  imageUrl={uploadResult.original_image_url}
                  overlayImageUrl={uploadResult.overlay_image_url}
                  imageWidth={uploadResult.image_width}
                  imageHeight={uploadResult.image_height}
                  candidates={candidates}
                  activeId={activeCandidate.id}
                  onSelectActiveId={(id) => setActiveId(id)}
                  points={activeCandidate.pixel_points}
                  initialPoints={
                    initialPointsMap[activeCandidate.id] ?? activeCandidate.pixel_points
                  }
                  officialAreaInput={activeCal.officialAreaInput}
                  officialAreaM2={activeCal.officialAreaM2}
                  metersPerPixel={activeScaleMPerPx}
                  isScaleLocked={activeCal.isLocked}
                  onChangeOfficialAreaInput={handleChangeOfficialAreaInput}
                  onLockScaleFromOfficialArea={handleLockScaleFromOfficialArea}
                  onChangePoints={handleUpdateActivePoints}
                  onDeletePolygon={handleDeleteActivePolygon}
                  onAddPolygon={handleAddPolygon}
                  onNextStep={() => setStep("kalibrasi")}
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
                  <h2 className="section-heading">1. Skala ({activeIndexLabel})</h2>
                  <label className="field-label" htmlFor="kalibrasi-official-area">
                    Luas resmi pada surat ukur (m²)
                  </label>
                  <div className="stepper-input-row">
                    <input
                      id="kalibrasi-official-area"
                      type="text"
                      inputMode="decimal"
                      className="form-input stepper-input"
                      placeholder=""
                      value={activeCal.officialAreaInput}
                      onChange={(e) => handleChangeOfficialAreaInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="stepper-btn"
                      onClick={() => {
                        const base = activeCal.officialAreaM2 ?? 10;
                        const next = Math.max(1, Number((base - 10).toFixed(2)));
                        handleChangeOfficialAreaInput(String(next));
                      }}
                      aria-label="Kurangi luas"
                    >
                      −
                    </button>
                    <button
                      type="button"
                      className="stepper-btn"
                      onClick={() => {
                        const base = activeCal.officialAreaM2 ?? 0;
                        const next = Number((base + 10).toFixed(2));
                        handleChangeOfficialAreaInput(String(next));
                      }}
                      aria-label="Tambah luas"
                    >
                      +
                    </button>
                  </div>
                  <div className="scale-readout">
                    Skala hasil hitung:{" "}
                    <strong>
                      {activeScaleMPerPx !== null
                        ? `${formatScaleMPerPx(activeScaleMPerPx, 5)} m/px`
                        : "Belum dikalibrasi (masukkan luas resmi > 0)"}
                    </strong>
                    {activeCal.isLocked && " — terkunci"}
                  </div>
                </section>

                <section className="card">
                  <h2 className="section-heading">2. Lokasi (opsional)</h2>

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
                    <label className="field-label">Lokasi</label>
                    <div className="radio-inline-group">
                      <label className="radio-option">
                        <input
                          type="radio"
                          name="locationMode"
                          checked={locationMode === "provisional"}
                          onChange={() => setLocationMode("provisional")}
                        />
                        <span>Perkiraan sekitar Sampang (sementara)</span>
                      </label>
                      <label className="radio-option">
                        <input
                          type="radio"
                          name="locationMode"
                          checked={locationMode === "anchor"}
                          onChange={() => setLocationMode("anchor")}
                        />
                        <span>Isi koordinat titik acuan</span>
                      </label>
                    </div>
                  </div>

                  {locationMode === "anchor" && (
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

                  <p className="caption-text">
                    Polygon ditempatkan di sekitar Sampang, Jawa Timur agar langsung berskala meter. Posisi ini hanya perkiraan, bukan lokasi bidang yang sebenarnya.
                  </p>
                </section>

                <div>
                  <button
                    type="button"
                    className="primary-btn"
                    disabled={
                      parsePositiveDecimal(activeCal.officialAreaInput) === null ||
                      activePixelArea <= 0
                    }
                    onClick={handleLockScaleFromOfficialArea}
                  >
                    {activeCal.isLocked
                      ? "Perbarui & Kunci Kalibrasi"
                      : "Terapkan Skala dari Luas Resmi"}
                  </button>
                </div>

                <section className="card">
                  <h2 className="section-heading">Hasil</h2>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>ID</th>
                          <th className="text-right">Luas (m²)</th>
                          <th className="text-right">Luas resmi (m²)</th>
                          <th className="text-right">Selisih</th>
                          <th className="text-right">Skala (m/px)</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>{activeIndexLabel}</td>
                          <td className="text-right">
                            {activeAreaM2 !== null ? `${formatAreaM2(activeAreaM2)} m²` : "—"}
                          </td>
                          <td className="text-right">
                            {activeCal.officialAreaM2 !== null
                              ? `${formatAreaM2(activeCal.officialAreaM2)} m²`
                              : "—"}
                          </td>
                          <td className="text-right">
                            {activeDiffInfo
                              ? `${formatSignedDiffM2(activeDiffInfo.diffM2)} m² (${formatPercentId(activeDiffInfo.diffPercent)}%)`
                              : "—"}
                          </td>
                          <td className="text-right">
                            {activeScaleMPerPx !== null
                              ? formatScaleMPerPx(activeScaleMPerPx, 4)
                              : "—"}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </section>

                <div>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() => {
                      if (!activeCal.isLocked) handleLockScaleFromOfficialArea();
                      setStep("export");
                    }}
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
                          <th>Luas (m²)</th>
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
                          <td>
                            {activeAreaM2 !== null ? `${formatAreaM2(activeAreaM2)} m²` : "—"}
                          </td>
                          <td>
                            {activeCal.officialAreaM2 !== null
                              ? `${formatAreaM2(activeCal.officialAreaM2)} m²`
                              : "—"}
                          </td>
                          <td>
                            {activeDiffInfo
                              ? `${formatSignedDiffM2(activeDiffInfo.diffM2)} m² (${formatPercentId(activeDiffInfo.diffPercent)}%)`
                              : "—"}
                          </td>
                          <td>{uploadResult?.original_filename ?? "—"}</td>
                          <td>
                            {activeScaleMPerPx !== null
                              ? formatScaleMPerPx(activeScaleMPerPx, 4)
                              : "—"}
                          </td>
                          <td>{epsgNumber}</td>
                          <td>{locationMode === "provisional" ? "PROVISIONAL" : "ANCHOR"}</td>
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
                    CRS: <strong>{projectedCrs}</strong>. Luas dalam m² (bidang proyeksi/grid).
                  </p>
                </section>

                <section className="card">
                  <button
                    type="button"
                    className="expander-header"
                    onClick={() => setAttrsExpanded((v) => !v)}
                  >
                    <span>{attrsExpanded ? "▾" : "▸"}</span>
                    <span>Keterangan bidang (opsional, boleh dikosongkan)</span>
                  </button>

                  {attrsExpanded && (
                    <div className="expander-body">
                      <p className="caption-text" style={{ marginTop: 0, marginBottom: 14 }}>
                        Yang diisi akan ditulis sebagai teks di DXF dan sebagai kolom di GeoJSON/Shapefile/GeoPackage. Yang kosong dilewati.
                      </p>
                      <div className="grid-2-col">
                        <div>
                          <label className="field-label">Nama pemilik</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.nama_pemilik}
                            onChange={(e) =>
                              setAttributes((a) => ({ ...a, nama_pemilik: e.target.value }))
                            }
                            placeholder="Contoh: maman"
                          />
                        </div>
                        <div>
                          <label className="field-label">No. Hak</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.no_hak}
                            onChange={(e) =>
                              setAttributes((a) => ({ ...a, no_hak: e.target.value }))
                            }
                            placeholder="Contoh: 651651"
                          />
                        </div>
                        <div>
                          <label className="field-label">NIB</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.nib}
                            onChange={(e) =>
                              setAttributes((a) => ({ ...a, nib: e.target.value }))
                            }
                            placeholder="Contoh: 561651651651"
                          />
                        </div>
                        <div>
                          <label className="field-label">Desa/Kelurahan</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.desa}
                            onChange={(e) =>
                              setAttributes((a) => ({ ...a, desa: e.target.value }))
                            }
                            placeholder="Contoh: mf"
                          />
                        </div>
                        <div>
                          <label className="field-label">Kecamatan</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.kecamatan}
                            onChange={(e) =>
                              setAttributes((a) => ({ ...a, kecamatan: e.target.value }))
                            }
                            placeholder="Contoh: cilimus"
                          />
                        </div>
                        <div>
                          <label className="field-label">Keterangan</label>
                          <input
                            type="text"
                            className="form-input"
                            value={attributes.keterangan}
                            onChange={(e) =>
                              setAttributes((a) => ({ ...a, keterangan: e.target.value }))
                            }
                            placeholder="Contoh: kw1"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </section>

                <section className="card">
                  <h2 className="section-heading">Pratinjau Sebelum Ekspor</h2>
                  <p className="caption-text" style={{ marginTop: 0, marginBottom: 12 }}>
                    Tampilan bentuk garis poligon berlatar transparan yang akan diekspor ke GeoJSON / Shapefile / GeoPackage / DXF.
                  </p>
                  <div className="export-preview-pane" style={{ minHeight: 280 }}>
                    {(() => {
                      const pts = activeCandidate.pixel_points;
                      const xs = pts.map((p) => p[0]);
                      const ys = pts.map((p) => p[1]);
                      const minX = Math.min(...xs);
                      const maxX = Math.max(...xs);
                      const minY = Math.min(...ys);
                      const maxY = Math.max(...ys);
                      const w = 720;
                      const h = 280;
                      const pad = 32;
                      const dx = Math.max(1, maxX - minX);
                      const dy = Math.max(1, maxY - minY);
                      const scale = Math.min((w - pad * 2) / dx, (h - pad * 2) / dy);
                      const ox = (w - dx * scale) / 2;
                      const oy = (h - dy * scale) / 2;
                      const proj = pts.map(([x, y]) => [
                        ox + (x - minX) * scale,
                        oy + (y - minY) * scale,
                      ]);
                      const attrLines = [
                        attributes.nama_pemilik && `Pemilik: ${attributes.nama_pemilik}`,
                        attributes.no_hak && `No. Hak: ${attributes.no_hak}`,
                        attributes.nib && `NIB: ${attributes.nib}`,
                        attributes.desa && `Desa: ${attributes.desa}`,
                        attributes.kecamatan && `Kec: ${attributes.kecamatan}`,
                        attributes.keterangan && `Ket: ${attributes.keterangan}`,
                      ].filter(Boolean) as string[];
                      return (
                        <svg
                          viewBox={`0 0 ${w} ${h}`}
                          style={{ width: "100%", height: 280 }}
                          preserveAspectRatio="xMidYMid meet"
                          aria-label="Pratinjau Poligon Sebelum Ekspor"
                        >
                          <polygon
                            points={proj.map(([x, y]) => `${x},${y}`).join(" ")}
                            fill="none"
                            stroke="#2563eb"
                            strokeWidth="2.8"
                            strokeLinejoin="round"
                          />
                          {proj.map(([x, y], idx) => (
                            <circle key={idx} cx={x} cy={y} r="4" fill="#2563eb" />
                          ))}
                          {attrLines.length > 0 && (
                            <text
                              x={w / 2}
                              y={h / 2 - (attrLines.length - 1) * 8}
                              textAnchor="middle"
                              fontSize="12"
                              fill="#334155"
                              fontWeight="600"
                            >
                              {attrLines.map((line, i) => (
                                <tspan key={i} x={w / 2} dy={i === 0 ? 0 : 16}>
                                  {line}
                                </tspan>
                              ))}
                            </text>
                          )}
                        </svg>
                      );
                    })()}
                  </div>
                </section>

                <section className="card">
                  <h2 className="section-heading-lg">Ekspor</h2>

                  <div className="field-block" style={{ maxWidth: 460 }}>
                    <label className="field-label">
                      Nama file hasil export (tanpa ekstensi)
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      value={customFilename}
                      onChange={(e) => setCustomFilename(e.target.value)}
                      placeholder="Contoh: bidang_cilimus_01"
                    />
                  </div>

                  <div className="export-btn-grid">
                    <button
                      type="button"
                      className="btn-export"
                      disabled={exportingFormat !== null}
                      onClick={() => handleExport("geojson")}
                    >
                      {exportingFormat === "geojson" ? "Membuat..." : "Buat GeoJSON"}
                    </button>
                    <button
                      type="button"
                      className="btn-export"
                      disabled={exportingFormat !== null}
                      onClick={() => handleExport("csv")}
                    >
                      {exportingFormat === "csv" ? "Membuat..." : "Buat CSV"}
                    </button>
                    <button
                      type="button"
                      className="btn-export"
                      disabled={exportingFormat !== null}
                      onClick={() => handleExport("shapefile")}
                    >
                      {exportingFormat === "shapefile" ? "Membuat..." : "Buat Shapefile (.zip)"}
                    </button>
                    <button
                      type="button"
                      className="btn-export"
                      disabled={exportingFormat !== null}
                      onClick={() => handleExport("geopackage")}
                    >
                      {exportingFormat === "geopackage" ? "Membuat..." : "Buat GeoPackage"}
                    </button>
                    <button
                      type="button"
                      className="btn-export"
                      disabled={exportingFormat !== null}
                      onClick={() => handleExport("dxf")}
                    >
                      {exportingFormat === "dxf" ? "Membuat..." : "Buat DXF"}
                    </button>
                  </div>

                  {!isActiveCalibrated && (
                    <div className="warning-banner" style={{ marginTop: 12 }}>
                      Belum dikalibrasi, masukkan luas resmi pada surat ukur (&gt; 0 m²) sebelum mengekspor data.
                    </div>
                  )}

                  {exportError && <div className="error-banner" style={{ marginTop: 12 }}>{exportError}</div>}

                  {lastExport && (
                    <div className="success-banner" style={{ marginTop: 12, display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
                      <span>
                        File <strong>{lastExport.filename}</strong> berhasil dibuat.{" "}
                        <a
                          href={lastExport.download_url}
                          download={lastExport.filename}
                          className="download-link"
                        >
                          Unduh ulang
                        </a>
                      </span>
                      <button
                        type="button"
                        className="primary-btn"
                        onClick={() => setStep("hasil")}
                      >
                        Lihat Layout Hasil Export →
                      </button>
                    </div>
                  )}

                  <div className="format-guide-box">
                    <div className="format-guide-title">Panduan Format untuk Software Pemetaan &amp; CAD:</div>
                    <ul>
                      <li>
                        <strong>QGIS:</strong> Gunakan <strong>GeoPackage (.gpkg)</strong>, <strong>GeoJSON (.geojson)</strong>, atau <strong>Shapefile (.zip)</strong>. Disarankan <em>GeoPackage</em> agar semua kolom keterangan bidang tetap utuh.
                      </li>
                      <li>
                        <strong>ArcGIS:</strong> Gunakan <strong>Shapefile (.zip)</strong> (ekstrak <code>.zip</code> lalu buka file <code>.shp</code>) atau <strong>GeoPackage (.gpkg)</strong>.
                      </li>
                      <li>
                        <strong>AutoCAD / Civil 3D:</strong> Gunakan <strong>DXF (.dxf)</strong> (berisi garis poligon tertutup <code>LWPOLYLINE</code> + teks keterangan bila diisi).
                      </li>
                    </ul>
                  </div>

                  <p className="caption-text">
                    Koordinat dalam <strong>meter</strong> pada {projectedCrs}. DXF berisi bentuk polygon saja (+ keterangan bila diisi) dan tidak menyimpan CRS; catat EPSG-nya.
                  </p>
                  <p className="caption-text" style={{ marginTop: 6 }}>
                    File juga tersimpan di folder <code>output/</code> .
                  </p>
                </section>
              </div>
            )}
          </div>
        )}

        {/* STEP 6: HASIL EXPORT */}
        {step === "hasil" && (
          <div className="page-container">
            <h1 className="page-title">Hasil Export</h1>
            <p className="page-subtitle">
              Pilih file <code>.dxf</code> atau <code>.dwg</code> hasil export untuk melihat pratinjau layout poligon CAD-nya.
            </p>
            {activeCandidate && isActiveCalibrated && activeAreaM2 !== null && activeScaleMPerPx !== null && (
              <div className="card" style={{ marginBottom: 16 }}>
                <h2 className="section-heading">Ringkasan Kalibrasi Aktif ({activeIndexLabel})</h2>
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>Luas (m²)</th>
                        <th>Luas resmi (m²)</th>
                        <th>Selisih</th>
                        <th>Skala (m/px)</th>
                        <th>File terakhir</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>{activeIndexLabel}</td>
                        <td>{formatAreaM2(activeAreaM2)} m²</td>
                        <td>
                          {activeCal.officialAreaM2 !== null
                            ? `${formatAreaM2(activeCal.officialAreaM2)} m²`
                            : "—"}
                        </td>
                        <td>
                          {activeDiffInfo
                            ? `${formatSignedDiffM2(activeDiffInfo.diffM2)} m² (${formatPercentId(activeDiffInfo.diffPercent)}%)`
                            : "—"}
                        </td>
                        <td>{formatScaleMPerPx(activeScaleMPerPx, 4)}</td>
                        <td>{lastExport ? lastExport.filename : "—"}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div className="card">
              <ExportPreviewLayout />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
