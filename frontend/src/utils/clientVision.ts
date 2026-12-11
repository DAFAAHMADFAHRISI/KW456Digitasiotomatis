import { Mask } from 'image-js';
import type { DetectedObjectItem, GeoJSONGeometry, UploadDigitizeResponse } from '../types/geospatial';
import { cleanAutoRing, detectedTopologyCheck, perimeter, restoreCorners, simplifyAutoContour, simplifyDetectedRing, usableAutoRing } from './autoParcelGeometry';
import { computePixelArea, isDuplicateParcel, type ImagePoint } from './digitizingGeometry';
import { bridgeDashes, closeMask, components, prepareParcelMasks, squareMorph, unionMasks } from './parcelMasks';

const MAX_DIM = 1100;
interface Candidate { points: ImagePoint[]; area: number; score: number; tier: number }

async function readScan(url: string) {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    el.src = url;
  });
  const originalWidth = img.naturalWidth, originalHeight = img.naturalHeight;
  const scale = Math.min(1, MAX_DIM / Math.max(originalWidth, originalHeight));
  const w = Math.max(1, Math.round(originalWidth * scale)), h = Math.max(1, Math.round(originalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h).data, w, h, originalWidth, originalHeight };
}

function contains(ring: ImagePoint[], [x, y]: ImagePoint) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

function support(ring: ImagePoint[], evidence: Uint8Array, w: number) {
  const edges = ring.map(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length], len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(5, Math.ceil(len / 5));
    let hits = 0;
    for (let j = 0; j < n; j++) {
      const t = (j + 0.5) / n;
      hits += evidence[Math.round(ay + (by - ay) * t) * w + Math.round(ax + (bx - ax) * t)];
    }
    return [hits / n, len];
  });
  return { mean: edges.reduce((a, [s, l]) => a + s * l, 0) / perimeter(ring),
    min: Math.min(...edges.filter(([, l]) => l >= 12).map(([s]) => s), 1) };
}

