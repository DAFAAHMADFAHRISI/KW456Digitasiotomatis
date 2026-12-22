import { alignDetectedBorders, coarseAutoContours, perimeter, rasterStrokeSignal, reconcileDetectedBorder, removeRepairDoglegs, restoreCorners, simplifyAutoContour, strokeStrength, type StrokeSignal } from './autoParcelGeometry';
import { bounds, closestEdge, computePixelArea, isDuplicateParcel, isPolygonValid, openRing, signedPixelArea, type ImagePoint } from './digitizingGeometry';
import { bridgeDashes, closeMask, components, prepareParcelMasks, squareMorph, traceContour, unionMasks, type InkMode } from './parcelMasks';
import type { PhotoScan } from './photoEnhancement';
import { createSnapGeometryCheck, createSnapIndex } from './polygonSnapping';

interface Candidate { points: ImagePoint[]; score: number; coverage: number; pixelArea: number }
export type PickFailure = 'outside' | 'duplicate' | 'overlap' | 'invalid' | 'weak-boundary' | 'open-boundary';
type PickStage = 'standard' | 'wide' | 'local' | 'gap-repair' | 'multiscale' | 'segment-linking';
interface PickAttempt {
  stage: PickStage;
  ms: number;
  closed: number;
  leaks: number;
  tooSmall: number;
  invalid: number;
  weak: number;
  seedMismatch: number;
  overlap: number;
  duplicate: number;
  accepted: number;
}
export interface PhotoDetection {
  rings: ImagePoint[][];
  support: number[];
  failure?: PickFailure;
  attempts?: PickAttempt[];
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
  const turns = ring.map(([x, y], i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length];
    const ux = x - a[0], uy = y - a[1], vx = b[0] - x, vy = b[1] - y;
    return { angle: Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy),
      span: Math.min(edges[i].len, edges[(i + ring.length - 1) % ring.length].len) };
  });
  const corners = turns.filter(({ angle, span }) => span >= Math.max(7, total * 0.08) && Math.abs(angle) >= Math.PI / 5).length;
  const significant = turns.filter(({ span, angle }) => span >= 12 && Math.abs(angle) >= Math.PI / 5);
  return { mean: edges.reduce((a, edge) => a + edge.fraction * edge.len, 0) / total,
    min: Math.min(...edges.filter(({ len }) => len >= 5).map(({ fraction }) => fraction), 1),
    // Without distinct corners, require long sides to explain most of the
    // perimeter. Two straight sides alone can belong to a rounded digit.
    parcelShape: supportedLength(Math.max(12, total * 0.055)) >= 0.60 &&
      (corners >= 2 || supportedLength(Math.max(14, total * 0.12)) >= 0.75),
    complexShape: significant.some(({ angle }) => angle < 0) && significant.filter(({ angle }) => angle > 0).length >= 3 &&
      supportedLength(12) >= 0.8,
    gap: Math.max(...edges.map(({ gap }) => gap)) };
}

