import { useState } from "react";
import type { DetectedObjectItem } from "../types/geospatial";
import { readMetricDxf } from "../utils/clientCad";
import { involves, type Measurement, type MeasurementSettings } from "../utils/measurements";
import type { Observation } from "../utils/networkAdjustment";

const fmt = (value: number) => value.toLocaleString("id-ID", { maximumFractionDigits: 7 });
const number = (raw: string) => raw.trim() ? Number(raw.replace(",", ".")) : NaN;
function describe(o: Observation) {
  const label = `K${o.parcel}`;
  switch (o.kind) {
    case "angle": return `Sudut ${label}-${o.at + 1}: ${o.value}°`;
    case "length": return `${label} S${o.at + 1}: ${o.value} m`;
    case "control": case "fixed": return `${o.kind === "fixed" ? "Kunci" : "Kontrol"} ${label}-${o.at + 1}: ${o.xy.join(" / ")} m`;
    case "equalArea": return `Luas ${label} = K${o.other}`;
    case "equalLength": return `${label} S${o.at + 1} = K${o.other} S${o.otherAt + 1}`;
  }
}

export function MeasurementPanel({ active, candidates, settings, measurement, onSave }: {
  active: DetectedObjectItem;
  candidates: DetectedObjectItem[]; settings: MeasurementSettings; measurement?: Measurement;
  onSave: (settings: MeasurementSettings) => void;
}) {
  const { id, pixel_points: ring } = active;
  const { observations } = settings;
  const measured = measurement?.parcels.get(id);
  const [kind, setKind] = useState<Observation["kind"]>("length");
  const [at, setAt] = useState(0);
  const [otherId, setOtherId] = useState(candidates.find((p) => p.id !== id)?.id ?? id);
  const [source, setSource] = useState("Surat ukur");
  const [error, setError] = useState("");
  const [cad, setCad] = useState<ReturnType<typeof readMetricDxf>>([]);
  const [layer, setLayer] = useState(0);
  const [start, setStart] = useState(0);
  const [reverse, setReverse] = useState(false);
  const other = candidates.find((p) => p.id === otherId) ?? candidates[0];
  const current = measured && measured.points[measured.starts[at]];
  const cadFace = cad[layer];
  const n = ring.length;
  const sides = cadFace?.lengths.length === n ? ring.map((_, i) => cadFace.lengths[(start + (reverse ? -1 - i : i) + n) % n]) : null;

  function save(refs: Observation[]) {
    setError("");
    const remaining = observations.filter((o) => !refs.some((r) => r.parcel === o.parcel && o.kind === r.kind &&
      (!("at" in o) || ("at" in r && o.at === r.at)) && (!("other" in o) || ("other" in r && r.other === o.other &&
        (o.kind !== "equalLength" || (r.kind === "equalLength" && r.otherAt === o.otherAt))))));
    onSave({ ...settings, observations: [...remaining, ...refs] });
  }

  function add(data: FormData) {
    const get = (name: string) => number(String(data.get(name) ?? ""));
    const ref = { at, parcel: id, source: source.trim() };
    if (!ref.source) return setError("Isi sumber ukuran terverifikasi.");
    if (kind === "length" || kind === "angle") {
      const value = get("value");
      if (!Number.isFinite(value) || value <= 0 || (kind === "angle" && value >= 360)) return setError("Periksa nilai referensi.");
      save([{ ...ref, kind, value }]);
    } else if (kind === "control") {
      if (![get("x"), get("y")].every(Number.isFinite)) return setError("Isi kedua koordinat dalam meter.");
      save([{ ...ref, kind, xy: [get("x"), get("y")] }]);
    } else if (kind === "fixed") {
      if (current && measurement) save([{ ...ref, kind, xy: [current[0] + measurement.origin[0], current[1] + measurement.origin[1]] }]);
    } else if (kind === "equalArea") {
      if (other.id === id) return setError("Pilih bidang lain.");
      save([{ parcel: id, source: ref.source, kind, other: other.id }]);
    } else {
      const otherAt = get("otherAt");
      if (other.id === id && otherAt === at) return setError("Pilih sisi lain.");
      save([{ ...ref, kind, other: other.id, otherAt }]);
    }
  }

  return <details className="measurement-panel">
    <summary>Ukuran sisi, kontrol &amp; referensi K{id}</summary>
    <p className="caption-text">S1 menghubungkan titik 1–2 di foto. Hanya masukkan ukuran terverifikasi. Sisi tanpa panjang resmi adalah estimasi, termasuk setelah rekonstruksi luas.</p>
    {measured && measurement && <>
      <p className="caption-text">{measured.method} · {measured.sources.join(" · ")} · Luas skala global {fmt(measured.baselineArea)} → {fmt(measured.area)} m²</p>
      <div className="table-wrap"><table className="data-table">
        <thead><tr><th>Titik awal</th><th>X (m)</th><th>Y (m)</th><th>Sisi</th><th>Panjang (m)</th><th>Referensi</th></tr></thead>
        <tbody>{measured.starts.map((k, i) => <tr key={i}>
          <td>K{id}-{i + 1}</td><td>{fmt(measured.points[k][0] + measurement.origin[0])}</td><td>{fmt(measured.points[k][1] + measurement.origin[1])}</td>
          <td>S{i + 1}</td><td>{fmt(measured.lengths[i])}</td><td>{measured.verifiedSides[i] ? "Terverifikasi" : "Estimasi"}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    {observations.map((o, index) => involves(o, id) && <div className="area-lock-actions" key={index}>
      <span>{describe(o)} · {o.source}</span>
      <button className="secondary-btn" type="button" onClick={() => onSave({ ...settings, observations: observations.filter((r) => r !== o) })}>Hapus referensi</button>
    </div>)}
    <form className="reference-form" onSubmit={(e) => { e.preventDefault(); add(new FormData(e.currentTarget)); }}>
      <label>Referensi<select className="form-select" value={kind} onChange={(e) => { setError(""); setKind(e.target.value as Observation["kind"]); }}>
        <option value="length">Panjang sisi</option><option value="angle">Sudut dalam</option><option value="control">Titik kontrol</option>
        <option value="fixed">Kunci koordinat saat ini</option><option value="equalLength">Sisi sama panjang</option><option value="equalArea">Luas sama</option>
      </select></label>
      {kind !== "equalArea" && <label>{kind === "length" || kind === "equalLength" ? "Sisi" : "Titik"}
        <select aria-label="Nomor sisi atau titik" className="form-select" value={at} onChange={(e) => setAt(Number(e.target.value))}>
          {ring.map((_, i) => <option key={i} value={i}>{kind === "length" || kind === "equalLength" ? `S${i + 1} (${i + 1}–${(i + 1) % n + 1})` : `K${id}-${i + 1}`}</option>)}
        </select></label>}
      {(kind === "length" || kind === "angle") && <label>{kind === "length" ? "Panjang (m)" : "Sudut (°)"}
        <input key={`${kind}-${at}`} className="form-input" name="value" required inputMode="decimal" /></label>}
      {kind === "control" && ["x", "y"].map((axis) => <label key={axis}>{axis.toUpperCase()} (m)<input className="form-input" name={axis} required inputMode="decimal" /></label>)}
      {(kind === "equalArea" || kind === "equalLength") && <label>Bidang pembanding<select className="form-select" value={other.id} onChange={(e) => setOtherId(Number(e.target.value))}>
        {candidates.map((c) => <option key={c.id} value={c.id}>K{c.id}</option>)}
      </select></label>}
      {kind === "equalLength" && <label>Sisi pembanding<select className="form-select" name="otherAt">
        {other.pixel_points.map((_, i) => <option key={i} value={i}>S{i + 1}</option>)}
      </select></label>}
      <label>Sumber<input className="form-input" required maxLength={80} value={source} onChange={(e) => setSource(e.target.value)} placeholder="Surat, CAD, OCR terverifikasi…" /></label>
      <button type="submit" className="secondary-btn" disabled={kind === "fixed" && !current}>Terapkan referensi</button>
    </form>
    <details><summary>Ambil panjang sisi dari DXF</summary>
      <p className="caption-text">LWPOLYLINE tertutup dalam meter. Cocokkan urutan titik dan arah dengan foto sebelum menerapkan.</p>
      <input type="file" accept=".dxf" onChange={async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setError(""); setLayer(0); setStart(0); setCad([]);
        try { setCad(readMetricDxf(await file.text())); } catch (err) { setError((err as Error).message); }
      }} />
      {cadFace && <>
        <div className="reference-form">
          <label>Polyline<select className="form-select" value={layer} onChange={(e) => { setLayer(Number(e.target.value)); setStart(0); }}>
            {cad.map((c, i) => <option key={i} value={i}>{i + 1}. {c.layer} · {fmt(c.area)} m²</option>)}
          </select></label>
          <label>Titik DXF untuk K{id}-1<select className="form-select" value={start} onChange={(e) => setStart(Number(e.target.value))}>
            {cadFace.points.map(([x, y], i) => <option key={i} value={i}>{i + 1}: {fmt(x)} / {fmt(y)}</option>)}
          </select></label>
          <label><input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} /> Urutan terbalik</label>
        </div>
        <p className="caption-text">{sides ? sides.map((v, i) => `S${i + 1}: ${fmt(v)} m`).join(" · ") : "Jumlah titik tidak sama. Cocokkan sisi satu per satu."}</p>
        <button className="secondary-btn" type="button" disabled={!sides} onClick={() => sides && save(sides.map((value, i) => ({
          kind: "length", parcel: id, at: i, value, source: `DXF ${cadFace.layer} #${layer + 1} dari ${start + 1}${reverse ? " terbalik" : ""}`,
        })))}>Urutan sudah benar, terapkan panjang DXF</button>
      </>}
    </details>
    <details><summary>Skala peta bersama</summary>
      <p className="caption-text">Untuk pemindaian tanpa perubahan ukuran: m/px = penyebut skala × 0,0254 / DPI. Luas acuan diprioritaskan bila tersedia.</p>
      <form className="reference-form" onSubmit={(e) => {
        e.preventDefault();
        const mapScale = number(String(new FormData(e.currentTarget).get("scale")));
        if (!Number.isFinite(mapScale) || mapScale <= 0) return setError("Skala tidak valid.");
        setError(""); onSave({ ...settings, mapScale });
      }}>
        <label>Meter per piksel<input className="form-input" name="scale" inputMode="decimal" required key={settings.mapScale} defaultValue={settings.mapScale} /></label>
        <button type="submit" className="secondary-btn">Simpan skala peta</button>
        {settings.mapScale && <button type="button" className="secondary-btn" onClick={() => onSave({ ...settings, mapScale: undefined })}>Hapus skala peta</button>}
      </form>
    </details>
    {error && <div role="alert" className="error-banner">{error}</div>}
    {!!measurement?.residuals.length && <details><summary>Residual jaringan · {measurement.iterations} iterasi</summary>
      <p className="caption-text">Selisih numerik terhadap referensi, bukan ketelitian survei.</p>
      {measurement.residuals.map((r, i) => <p className="caption-text" key={i}>{r.label}: {r.value.toExponential(5)} {r.unit}</p>)}
    </details>}
  </details>;
}