function detectScan(data: Uint8ClampedArray, w: number, h: number, seed?: ImagePoint, existingRings: ImagePoint[][] = []) {
  const { highlight, ink, thick, hasHighlight } = prepareParcelMasks(data, w, h);
  const size = w * h, short = Math.min(w, h);
  const band = Math.min(9, Math.max(4, Math.round(short * 0.012)));
  const darkNear = squareMorph(ink, w, h, band, true);
  const yellowNear = squareMorph(highlight, w, h, band, true);
  const visibleNear = unionMasks(yellowNear, darkNear);
  const mixed = unionMasks(bridgeDashes(highlight, w, h, 15), bridgeDashes(thick, w, h, 15));
  const nudge = Math.max(2, Math.round(short * 0.006));
  const minArea = seed ? 45 : Math.max(85, size * 0.0035);
  const candidates: Candidate[] = [];

  function inspect(barrier: Uint8Array, tier: number, repair: number) {
    for (const c of components(barrier, w, h, 0, (count, cw, ch, edge) => !edge && count >= minArea && count <= size * 0.90 && cw >= 7 && ch >= 7)) {
      if (seed && (seed[0] < c.minX - band || seed[0] > c.maxX + band || seed[1] < c.minY - band || seed[1] > c.maxY + band)) continue;
      // Pad crop before closing. Fill disconnected interior labels without following their edges.
      const pad = nudge + 1, cw = c.width + pad * 2, ch = c.height + pad * 2;
      const padded = new Uint8Array(cw * ch);
      for (let y = 0; y < c.height; y++) padded.set(c.mask.subarray(y * c.width, (y + 1) * c.width), (y + pad) * cw + pad);
      const smooth = closeMask(padded, cw, ch, nudge);
      const mask = new Mask(cw, ch);
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (smooth[y * cw + x]) mask.setBit(x, y, 1);
      const raw: ImagePoint[] = mask.getExternalContour().map(({ column, row }) => [column + c.minX - pad, row + c.minY - pad]);
      const geometry = simplifyAutoContour(raw);
      if (!geometry) continue;
      const { ring, epsilon, turnDeg } = geometry;
      const initialYellow = hasHighlight ? support(ring, yellowNear, w).mean : 0;
      // A highlighter can sit several pixels inside the black line. First fit
      // the clean guide; then snap to actual ink only where it supports the edge.
      const guided = initialYellow >= 0.52 ? restoreCorners(ring, highlight, w, h, epsilon, band, visibleNear) : ring;
      const snapped = restoreCorners(guided, ink, w, h, epsilon, band, visibleNear);
      let points = cleanAutoRing(snapped, epsilon, turnDeg);
      if (!points.length) points = ring;
      if (existingRings.length && usableAutoRing(raw) && !detectedTopologyCheck(raw, existingRings)(points)) {
        // Try safe shortcuts on the raw boundary instead of returning every contour pixel.
        points = simplifyDetectedRing(raw, existingRings);
      }
      if (seed && !contains(points, seed)) continue;
      const area = computePixelArea(points);
      if (area < minArea || area > size * 0.93) continue;
      const visible = support(points, visibleNear, w);
      const yellow = hasHighlight ? support(points, yellowNear, w) : { mean: 0, min: 0 };
      if (visible.mean < 0.62 || visible.min < 0.17) continue;
      if (tier <= 1 && yellow.mean < 0.45) continue;
      // Favor real continuous support and larger enclosing loops, not text slivers.
      const score = (82 * visible.mean + 28 * visible.min + 125 * yellow.mean + 60 * yellow.min + 27 * Math.sqrt(area / size) - 2.6 * repair)
        * Math.pow(area / size, 0.14);
      candidates.push({ points, area, score, tier });
    }
  }

  if (hasHighlight) {
    // Try the least invasive repair first. Long directional bridges across an
    // already-closed corner can bevel it instead of filling a real dash gap.
    for (const r of [0, 1, 2, 4, 7]) {
      inspect(closeMask(highlight, w, h, r), 0, r);
      if (candidates.some((c) => c.area >= size * 0.025)) break;
    }
    if (!candidates.some((c) => c.area >= size * 0.025)) {
      const yellow = bridgeDashes(highlight, w, h, 14);
      for (const r of [1, 3, 6]) inspect(closeMask(yellow, w, h, r), 0, r + 3);
      for (const r of [1, 3, 6]) inspect(closeMask(mixed, w, h, r), 1, r + 3);
    }
  }
  if (!candidates.some((c) => c.tier <= 1)) {
    for (const [base, tier] of [[thick, 2], [unionMasks(ink, highlight), 3]] as const) {
      for (const r of [0, 1, 2, 4, 7]) {
        inspect(closeMask(base, w, h, r), tier, r);
        if (candidates.length) break;
      }
      if (candidates.length) break;
      const bridged = bridgeDashes(base, w, h, 15);
      for (const r of [1, 3, 6]) inspect(closeMask(bridged, w, h, r), tier, r + 3);
      if (candidates.length) break;
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const accepted: Candidate[] = [];
  for (const c of candidates) {
    if (c.score < candidates[0].score * 0.63) break;
    if (!accepted.some((other) => isDuplicateParcel(c.points, other.points))) accepted.push(c);
    if (seed && accepted.length) break;
  }
  return accepted;
}

function toOriginal(points: ImagePoint[], scan: Awaited<ReturnType<typeof readScan>>) {
  const { w, h, originalWidth, originalHeight } = scan;
  return points.map(([x, y]): ImagePoint => [
    Math.max(0, Math.min(originalWidth - 1, Math.round((x + 0.5) * originalWidth / w - 0.5))),
    Math.max(0, Math.min(originalHeight - 1, Math.round((y + 0.5) * originalHeight / h - 0.5))),
  ]);
}

export async function detectParcelFromClick(imageUrl: string, clickX: number, clickY: number,
  existingRings: ImagePoint[][] = []): Promise<ImagePoint[]> {
  const scan = await readScan(imageUrl);
  const toWorking = ([x, y]: ImagePoint): ImagePoint => [
    (x + 0.5) * scan.w / scan.originalWidth - 0.5,
    (y + 0.5) * scan.h / scan.originalHeight - 0.5,
  ];
  const seed = toWorking([clickX, clickY]);
  const result = detectScan(scan.data, scan.w, scan.h, seed, existingRings.map((ring) => ring.map(toWorking)))[0];
  const original = result ? toOriginal(result.points, scan) : [];
  const points = simplifyDetectedRing(original, existingRings);
  if (!usableAutoRing(points) || !contains(points, [clickX, clickY])) {
    throw new Error('Tidak ditemukan batas bidang tertutup yang valid. Klik di bagian dalam bidang atau gambar manual.');
  }
  return points;
}

function pixelsToGeojson(pts: ImagePoint[], metersPerPixel: number): GeoJSONGeometry {
  const originLon = 106.826, originLat = -6.175;
  const degLat = 1 / 111320, degLon = degLat / Math.abs(Math.cos(originLat * Math.PI / 180));
  const ring = pts.map(([px, py]) => [
    Number((originLon + px * metersPerPixel * degLon).toFixed(7)),
    Number((originLat - py * metersPerPixel * degLat).toFixed(7)),
  ]);
  ring.push(ring[0]);
  return { type: 'Polygon', coordinates: [ring] };
}

export async function detectImageInBrowser(file: File, metersPerPixel: number): Promise<UploadDigitizeResponse> {
  const imageUrl = URL.createObjectURL(file);
  try {
    const scan = await readScan(imageUrl);
    const rings = detectScan(scan.data, scan.w, scan.h).map((c) => toOriginal(c.points, scan)).filter(usableAutoRing);
    for (let i = 0; i < rings.length; i++) {
      rings[i] = simplifyDetectedRing(rings[i], rings.filter((_, j) => i !== j));
    }
    const detected: DetectedObjectItem[] = rings.map((points, idx) => {
      const area = computePixelArea(points);
      return {
        id: idx + 1, index: idx + 1, object_type: 'land_parcel', confidence_score: 0.94,
        pixel_points: points, pixel_area: area,
        area_sqm: Number((area * metersPerPixel ** 2).toFixed(2)),
        perimeter_m: Number((perimeter(points) * metersPerPixel).toFixed(2)),
        geojson: pixelsToGeojson(points, metersPerPixel), validation_status: 'ready',
      };
    });
    return {
      file_id: 1, job_id: 1, job_code: 'BROWSER-LOCAL', original_filename: file.name,
      total_pages: 1, selected_page: 1, source_mode: 'browser_canvas',
      image_width: scan.originalWidth, image_height: scan.originalHeight,
      original_image_url: imageUrl, overlay_image_url: imageUrl, detected_objects: detected,
    };
  } catch (error) {
    URL.revokeObjectURL(imageUrl);
    throw error;
  }
}
