"""OpenCV black/yellow boundary detection for uploaded map images."""

from dataclasses import dataclass
from typing import List, Tuple

import cv2
import numpy as np


@dataclass
class ExtractedImageResult:
    image_bytes: bytes
    width: int
    height: int
    total_pages: int
    selected_index: int
    source_mode: str  # "direct_image"


@dataclass
class DetectedCandidate:
    index: int
    object_type: str
    confidence_score: float
    pixel_points: List[Tuple[int, int]]
    pixel_area: float
    pixel_perimeter: float
    priority_score: float = 0.0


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


def _fit_line_pca(points_xy: np.ndarray) -> Tuple[float, float, float] | None:
    """Fit a normalized line a*x + b*y + c = 0 via orthogonal PCA with outlier rejection."""
    if len(points_xy) < 6:
        return None
    pts = points_xy.astype(np.float64)
    for _ in range(2):
        mean = pts.mean(axis=0)
        centered = pts - mean
        cov = np.cov(centered.T)
        eigvals, eigvecs = np.linalg.eigh(cov)
        normal = eigvecs[:, 0]  # eigenvector with smallest eigenvalue
        a, b = float(normal[0]), float(normal[1])
        c = -(a * float(mean[0]) + b * float(mean[1]))
        dists = np.abs(pts[:, 0] * a + pts[:, 1] * b + c)
        inliers = dists <= max(2.5, float(np.median(dists)) * 2.2)
        if np.count_nonzero(inliers) < 6:
            break
        pts = pts[inliers]
    return (a, b, c)


def _intersect_lines(
    l1: Tuple[float, float, float], l2: Tuple[float, float, float]
) -> Tuple[float, float] | None:
    """Compute intersection of a1*x + b1*y + c1 = 0 and a2*x + b2*y + c2 = 0."""
    a1, b1, c1 = l1
    a2, b2, c2 = l2
    det = a1 * b2 - a2 * b1
    if abs(det) < 1e-4:
        return None
    x = (b1 * c2 - b2 * c1) / det
    y = (c1 * a2 - c2 * a1) / det
    return (x, y)


