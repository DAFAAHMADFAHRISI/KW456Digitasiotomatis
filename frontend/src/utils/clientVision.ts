import type {
  DetectedObjectItem,
  GeoJSONGeometry,
  UploadDigitizeResponse,
} from "../types/geospatial";

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 30; // OpenCV scale [0..180]
    if (h < 0) h += 180;
  }
  const s = max === 0 ? 0 : (d / max) * 255;
  const v = max * 255;
  return [h, s, v];
}

function dilateMask(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number
): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let hit = 0;
      for (let yy = y0; yy <= y1 && !hit; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (src[row + xx]) {
            hit = 1;
            break;
          }
        }
      }
      out[y * w + x] = hit;
    }
  }
  return out;
}

function erodeMask(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number
): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let all = 1;
      for (let yy = y0; yy <= y1 && all; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (!src[row + xx]) {
            all = 0;
            break;
          }
        }
      }
      out[y * w + x] = all;
    }
  }
  return out;
}

function douglasPeucker(
  pts: [number, number][],
  eps: number
): [number, number][] {
  if (pts.length <= 2) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const dx = last[0] - first[0];
  const dy = last[1] - first[1];
  const len = Math.hypot(dx, dy) || 1;

  let maxDist = -1;
  let index = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const dist =
      Math.abs(dy * pts[i][0] - dx * pts[i][1] + last[0] * first[1] - last[1] * first[0]) /
      len;
    if (dist > maxDist) {
      maxDist = dist;
      index = i;
    }
  }
  if (maxDist > eps) {
    const left = douglasPeucker(pts.slice(0, index + 1), eps);
    const right = douglasPeucker(pts.slice(index), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function polygonArea(pts: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

function polygonPerimeter(pts: [number, number][]): number {
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    p += Math.hypot(x2 - x1, y2 - y1);
  }
  return p;
}

function traceOuterBoundary(
  compMask: Uint8Array,
  w: number,
  h: number
): [number, number][] {
  // Find topmost-leftmost pixel
  let startX = -1;
  let startY = -1;
  for (let y = 0; y < h && startY === -1; y++) {
    for (let x = 0; x < w; x++) {
      if (compMask[y * w + x]) {
        startX = x;
        startY = y;
        break;
      }
    }
  }
  if (startX === -1) return [];

  // Moore-Neighbor boundary tracing
  const dirs: [number, number][] = [
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
  ];
  const boundary: [number, number][] = [];
  let cx = startX;
  let cy = startY;
  let dir = 0;
  const maxSteps = w * h * 2;

  for (let step = 0; step < maxSteps; step++) {
    boundary.push([cx, cy]);
    let found = false;
    const startDir = (dir + 5) % 8;
    for (let i = 0; i < 8; i++) {
      const d = (startDir + i) % 8;
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (nx >= 0 && nx < w && ny >= 0 && ny < h && compMask[ny * w + nx]) {
        cx = nx;
        cy = ny;
        dir = d;
        found = true;
        break;
      }
    }
    if (!found || (cx === startX && cy === startY && boundary.length > 4)) {
      break;
    }
  }
  return boundary;
}

function pixelsToGeojson(
  pts: [number, number][],
  metersPerPixel: number
): GeoJSONGeometry {
  const originLon = 106.826;
  const originLat = -6.175;
  const degLat = 1 / 111320;
  const degLon = 1 / (111320 * Math.abs(Math.cos((originLat * Math.PI) / 180)));
  const ring = pts.map(([px, py]) => [
    Number((originLon + px * metersPerPixel * degLon).toFixed(7)),
    Number((originLat - py * metersPerPixel * degLat).toFixed(7)),
  ]);
  if (ring.length > 0) ring.push(ring[0]);
  return { type: "Polygon", coordinates: [ring] };
}

export async function detectImageInBrowser(
  file: File,
  metersPerPixel: number
): Promise<UploadDigitizeResponse> {
  const imageUrl = URL.createObjectURL(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Gagal membaca file gambar."));
    el.src = imageUrl;
  });

  const origW = img.naturalWidth;
  const origH = img.naturalHeight;

  // Downscale for fast browser processing while preserving exact scaling back
  const maxDim = 900;
  const scale = Math.min(1, maxDim / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const imgArea = w * h;
  const stages: [number, number, number][] = [
    [38, 110, Math.max(1, Math.round(Math.min(w, h) * 0.004))],
    [24, 120, Math.max(2, Math.round(Math.min(w, h) * 0.007))],
  ];

  const detected: DetectedObjectItem[] = [];

  for (const [sMin, vMin, rad] of stages) {
    const yellowMask = new Uint8Array(w * h);
    const vividMask = new Uint8Array(w * h);
    let yellowCount = 0;

    for (let i = 0; i < w * h; i++) {
      const [hh, ss, vv] = rgbToHsv(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      if (hh >= 15 && hh <= 45 && ss >= sMin && vv >= vMin) {
        yellowMask[i] = 1;
        yellowCount++;
        if (ss >= 75 && vv >= 130) vividMask[i] = 1;
      }
    }
    if (yellowCount < imgArea * 0.001) continue;

    const closed = erodeMask(dilateMask(yellowMask, w, h, rad), w, h, rad);

    // Connected components on closed mask
    const visited = new Uint8Array(w * h);
    const candidates: { pts: [number, number][]; area: number; score: number }[] = [];

    for (let start = 0; start < w * h; start++) {
      if (!closed[start] || visited[start]) continue;
      const queue = [start];
      visited[start] = 1;
      const compPixels: number[] = [];
      let minX = w, minY = h, maxX = 0, maxY = 0;

      for (let q = 0; q < queue.length; q++) {
        const idx = queue[q];
        compPixels.push(idx);
        const x = idx % w;
        const y = (idx - x) / w;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        const neighbors = [idx - 1, idx + 1, idx - w, idx + w];
        for (const n of neighbors) {
          if (n >= 0 && n < w * h && closed[n] && !visited[n]) {
            const nx = n % w;
            if (Math.abs(nx - x) <= 1) {
              visited[n] = 1;
              queue.push(n);
            }
          }
        }
      }

      const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
      if (bboxArea < imgArea * 0.02 || bboxArea > imgArea * 0.92) continue;

      const compMask = new Uint8Array(w * h);
      let vividHits = 0;
      for (const p of compPixels) {
        compMask[p] = 1;
        if (vividMask[p]) vividHits++;
      }

      const rawBoundary = traceOuterBoundary(compMask, w, h);
      if (rawBoundary.length < 12) continue;

      const peri = polygonPerimeter(rawBoundary);
      const simplified = douglasPeucker(rawBoundary, Math.max(3, peri * 0.01));
      if (simplified.length < 3) continue;

      const polyArea = polygonArea(simplified);
      if (polyArea < imgArea * 0.02) continue;

      const hollowFactor = Math.max(0.25, 1.15 - compPixels.length / Math.max(1, polyArea));
      const vividRatio = vividHits / Math.max(1, compPixels.length);
      const score = vividRatio * 100 * hollowFactor * Math.pow(polyArea / imgArea, 0.25);

      const scaledPts: [number, number][] = simplified.map(([x, y]) => [
        Math.round(x / scale),
        Math.round(y / scale),
      ]);
      candidates.push({ pts: scaledPts, area: polyArea / (scale * scale), score });
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score);
      candidates.slice(0, 5).forEach((c, idx) => {
        const periPx = polygonPerimeter(c.pts);
        detected.push({
          id: idx + 1,
          index: idx + 1,
          object_type: "land_parcel",
          confidence_score: 0.94,
          pixel_points: c.pts,
          pixel_area: Math.round(c.area),
          area_sqm: Number((c.area * metersPerPixel * metersPerPixel).toFixed(2)),
          perimeter_m: Number((periPx * metersPerPixel).toFixed(2)),
          geojson: pixelsToGeojson(c.pts, metersPerPixel),
          validation_status: "ready",
        });
      });
      break;
    }
  }

  return {
    file_id: 1,
    job_id: 1,
    job_code: "BROWSER-LOCAL",
    original_filename: file.name,
    total_pages: 1,
    selected_page: 1,
    source_mode: "browser_canvas",
    image_width: origW,
    image_height: origH,
    original_image_url: imageUrl,
    overlay_image_url: imageUrl,
    detected_objects: detected,
  };
}
