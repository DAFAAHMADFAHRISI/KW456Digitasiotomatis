"""PDF auto-selection of parcel map image and OpenCV black/yellow boundary detection."""

from dataclasses import dataclass
from typing import List, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np


@dataclass
class ExtractedImageResult:
    image_bytes: bytes
    width: int
    height: int
    total_pages: int
    selected_index: int
    source_mode: str  # "auto_embedded_image" | "auto_rendered_page" | "direct_image"


@dataclass
class DetectedCandidate:
    index: int
    object_type: str
    confidence_score: float
    pixel_points: List[Tuple[int, int]]
    pixel_area: float
    pixel_perimeter: float
    priority_score: float = 0.0


def extract_last_image_from_pdf(pdf_bytes: bytes) -> ExtractedImageResult:
    """
    Extract only the very last image in a PDF (last embedded image in document
    order, or render the last page if the PDF has no embedded images).
    """
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        total_pages = len(doc)
        if total_pages == 0:
            raise ValueError("PDF tidak memiliki halaman.")

        last_embedded: Tuple[int, bytes] | None = None
        for page_idx in range(total_pages):
            page = doc[page_idx]
            for img_info in page.get_images(full=True):
                xref = img_info[0]
                extracted = doc.extract_image(xref)
                raw = extracted.get("image") if extracted else None
                if raw:
                    last_embedded = (page_idx + 1, raw)

        if last_embedded is not None:
            selected_page, raw = last_embedded
            arr = np.frombuffer(raw, dtype=np.uint8)
            mat = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if mat is not None:
                ok, png_buf = cv2.imencode(".png", mat)
                if ok:
                    h, w = mat.shape[:2]
                    return ExtractedImageResult(
                        image_bytes=png_buf.tobytes(),
                        width=w,
                        height=h,
                        total_pages=total_pages,
                        selected_index=selected_page,
                        source_mode="last_embedded_image",
                    )

        last_page = doc[total_pages - 1]
        pix = last_page.get_pixmap(dpi=200)
        return ExtractedImageResult(
            image_bytes=pix.tobytes("png"),
            width=pix.width,
            height=pix.height,
            total_pages=total_pages,
            selected_index=total_pages,
            source_mode="last_rendered_page",
        )
    finally:
        doc.close()


def decode_direct_image(image_bytes: bytes) -> ExtractedImageResult:
    """Decode a direct PNG/JPG/TIFF upload into normalized PNG bytes."""
    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    mat = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if mat is None:
        raise ValueError("File gambar tidak dapat dibaca.")
    ok, png_buf = cv2.imencode(".png", mat)
    if not ok:
        raise ValueError("Gagal mengonversi gambar ke PNG.")
    h, w = mat.shape[:2]
    return ExtractedImageResult(
        image_bytes=png_buf.tobytes(),
        width=w,
        height=h,
        total_pages=1,
        selected_index=1,
        source_mode="direct_image",
    )


def _simplify_parcel_polygon(
    pts: List[Tuple[int, int]], img_diag: float
) -> List[Tuple[int, int]]:
    """
    Merge near-duplicate corner chamfers and remove near-collinear vertices
    so parcel boundaries form crisp straight survey segments.
    """
    if len(pts) <= 3:
        return pts

    min_edge = max(6.0, img_diag * 0.025)
    # 1. Merge consecutive vertices closer than min_edge
    merged: List[Tuple[int, int]] = [pts[0]]
    for pt in pts[1:]:
        dx = pt[0] - merged[-1][0]
        dy = pt[1] - merged[-1][1]
        if (dx * dx + dy * dy) ** 0.5 >= min_edge:
            merged.append(pt)
    if len(merged) > 3:
        dx = merged[0][0] - merged[-1][0]
        dy = merged[0][1] - merged[-1][1]
        if (dx * dx + dy * dy) ** 0.5 < min_edge:
            merged.pop()

    if len(merged) <= 3:
        return merged

    # 2. Drop near-collinear intermediate vertices (< 12 deg bend)
    cos_thresh = float(np.cos(np.radians(12.0)))
    cleaned: List[Tuple[int, int]] = []
    n = len(merged)
    for i in range(n):
        p_prev = merged[(i - 1) % n]
        p_curr = merged[i]
        p_next = merged[(i + 1) % n]
        v1 = np.array([p_curr[0] - p_prev[0], p_curr[1] - p_prev[1]], dtype=float)
        v2 = np.array([p_next[0] - p_curr[0], p_next[1] - p_curr[1]], dtype=float)
        n1 = np.linalg.norm(v1)
        n2 = np.linalg.norm(v2)
        if n1 == 0 or n2 == 0:
            continue
        cos_ang = float(np.dot(v1, v2) / (n1 * n2))
        if cos_ang < cos_thresh:
            cleaned.append(p_curr)

    return cleaned if len(cleaned) >= 3 else merged


