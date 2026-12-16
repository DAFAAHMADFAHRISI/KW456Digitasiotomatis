import { alignDetectedBorders, perimeter, removeRepairDoglegs, restoreCorners, simplifyAutoContour } from './autoParcelGeometry';
import { bounds, closestEdge, computePixelArea, type ImagePoint } from './digitizingGeometry';
import { bridgeDashes, closeMask, components, prepareParcelMasks, squareMorph, traceContour, unionMasks } from './parcelMasks';
import type { PhotoScan } from './photoEnhancement';
import { createSnapGeometryCheck, createSnapIndex } from './polygonSnapping';

interface Candidate { points: ImagePoint[]; score: number; coverage: number; pixelArea: number }
export interface PhotoDetection {
  rings: ImagePoint[][];
  support: number[];
}

function contains(ring: ImagePoint[], [x, y]: ImagePoint) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

function support(ring: ImagePoint[], evidence: Uint8Array, w: number, radius = 0) {
  const h = evidence.length / w;
  const edges = ring.map(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length], len = Math.hypot(bx - ax, by - ay);
    const nx = (ay - by) / len, ny = (bx - ax) / len;
    const n = Math.max(5, Math.ceil(len));
    let hits = 0, run = 0, longestGap = 0;
    for (let j = 0; j < n; j++) {
      const t = (j + 0.5) / n;
      let found = false;
      for (let d = -radius; d <= radius && !found; d++) {
        const x = Math.round(ax + (bx - ax) * t + nx * d), y = Math.round(ay + (by - ay) * t + ny * d);
        found = x >= 0 && x < w && y >= 0 && y < h && evidence[y * w + x] !== 0;
      }
      if (found) {
        hits++;
        run = 0;
      } else longestGap = Math.max(longestGap, ++run);
    }
    return { fraction: hits / n, len, gap: longestGap * len / n };
  });
  const total = perimeter(ring);
  const supportedLength = (minSpan: number) => edges.filter(({ len, fraction }) => len >= minSpan && fraction >= 0.72)
    .reduce((sum, { len }) => sum + len, 0) / total;
  const corners = ring.filter(([x, y], i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length];
    const ux = x - a[0], uy = y - a[1], vx = b[0] - x, vy = b[1] - y;
    return Math.min(edges[i].len, edges[(i + ring.length - 1) % ring.length].len) >= Math.max(7, total * 0.08) &&
      Math.atan2(Math.abs(ux * vy - uy * vx), ux * vx + uy * vy) >= Math.PI / 5;
  }).length;
  return { mean: edges.reduce((a, edge) => a + edge.fraction * edge.len, 0) / total,
    min: Math.min(...edges.filter(({ len }) => len >= 5).map(({ fraction }) => fraction), 1),
    parcelShape: supportedLength(Math.max(12, total * 0.055)) >= 0.60 &&
      (corners >= 2 || supportedLength(Math.max(14, total * 0.12)) >= 0.45),
    gap: Math.max(...edges.map(({ gap }) => gap)) };
}

function toOriginal([x, y]: ImagePoint, { w, h, originalWidth, originalHeight }: PhotoScan): ImagePoint {
  const up = (v: number, from: number, to: number) => Math.max(0, Math.min(to - 1, (v + 0.5) * to / from - 0.5));
  return [up(x, w, originalWidth), up(y, h, originalHeight)];
}

