import { useEffect, useState, type ChangeEvent } from "react";
import { API_BASE_URL, apiClient } from "./api/client";
import { ExportPreviewLayout } from "./components/ExportPreviewLayout";
import { InteractivePolygonOverlay } from "./components/InteractivePolygonOverlay";
import { MapViewer } from "./components/MapViewer";
import type {
  DetectedObjectItem,
  GeoJSONFeatureCollection,
  HealthResponse,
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

  const [metersPerPixel, setMetersPerPixel] = useState<number>(0.25);
  const [projectedCrs, setProjectedCrs] = useState<string>("EPSG:32748");

  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadResult, setUploadResult] =
    useState<UploadDigitizeResponse | null>(null);

  const [selectedCandidate, setSelectedCandidate] =
    useState<DetectedObjectItem | null>(null);
  const [savedLineMsg, setSavedLineMsg] = useState<string | null>(null);

  const [featureCode, setFeatureCode] = useState<string>("PARCEL-001");
  const [featureName, setFeatureName] = useState<string>("Bidang Tanah");

  const [customFilename, setCustomFilename] = useState<string>(
    "hasil_digitasi_bidang"
  );
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    apiClient.getHealth().then(setHealth).catch(() => setHealth(null));
  }, []);

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setUploadError(null);
    setSavedLineMsg(null);
    try {
      const res = await apiClient.uploadAndDetect(file, metersPerPixel);
      setUploadResult(res);
      if (res.detected_objects.length > 0) {
        setSelectedCandidate(res.detected_objects[0]);
      } else {
        setSelectedCandidate(null);
      }
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Gagal memproses gambar."
      );
    } finally {
      setUploading(false);
    }
  }

  function handleUpdateCandidatePoints(nextPoints: [number, number][]) {
    if (!uploadResult) return;
    setSavedLineMsg(null);
    if (!selectedCandidate) {
      const created: DetectedObjectItem = {
        id: 1,
        index: 1,
        object_type: "land_parcel",
        confidence_score: 1.0,
        pixel_points: nextPoints,
        pixel_area: 0,
        area_sqm: 0,
        perimeter_m: 0,
        geojson: { type: "Polygon", coordinates: [[]] },
        validation_status: "ready",
      };
      setSelectedCandidate(created);
      setUploadResult({
        ...uploadResult,
        detected_objects: [created],
      });
      return;
    }

    const updated = { ...selectedCandidate, pixel_points: nextPoints };
    setSelectedCandidate(updated);
    setUploadResult({
      ...uploadResult,
      detected_objects: uploadResult.detected_objects.map((item) =>
        item.id === updated.id ? updated : item
      ),
    });
  }

  function handleSaveEditedLines() {
    if (!selectedCandidate) return;
    setSavedLineMsg("Garis tersimpan");
  }

  async function handleExport() {
    if (!selectedCandidate) return;
    setExporting(true);
    try {
      const res = await apiClient.exportCad({
        pixel_points: selectedCandidate.pixel_points,
        meters_per_pixel: metersPerPixel,
        projected_crs: projectedCrs,
        custom_filename: customFilename,
        export_format: "dwg",
      });

      const href = res.download_url.startsWith("blob:")
        ? res.download_url
        : `${API_BASE_URL}${res.download_url}`;
      const link = document.createElement("a");
      link.href = href;
      link.download = res.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      setExporting(false);
    }
  }

  const previewGeoJSON: GeoJSONFeatureCollection | null = selectedCandidate
    ? {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: selectedCandidate.id,
            geometry: selectedCandidate.geojson,
            properties: {
              feature_code: featureCode,
              feature_name: featureName,
              feature_type: selectedCandidate.object_type,
              area_sqm: selectedCandidate.area_sqm,
              perimeter_m: selectedCandidate.perimeter_m,
              coordinate_system: "EPSG:4326",
              validation_status: "ready",
            },
          },
        ],
      }
    : null;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-box">
          <div className="brand-icon">B3</div>
          <div>
            <div className="brand-title">batch3SPG</div>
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
            <li>Status: {health ? "✅ Siap" : "Memuat..."}</li>
            <li>
              Gambar:{" "}
              {uploadResult
                ? `✅ ${uploadResult.original_filename}`
                : "—"}
            </li>
            <li>
              Kandidat:{" "}
              {uploadResult
                ? `${uploadResult.detected_objects.length} poligon`
                : "—"}
            </li>
            <li>
              Sudut aktif:{" "}
              {selectedCandidate
                ? `${selectedCandidate.pixel_points.length} titik`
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
                <span>
                  {uploading ? "Memproses..." : "Upload Gambar Peta"}
                </span>
                <input
                  type="file"
                  accept=".png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp"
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
                    File: <b>{uploadResult.original_filename}</b>
                  </span>
                  <span>
                    Resolusi: {uploadResult.image_width} ×{" "}
                    {uploadResult.image_height} px
                  </span>
                  <span>
                    Terdeteksi: <b>{uploadResult.detected_objects.length}</b>{" "}
                    poligon
                  </span>
                </div>

                <div className="compare-grid">
                  <div className="image-panel">
                    <div className="image-caption">Gambar Asli</div>
                    <img
                      src={
                        uploadResult.original_image_url.startsWith("blob:")
                          ? uploadResult.original_image_url
                          : `${API_BASE_URL}${uploadResult.original_image_url}`
                      }
                      alt="Gambar peta asli"
                    />
                  </div>
                  <div className="image-panel">
                    <div className="image-caption">
                      Hasil Deteksi Poligon Biru (Bisa Diedit)
                    </div>
                    <InteractivePolygonOverlay
                      imageUrl={
                        uploadResult.original_image_url.startsWith("blob:")
                          ? uploadResult.original_image_url
                          : `${API_BASE_URL}${uploadResult.original_image_url}`
                      }
                      imageWidth={uploadResult.image_width}
                      imageHeight={uploadResult.image_height}
                      points={selectedCandidate?.pixel_points ?? []}
                      onChangePoints={handleUpdateCandidatePoints}
                      onSaveEdits={handleSaveEditedLines}
                      saving={false}
                      savedMessage={savedLineMsg}
                    />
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
                Belum ada kandidat. Silakan upload PDF/Gambar pada langkah
                Digitasi Otomatis.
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
                      <strong>Kandidat #{cand.index}</strong> ({cand.object_type}
                      )
                    </div>
                    <div>
                      Confidence: {(cand.confidence_score * 100).toFixed(1)}% ·
                      Luas: {cand.area_sqm.toLocaleString("id-ID")} m² · Vertex:{" "}
                      {cand.pixel_points.length}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {step === "editor" && (
          <section className="content-card">
            <h2>3. Polygon Editor</h2>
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
                  onClick={() => setStep("kalibrasi")}
                >
                  Lanjut ke Kalibrasi &amp; CRS &rarr;
                </button>
              </div>
            )}
          </section>
        )}

        {step === "kalibrasi" && (
          <section className="content-card map-card">
            <h2>4. Kalibrasi &amp; CRS ({projectedCrs})</h2>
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
              <MapViewer geojson={previewGeoJSON} />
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
                disabled={exporting || !selectedCandidate}
              >
                {exporting ? "Mengekspor..." : "Export .DWG"}
              </button>
            </div>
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
