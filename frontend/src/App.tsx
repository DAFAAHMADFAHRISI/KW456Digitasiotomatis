import { useEffect, useState, type ChangeEvent } from "react";
import { API_BASE_URL, apiClient } from "./api/client";
import { ExportPreviewLayout } from "./components/ExportPreviewLayout";
import { InteractivePolygonOverlay } from "./components/InteractivePolygonOverlay";
import { MapViewer } from "./components/MapViewer";
import type {
  DetectedObjectItem,
  ExportResponse,
  GeoJSONFeatureCollection,
  HealthResponse,
  PromoteFeatureResponse,
  UploadDigitizeResponse,
  WorkflowStep,
} from "./types/geospatial";

const STEPS: { id: WorkflowStep; label: string }[] = [
  { id: "digitasi", label: "Digitasi Otomatis" },
  { id: "pilih", label: "Pilih Polygon" },
  { id: "editor", label: "Polygon Editor" },
  { id: "kalibrasi", label: "Kalibrasi & CRS" },
  { id: "export", label: "Export Data" },
  { id: "hasil", label: "Hasil Export" },
];

export function App() {
  const [step, setStep] = useState<WorkflowStep>("digitasi");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<number>(1);

  const [metersPerPixel, setMetersPerPixel] = useState<number>(0.25);
  const [projectedCrs, setProjectedCrs] = useState<string>("EPSG:32748");

  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadResult, setUploadResult] =
    useState<UploadDigitizeResponse | null>(null);

  const [selectedCandidate, setSelectedCandidate] =
    useState<DetectedObjectItem | null>(null);
  const [savingLines, setSavingLines] = useState(false);
  const [savedLineMsg, setSavedLineMsg] = useState<string | null>(null);
  const [featureCode, setFeatureCode] = useState<string>("PARCEL-NEW-001");
  const [featureName, setFeatureName] = useState<string>("Bidang Tanah Baru");
  const [promotedFeature, setPromotedFeature] =
    useState<PromoteFeatureResponse | null>(null);
  const [sessionFeatureIds, setSessionFeatureIds] = useState<number[]>([]);

  const [geojson, setGeojson] = useState<GeoJSONFeatureCollection | null>(null);
  const [customFilename, setCustomFilename] = useState<string>("hasil_digitasi_bidang");
  const [exportResult, setExportResult] = useState<ExportResponse | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    apiClient.getHealth().then(setHealth).catch(() => setHealth(null));
    apiClient
      .listProjects()
      .then((list) => {
        if (list.length > 0) setSelectedProjectId(list[0].id);
      })
      .catch(() => setSelectedProjectId(1));
  }, []);

  useEffect(() => {
    apiClient
      .getProjectGeoJSON(selectedProjectId)
      .then(setGeojson)
      .catch(() => setGeojson(null));
  }, [selectedProjectId, promotedFeature]);

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setUploadError(null);
    setExportResult(null);
    setPromotedFeature(null);
    setSessionFeatureIds([]);
    try {
      const res = await apiClient.uploadAndDetect(
        file,
        selectedProjectId,
        metersPerPixel
      );
      setUploadResult(res);
      setSavedLineMsg(null);
      if (res.detected_objects.length > 0) {
        setSelectedCandidate(res.detected_objects[0]);
      } else {
        setSelectedCandidate(null);
      }
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Gagal memproses PDF/Gambar."
      );
    } finally {
      setUploading(false);
    }
  }

  function handleUpdateCandidatePoints(nextPoints: [number, number][]) {
    if (!selectedCandidate || !uploadResult) return;
    setSavedLineMsg(null);
    const updated = { ...selectedCandidate, pixel_points: nextPoints };
    setSelectedCandidate(updated);
    setUploadResult({
      ...uploadResult,
      detected_objects: uploadResult.detected_objects.map((item) =>
        item.id === updated.id ? updated : item
      ),
    });
  }

  async function handleSaveEditedLines() {
    if (!selectedCandidate || !uploadResult) return;
    setSavingLines(true);
    setSavedLineMsg(null);
    try {
      const res = await apiClient.updateDetectedPixels(selectedCandidate.id, {
        pixel_points: selectedCandidate.pixel_points,
        image_width: uploadResult.image_width,
        image_height: uploadResult.image_height,
        meters_per_pixel: metersPerPixel,
      });
      const updated = {
        ...selectedCandidate,
        pixel_points: res.pixel_points,
        area_sqm: res.area_sqm,
        perimeter_m: res.perimeter_m,
      };
      setSelectedCandidate(updated);
      setUploadResult({
        ...uploadResult,
        detected_objects: uploadResult.detected_objects.map((item) =>
          item.id === updated.id ? updated : item
        ),
      });
      setSessionFeatureIds([]);
      setPromotedFeature(null);
      setSavedLineMsg("Garis tersimpan");
    } finally {
      setSavingLines(false);
    }
  }

  async function handlePromote() {
    if (!selectedCandidate) return;
    const promoted = await apiClient.promoteDetectedObject(
      selectedCandidate.id,
      {
        project_id: selectedProjectId,
        feature_code: featureCode,
        feature_name: featureName,
        projected_crs: projectedCrs,
      }
    );
    setPromotedFeature(promoted);
    setSessionFeatureIds([promoted.feature_id]);
    setStep("kalibrasi");
  }

  async function handleExport() {
    setExporting(true);
    setExportResult(null);
    try {
      let targetFeatureIds = sessionFeatureIds;
      if (targetFeatureIds.length === 0 && selectedCandidate) {
        const promoted = await apiClient.promoteDetectedObject(
          selectedCandidate.id,
          {
            project_id: selectedProjectId,
            feature_code: featureCode,
            feature_name: featureName,
            projected_crs: projectedCrs,
          }
        );
        setPromotedFeature(promoted);
        targetFeatureIds = [promoted.feature_id];
        setSessionFeatureIds(targetFeatureIds);
      }

      const res = await apiClient.exportProject(
        selectedProjectId,
        "dwg",
        projectedCrs,
        customFilename,
        targetFeatureIds
      );
      setExportResult(res);

      // Trigger direct browser download without showing extra notice banner
      const link = document.createElement("a");
      link.href = `${API_BASE_URL}${res.download_url}`;
      link.download = res.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-box">
          <div className="brand-icon">LD</div>
          <div>
            <div className="brand-title">LAND DIGITIZER</div>
            <div className="brand-sub">Digitasi bidang tanah</div>
          </div>
        </div>

        <nav className="step-nav">
          {STEPS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`step-btn ${step === item.id ? "active" : ""}`}
              onClick={() => setStep(item.id)}
            >
              <span className="radio-dot" />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="session-card">
          <div className="session-title">Status sesi</div>
          <ul>
            <li>
              MySQL:{" "}
              {health ? `✅ ${health.version}` : "❌ Tidak terhubung"}
            </li>
            <li>
              Gambar:{" "}
              {uploadResult
                ? `✅ ${uploadResult.original_filename} (Hal/Gbr #${uploadResult.selected_page})`
                : "—"}
            </li>
            <li>
              Kandidat:{" "}
              {uploadResult ? `${uploadResult.detected_objects.length} poligon` : "—"}
            </li>
            <li>
              Polygon final:{" "}
              {promotedFeature
                ? `✅ ${promotedFeature.feature_code}`
                : geojson
                  ? `${geojson.features.length} tersimpan`
                  : "—"}
            </li>
            <li>
              Kalibrasi: {metersPerPixel} m/piksel ({projectedCrs})
            </li>
          </ul>
        </div>
      </aside>

      <main className="workspace">
        {step === "digitasi" && (
          <section className="content-card">
            <h2>1. Digitasi Otomatis</h2>
            <div className="upload-bar">
              <label className="file-picker">
                <span>{uploading ? "Memproses..." : "Upload PDF / Gambar Peta"}</span>
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.tif,.tiff"
                  onChange={handleFileChange}
                  disabled={uploading}
                />
              </label>

              {selectedCandidate && (
                <>
                  <label className="inline-input">
                    Nama File:
                    <input
                      type="text"
                      placeholder="nama_file_export"
                      value={customFilename}
                      onChange={(e) => setCustomFilename(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={handleExport}
                    disabled={exporting}
                  >
                    {exporting ? "Mengekspor..." : "Export .DWG"}
                  </button>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() => setStep("hasil")}
                  >
                    Lihat Hasil
                  </button>
                </>
              )}
            </div>

            {uploadError && <div className="alert-err">{uploadError}</div>}

            {uploadResult && (
              <>
                <div className="meta-strip">
                  <span>
                    Sumber: <b>{uploadResult.source_mode}</b> (Gambar/Hal{" "}
                    <b>#{uploadResult.selected_page}</b> dari{" "}
                    {uploadResult.total_pages} halaman)
                  </span>
                  <span>
                    Resolusi: {uploadResult.image_width} × {uploadResult.image_height} px
                  </span>
                  <span>
                    Terdeteksi: <b>{uploadResult.detected_objects.length}</b> poligon
                  </span>
                </div>

                <div className="compare-grid">
                  <div className="image-panel">
                    <div className="image-caption">Gambar Asli (Target #{uploadResult.selected_page})</div>
                    <img
                      src={`${API_BASE_URL}${uploadResult.original_image_url}`}
                      alt="Gambar asli dari PDF"
                    />
                  </div>
                  <div className="image-panel">
                    <div className="image-caption">
                      Hasil Deteksi Poligon Biru (Bisa Diedit)
                    </div>
                    {selectedCandidate ? (
                      <InteractivePolygonOverlay
                        imageUrl={`${API_BASE_URL}${uploadResult.original_image_url}`}
                        imageWidth={uploadResult.image_width}
                        imageHeight={uploadResult.image_height}
                        points={selectedCandidate.pixel_points}
                        onChangePoints={handleUpdateCandidatePoints}
                        onSaveEdits={handleSaveEditedLines}
                        saving={savingLines}
                        savedMessage={savedLineMsg}
                      />
                    ) : (
                      <img
                        src={`${API_BASE_URL}${uploadResult.overlay_image_url}`}
                        alt="Overlay hasil deteksi poligon"
                      />
                    )}
                  </div>
                </div>

                <div className="inline-export-preview">
                  <h3>Lihat Hasil Export (.DWG / .DXF)</h3>
                  <ExportPreviewLayout />
                </div>
              </>
            )}
          </section>
        )}

        {step === "pilih" && (
          <section className="content-card">
            <h2>2. Pilih Polygon Kandidat</h2>
            {!uploadResult || uploadResult.detected_objects.length === 0 ? (
              <p className="muted">
                Belum ada kandidat. Silakan upload PDF/Gambar pada langkah Digitasi Otomatis.
              </p>
            ) : (
              <div className="candidate-list">
                {uploadResult.detected_objects.map((cand) => (
                  <div
                    key={cand.id}
                    className={`candidate-item ${
                      selectedCandidate?.id === cand.id ? "selected" : ""
                    }`}
                    onClick={() => setSelectedCandidate(cand)}
                  >
                    <div>
                      <strong>Kandidat #{cand.index}</strong> ({cand.object_type})
                    </div>
                    <div>
                      Confidence: {(cand.confidence_score * 100).toFixed(1)}% ·
                      Luas: {cand.area_sqm.toLocaleString("id-ID")} m² ·
                      Vertex: {cand.pixel_points.length}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {step === "editor" && (
          <section className="content-card">
            <h2>3. Polygon Editor & Simpan ke MySQL</h2>
            {!selectedCandidate ? (
              <p className="muted">Pilih kandidat poligon terlebih dahulu.</p>
            ) : (
              <div className="form-grid">
                <label>
                  Kode Fitur
                  <input
                    value={featureCode}
                    onChange={(e) => setFeatureCode(e.target.value)}
                  />
                </label>
                <label>
                  Nama Bidang Tanah
                  <input
                    value={featureName}
                    onChange={(e) => setFeatureName(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={handlePromote}
                >
                  Simpan Polygon Final ke Database
                </button>
              </div>
            )}
          </section>
        )}

        {step === "kalibrasi" && (
          <section className="content-card map-card">
            <h2>4. Kalibrasi & CRS ({projectedCrs})</h2>
            <div className="upload-bar">
              <label className="inline-input">
                Skala (meter / piksel)
                <input
                  type="number"
                  step="0.01"
                  value={metersPerPixel}
                  onChange={(e) => setMetersPerPixel(Number(e.target.value))}
                />
              </label>
              <label className="inline-input">
                CRS Proyeksi
                <select
                  value={projectedCrs}
                  onChange={(e) => setProjectedCrs(e.target.value)}
                >
                  <option value="EPSG:32748">EPSG:32748 (UTM Zone 48S)</option>
                  <option value="EPSG:32749">EPSG:32749 (UTM Zone 49S)</option>
                  <option value="EPSG:32750">EPSG:32750 (UTM Zone 50S)</option>
                </select>
              </label>
            </div>
            <div className="map-wrapper">
              <MapViewer geojson={geojson} />
            </div>
          </section>
        )}

        {step === "export" && (
          <section className="content-card">
            <h2>5. Export Data (Format Tetap .DWG)</h2>
            <div className="form-grid">
              <label>
                Nama File (Rename sebelum Export)
                <input
                  type="text"
                  placeholder="contoh: peta_persil_gambir"
                  value={customFilename}
                  onChange={(e) => setCustomFilename(e.target.value)}
                />
              </label>
              <label>
                Format Export
                <input type="text" value="AutoCAD (.dwg)" readOnly disabled />
              </label>
              <button
                type="button"
                className="primary-btn"
                onClick={handleExport}
                disabled={exporting}
              >
                {exporting ? "Mengekspor..." : "Export .DWG"}
              </button>
            </div>

            {exportResult && (
              <div className="export-result">
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => setStep("hasil")}
                >
                  Buka Layout Hasil Export &rarr;
                </button>
              </div>
            )}
          </section>
        )}

        {step === "hasil" && (
          <section className="content-card">
            <h2>6. Layout Hasil Export</h2>
            <ExportPreviewLayout />
          </section>
        )}
      </main>
    </div>
  );
}

export default App;
