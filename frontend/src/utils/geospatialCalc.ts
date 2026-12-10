import type { AreaDiffResult } from "../types/geospatial";

/**
 * Compute polygon area in square pixels (px²) using the shoelace formula.
 */
export function computePixelArea(pts: [number, number][]): number {
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

/**
 * Compute Euclidean length in pixels for each closed-polygon edge.
 */
export function computeEdgePixelLengths(pts: [number, number][]): number[] {
  if (pts.length < 2) return [];
  const lengths: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    lengths.push(Math.hypot(x2 - x1, y2 - y1));
  }
  return lengths;
}

/**
 * Compute scale factor (meters per pixel) from official area (m²) and pixel area (px²).
 * Returns null if inputs are not strictly positive finite numbers.
 */
export function computeMetersPerPixel(
  officialAreaM2: number,
  pixelArea: number
): number | null {
  if (
    !Number.isFinite(officialAreaM2) ||
    !Number.isFinite(pixelArea) ||
    officialAreaM2 <= 0 ||
    pixelArea <= 0
  ) {
    return null;
  }
  return Math.sqrt(officialAreaM2 / pixelArea);
}

/**
 * Convert pixel area (px²) to square meters (m²) using a scale factor.
 */
export function convertPixelAreaToM2(
  pixelArea: number,
  metersPerPixel: number
): number {
  if (
    !Number.isFinite(pixelArea) ||
    !Number.isFinite(metersPerPixel) ||
    pixelArea <= 0 ||
    metersPerPixel <= 0
  ) {
    return 0;
  }
  return pixelArea * metersPerPixel * metersPerPixel;
}

/**
 * Convert pixel length (px) to meters (m).
 */
export function convertPixelLengthToM(
  pixelLength: number,
  metersPerPixel: number
): number {
  if (
    !Number.isFinite(pixelLength) ||
    !Number.isFinite(metersPerPixel) ||
    pixelLength <= 0 ||
    metersPerPixel <= 0
  ) {
    return 0;
  }
  return pixelLength * metersPerPixel;
}

/**
 * Convert all closed-polygon edges to meters.
 */
export function computeEdgeLengthsM(
  pts: [number, number][],
  metersPerPixel: number
): number[] {
  if (pts.length < 3 || !Number.isFinite(metersPerPixel) || metersPerPixel <= 0) {
    return [];
  }
  return computeEdgePixelLengths(pts).map((pxLen) =>
    convertPixelLengthToM(pxLen, metersPerPixel)
  );
}

/**
 * Compute area difference against official document area and classify tolerance:
 * - good (green): |diff%| <= 1%
 * - warn (yellow): 1% < |diff%| <= 5%
 * - bad (red): |diff%| > 5%
 */
export function computeAreaDiff(
  areaM2: number,
  officialAreaM2: number
): AreaDiffResult {
  const diffM2 = areaM2 - officialAreaM2;
  const rawPct = officialAreaM2 > 0 ? (diffM2 / officialAreaM2) * 100 : 0;
  const diffPercent = Math.abs(rawPct) < 0.0001 ? 0 : rawPct;
  const absPct = Math.abs(diffPercent);
  const status = absPct <= 1 ? "good" : absPct <= 5 ? "warn" : "bad";
  return { diffM2, diffPercent, status };
}

/**
 * Parse a decimal string (supporting '.' or ',') and enforce strictly > 0.
 */
export function parsePositiveDecimal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\s+/g, "").replace(",", ".");
  if (!/^[+-]?\d+(\.\d+)?$/.test(normalized)) return null;
  const val = Number(normalized);
  if (!Number.isFinite(val) || val <= 0) return null;
  return val;
}

const idNumberFormat2 = new Intl.NumberFormat("id-ID", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const idNumberFormat0 = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

export function formatNumberId(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return "0,00";
  if (decimals === 2) return idNumberFormat2.format(value);
  if (decimals === 0) return idNumberFormat0.format(value);
  return new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

export function formatAreaM2(areaM2: number): string {
  return formatNumberId(areaM2, 2);
}

export function formatSignedDiffM2(diffM2: number): string {
  const safe = Math.abs(diffM2) < 0.005 ? 0 : diffM2;
  const sign = safe < 0 ? "-" : "+";
  return `${sign}${formatNumberId(Math.abs(safe), 2)}`;
}

export function formatPercentId(pct: number): string {
  const safe = Math.abs(pct) < 0.005 ? 0 : pct;
  return formatNumberId(safe, 2);
}

export function formatScaleMPerPx(scale: number, decimals = 4): string {
  return formatNumberId(scale, decimals);
}

export function formatMeter(meters: number): string {
  return formatNumberId(meters, 2);
}

export function formatPixelArea(pxArea: number): string {
  return idNumberFormat0.format(Math.round(pxArea));
}

