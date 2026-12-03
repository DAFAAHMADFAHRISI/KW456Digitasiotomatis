"""PDF 3rd-image extraction and OpenCV land parcel polygon detection."""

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
    source_mode: str  # "embedded_image" | "rendered_page" | "direct_image"


@dataclass
class DetectedCandidate:
    index: int
    object_type: str
    confidence_score: float
    pixel_points: List[Tuple[int, int]]
    pixel_area: float
    pixel_perimeter: float


def extract_target_image_from_pdf(
    pdf_bytes: bytes, target_index: int = 3
) -> ExtractedImageResult:
    """
    Extract the N-th image (default: 3rd image) from a PDF.
    Prefers embedded images in document order; if fewer than target_index
    embedded images exist, renders the target_index-th page (or last page).
    """
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        total_pages = len(doc)
        if total_pages == 0:
            raise ValueError("PDF tidak memiliki halaman.")

        embedded_items: List[Tuple[int, bytes]] = []
        for page_idx in range(total_pages):
            page = doc[page_idx]
            for img_info in page.get_images(full=True):
                xref = img_info[0]
                extracted = doc.extract_image(xref)
                if extracted and extracted.get("image"):
                    embedded_items.append((page_idx + 1, extracted["image"]))

        if len(embedded_items) >= target_index:
            selected_page, img_bytes = embedded_items[target_index - 1]
            arr = np.frombuffer(img_bytes, dtype=np.uint8)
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
                        source_mode="embedded_image",
                    )

        page_num = min(target_index, total_pages)
        page = doc[page_num - 1]
        pix = page.get_pixmap(dpi=200)
        return ExtractedImageResult(
            image_bytes=pix.tobytes("png"),
            width=pix.width,
            height=pix.height,
            total_pages=total_pages,
            selected_index=page_num,
            source_mode="rendered_page",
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


def detect_land_parcels(
    png_bytes: bytes,
) -> Tuple[List[DetectedCandidate], bytes]:
    """
    Detect closed land-parcel polygons using OpenCV contours and render an
    annotated overlay PNG (teal fill + blue outline) for visual verification.
    """
    arr = np.frombuffer(png_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Gambar tidak valid untuk deteksi poligon.")

    h, w = img.shape[:2]
    img_area = float(h * w)

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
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

    candidates: List[DetectedCandidate] = []
    for cnt in contours:
        area = float(cv2.contourArea(cnt))
        if area < img_area * 0.005 or area > img_area * 0.92:
            continue
        peri = float(cv2.arcLength(cnt, True))
        approx = cv2.approxPolyDP(cnt, 0.012 * peri, True)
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

    candidates.sort(key=lambda c: c.pixel_area, reverse=True)
    candidates = candidates[:15]
    for i, c in enumerate(candidates, start=1):
        c.index = i

    overlay = img.copy()
    mask_layer = img.copy()
    for c in candidates:
        poly_np = np.array(c.pixel_points, dtype=np.int32)
        cv2.fillPoly(mask_layer, [poly_np], (190, 215, 160))
        cv2.polylines(overlay, [poly_np], True, (220, 90, 30), 3)
        for px, py in c.pixel_points:
            cv2.circle(overlay, (px, py), 4, (235, 120, 40), -1)

    blended = cv2.addWeighted(mask_layer, 0.45, overlay, 0.55, 0)
    ok, out_buf = cv2.imencode(".png", blended)
    if not ok:
        raise ValueError("Gagal membuat gambar overlay.")
    return candidates, out_buf.tobytes()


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