export function createParcelDetector(scan: PhotoScan, originalData = scan.data) {
  const { data, w, h } = scan;
  const size = w * h, short = Math.min(w, h);
  const { highlight, ink } = prepareParcelMasks(data, w, h, originalData);
  const barrier = unionMasks(ink, highlight);
  const hasHighlight = highlight.some(Boolean);
  const band = Math.max(3, Math.min(8, Math.round(short * 0.012)));
  const near = squareMorph(barrier, w, h, Math.max(2, Math.floor(band / 2)), true);
  const yellowNear = hasHighlight ? squareMorph(highlight, w, h, band, true) : highlight;
  const maxGap = Math.max(7, Math.min(18, Math.round(short * 0.04)));
  let extracted: Candidate[] | undefined;

  function extractFaces() {
    const candidates: Candidate[] = [];

    function inspect(mask: Uint8Array, repairedPass: boolean) {
      for (const part of components(mask, w, h, 0, (count, cw, ch, edge) => !edge && count >= 45 && count <= size * 0.92 && cw >= 7 && ch >= 7)) {
        const pad = 3, cw = part.width + pad * 2, ch = part.height + pad * 2;
        const crop = new Uint8Array(cw * ch);
        for (let y = 0; y < part.height; y++) crop.set(part.mask.subarray(y * part.width, (y + 1) * part.width), (y + pad) * cw + pad);
        const smooth = closeMask(crop, cw, ch, 2);
        const raw = traceContour(smooth, cw).map(([x, y]): ImagePoint => [x + part.minX - pad, y + part.minY - pad]);
        const geometry = simplifyAutoContour(raw);
        if (!geometry) continue;
        const { ring, epsilon } = geometry;
        // Fit all faces back to the centre of the same original-width stroke.
        // Use yellow as the guide only when most of this face is highlighted.
        const guided = hasHighlight && support(ring, yellowNear, w).mean >= 0.68;
        const fitMask = guided ? highlight : ink;
        const fitted = restoreCorners(ring, fitMask, w, h, epsilon, band, near, guided ? undefined : data);
        const initialSupport = support(fitted, barrier, w, 2);
        const cleaned = repairedPass && initialSupport.parcelShape && initialSupport.gap >= 4
          ? removeRepairDoglegs(fitted, band, maxGap) : fitted;
        const points = cleaned !== fitted ? restoreCorners(cleaned, fitMask, w, h, epsilon, band, near, guided ? undefined : data) : fitted;
        const pixelArea = computePixelArea(points);
        if (pixelArea < 45) continue;
        // Check the centreline against real ink in a narrow normal band. Wide
        // dilation (used for fitting only) can connect unrelated text and gaps.
        const visible = points === fitted ? initialSupport : support(points, barrier, w, 2);
        if (visible.mean < (repairedPass ? 0.88 : 0.85) || visible.min < 0.60 || visible.gap > maxGap + 2 ||
            !visible.parcelShape || part.pixels / pixelArea < 0.42 ||
            points.some(([x, y]) => x <= 0 || y <= 0 || x >= w - 1 || y >= h - 1)) continue;
        const yellow = hasHighlight ? support(points, yellowNear, w).mean : 0;
        candidates.push({ points, pixelArea, coverage: visible.mean,
          score: visible.mean + visible.min * 0.25 + yellow * 0.35 - Number(repairedPass) * 0.06 });
      }
    }

    inspect(barrier, false);
    // Try local closing and directional bridges only when they add to the mask.
    // Support is always checked against pre-repair pixels, never the bridges.
    const repaired = closeMask(bridgeDashes(barrier, w, h, maxGap), w, h, 1);
    if (repaired.some((value, i) => value && !barrier[i])) inspect(repaired, true);
    return candidates;
  }

  function detect(seed?: ImagePoint, existing: ImagePoint[][] = []): PhotoDetection {
    extracted ??= extractFaces();
    const minArea = Math.max(85, size * 0.00045);
    const candidates = extracted.filter(({ pixelArea }) => pixelArea >= (seed ? 45 : minArea));
    // Prefer supported faces bounded by internal separators over an enclosing
    // face. Resolve remaining conflicts by confidence and reject real overlap.
    const enclosures = new Set(candidates.filter((outer) => candidates.some((inner) =>
      inner.pixelArea < 0.89 * outer.pixelArea &&
      inner.points.every((p) => contains(outer.points, p) || closestEdge(outer.points, p)!.distance <= 3))));
    candidates.sort((a, b) => Number(enclosures.has(a)) - Number(enclosures.has(b)) || b.score - a.score);
    const accepted: Candidate[] = [];
    const working = ([x, y]: ImagePoint): ImagePoint => [
      (x + 0.5) * w / scan.originalWidth - 0.5,
      (y + 0.5) * h / scan.originalHeight - 0.5,
    ];
    const originalNeighbors = createSnapIndex(existing.map((pixel_points, id) => ({ id, pixel_points })));
    const workingExisting = existing.map((ring) => ring.map(working));
    for (const candidate of candidates) {
      const ring = candidate.points;
      // A click inside an unsplit outline cannot override other supported
      // faces that demonstrate it is a merged result.
      if (seed && (enclosures.has(candidate) || !contains(ring, seed))) continue;
      const neighbors = [...workingExisting, ...accepted.map(({ points }) => points)];
      const index = createSnapIndex(neighbors.map((pixel_points, id) => ({ id, pixel_points })));
      const points = neighbors.length ? alignDetectedBorders(ring, index, barrier, w) : ring;
      if (support(points, barrier, w, 2).mean < 0.85 || !createSnapGeometryCheck(index, [], null)(points) ||
          (existing.length && !createSnapGeometryCheck(originalNeighbors, [], null)(points.map((p) => toOriginal(p, scan))))) {
        continue;
      }
      accepted.push({ ...candidate, points });
      if (seed) break;
    }

    if (!seed) accepted.sort((a, b) => {
      const [ax, ay] = bounds(a.points), [bx, by] = bounds(b.points);
      return ax - bx || ay - by;
    });
    return {
      rings: accepted.map(({ points }) => points.map((p) => toOriginal(p, scan))),
      support: accepted.map(({ coverage }) => coverage),
    };
  }

  return (point?: ImagePoint, existing?: ImagePoint[][]) => detect(point && [
    (point[0] + 0.5) * w / scan.originalWidth - 0.5,
    (point[1] + 0.5) * h / scan.originalHeight - 0.5,
  ], existing);
}
