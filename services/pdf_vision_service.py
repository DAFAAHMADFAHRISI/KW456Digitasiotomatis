"""Pure NumPy + SciPy + Pillow + Shapely boundary detection (without OpenCV)."""

import io
from dataclasses import dataclass
from typing import Iterator, List, Tuple

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import ConvexHull
from shapely.geometry import Polygon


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


def decode_direct_image(image_bytes: bytes, formats: tuple[str, ...] | None = None) -> ExtractedImageResult:
    """Decode a direct PNG/JPG/TIFF/BMP/WEBP upload into normalized PNG bytes."""
    try:
        img = Image.open(io.BytesIO(image_bytes), formats=formats).convert("RGB")
    except Exception as exc:
        raise ValueError("File gambar tidak dapat dibaca.") from exc

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    w, h = img.size
    return ExtractedImageResult(
        image_bytes=buf.getvalue(),
        width=w,
        height=h,
        total_pages=1,
        selected_index=1,
        source_mode="direct_image",
    )


def _rgb_to_hsv_np(rgb: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Convert uint8 RGB (H,W,3) to H (0..180), S (0..255), V (0..255)."""
    arr = rgb.astype(np.float32) / 255.0
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    delta = cmax - cmin

    h = np.zeros_like(cmax)
    mask = delta > 1e-6
    r_m = mask & (cmax == r)
    g_m = mask & (cmax == g)
    b_m = mask & (cmax == b)
    h[r_m] = ((g[r_m] - b[r_m]) / delta[r_m]) % 6.0
    h[g_m] = ((b[g_m] - r[g_m]) / delta[g_m]) + 2.0
    h[b_m] = ((r[b_m] - g[b_m]) / delta[b_m]) + 4.0
    h = (h * 30.0) % 180.0

    s = np.where(cmax > 1e-6, (delta / np.maximum(cmax, 1e-6)) * 255.0, 0.0)
    v = cmax * 255.0
    return h, s, v


def _disk_kernel(radius: int) -> np.ndarray:
    """Create a boolean circular structuring element."""
    r = max(1, int(radius))
    y, x = np.ogrid[-r : r + 1, -r : r + 1]
    return (x * x + y * y) <= (r * r)


def _trace_outer_boundary(mask: np.ndarray) -> List[Tuple[int, int]]:
    """Trace ordered outer contour points (x, y) of a boolean mask using Moore-neighbor tracing."""
    h, w = mask.shape
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return []

    # Start at topmost, leftmost foreground pixel
    start_idx = int(np.lexsort((xs, ys))[0])
    sx, sy = int(xs[start_idx]), int(ys[start_idx])

    # 8-connected clockwise offsets: N, NE, E, SE, S, SW, W, NW
    dirs = [(0, -1), (1, -1), (1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1)]
    pts: List[Tuple[int, int]] = [(sx, sy)]
    cx, cy = sx, sy
    back_dir = 6  # came from W

    max_steps = int(h * w * 2)
    for _ in range(max_steps):
        found = False
        for offset in range(8):
            d = (back_dir + 1 + offset) % 8
            nx, ny = cx + dirs[d][0], cy + dirs[d][1]
            if 0 <= nx < w and 0 <= ny < h and mask[ny, nx]:
                pts.append((nx, ny))
                back_dir = (d + 4) % 8
                cx, cy = nx, ny
                found = True
                break
        if not found:
            break
        if cx == sx and cy == sy and len(pts) > 3:
            pts.pop()
            break

    return pts


def _douglas_peucker(pts: List[Tuple[int, int]], epsilon: float) -> List[Tuple[int, int]]:
    """Simplify a closed polygon using Ramer-Douglas-Peucker."""
    if len(pts) <= 3:
        return pts

    def _rdp(seq: List[Tuple[int, int]]) -> List[Tuple[int, int]]:
        if len(seq) <= 2:
            return seq
        a = np.array(seq[0], dtype=np.float64)
        b = np.array(seq[-1], dtype=np.float64)
        ab = b - a
        ab_len = float(np.hypot(ab[0], ab[1]))
        max_d = -1.0
        max_i = 0
        for i in range(1, len(seq) - 1):
            p = np.array(seq[i], dtype=np.float64)
            if ab_len < 1e-6:
                d = float(np.hypot(p[0] - a[0], p[1] - a[1]))
            else:
                d = float(abs(ab[0] * (a[1] - p[1]) - (a[0] - p[0]) * ab[1]) / ab_len)
            if d > max_d:
                max_d = d
                max_i = i
        if max_d > epsilon:
            left = _rdp(seq[: max_i + 1])
            right = _rdp(seq[max_i:])
            return left[:-1] + right
        return [seq[0], seq[-1]]

    # Split at the farthest point from the first point to handle closed loops cleanly
    p0 = np.array(pts[0], dtype=np.float64)
    dists = [float(np.hypot(p[0] - p0[0], p[1] - p0[1])) for p in pts]
    far_idx = int(np.argmax(dists))
    if far_idx == 0 or far_idx == len(pts) - 1:
        return _rdp(pts)
    first_half = _rdp(pts[: far_idx + 1])
    second_half = _rdp(pts[far_idx:] + [pts[0]])
    combined = first_half[:-1] + second_half[:-1]
    return combined if len(combined) >= 3 else pts


def _contour_budget(area: float) -> Tuple[float, float]:
    span = area ** 0.5
    return max(0.65, min(4.0, span * 0.012)), max(1.25, min(3.0, span * 0.014))


def _bounded_contour_approximations(
    original: Polygon, points: List[Tuple[int, int]], raster: bool = False
) -> Iterator[Tuple[Polygon, List[Tuple[int, int]]]]:
    """Yield valid reductions whose area and boundary stay close to the detected outline."""
    base, max_deviation = _contour_budget(original.area)
    tolerances = [(base * factor, False) for factor in (0.65, 1.0, 1.5, 2.0)]
    if raster:
        # Raw masks digitize the ink, including its thickness and raster wiggle.
        # Use the old perimeter-based RDP as a fallback, bounded by the parcel's short span.
        x1, y1, x2, y2 = original.bounds
        noise_budget = min(original.length * 0.012, min(x2 - x1, y2 - y1) * 0.025)
        if noise_budget > max_deviation:
            tolerances.extend((noise_budget * factor, True) for factor in (0.75, 1.0))
    for epsilon, raster_fallback in tolerances:
        if original.is_valid and not raster_fallback:
            shape = original.simplify(epsilon, preserve_topology=True)
            ring = [(int(x), int(y)) for x, y in list(shape.exterior.coords)[:-1]]
        else:
            ring = _douglas_peucker(points, epsilon)
        if not 3 <= len(ring) < len(points):
            continue
        proposed = Polygon(ring)
        if not proposed.is_valid or abs(proposed.area / original.area - 1) > 0.025:
            continue
        deviation = max(max_deviation, epsilon) if raster_fallback else max_deviation
        if original.boundary.hausdorff_distance(proposed.boundary) <= deviation:
            yield proposed, ring


def _simplify_parcel_polygon(points: List[Tuple[int, int]], original: Polygon) -> List[Tuple[int, int]]:
    best = points if original.is_valid else []
    for _, ring in _bounded_contour_approximations(original, points, raster=True):
        if not best or len(ring) < len(best):
            best = ring
    return best


def _fit_line_weighted_pca(
    points_xy: np.ndarray, weights: np.ndarray
) -> Tuple[float, float, float] | None:
    """Fit normalized line a*x + b*y + c = 0 via weighted orthogonal PCA with outlier rejection."""
    if len(points_xy) < 6:
        return None
    pts = points_xy.astype(np.float64)
    w = weights.astype(np.float64)
    for _ in range(2):
        w_sum = float(np.sum(w))
        if w_sum <= 1e-6:
            return None
        mean = np.sum(pts * w[:, None], axis=0) / w_sum
        centered = pts - mean
        cov = (centered * w[:, None]).T @ centered / w_sum
        _, eigvecs = np.linalg.eigh(cov)
        normal = eigvecs[:, 0]
        a, b = float(normal[0]), float(normal[1])
        c = -(a * float(mean[0]) + b * float(mean[1]))
        dists = np.abs(pts[:, 0] * a + pts[:, 1] * b + c)
        inliers = dists <= max(2.2, float(np.median(dists)) * 2.0)
        if np.count_nonzero(inliers) < 6:
            break
        pts = pts[inliers]
        w = w[inliers]
    return (a, b, c)


def _intersect_lines(
    l1: Tuple[float, float, float], l2: Tuple[float, float, float]
) -> Tuple[float, float] | None:
    """Compute intersection of two normalized lines."""
    a1, b1, c1 = l1
    a2, b2, c2 = l2
    det = a1 * b2 - a2 * b1
    if abs(det) < 1e-4:
        return None
    return ((b1 * c2 - b2 * c1) / det, (c1 * a2 - c2 * a1) / det)


def _snap_polygon_to_straight_lines(
    pts: List[Tuple[int, int]],
    gray: np.ndarray,
    yellow_mask: np.ndarray,
) -> List[Tuple[int, int]]:
    """
    Snap polygon edges onto the actual dark/yellow boundary pixels using
    weighted orthogonal PCA (trimming corner tips so corner labels never skew edges).
    """
    n = len(pts)
    if n < 3:
        return pts

    h, w = gray.shape
    diag = float((h * h + w * w) ** 0.5)
    boundary_mask = (gray < 130) | yellow_mask
    band_half = max(6, int(round(diag * 0.012)))
    max_shift = max(12.0, diag * 0.03)

    fitted_lines: List[Tuple[float, float, float] | None] = []
    for i in range(n):
        p1 = np.array(pts[i], dtype=np.float64)
        p2 = np.array(pts[(i + 1) % n], dtype=np.float64)
        edge_vec = p2 - p1
        edge_len = float(np.linalg.norm(edge_vec))
        if edge_len < 10.0:
            fitted_lines.append(None)
            continue

        # Trim 12% from each corner end to avoid corner tick marks & Roman numerals
        s_p1 = p1 + 0.12 * edge_vec
        s_p2 = p2 - 0.12 * edge_vec

        x_min = max(0, int(min(s_p1[0], s_p2[0]) - band_half))
        x_max = min(w - 1, int(max(s_p1[0], s_p2[0]) + band_half))
        y_min = max(0, int(min(s_p1[1], s_p2[1]) - band_half))
        y_max = min(h - 1, int(max(s_p1[1], s_p2[1]) + band_half))

        roi_b = boundary_mask[y_min : y_max + 1, x_min : x_max + 1]
        ry, rx = np.nonzero(roi_b)
        if len(rx) < 8:
            fitted_lines.append(None)
            continue

        gx = rx.astype(np.float64) + x_min
        gy = ry.astype(np.float64) + y_min

        # Project onto trimmed edge segment to keep only pixels along this edge band
        ux, uy = edge_vec[0] / edge_len, edge_vec[1] / edge_len
        dx = gx - s_p1[0]
        dy = gy - s_p1[1]
        along = dx * ux + dy * uy
        perp = np.abs(-dx * uy + dy * ux)
        trimmed_len = edge_len * 0.76
        keep = (along >= 0.0) & (along <= trimmed_len) & (perp <= band_half)
        if np.count_nonzero(keep) < 8:
            fitted_lines.append(None)
            continue

        sel_x = gx[keep]
        sel_y = gy[keep]
        sel_pts = np.column_stack([sel_x, sel_y])
        weights = np.maximum(1.0, 255.0 - gray[sel_y.astype(int), sel_x.astype(int)])
        fitted_lines.append(_fit_line_weighted_pca(sel_pts, weights))

    snapped: List[Tuple[int, int]] = []
    for i in range(n):
        l_prev = fitted_lines[(i - 1) % n]
        l_curr = fitted_lines[i]
        orig = pts[i]
        if l_prev is not None and l_curr is not None:
            inter = _intersect_lines(l_prev, l_curr)
            if inter is not None:
                ix, iy = inter
                if (
                    0 <= ix < w
                    and 0 <= iy < h
                    and ((ix - orig[0]) ** 2 + (iy - orig[1]) ** 2) ** 0.5 <= max_shift
                ):
                    snapped.append((int(round(ix)), int(round(iy))))
                    continue
        snapped.append(orig)
    return snapped


def _auto_enhance_for_detection(rgb: np.ndarray) -> np.ndarray:
    """Brighten dark scans using gamma + percentile stretch before detection."""
    gray = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    mean_l = float(np.mean(gray))
    if mean_l >= 115:
        return rgb

    p2, p98 = np.percentile(gray, (2, 98))
    scale = 255.0 / max(1.0, float(p98 - p2))
    stretched = np.clip((rgb.astype(np.float32) - float(p2)) * scale, 0, 255)
    gamma = max(0.55, min(0.85, mean_l / 165.0))
    enhanced = np.clip(((stretched / 255.0) ** gamma) * 255.0, 0, 255).astype(np.uint8)
    return enhanced


def _has_parcel_number_inside(gray: np.ndarray, mask: np.ndarray) -> bool:
    """Return True if the parcel interior contains ~5 digit-like dark ink characters (e.g. 04839, 03412)."""
    h, w = gray.shape
    inner = ndimage.binary_erosion(mask, structure=_disk_kernel(max(2, int(round(min(h, w) * 0.008)))))
    ink = (gray < 130) & inner
    lbl, n = ndimage.label(ink)
    char_count = 0
    for i in range(1, n + 1):
        ys, xs = np.nonzero(lbl == i)
        cnt = len(xs)
        bw = int(xs.max() - xs.min() + 1)
        bh = int(ys.max() - ys.min() + 1)
        if 6 <= cnt <= 300 and 2 <= bw <= 26 and 4 <= bh <= 30:
            char_count += 1
    return char_count >= 4


def _build_candidate(
    mask: np.ndarray,
    gray: np.ndarray,
    yellow_mask: np.ndarray,
    thick_dark: np.ndarray,
    img_area: float,
    base_bonus: float = 0.0,
) -> DetectedCandidate | None:
    """Extract, simplify, snap, and score a single parcel mask."""
    raw_boundary = _trace_outer_boundary(mask)
    if len(raw_boundary) < 12:
        return None

    poly_raw = Polygon(raw_boundary)
    area = float(poly_raw.area)
    peri = float(poly_raw.length)
    if area < img_area * 0.004 or area > img_area * 0.75 or peri <= 0:
        return None
    if area < img_area * 0.015 and not _has_parcel_number_inside(gray, mask):
        return None

    pts = _simplify_parcel_polygon(raw_boundary, poly_raw)
    if len(pts) < 3:
        return None
    poly_final = Polygon(pts)
    snapped = _snap_polygon_to_straight_lines(pts, gray, yellow_mask)
    snapped_shape = Polygon(snapped)
    # Line fitting compensates for the raster/ink offset, but must not erase local corners.
    budget = _contour_budget(area)[1] + 2.0
    if (snapped_shape.is_valid and abs(snapped_shape.area / area - 1) <= 0.05
            and poly_raw.boundary.hausdorff_distance(snapped_shape.boundary) <= budget):
        pts, poly_final = snapped, snapped_shape
    if not poly_final.is_valid or poly_final.area < img_area * 0.004:
        return None

    h, w = gray.shape
    band_r = max(3, int(round(min(h, w) * 0.009)))
    dil = ndimage.binary_dilation(mask, structure=_disk_kernel(band_r))
    ero = ndimage.binary_erosion(mask, structure=_disk_kernel(band_r))
    band = dil & ~ero
    band_px = max(1.0, float(np.count_nonzero(band)))

    # Reject solid-yellow-filled building symbols (hollow land parcels have < 25% yellow inside)
    ero_px = max(1.0, float(np.count_nonzero(ero)))
    if float(np.count_nonzero(yellow_mask & ero)) / ero_px > 0.25:
        return None

    yellow_ratio = float(np.count_nonzero(yellow_mask & band)) / band_px
    thick_ratio = float(np.count_nonzero(thick_dark & band)) / band_px
    compactness = (4.0 * np.pi * float(poly_final.area)) / max(1.0, float(poly_final.length) ** 2)

    # Measure per-edge darkness/thickness so a parcel with ALL thick edges (e.g. 05709)
    # beats a neighbor sharing only 1 thick edge (e.g. 05710).
    edge_scores: List[float] = []
    dark_ink = (gray < 120) | yellow_mask
    edge_half = max(3, int(round(min(h, w) * 0.009)))
    for i in range(len(pts)):
        p1 = np.array(pts[i], dtype=np.float64)
        p2 = np.array(pts[(i + 1) % len(pts)], dtype=np.float64)
        ev = p2 - p1
        elen = float(np.linalg.norm(ev))
        if elen < 6.0:
            continue
        samples = max(8, int(elen / 3.0))
        hits = 0
        for s_i in range(1, samples):
            t = s_i / float(samples)
            sx = int(round(p1[0] + t * ev[0]))
            sy = int(round(p1[1] + t * ev[1]))
            x0, x1 = max(0, sx - edge_half), min(w, sx + edge_half + 1)
            y0, y1 = max(0, sy - edge_half), min(h, sy + edge_half + 1)
            if np.any(thick_dark[y0:y1, x0:x1]) or np.any(yellow_mask[y0:y1, x0:x1]):
                hits += 1
            elif np.mean(dark_ink[y0:y1, x0:x1]) > 0.22:
                hits += 0.4
        edge_scores.append(hits / max(1, samples - 1))

    min_edge_score = min(edge_scores) if edge_scores else 0.0
    mean_edge_score = float(np.mean(edge_scores)) if edge_scores else 0.0

    priority = (
        base_bonus
        + yellow_ratio * 240.0
        + thick_ratio * 280.0
        + mean_edge_score * 160.0
        + min_edge_score * 220.0
        + 12.0 * compactness
    ) * ((float(poly_final.area) / img_area) ** 0.18)

    conf = min(0.99, 0.78 + max(yellow_ratio, thick_ratio) * 0.21)
    return DetectedCandidate(
        index=1,
        object_type="land_parcel",
        confidence_score=round(conf, 5),
        pixel_points=pts,
        pixel_area=round(float(poly_final.area), 2),
        pixel_perimeter=round(float(poly_final.length), 2),
        priority_score=round(priority, 4),
    )


def _detect_yellow_parcels(
    rgb: np.ndarray, gray: np.ndarray, hsv: Tuple[np.ndarray, np.ndarray, np.ndarray], thick_dark: np.ndarray
) -> List[DetectedCandidate]:
    """Detect yellow-highlighted parcel loops using paper-relative saturation."""
    h, w = gray.shape
    img_area = float(h * w)
    hue, sat, val = hsv
    median_s = float(np.median(sat))

    results: List[DetectedCandidate] = []
    for s_off, v_min, r_ratio in ((28, 110, 0.006), (18, 120, 0.011)):
        s_min = max(42, int(median_s + s_off))
        if s_min >= 240:
            continue
        ymask = (hue >= 15) & (hue <= 45) & (sat >= s_min) & (val >= v_min)
        ratio = float(np.count_nonzero(ymask)) / img_area
        if ratio < 0.0012 or ratio > 0.45:
            continue

        k_rad = max(2, int(round(min(h, w) * r_ratio)))
        closed = ndimage.binary_closing(ymask, structure=_disk_kernel(k_rad), iterations=2)
        filled = ndimage.binary_fill_holes(closed)
        eroded = ndimage.binary_erosion(filled, structure=_disk_kernel(max(1, k_rad // 2)))

        labels, n_comp = ndimage.label(eroded)
        for lbl in range(1, n_comp + 1):
            comp = labels == lbl
            ys, xs = np.nonzero(comp)
            if len(xs) < img_area * 0.010:
                continue
            # Reject solid-filled yellow building boxes (hollow parcels have < 40% yellow inside)
            inner_e = ndimage.binary_erosion(comp, structure=_disk_kernel(max(2, k_rad)))
            inner_px = float(np.count_nonzero(inner_e))
            if inner_px > 20:
                inner_yellow_ratio = float(np.count_nonzero(ymask & inner_e)) / inner_px
                if inner_yellow_ratio > 0.40:
                    continue
            bx, by, bx2, by2 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
            touches = int(bx <= 2) + int(by <= 2) + int(bx2 >= w - 3) + int(by2 >= h - 3)
            if touches >= 3:
                continue
            cand = _build_candidate(comp, gray, ymask, thick_dark, img_area, base_bonus=25.0)
            if cand is not None:
                results.append(cand)
        if not results:
            # If yellow border has a gap (e.g. dashed 4th edge), close it via ConvexHull of the yellow component
            c_labels, c_n = ndimage.label(closed)
            for c_lbl in range(1, c_n + 1):
                c_comp = c_labels == c_lbl
                ys, xs = np.nonzero(c_comp)
                if len(xs) < 20:
                    continue
                bx, by, bx2, by2 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
                bbox_area = float((bx2 - bx + 1) * (by2 - by + 1))
                if bbox_area < img_area * 0.02 or bbox_area > img_area * 0.75:
                    continue
                pts_xy = np.column_stack([xs, ys])
                try:
                    hull = ConvexHull(pts_xy)
                except Exception:
                    continue
                hpts = [(int(pts_xy[i, 0]), int(pts_xy[i, 1])) for i in hull.vertices]
                simp = _simplify_parcel_polygon(hpts, Polygon(hpts))
                snapped = _snap_polygon_to_straight_lines(simp, gray, ymask)
                if len(snapped) >= 3:
                    poly_h = Polygon(snapped)
                    if poly_h.is_valid and poly_h.area >= img_area * 0.015:
                        results.append(
                            DetectedCandidate(
                                index=len(results) + 1,
                                object_type="land_parcel",
                                confidence_score=0.92,
                                pixel_points=snapped,
                                pixel_area=round(float(poly_h.area), 2),
                                pixel_perimeter=round(float(poly_h.length), 2),
                                priority_score=round(180.0 * ((float(poly_h.area) / img_area) ** 0.18), 4),
                            )
                        )
        if results:
            break
    return results


def _detect_thick_dark_parcels(
    gray: np.ndarray, yellow_mask: np.ndarray, thick_dark: np.ndarray
) -> List[DetectedCandidate]:
    """Detect parcels enclosed by thick dark ink borders (e.g. parcel 05709)."""
    h, w = gray.shape
    img_area = float(h * w)

    close_rad = max(1, int(round(min(h, w) * 0.004)))
    closed = ndimage.binary_closing(thick_dark, structure=_disk_kernel(close_rad), iterations=1)
    filled = ndimage.binary_fill_holes(closed)
    hollow = filled & ~closed

    labels, n_comp = ndimage.label(hollow)
    results: List[DetectedCandidate] = []
    for lbl in range(1, n_comp + 1):
        comp = labels == lbl
        comp_area = float(np.count_nonzero(comp))
        if comp_area < img_area * 0.015 or comp_area > img_area * 0.70:
            continue
        # Fill internal text holes & smooth inward text dents (e.g. "14,50", "11,00" touching border)
        comp_solid = ndimage.binary_fill_holes(comp)
        smooth_rad = max(6, int(round(min(h, w) * 0.030)))
        comp_solid = ndimage.binary_closing(comp_solid, structure=_disk_kernel(smooth_rad))
        cand = _build_candidate(
            comp_solid, gray, yellow_mask, thick_dark, img_area, base_bonus=120.0
        )
        if cand is not None:
            results.append(cand)
    return results


def _detect_closed_interior_parcels(
    gray: np.ndarray, yellow_mask: np.ndarray, thick_dark: np.ndarray
) -> List[DetectedCandidate]:
    """Fallback: detect closed interior parcels on maps with thinner boundary lines."""
    h, w = gray.shape
    img_area = float(h * w)

    local_mean = ndimage.uniform_filter(gray.astype(np.float32), size=17)
    lines = (gray < (local_mean - 7.0)) | (gray < 125)
    closed_lines = ndimage.binary_closing(lines, structure=np.ones((3, 3), dtype=bool), iterations=1)
    interiors = ~closed_lines

    labels, n_comp = ndimage.label(interiors)
    results: List[DetectedCandidate] = []
    for lbl in range(1, n_comp + 1):
        comp = labels == lbl
        comp_area = float(np.count_nonzero(comp))
        if comp_area < img_area * 0.015 or comp_area > img_area * 0.45:
            continue
        ys, xs = np.nonzero(comp)
        if xs.min() <= 1 or ys.min() <= 1 or xs.max() >= w - 2 or ys.max() >= h - 2:
            continue
        comp_solid = ndimage.binary_fill_holes(comp)
        cand = _build_candidate(
            comp_solid, gray, yellow_mask, thick_dark, img_area, base_bonus=0.0
        )
        if cand is not None:
            results.append(cand)
    return results


def _adaptive_reduce_candidates(candidates: List[DetectedCandidate]) -> None:
    """Reduce detected outlines before computing the response and its raster overlay."""
    originals = [Polygon(candidate.pixel_points) for candidate in candidates]
    footprints = originals.copy()
    for i, (candidate, original) in enumerate(zip(candidates, originals)):
        _, max_deviation = _contour_budget(original.area)
        near_neighbor = any(j != i and original.distance(neighbor) <= max_deviation for j, neighbor in enumerate(footprints))
        best, best_ring = original, candidate.pixel_points
        for proposed, ring in _bounded_contour_approximations(original, candidate.pixel_points):
            if len(ring) >= len(best_ring):
                continue
            if near_neighbor:
                # Redundant collinear samples may be dropped even on a shared boundary.
                if not proposed.equals(original):
                    continue
            elif any(j != i and proposed.intersects(neighbor) for j, neighbor in enumerate(footprints)):
                continue
            best, best_ring = proposed, ring
        candidate.pixel_points = best_ring
        candidate.pixel_area = best.area
        candidate.pixel_perimeter = best.length
        footprints[i] = best


def _detect_polygons_internal(rgb: np.ndarray) -> Tuple[List[DetectedCandidate], bytes]:
    """Internal polygon detection using pure NumPy + SciPy + Pillow + Shapely."""
    rgb = _auto_enhance_for_detection(rgb)
    gray = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    hue, sat, val = _rgb_to_hsv_np(rgb)
    median_s = float(np.median(sat))
    yellow_mask = (hue >= 15) & (hue <= 45) & (sat >= max(45, int(median_s + 22))) & (val >= 110)

    h, w = gray.shape
    img_area = float(h * w)
    very_dark = gray < 105
    if min(h, w) < 600:
        thick_struct = np.ones((2, 2), dtype=bool)
    elif min(h, w) < 1100:
        thick_struct = _disk_kernel(1)
    else:
        thick_struct = _disk_kernel(2)
    thick_dark_raw = ndimage.binary_opening(very_dark, structure=thick_struct)

    # Remove small isolated text components (e.g. "04843", "05711") so they never bridge & split a parcel
    td_labels, td_n = ndimage.label(thick_dark_raw)
    thick_dark = np.zeros_like(thick_dark_raw)
    min_comp_px = max(40, int(img_area * 0.0015))
    min_span = max(18, int(min(h, w) * 0.08))
    for lbl in range(1, td_n + 1):
        comp = td_labels == lbl
        ys, xs = np.nonzero(comp)
        if len(xs) >= min_comp_px or (int(xs.max() - xs.min()) >= min_span) or (int(ys.max() - ys.min()) >= min_span):
            thick_dark |= comp

    candidates: List[DetectedCandidate] = []
    candidates.extend(_detect_yellow_parcels(rgb, gray, (hue, sat, val), thick_dark))
    candidates.extend(_detect_thick_dark_parcels(gray, yellow_mask, thick_dark))
    if not candidates:
        # Only accept closed interior parcels that actually have a visible yellow or dark border
        for c in _detect_closed_interior_parcels(gray, yellow_mask, thick_dark):
            if c.priority_score >= 15.0:
                candidates.append(c)

    candidates.sort(key=lambda c: (c.priority_score, c.pixel_area), reverse=True)

    # Deduplicate overlapping candidates and keep all genuinely strong parcels (supports 1, 2, or more parcels)
    deduped: List[DetectedCandidate] = []
    for cand in candidates:
        cand_poly = Polygon(cand.pixel_points)
        if not cand_poly.is_valid or cand_poly.area <= 0:
            continue
        is_dup = False
        for kept in deduped:
            kept_poly = Polygon(kept.pixel_points)
            inter_area = cand_poly.intersection(kept_poly).area
            min_area = min(cand_poly.area, kept_poly.area)
            if min_area > 0 and (inter_area / min_area) > 0.45:
                is_dup = True
                break
        if not is_dup:
            deduped.append(cand)

    if deduped:
        best_score = deduped[0].priority_score
        # Keep top parcel plus any other parcel with strong border (>= 55% of best score)
        candidates = [
            c for idx, c in enumerate(deduped)
            if idx == 0 or (c.priority_score >= best_score * 0.55 and c.priority_score >= 80.0)
        ]
    else:
        candidates = []

    _adaptive_reduce_candidates(candidates)
    for i, c in enumerate(candidates, start=1):
        c.index = i

    overlay_img = Image.fromarray(rgb.copy())
    draw = ImageDraw.Draw(overlay_img)
    for c in candidates:
        pts = c.pixel_points
        if len(pts) >= 3:
            draw.polygon(pts, outline=(37, 99, 235), width=5)
            for px, py in pts:
                draw.ellipse((px - 7, py - 7, px + 7, py + 7), fill=(37, 99, 235))

    out_buf = io.BytesIO()
    overlay_img.save(out_buf, format="PNG")
    return candidates, out_buf.getvalue()


def detect_land_parcels(image_bytes: bytes) -> Tuple[List[DetectedCandidate], bytes]:
    """Detect parcel boundaries from normalized image bytes."""
    img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    rgb = np.asarray(img, dtype=np.uint8)
    return _detect_polygons_internal(rgb)


def pixel_polygon_to_wgs84_geojson(
    pixel_points: List[Tuple[int, int]],
    image_width: int,
    image_height: int,
    meters_per_pixel: float = 0.25,
    origin_lon: float = 113.2394,
    origin_lat: float = -7.1872,
) -> dict:
    """Convert pixel polygon vertices into a closed GeoJSON Polygon near Sampang."""
    if not pixel_points:
        return {"type": "Polygon", "coordinates": [[]]}

    deg_per_meter_lat = 1.0 / 111320.0
    deg_per_meter_lon = 1.0 / (111320.0 * abs(np.cos(np.radians(origin_lat))))

    ring = []
    for px, py in pixel_points:
        dx_m = (float(px) - image_width / 2.0) * meters_per_pixel
        dy_m = (image_height / 2.0 - float(py)) * meters_per_pixel
        lon = origin_lon + dx_m * deg_per_meter_lon
        lat = origin_lat + dy_m * deg_per_meter_lat
        ring.append([round(lon, 7), round(lat, 7)])

    if ring[0] != ring[-1]:
        ring.append(ring[0])

    return {"type": "Polygon", "coordinates": [ring]}