export function createParcelDetector(scan: PhotoScan, originalData = scan.data, sourceSignal?: StrokeSignal) {
  const detect = createMaskDetector(scan, originalData, sourceSignal, 'standard');
  let detectWideInk: typeof detect | undefined;
  return (point?: ImagePoint, existing: ImagePoint[][] = [], trace = false): PhotoDetection => {
    if (!point) {
      const result = detect(undefined, existing);
      if (result.rings.length) return result;
      detectWideInk ??= createMaskDetector(scan, originalData, sourceSignal, 'wide');
      return detectWideInk(undefined, existing);
    }
    if (!point.every(Number.isFinite) || point[0] < 0 || point[1] < 0 ||
        point[0] >= scan.originalWidth || point[1] >= scan.originalHeight) {
      return { rings: [], support: [], failure: 'outside' };
    }

    const attempts: PickAttempt[] = [];
    function attempt(stage: PickStage, run: (metrics: PickAttempt) => PhotoDetection) {
      const started = performance.now();
      const metrics: PickAttempt = { stage, ms: 0, closed: 0, leaks: 0, tooSmall: 0, invalid: 0, weak: 0,
        seedMismatch: 0, overlap: 0, duplicate: 0, accepted: 0 };
      const result = run(metrics);
      metrics.ms = performance.now() - started;
      metrics.accepted = result.rings.length;
      attempts.push(metrics);
      return trace ? { ...result, attempts } : result;
    }
    const standard = attempt('standard', (metrics) => detect(point, existing, metrics));
    if (standard.rings.length) return standard;
    // Only an interior click well away from an existing edge is conclusive.
    // This preserves the opportunity to recover a narrow adjacent parcel.
    const scale = Math.max(scan.originalWidth / scan.w, scan.originalHeight / scan.h);
    if (attempts[0].duplicate && existing.some((ring) => contains(ring, point) && closestEdge(ring, point)!.distance > 4 * scale)) {
      return { ...standard, failure: 'duplicate' };
    }
    const wideDetector = detectWideInk;
    if (wideDetector) {
      const wide = attempt('wide', (metrics) => wideDetector(point, existing, metrics));
      if (wide.rings.length) return wide;
    }

    const short = Math.min(scan.w, scan.h);
    const radius = Math.max(100, Math.ceil(short * 0.54));
    const x = point[0] * scan.w / scan.originalWidth, y = point[1] * scan.h / scan.originalHeight;
    const left = Math.max(0, Math.floor(x - radius)), top = Math.max(0, Math.floor(y - radius));
    const right = Math.min(scan.w, Math.ceil(x + radius)), bottom = Math.min(scan.h, Math.ceil(y + radius));
    const crop: RasterWindow = { left, top, width: right - left, height: bottom - top };
    const fullWindow = left === 0 && top === 0 && right === scan.w && bottom === scan.h;
    let localDetector: typeof detect;
    const local = attempt('local', (metrics) => {
      localDetector = createMaskDetector(scan, originalData, sourceSignal, 'local', fullWindow ? undefined : crop);
      return localDetector(point, existing, metrics);
    });
    if (local.rings.length) return local;
    const repair = attempt('gap-repair', (metrics) => {
      const recover = fullWindow ? localDetector : createMaskDetector(scan, originalData, sourceSignal, 'local');
      return recover(point, existing, metrics, !fullWindow);
    });
    if (repair.rings.length) return repair;
    let multiscale: typeof detect;
    const multi = attempt('multiscale', (metrics) => {
      multiscale = createMaskDetector(scan, originalData, sourceSignal, 'multiscale');
      return multiscale(point, existing, metrics);
    });
    if (multi.rings.length) return multi;
    const linked = attempt('segment-linking', (metrics) => multiscale(point, existing, metrics));
    if (linked.rings.length) return linked;
    const has = (key: 'duplicate' | 'overlap' | 'weak' | 'invalid' | 'tooSmall') => attempts.some((entry) => entry[key]);
    const failure = has('overlap') ? 'overlap' : has('duplicate') ? 'duplicate' : has('weak') ? 'weak-boundary' :
      has('invalid') || has('tooSmall') ? 'invalid' : 'open-boundary';
    return { ...linked, failure };
  };
}

interface RasterWindow { left: number; top: number; width: number; height: number }