def _detect_yellow_black_parcel(img_bgr: np.ndarray) -> List[DetectedCandidate]:
    """
    Detect parcel polygon strictly along the yellow boundary box without
    bleeding onto outer black road/margin lines.
    Uses a 2-stage HSV threshold, fills & erodes back to remove dilation
    padding, and simplifies corners into crisp straight segments.
    """
    h, w = img_bgr.shape[:2]
    img_area = float(h * w)
    img_diag = float((h * h + w * w) ** 0.5)
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)

    stages = [
        (38, 110, max(3, int(round(min(h, w) * 0.006)))),
        (24, 120, max(5, int(round(min(h, w) * 0.012)))),
    ]

    for s_min, v_min, k_size in stages:
        yellow_mask = cv2.inRange(
            hsv, np.array([15, s_min, v_min]), np.array([45, 255, 255])
        )
        if np.count_nonzero(yellow_mask) < img_area * 0.0012:
            continue

        if k_size % 2 == 0:
            k_size += 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_size, k_size))
        closed = cv2.morphologyEx(yellow_mask, cv2.MORPH_CLOSE, kernel, iterations=2)

        contours, _ = cv2.findContours(
            closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
        )
        results: List[DetectedCandidate] = []
        for cnt in contours:
            area = float(cv2.contourArea(cnt))
            if area < img_area * 0.02 or area > img_area * 0.92:
                continue

            # Fill interior and erode back by half-kernel so boundary sits flush on the line
            filled = np.zeros((h, w), dtype=np.uint8)
            cv2.drawContours(filled, [cnt], -1, 255, cv2.FILLED)
            erode_k = max(3, k_size // 2 * 2 + 1)
            eroded = cv2.erode(
                filled,
                cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (erode_k, erode_k)),
                iterations=1,
            )
            sub_cnts, _ = cv2.findContours(
                eroded, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
            )
            if not sub_cnts:
                continue
            refined_cnt = max(sub_cnts, key=cv2.contourArea)
            refined_area = float(cv2.contourArea(refined_cnt))
            peri = float(cv2.arcLength(refined_cnt, True))
            approx = cv2.approxPolyDP(refined_cnt, 0.007 * peri, True)
            if len(approx) < 3:
                continue
            raw_pts = [(int(pt[0][0]), int(pt[0][1])) for pt in approx]
            pts = _simplify_parcel_polygon(raw_pts, img_diag)

            # Score by yellow border thickness/vividness & hollow interior
            # so thick yellow borders beat solid-filled yellow neighbor boxes.
            border_band = np.zeros((h, w), dtype=np.uint8)
            band_thick = max(5, int(round(min(h, w) * 0.015)))
            cv2.drawContours(border_band, [refined_cnt], -1, 255, thickness=band_thick)
            vivid_yellow = cv2.inRange(
                hsv, np.array([15, 75, 130]), np.array([42, 255, 255])
            )
            border_vivid_px = float(
                np.count_nonzero(cv2.bitwise_and(vivid_yellow, border_band))
            )
            border_total_px = max(1.0, float(np.count_nonzero(border_band)))
            border_vivid_ratio = border_vivid_px / border_total_px

            interior_mask = cv2.erode(
                filled,
                cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (band_thick, band_thick)),
                iterations=1,
            )
            interior_total = max(1.0, float(np.count_nonzero(interior_mask)))
            interior_yellow_ratio = (
                float(np.count_nonzero(cv2.bitwise_and(yellow_mask, interior_mask)))
                / interior_total
            )
            hollow_bonus = max(0.25, 1.15 - interior_yellow_ratio)
            priority = (border_vivid_ratio * 100.0) * hollow_bonus * (
                (refined_area / img_area) ** 0.25
            )

            results.append(
                DetectedCandidate(
                    index=len(results) + 1,
                    object_type="land_parcel",
                    confidence_score=round(min(0.99, 0.75 + border_vivid_ratio * 0.25), 5),
                    pixel_points=pts,
                    pixel_area=round(refined_area, 2),
                    pixel_perimeter=round(peri, 2),
                    priority_score=round(priority, 4),
                )
            )
        if results:
            results.sort(key=lambda c: c.priority_score, reverse=True)
            return results

    return []


