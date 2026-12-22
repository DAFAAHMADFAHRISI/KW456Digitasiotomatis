import { DxfWriter, Dxfier, LWPolylineFlags, MTextAttachmentPoint, Units, point2d, point3d } from "@tarikjabiri/dxf";
import type { ProjectedParcel } from "./clientGeo";
import { readMetricDxf } from "./clientCad";
import { computePixelArea } from "./digitizingGeometry";
import { distance } from "./measurementTopology";

// Long MTEXT uses continuation tags (3) followed by a final text tag (1).
class ParcelDxfier extends Dxfier {
  override primaryText(value: string) {
    const chars = Array.from(value);
    let start = 0;
    while (chars.length - start > 250) {
      this.push(3, chars.slice(start, start + 250).join(""));
      start += 250;
    }
    super.primaryText(chars.slice(start).join(""));
  }
}

export function buildDxfFromProjected(parcels: Iterable<ProjectedParcel>): Blob {
  const writer = new DxfWriter();
  writer.setUnits(Units.Meters);
  writer.addLayer("PARCEL_INFO", 7, "Continuous");
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let lastHandle: string | undefined;
  const expected = new Map<string, ProjectedParcel["ring"]>();
  for (const { ring, properties } of parcels) {
    const layer = `PARCEL_${properties.id}`;
    expected.set(layer, ring);
    writer.addLayer(layer, 5, "Continuous");
    const [ox, oy] = ring[0];
    let twiceArea = 0, cx = 0, cy = 0;
    const vertices = [];
    for (let i = 0; i < ring.length - 1; i++) {
      const [x, y] = ring[i];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      const [nx, ny] = ring[i + 1];
      const cross = (x - ox) * (ny - oy) - (nx - ox) * (y - oy);
      twiceArea += cross;
      cx += ((x - ox) + (nx - ox)) * cross;
      cy += ((y - oy) + (ny - oy)) * cross;
      vertices.push({ point: point2d(x, y) });
    }
    if (!Number.isFinite(twiceArea) || !twiceArea) throw new Error(`Bidang ${properties.id} tidak dapat digambar di DXF.`);
    writer.addLWPolyline(vertices, { layerName: layer, flags: LWPolylineFlags.Closed });
    const value = Object.entries(properties).map(([k, v]) => `${k}: ${String(v).replace(/[\\{}]/g, "\\$&").replace(/\r\n|\r|\n/g, "\\P")}`).join("\\P");
    lastHandle = writer.addMText(point3d(ox + cx / (3 * twiceArea), oy + cy / (3 * twiceArea), 0),
      Math.max(0.6, Math.sqrt(Math.abs(twiceArea) / 2) * 0.04), value,
      { layerName: "PARCEL_INFO", attachmentPoint: MTextAttachmentPoint.TopLeft }).handle;
  }
  if (!lastHandle) throw new Error("Tidak ada bidang untuk diekspor ke DXF.");
  const width = maxX - minX, height = maxY - minY;
  writer.setVariable("$EXTMIN", { 10: minX, 20: minY, 30: 0 });
  writer.setVariable("$EXTMAX", { 10: maxX, 20: maxY, 30: 0 });
  writer.setVariable("$TILEMODE", { 70: 1 });
  writer.document.setViewCenter(point3d(minX + width / 2, minY + height / 2, 0));
  writer.document.activeVPort.viewHeight = Math.max(width, height) * 1.2;

  // stringify() replaces the active view with an automatic fit (including a
  // fixed-size box per MTEXT). Serialize the document with our parcel view.
  writer.setVariable("$HANDSEED", { 5: (parseInt(lastHandle, 16) + 1).toString(16).toUpperCase() });
  const tags = new ParcelDxfier();
  writer.document.dxfy(tags);
  const text = tags.stringify();
  for (const { layer, points, lengths, area } of readMetricDxf(text)) {
    const ring = expected.get(layer);
    if (!ring || points.length + 1 !== ring.length || Math.abs(computePixelArea(ring) - area) > 1e-5 ||
        points.some((p, i) => distance(p, ring[i]) > 1e-8 || Math.abs(lengths[i] - distance(ring[i], ring[i + 1])) > 1e-8)) {
      throw new Error(`Validasi baca ulang DXF gagal: ${layer}.`);
    }
    expected.delete(layer);
  }
  if (expected.size) throw new Error("DXF kehilangan batas bidang tertutup.");
  return new Blob([text, "\n"], { type: "application/dxf" });
}