def _snap_polygon_to_straight_lines(
    pts: List[Tuple[int, int]], img_bgr: np.ndarray
) -> List[Tuple[int, int]]:
    """
    Line Snapping: fit a straight line to the dark/yellow boundary pixels near
    each polygon edge, then intersect adjacent fitted lines for crisp corners.
    """
    n = len(pts)
    if n < 3:
        return pts

    h, w = img_bgr.shape[:2]
    diag = float((h * h + w * w) ** 0.5)
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    yellow = cv2.inRange(hsv, np.array([15, 28, 110]), np.array([45, 255, 255]))
    boundary_mask = cv2.bitwise_or((gray < 125).astype(np.uint8) * 255, yellow)

    corridor = max(5, int(round(min(h, w) * 0.012)))
    fitted_lines: List[Tuple[float, float, float] | None] = []

    for i in range(n):
        p1 = np.array(pts[i], dtype=np.float64)
        p2 = np.array(pts[(i + 1) % n], dtype=np.float64)
        edge = p2 - p1
        edge_len = float(np.linalg.norm(edge))
        if edge_len < 12.0:
            fitted_lines.append(None)
            continue

        # Trim 12% near corners so intersecting lines don't skew the fit
        s1 = p1 + 0.12 * edge
        s2 = p1 + 0.88 * edge
        x0 = max(0, int(min(s1[0], s2[0]) - corridor))
        x1 = min(w - 1, int(max(s1[0], s2[0]) + corridor))
        y0 = max(0, int(min(s1[1], s2[1]) - corridor))
        y1 = min(h - 1, int(max(s1[1], s2[1]) + corridor))

        sub = boundary_mask[y0 : y1 + 1, x0 : x1 + 1]
        ys, xs = np.where(sub > 0)
        if len(xs) < 6:
            fitted_lines.append(None)
            continue

        cand_pts = np.column_stack([xs + x0, ys + y0]).astype(np.float64)
        seg = s2 - s1
        seg_len2 = float(np.dot(seg, seg))
        t = np.dot(cand_pts - s1, seg) / seg_len2
        perp = np.abs(
            (cand_pts[:, 0] - s1[0]) * seg[1] - (cand_pts[:, 1] - s1[1]) * seg[0]
        ) / float(np.linalg.norm(seg))
        mask = (t >= 0.0) & (t <= 1.0) & (perp <= corridor)
        in_corridor = cand_pts[mask]
        fitted_lines.append(_fit_line_pca(in_corridor))

    max_shift = max(18.0, diag * 0.06)
    snapped: List[Tuple[int, int]] = []
    for i in range(n):
        l_prev = fitted_lines[(i - 1) % n]
        l_curr = fitted_lines[i]
        orig = pts[i]
        if l_prev is not None and l_curr is not None:
            inter = _intersect_lines(l_prev, l_curr)
            if inter is not None:
                ix, iy = inter
                shift = ((ix - orig[0]) ** 2 + (iy - orig[1]) ** 2) ** 0.5
                if 0 <= ix < w and 0 <= iy < h and shift <= max_shift:
                    snapped.append((int(round(ix)), int(round(iy))))
                    continue
        snapped.append(orig)

    return snapped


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
    bleeding onto sepia/cream paper background or outer black road/margin lines.
    Uses paper-relative saturation thresholding so cream/sepia paper is ignored.
    """
    h, w = img_bgr.shape[:2]
    img_area = float(h * w)
    img_diag = float((h * h + w * w) ** 0.5)
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    median_s = float(np.median(hsv[:, :, 1]))

    stages = [
        (max(45, int(median_s + 28)), 110, max(3, int(round(min(h, w) * 0.006)))),
        (max(32, int(median_s + 18)), 120, max(5, int(round(min(h, w) * 0.012)))),
    ]

    for s_min, v_min, k_size in stages:
        if s_min >= 240:
            continue
        yellow_mask = cv2.inRange(
            hsv, np.array([15, s_min, v_min]), np.array([45, 255, 255])
        )
        # Skip if mask covers too much of the image (likely background tint)
        mask_ratio = float(np.count_nonzero(yellow_mask)) / img_area
        if mask_ratio < 0.0012 or mask_ratio > 0.45:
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
            if area < img_area * 0.015 or area > img_area * 0.65:
                continue

            bx, by, bw, bh = cv2.boundingRect(cnt)
            touches_edges = (
                int(bx <= 2) + int(by <= 2) + int(bx + bw >= w - 2) + int(by + bh >= h - 2)
            )
            if touches_edges >= 3:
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
            pts = _snap_polygon_to_straight_lines(pts, img_bgr)

            border_band = np.zeros((h, w), dtype=np.uint8)
            band_thick = max(5, int(round(min(h, w) * 0.015)))
            cv2.drawContours(border_band, [refined_cnt], -1, 255, thickness=band_thick)
            vivid_yellow = cv2.inRange(
                hsv, np.array([15, max(75, int(median_s + 32)), 120]), np.array([42, 255, 255])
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
            priority = (border_vivid_ratio * 100.0 + 5.0) * hollow_bonus * (
                (refined_area / img_area) ** 0.25
            )

            results.append(
                DetectedCandidate(
                    index=len(results) + 1,
                    object_type="land_parcel",
                    confidence_score=round(min(0.99, 0.78 + border_vivid_ratio * 0.21), 5),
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


def _detect_closed_interior_parcels(img_bgr: np.ndarray) -> List[DetectedCandidate]:
    """
    Detect closed parcel interiors enclosed by dark ink / yellow boundary lines
    on scanned cadastral maps (ignoring outer margins and image-border regions).
    """
    h, w = img_bgr.shape[:2]
    img_area = float(h * w)
    img_diag = float((h * h + w * w) ** 0.5)

    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    median_s = float(np.median(hsv[:, :, 1]))

    blurred = cv2.GaussianBlur(gray, (3, 3), 0)
    adap = cv2.adaptiveThreshold(
        blurred, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 17, 7
    )
    dark = (gray < 125).astype(np.uint8) * 255
    lines = cv2.bitwise_or(adap, dark)

    # Close small gaps in parcel boundary lines
    close_k = max(3, int(round(min(h, w) * 0.006)))
    if close_k % 2 == 0:
        close_k += 1
    lines_closed = cv2.morphologyEx(
        lines,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_RECT, (close_k, close_k)),
        iterations=1,
    )

    # Invert so enclosed parcel interiors become white blobs
    interiors = cv2.bitwise_not(lines_closed)
    # Remove tiny text specks inside parcels by opening lightly? No, keep interior clean via flood/contours
    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(
        interiors, connectivity=4
    )

    vivid_yellow = cv2.inRange(
        hsv, np.array([15, max(50, int(median_s + 22)), 110]), np.array([45, 255, 255])
    )
    # Thick dark ink mask (morphological open removes thin 1-2px neighbor lines)
    very_dark = (gray < 95).astype(np.uint8) * 255
    thick_open_k = max(3, int(round(min(h, w) * 0.005)))
    thick_dark = cv2.morphologyEx(
        very_dark,
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (thick_open_k, thick_open_k)),
    )

    results: List[DetectedCandidate] = []
    for lbl in range(1, num_labels):
        bx = int(stats[lbl, cv2.CC_STAT_LEFT])
        by = int(stats[lbl, cv2.CC_STAT_TOP])
        bw = int(stats[lbl, cv2.CC_STAT_WIDTH])
        bh = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        comp_area = float(stats[lbl, cv2.CC_STAT_AREA])

        # Skip regions touching the image border (background/margins)
        if bx <= 1 or by <= 1 or (bx + bw) >= w - 1 or (by + bh) >= h - 1:
            continue
        if comp_area < img_area * 0.015 or comp_area > img_area * 0.45:
            continue

        comp_mask = (labels == lbl).astype(np.uint8) * 255
        # Fill any text holes inside the parcel interior
        cnts, _ = cv2.findContours(comp_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not cnts:
            continue
        cnt = max(cnts, key=cv2.contourArea)
        area = float(cv2.contourArea(cnt))
        if area < img_area * 0.015 or area > img_area * 0.45:
            continue

        peri = float(cv2.arcLength(cnt, True))
        if peri <= 0:
            continue
        approx = cv2.approxPolyDP(cnt, 0.015 * peri, True)
        if len(approx) < 3 or len(approx) > 16:
            continue

        raw_pts = [(int(pt[0][0]), int(pt[0][1])) for pt in approx]
        pts = _simplify_parcel_polygon(raw_pts, img_diag)
        pts = _snap_polygon_to_straight_lines(pts, img_bgr)
        if len(pts) < 3:
            continue

        # Score by yellow highlight + thick dark ink border + compactness/rectangularity
        band = np.zeros((h, w), dtype=np.uint8)
        band_thick = max(7, int(round(min(h, w) * 0.018)))
        cv2.drawContours(band, [cnt], -1, 255, thickness=band_thick)
        band_total = max(1.0, float(np.count_nonzero(band)))
        yellow_border_ratio = float(np.count_nonzero(cv2.bitwise_and(vivid_yellow, band))) / band_total
        thick_dark_ratio = float(np.count_nonzero(cv2.bitwise_and(thick_dark, band))) / band_total
        compactness = (4.0 * np.pi * area) / (peri * peri)
        priority = (
            yellow_border_ratio * 220.0 + thick_dark_ratio * 260.0 + 12.0 * compactness
        ) * ((area / img_area) ** 0.15)

        results.append(
            DetectedCandidate(
                index=len(results) + 1,
                object_type="land_parcel",
                confidence_score=round(min(0.98, 0.78 + yellow_border_ratio * 0.4 + compactness * 0.1), 5),
                pixel_points=pts,
                pixel_area=round(area, 2),
                pixel_perimeter=round(peri, 2),
                priority_score=round(priority, 4),
            )
        )

    results.sort(key=lambda c: c.priority_score, reverse=True)
    return results


def _detect_thick_black_parcel(img_bgr: np.ndarray) -> List[DetectedCandidate]:
    """
    Detect parcel polygon drawn with a thick black border (without yellow
    highlight) by morphologically removing thin neighbor lines/text first.
    """
    h, w = img_bgr.shape[:2]
    img_area = float(h * w)
    img_diag = float((h * h + w * w) ** 0.5)

    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    dark = (gray < 100).astype(np.uint8) * 255

    open_k = max(2, int(round(min(h, w) * 0.004)))
    opened = cv2.morphologyEx(
        dark,
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (open_k, open_k)),
    )
    close_k = max(5, int(round(min(h, w) * 0.012)))
    if close_k % 2 == 0:
        close_k += 1
    closed = cv2.morphologyEx(
        opened,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close_k, close_k)),
        iterations=2,
    )

    contours, hierarchy = cv2.findContours(
        closed, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE
    )
    if hierarchy is None:
        return []

    results: List[DetectedCandidate] = []
    for i, cnt in enumerate(contours):
        # Prefer outer boundary of closed thick loops (parent == -1) that have an inner hole (child != -1)
        has_hole = hierarchy[0][i][2] != -1
        is_outer = hierarchy[0][i][3] == -1
        if not (is_outer and has_hole):
            continue

        area = float(cv2.contourArea(cnt))
        if area < img_area * 0.02 or area > img_area * 0.90:
            continue

        peri = float(cv2.arcLength(cnt, True))
        approx = cv2.approxPolyDP(cnt, 0.014 * peri, True)
        if len(approx) < 3:
            continue
        raw_pts = [(int(pt[0][0]), int(pt[0][1])) for pt in approx]
        pts = _simplify_parcel_polygon(raw_pts, img_diag)
        pts = _snap_polygon_to_straight_lines(pts, img_bgr)

        results.append(
            DetectedCandidate(
                index=len(results) + 1,
                object_type="land_parcel",
                confidence_score=0.92,
                pixel_points=pts,
                pixel_area=round(area, 2),
                pixel_perimeter=round(peri, 2),
                priority_score=round(160.0 + (area / img_area) * 80.0, 4),
            )
        )

    results.sort(key=lambda c: c.priority_score, reverse=True)
    return results


def _auto_enhance_for_detection(img_bgr: np.ndarray) -> np.ndarray:
    """
    Automatically brighten dark scans and boost local contrast (LAB CLAHE)
    BEFORE polygon detection so faint/unclear map lines become crisp.
    """
    lab = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2LAB)
    l_chan, a_chan, b_chan = cv2.split(lab)
    mean_l = float(np.mean(l_chan))

    if mean_l >= 115:
        return img_bgr

    clahe = cv2.createCLAHE(clipLimit=2.4, tileGridSize=(8, 8))
    l_eq = clahe.apply(l_chan)

    if mean_l < 135:
        gamma = max(0.55, min(0.85, mean_l / 165.0))
        lut = np.array(
            [((i / 255.0) ** gamma) * 255.0 for i in range(256)], dtype=np.uint8
        )
        l_eq = cv2.LUT(l_eq, lut)

    enhanced = cv2.cvtColor(cv2.merge([l_eq, a_chan, b_chan]), cv2.COLOR_LAB2BGR)
    if mean_l < 135:
        hsv = cv2.cvtColor(enhanced, cv2.COLOR_BGR2HSV).astype(np.float32)
        hsv[:, :, 1] = np.clip(hsv[:, :, 1] * 1.18, 0, 255)
        enhanced = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
    return enhanced


def _detect_polygons_internal(img_bgr: np.ndarray) -> Tuple[List[DetectedCandidate], bytes]:
    """Internal polygon detection returning candidates and annotated overlay PNG."""
    img_bgr = _auto_enhance_for_detection(img_bgr)
    h, w = img_bgr.shape[:2]
    img_area = float(h * w)

    # 1. Prefer yellow-black boundary detection first
    candidates = _detect_yellow_black_parcel(img_bgr)

    # 2. Always check thick black border parcels (e.g. parcel 05709 with thick black outline)
    thick_candidates = _detect_thick_black_parcel(img_bgr)
    if thick_candidates:
        candidates.extend(thick_candidates)

    # 3. Also check closed interior parcels (thin/medium borders + yellow/dark highlight)
    interior_candidates = _detect_closed_interior_parcels(img_bgr)
    if interior_candidates:
        candidates.extend(interior_candidates)

    # 3. Final fallback: general adaptive threshold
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
    candidates = candidates[:1]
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