def _detect_polygons_internal(img_bgr: np.ndarray) -> Tuple[List[DetectedCandidate], bytes]:
    """Internal polygon detection returning candidates and annotated overlay PNG."""
    h, w = img_bgr.shape[:2]
    img_area = float(h * w)

    # Prefer yellow-black boundary detection first
    candidates = _detect_yellow_black_parcel(img_bgr)

    if not candidates:
        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        blurred = cv2.GaussianBlur(gray, (5, 5), 0)
        thresh = cv2.adaptiveThreshold(
            blurred,
            255,
            cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv2.THRESH_BINARY_INV,
            15,
            4,
        )
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
        closed = cv2.morphologyEx(thresh, cv2.MORPH_CLOSE, kernel, iterations=2)
        contours, _ = cv2.findContours(closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)

        for cnt in contours:
            area = float(cv2.contourArea(cnt))
            if area < img_area * 0.01 or area > img_area * 0.92:
                continue
            peri = float(cv2.arcLength(cnt, True))
            approx = cv2.approxPolyDP(cnt, 0.01 * peri, True)
            if len(approx) < 3:
                continue
            pts = [(int(pt[0][0]), int(pt[0][1])) for pt in approx]
            rectangularity = min(0.98, max(0.70, 0.78 + 0.18 * (4.0 / max(4, len(pts)))))
            candidates.append(
                DetectedCandidate(
                    index=len(candidates) + 1,
                    object_type="land_parcel",
                    confidence_score=round(rectangularity, 5),
                    pixel_points=pts,
                    pixel_area=round(area, 2),
                    pixel_perimeter=round(peri, 2),
                )
            )

    candidates.sort(key=lambda c: (c.priority_score, c.pixel_area), reverse=True)
    candidates = candidates[:10]
    for i, c in enumerate(candidates, start=1):
        c.index = i

    overlay = img_bgr.copy()
    for c in candidates:
        poly_np = np.array(c.pixel_points, dtype=np.int32)
        # Draw crisp blue outline (#2563eb -> BGR 235, 99, 37)
        cv2.polylines(overlay, [poly_np], True, (235, 99, 37), 6)
        for px, py in c.pixel_points:
            cv2.circle(overlay, (px, py), 8, (235, 99, 37), -1)

    ok, out_buf = cv2.imencode(".png", overlay)
    if not ok:
        raise ValueError("Gagal membuat gambar overlay.")
    return candidates, out_buf.tobytes()


def detect_land_parcels(png_bytes: bytes) -> Tuple[List[DetectedCandidate], bytes]:
    """Detect closed land-parcel polygons and render black-outline overlay PNG."""
    arr = np.frombuffer(png_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Gambar tidak valid untuk deteksi poligon.")
    return _detect_polygons_internal(img)


def pixel_polygon_to_wgs84_geojson(
    pixel_points: List[Tuple[int, int]],
    img_width: int,
    img_height: int,
    origin_lon: float = 106.8260,
    origin_lat: float = -6.1750,
    meters_per_pixel: float = 0.25,
) -> dict:
    """
    Convert pixel polygon coordinates into a valid closed WGS84 GeoJSON Polygon
    using an approximate local scale (can be recalibrated in Kalibrasi & CRS).
    """
    deg_per_meter_lat = 1.0 / 111320.0
    deg_per_meter_lon = 1.0 / (111320.0 * abs(np.cos(np.radians(origin_lat))))

    ring = []
    for px, py in pixel_points:
        lon = origin_lon + (px * meters_per_pixel) * deg_per_meter_lon
        lat = origin_lat - (py * meters_per_pixel) * deg_per_meter_lat
        ring.append([round(float(lon), 7), round(float(lat), 7)])
    if ring[0] != ring[-1]:
        ring.append(ring[0])

    return {"type": "Polygon", "coordinates": [ring]}