function createMaskDetector(scan: PhotoScan, originalData: Uint8ClampedArray, sourceSignal: StrokeSignal | undefined,
  mode: InkMode, crop?: RasterWindow) {
  const { left = 0, top = 0, width: w = scan.w, height: h = scan.h } = crop ?? {};
  function windowData(data: Uint8ClampedArray) {
    if (!crop) return data;
    const window = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const offset = ((top + y) * scan.w + left) * 4;
      window.set(data.subarray(offset, offset + w * 4), y * w * 4);
    }
    return window;
  }
  const original = windowData(originalData);
  const data = scan.data === originalData ? original : windowData(scan.data);
  const scaleX = scan.originalWidth / scan.w, scaleY = scan.originalHeight / scan.h;
  // Raster samples are indexed by pixel centre; editor image coordinates start
  // at the outer pixel edge (the origin of the SVG viewBox and HTML image).
  const toImage = ([x, y]: ImagePoint): ImagePoint => [(left + x + 0.5) * scaleX, (top + y + 0.5) * scaleY];
  const toRaster = ([x, y]: ImagePoint): ImagePoint => [x / scaleX - 0.5 - left, y / scaleY - 0.5 - top];
  const signal: StrokeSignal = sourceSignal ? (x, y, highlighted) =>
    sourceSignal((left + x + 0.5) * scaleX - 0.5, (top + y + 0.5) * scaleY - 0.5, highlighted) : rasterStrokeSignal((x, y, highlighted) => {
    const i = (y * w + x) * 4;
    return strokeStrength(original[i], original[i + 1], original[i + 2], highlighted);
  }, w, h);
  const grid = sourceSignal ? {
    scaleX, scaleY, offsetX: (left + 0.5) * scaleX - 0.5, offsetY: (top + 0.5) * scaleY - 0.5,
    width: scan.originalWidth, height: scan.originalHeight, read: sourceSignal,
  } : { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0, width: w, height: h, read: signal };
  const size = w * h, short = Math.min(scan.w, scan.h);
  const recovery = mode === 'local' || mode === 'multiscale';
  const { highlight, ink } = prepareParcelMasks(data, w, h, original, mode, short);
  const barrier = unionMasks(ink, highlight);
  const hasHighlight = highlight.some(Boolean);
  const band = Math.max(3, Math.min(8, Math.round(short * 0.012))) + (mode === 'multiscale' ? 3 : 0);
  const near = squareMorph(barrier, w, h, mode === 'multiscale' ? band : Math.max(2, Math.floor(band / 2)), true);
  const yellowNear = hasHighlight ? squareMorph(highlight, w, h, band, true) : highlight;
  const maxGap = Math.max(7, Math.min(18, Math.round(short * 0.04)));
  const gapLimit = recovery ? Math.max(4, Math.min(10, Math.round(short * 0.022))) : maxGap;
  let extracted: Candidate[] | undefined;
  type ContourOutcome = 'closed' | 'invalid' | 'weak' | 'tooSmall';
  const standardOutcomes: { box: ReturnType<typeof bounds>; status: ContourOutcome }[] = [];
  let repaired: Uint8Array | undefined;
  let linked: Uint8Array | undefined;

  function extractFaces(seed?: ImagePoint, metrics?: PickAttempt, inspectExpandedWindow = false) {
    const candidates: Candidate[] = [];

    function inspect(mask: Uint8Array, repairedPass: boolean) {
      const seeded = recovery ? seed : undefined;
      for (const part of components(mask, w, h, 0, (count, cw, ch, edge) => {
        if (edge || count > size * (recovery ? 0.98 : 0.92)) {
          if (seeded && metrics) metrics.leaks++;
          return false;
        }
        const validSize = count >= 45 && cw >= 7 && ch >= 7;
        if (seeded && metrics && !validSize) metrics.tooSmall++;
        return validSize;
      }, seeded)) {
        if (seed && (seed[0] < part.minX - 1 || seed[0] > part.maxX + 1 || seed[1] < part.minY - 1 || seed[1] > part.maxY + 1)) continue;
        function record(status: ContourOutcome) {
          if (metrics) metrics[status]++;
          else standardOutcomes.push({ status, box: [part.minX, part.minY, part.maxX, part.maxY] });
        }
        record('closed');
        const pad = 3, cw = part.width + pad * 2, ch = part.height + pad * 2;
        const crop = new Uint8Array(cw * ch);
        for (let y = 0; y < part.height; y++) crop.set(part.mask.subarray(y * part.width, (y + 1) * part.width), (y + pad) * cw + pad);
        const smooth = closeMask(crop, cw, ch, 2);
        const raw = traceContour(smooth, cw).map(([x, y]): ImagePoint => [x + part.minX - pad, y + part.minY - pad]);
        const geometry = simplifyAutoContour(raw);
        if (!geometry) { record('invalid'); continue; }
        const { ring, epsilon } = geometry;
        // Refining a curved outline can make isolated chords look straighter;
        // require evidence of a parcel on the contour as well as on the fit.
        const initialShape = support(ring, near, w);
        if (!recovery && !initialShape.parcelShape) {
          record('weak');
          continue;
        }
        // Fit all faces back to the centre of the same original-width stroke.
        // Use yellow as the guide only when most of this face is highlighted.
        const guided = hasHighlight && support(ring, yellowNear, w).mean >= 0.68;
        const fitMask = guided ? highlight : ink;
        let fitted = restoreCorners(ring, fitMask, w, h, epsilon, band, near, signal, guided, grid);
        if (fitted.some((p, i) => Math.hypot(p[0] - fitted[(i + 1) % fitted.length][0], p[1] - fitted[(i + 1) % fitted.length][1]) < 24)) {
          for (const seed of coarseAutoContours(raw, epsilon, fitted.length)) {
            const refined = restoreCorners(seed, fitMask, w, h, epsilon, band, near, signal, guided, grid, true);
            const evidence = support(refined, barrier, w, 1);
            const outside = fitted.some((p) => closestEdge(refined, p)!.distance > band * 1.5);
            if (refined !== seed && !outside && (!recovery || evidence.parcelShape || evidence.complexShape) &&
                evidence.min >= 0.85 && evidence.mean >= 0.93 && evidence.gap <= 5) {
              fitted = refined;
              break;
            }
          }
        }
        const initialSupport = support(fitted, barrier, w, 2);
        const cleaned = repairedPass && initialSupport.parcelShape && initialSupport.gap >= 4
          ? removeRepairDoglegs(fitted, band, gapLimit) : fitted;
        const points = cleaned !== fitted ? restoreCorners(cleaned, fitMask, w, h, epsilon, band, near, signal, guided, grid) : fitted;
        const pixelArea = computePixelArea(points);
        if (pixelArea < 45) { record('tooSmall'); continue; }
        // Check the centreline against real ink in a narrow normal band. Wide
        // dilation (used for fitting only) can connect unrelated text and gaps.
        const visible = points === fitted ? initialSupport : support(points, barrier, w, 2);
        const complexShape = recovery && visible.complexShape && visible.mean >= 0.93 && visible.min >= 0.74;
        if (visible.mean < (recovery ? 0.90 : repairedPass ? 0.88 : 0.85) ||
            visible.min < (recovery ? 0.68 : 0.60) || visible.gap > gapLimit + 2 ||
            (!visible.parcelShape && !complexShape) ||
            (recovery && !initialShape.parcelShape && !initialShape.complexShape && !complexShape) ||
            part.pixels / pixelArea < 0.42 ||
            points.some(([x, y]) => x <= 0 || y <= 0 || x >= w - 1 || y >= h - 1)) {
          record('weak');
          continue;
        }
        const yellow = hasHighlight ? support(points, yellowNear, w).mean : 0;
        candidates.push({ points, pixelArea, coverage: visible.mean,
          score: visible.mean + visible.min * 0.25 + yellow * 0.35 - Number(repairedPass) * 0.06 });
      }
    }

    if (metrics?.stage !== 'segment-linking' && (metrics?.stage !== 'gap-repair' || inspectExpandedWindow)) inspect(barrier, false);
    // Try local closing and directional bridges only when they add to the mask.
    // Support is always checked against pre-repair pixels, never the bridges.
    if (!recovery) {
      repaired ??= closeMask(bridgeDashes(barrier, w, h, gapLimit), w, h, 1);
      if (repaired.some((value, i) => value && !barrier[i])) inspect(repaired, true);
    } else if (metrics?.stage === 'gap-repair' || metrics?.stage === 'segment-linking') {
      linked ??= bridgeDashes(barrier, w, h, gapLimit, metrics.stage === 'segment-linking');
      inspect(linked, true);
    }
    return candidates;
  }

  function detect(seed?: ImagePoint, existing: ImagePoint[][] = [], metrics?: PickAttempt, inspectExpandedWindow = false): PhotoDetection {
    const faces = recovery ? extractFaces(seed, metrics, inspectExpandedWindow) : (extracted ??= extractFaces());
    if (!recovery && metrics && seed) {
      for (const { box: [l, t, r, b], status } of standardOutcomes) {
        if (seed[0] >= l && seed[0] <= r && seed[1] >= t && seed[1] <= b) metrics[status]++;
      }
    }
    const minArea = Math.max(85, size * 0.00045);
    const candidates = faces.filter(({ pixelArea }) => pixelArea >= (seed ? 45 : minArea));
    // Prefer supported faces bounded by internal separators over an enclosing
    // face. Resolve remaining conflicts by confidence and reject real overlap.
    const enclosures = new Set(candidates.filter((outer) => candidates.some((inner) =>
      inner.pixelArea < 0.89 * outer.pixelArea &&
      inner.points.every((p) => contains(outer.points, p) || closestEdge(outer.points, p)!.distance <= 3))));
    candidates.sort((a, b) => Number(enclosures.has(a)) - Number(enclosures.has(b)) || b.score - a.score);
    const accepted: Candidate[] = [];
    const originalNeighbors = createSnapIndex(existing.map((pixel_points, id) => ({ id, pixel_points })));
    const fixedVertices = new Map<ImagePoint, ImagePoint>();
    const workingExisting = existing.map((input) => {
      const ring = openRing(input);
      const oriented = signedPixelArea(ring) < 0 ? [...ring].reverse() : ring;
      return oriented.map((original) => {
        const point = toRaster(original);
        fixedVertices.set(point, original);
        return point;
      });
    });
    const toSource = (point: ImagePoint) => fixedVertices.get(point) ?? toImage(point);
    const supported = (points: ImagePoint[]) => {
      const evidence = support(points, barrier, w, 2);
      return evidence.mean >= (recovery ? 0.90 : 0.85) && evidence.min >= (recovery ? 0.68 : 0.60) && evidence.gap <= gapLimit + 2;
    };
    for (const candidate of candidates) {
      const ring = candidate.points;
      // A click inside an unsplit outline cannot override other supported
      // faces that demonstrate it is a merged result.
      if (seed && (enclosures.has(candidate) || !contains(ring, seed))) {
        if (metrics) metrics.seedMismatch++;
        continue;
      }
      if (seed && workingExisting.some((other) => isDuplicateParcel(ring, other))) {
        if (metrics) metrics.duplicate++;
        continue;
      }
      const neighbors = [...workingExisting, ...accepted.map(({ points }) => points)];
      const index = createSnapIndex(neighbors.map((pixel_points, id) => ({ id, pixel_points })));
      const joint = !seed && !existing.length && accepted.length ? reconcileDetectedBorder(ring, neighbors, index, barrier, w, supported) : null;
      if (joint) {
        const neighbor = accepted[joint.id];
        accepted[joint.id] = { ...neighbor, points: joint.second };
        accepted.push({ ...candidate, points: joint.first });
        continue;
      }
      const points = neighbors.length ? alignDetectedBorders(ring, index, barrier, w, supported, Boolean(seed)) : ring;
      if (!isPolygonValid(points)) { if (metrics) metrics.invalid++; continue; }
      if (!supported(points)) { if (metrics) metrics.weak++; continue; }
      if (seed && !contains(points, seed)) { if (metrics) metrics.seedMismatch++; continue; }
      if (!createSnapGeometryCheck(index, [], null)(points) ||
          (existing.length && !createSnapGeometryCheck(originalNeighbors, [], null)(points.map(toSource)))) {
        if (metrics) metrics.overlap++;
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
      rings: accepted.map(({ points }) => points.map(toSource)),
      support: accepted.map(({ coverage }) => coverage),
    };
  }

  return (point?: ImagePoint, existing?: ImagePoint[][], metrics?: PickAttempt, inspectExpandedWindow?: boolean) =>
    detect(point && toRaster(point), existing, metrics, inspectExpandedWindow);
}
