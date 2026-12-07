"""Pure NumPy + SciPy + Pillow + Shapely boundary detection (without OpenCV)."""

import io
from dataclasses import dataclass
from typing import List, Tuple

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


def decode_direct_image(image_bytes: bytes) -> ExtractedImageResult:
    """Decode a direct PNG/JPG/TIFF/BMP/WEBP upload into normalized PNG bytes."""
    try:
        img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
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
                if len(pts) > 2 and cx == sx and cy == sy and (nx, ny) == pts[1]:
                    pts.pop()
                    return pts
                pts.append((nx, ny))
                back_dir = (d + 4) % 8
                cx, cy = nx, ny
                found = True
                break
        if not found:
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


def _simplify_parcel_polygon(
    pts: List[Tuple[int, int]],
    img_diag: float,
    min_edge_ratio: float = 0.012,
    angle_deg: float = 12.0,
) -> List[Tuple[int, int]]:
    """Merge tiny near-duplicate vertices and drop near-collinear intermediate vertices."""
    if len(pts) <= 3:
        return pts

    min_edge = max(5.0, img_diag * min_edge_ratio)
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

    cos_thresh = float(np.cos(np.radians(angle_deg)))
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
    l1: Tuple[float, float, float], l2: Tuple[float, float, float], min_det: float = 0.08
) -> Tuple[float, float] | None:
    """Compute intersection of two normalized lines, rejecting near-parallel pairs."""
    a1, b1, c1 = l1
    a2, b2, c2 = l2
    det = a1 * b2 - a2 * b1
    if abs(det) < min_det:
        return None
    return ((b1 * c2 - b2 * c1) / det, (c1 * a2 - c2 * a1) / det)


def _snap_polygon_to_straight_lines(
    pts: List[Tuple[int, int]],
    gray: np.ndarray,
    yellow_mask: np.ndarray,
    dark_mask: np.ndarray | None = None,
) -> List[Tuple[int, int]]:
    """
    Snap polygon edges onto the outer dark boundary line (preferring dark non-yellow pixels
    when dark_mask is supplied, falling back to yellow/combined pixels on yellow-only edges).
    """
    n = len(pts)
    if n < 3:
        return pts

    h, w = gray.shape
    diag = float((h * h + w * w) ** 0.5)
    if dark_mask is not None:
        primary_mask = dark_mask & ~yellow_mask
        fallback_mask = dark_mask | yellow_mask
        band_half = max(5, int(round(diag * 0.007)))
        max_shift = max(8.0, diag * 0.018)
    else:
        primary_mask = (gray < 130) | yellow_mask
        fallback_mask = primary_mask
        band_half = max(6, int(round(diag * 0.012)))
        max_shift = max(12.0, diag * 0.03)

    fitted_lines: List[Tuple[float, float, float] | None] = []
    for i in range(n):
        p1 = np.array(pts[i], dtype=np.float64)
        p2 = np.array(pts[(i + 1) % n], dtype=np.float64)
        edge_vec = p2 - p1
        edge_len = float(np.linalg.norm(edge_vec))
        if edge_len < 8.0:
            fitted_lines.append(None)
            continue

        # Trim ends to avoid corner tick marks & Roman numerals
        trim = min(0.18, 5.0 / edge_len)
        s_p1 = p1 + trim * edge_vec
        s_p2 = p2 - trim * edge_vec
        ux, uy = edge_vec[0] / edge_len, edge_vec[1] / edge_len
        trimmed_len = edge_len * (1.0 - 2.0 * trim)

        x_min = max(0, int(min(s_p1[0], s_p2[0]) - band_half))
        x_max = min(w - 1, int(max(s_p1[0], s_p2[0]) + band_half))
        y_min = max(0, int(min(s_p1[1], s_p2[1]) - band_half))
        y_max = min(h - 1, int(max(s_p1[1], s_p2[1]) + band_half))

        line_fit = None
        for mask_try in (primary_mask, fallback_mask):
            roi_b = mask_try[y_min : y_max + 1, x_min : x_max + 1]
            ry, rx = np.nonzero(roi_b)
            if len(rx) < 5:
                continue
            gx = rx.astype(np.float64) + x_min
            gy = ry.astype(np.float64) + y_min
            dx = gx - s_p1[0]
            dy = gy - s_p1[1]
            along = dx * ux + dy * uy
            perp = np.abs(-dx * uy + dy * ux)
            keep = (along >= 0.0) & (along <= trimmed_len) & (perp <= band_half)
            if np.count_nonzero(keep) >= 5:
                sel_x = gx[keep]
                sel_y = gy[keep]
                sel_pts = np.column_stack([sel_x, sel_y])
                weights = np.maximum(1.0, 255.0 - gray[sel_y.astype(int), sel_x.astype(int)])
                line_fit = _fit_line_weighted_pca(sel_pts, weights)
                if line_fit is not None:
                    break
        fitted_lines.append(line_fit)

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
    """Enhance dark scans and low-contrast/washed-out bright scans before detection."""
    gray = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    mean_l = float(np.mean(gray))
    p2, p50, p95, p98 = [float(v) for v in np.percentile(gray, (2, 50, 95, 98))]

    if mean_l < 115:
        scale = 255.0 / max(1.0, p98 - p2)
        stretched = np.clip((rgb.astype(np.float32) - p2) * scale, 0, 255)
        gamma = max(0.55, min(0.85, mean_l / 165.0))
        return np.clip(((stretched / 255.0) ** gamma) * 255.0, 0, 255).astype(np.uint8)

    # Bright / genuinely washed-out low-contrast scan
    if (p95 - p2) < 40.0 and p50 > 225.0:
        lo = max(0.0, p2 - 15.0)
        hi = max(lo + 1.0, p98)
        scale = min(2.8, 255.0 / (hi - lo))
        new_gray = np.clip(255.0 - (hi - gray.astype(np.float32)) * scale, 0.0, 255.0)
        chroma = rgb.astype(np.float32) - gray.astype(np.float32)[:, :, None]
        boosted = np.clip(new_gray[:, :, None] + chroma * 1.35, 0.0, 255.0)
        return boosted.astype(np.uint8)

    return rgb


def _build_candidate(
    mask: np.ndarray,
    gray: np.ndarray,
    yellow_mask: np.ndarray,
    thick_dark: np.ndarray,
    img_area: float,
    img_diag: float,
    eps_ratio: float = 0.012,
    base_bonus: float = 0.0,
) -> DetectedCandidate | None:
    """Extract, simplify, snap, and score a single parcel mask."""
    raw_boundary = _trace_outer_boundary(mask)
    if len(raw_boundary) < 12:
        return None

    poly_raw = Polygon(raw_boundary)
    area = float(poly_raw.area)
    peri = float(poly_raw.length)
    if area < img_area * 0.015 or area > img_area * 0.75 or peri <= 0:
        return None

    simplified_dp = _douglas_peucker(raw_boundary, max(3.5, peri * eps_ratio))
    if len(simplified_dp) < 3:
        return None

    pts = _simplify_parcel_polygon(simplified_dp, img_diag)
    pts = _snap_polygon_to_straight_lines(pts, gray, yellow_mask)
    if len(pts) < 3:
        return None

    poly_final = Polygon(pts)
    if not poly_final.is_valid or poly_final.area < img_area * 0.015:
        return None

    h, w = gray.shape
    band_r = max(3, int(round(min(h, w) * 0.009)))
    dil = ndimage.binary_dilation(mask, structure=_disk_kernel(band_r))
    ero = ndimage.binary_erosion(mask, structure=_disk_kernel(band_r))
    band = dil & ~ero
    band_px = max(1.0, float(np.count_nonzero(band)))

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


def _compute_wall_and_line_masks(
    rgb: np.ndarray,
    gray: np.ndarray,
    hsv: Tuple[np.ndarray, np.ndarray, np.ndarray],
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Extract adaptive dark ink lines (excluding bright yellow), strong yellow, and yellow wall masks."""
    h, w = gray.shape
    hue, sat, val = hsv
    median_s = float(np.median(sat))

    r_ch = rgb[:, :, 0].astype(np.float32)
    g_ch = rgb[:, :, 1].astype(np.float32)
    b_ch = rgb[:, :, 2].astype(np.float32)
    yellowness = np.minimum(r_ch, g_ch) - b_ch
    median_y = float(np.median(yellowness))

    yellow_strong = (
        (hue >= 14.0)
        & (hue <= 52.0)
        & (sat >= max(42.0, median_s + 24.0))
        & (val >= 100.0)
        & (yellowness >= max(16.0, median_y + 10.0))
    )
    yellow_soft = (
        (hue >= 14.0)
        & (hue <= 54.0)
        & (sat >= max(36.0, median_s + 16.0))
        & (val >= 100.0)
        & (yellowness >= max(14.0, median_y + 8.0))
    )
    # Bright/medium yellow highlighter should not be misclassified as dark ink line
    yellow_bright = yellow_soft & (val >= 120.0)

    local_bg = ndimage.uniform_filter(gray.astype(np.float32), size=25)
    dark_raw = ((gray < (local_bg - 14.0)) & ~yellow_bright) | (gray < 125.0)
    # Remove isolated < 8px paper-fiber speckles while preserving thin 1px ink lines
    d_lbl, _ = ndimage.label(dark_raw, structure=np.ones((3, 3), dtype=bool))
    d_counts = np.bincount(d_lbl.ravel())
    dark_line = (d_lbl > 0) & (d_counts[d_lbl] >= 8)

    near_rad = min(14, max(8, int(round(min(h, w) * 0.025))))
    near_dark = ndimage.binary_dilation(dark_line, structure=_disk_kernel(near_rad))
    yellow_wall = yellow_strong | (yellow_soft & near_dark)
    return dark_line, yellow_strong, yellow_wall


def _grow_across_yellow_to_dark(
    comp: np.ndarray,
    dark_line: np.ndarray,
    yellow_wall: np.ndarray,
    h: int,
    w: int,
) -> np.ndarray:
    """
    Expand an enclosed interior component outward across the inner yellow wall
    until it stops directly on the outer dark boundary line.
    """
    max_grow = max(9, int(round(min(h, w) * 0.020)))
    rim = ndimage.binary_dilation(comp, structure=_disk_kernel(max_grow)) & ~comp
    rim_px = max(1, int(np.count_nonzero(rim)))
    if float(np.count_nonzero(rim & dark_line)) / rim_px < 0.02:
        return comp

    envelope = rim | comp
    stop_wall = ndimage.binary_dilation(dark_line, structure=np.ones((3, 3), dtype=bool))
    grown = comp.copy()
    step_kernel = np.ones((3, 3), dtype=bool)
    for _ in range(max_grow):
        nxt = (ndimage.binary_dilation(grown, structure=step_kernel) & ~stop_wall & envelope) | grown
        if np.array_equal(nxt, grown):
            break
        grown = nxt

    # Step 1 px onto the dark line center so the traced boundary sits directly on it
    grown_on_line = ndimage.binary_dilation(grown, structure=step_kernel) & envelope
    return ndimage.binary_fill_holes(grown_on_line)


def _score_inner_yellow_wall(
    pts: List[Tuple[int, int]],
    dark_line: np.ndarray,
    yellow_wall: np.ndarray,
    w: int,
    h: int,
) -> Tuple[float, float, float, float]:
    """
    Score each polygon edge for outer dark-line alignment and inner yellow-wall support.
    Using inward edge normals distinguishes the target parcel from neighbors sharing a wall.
    """
    if len(pts) < 3:
        return (0.0, 0.0, 0.0, 0.0)

    signed_area = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        signed_area += x1 * y2 - x2 * y1
    in_sign = 1.0 if signed_area >= 0.0 else -1.0

    yel_edges: List[float] = []
    dark_edges: List[float] = []
    max_in_depth = max(10, min(18, int(round(min(h, w) * 0.025))))
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        elen = float(np.hypot(x2 - x1, y2 - y1))
        if elen < 8.0:
            continue
        ux, uy = (x2 - x1) / elen, (y2 - y1) / elen
        nx, ny = -uy * in_sign, ux * in_sign
        samples = max(8, int(elen / 4.0))
        yh = 0
        dh = 0
        for s_i in range(1, samples):
            t = s_i / float(samples)
            sx = x1 + t * (x2 - x1)
            sy = y1 + t * (y2 - y1)
            d_hit = False
            for k in range(-4, 5):
                px, py = int(round(sx + k * nx)), int(round(sy + k * ny))
                if 0 <= px < w and 0 <= py < h and dark_line[py, px]:
                    d_hit = True
                    break
            if d_hit:
                dh += 1

            y_hit = False
            for k in range(1, max_in_depth + 1):
                px, py = int(round(sx + k * nx)), int(round(sy + k * ny))
                if 0 <= px < w and 0 <= py < h and yellow_wall[py, px]:
                    y_hit = True
                    break
            if y_hit:
                yh += 1

        denom = max(1, samples - 1)
        yel_edges.append(yh / denom)
        dark_edges.append(dh / denom)

    if not yel_edges:
        return (0.0, 0.0, 0.0, 0.0)
    inner_yel_mean = float(np.mean(yel_edges))
    inner_yel_frac = sum(1 for v in yel_edges if v >= 0.22) / len(yel_edges)
    outer_dark_mean = float(np.mean(dark_edges))
    outer_dark_min = float(min(dark_edges))
    return (inner_yel_mean, inner_yel_frac, outer_dark_mean, outer_dark_min)


def _detect_yellow_wall_black_line_parcels(
    gray: np.ndarray,
    dark_line: np.ndarray,
    yellow_wall: np.ndarray,
    thick_dark: np.ndarray,
) -> List[DetectedCandidate]:
    """
    Detect parcels where an inner yellow wall runs inside an outer dark boundary line.
    Combines yellow_wall | dark_line to seal gaps cleanly (preserving concave bays),
    then expands each interior outward onto the outer dark line and snaps edges to it.
    """
    h, w = gray.shape
    img_area = float(h * w)
    img_diag = float((h * h + w * w) ** 0.5)
    min_dim = min(h, w)
    if float(np.count_nonzero(yellow_wall)) / img_area < 0.0008:
        return []

    radii = [
        1,
        max(2, min(5, int(round(min_dim * 0.004)))),
        max(3, min(6, int(round(min_dim * 0.006)))),
        max(4, min(7, int(round(min_dim * 0.008)))),
        max(6, min(9, int(round(min_dim * 0.012)))),
        max(8, min(11, int(round(min_dim * 0.016)))),
    ]
    # Deduplicate while preserving ascending order
    seen_r: List[int] = []
    for r in radii:
        if r not in seen_r:
            seen_r.append(r)

    combined = yellow_wall | dark_line
    results: List[DetectedCandidate] = []
    # Try yellow_wall alone first (avoids interior paper-fiber splits), then combined yellow | dark
    for wall_src in (yellow_wall, combined):
        for r_close in seen_r:
            k_size = 2 * r_close + 1
            barrier = ndimage.binary_closing(wall_src, structure=np.ones((k_size, k_size), dtype=bool))
            filled = ndimage.binary_fill_holes(barrier)
            interior = filled & ~barrier

            labels, n_comp = ndimage.label(interior)
            stage_cands: List[DetectedCandidate] = []
            for lbl in range(1, n_comp + 1):
                comp = labels == lbl
                ys, xs = np.nonzero(comp)
                if len(xs) < img_area * 0.015 or len(xs) > img_area * 0.75:
                    continue
                bx, by, bx2, by2 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
                touches = int(bx <= 2) + int(by <= 2) + int(bx2 >= w - 3) + int(by2 >= h - 3)
                if touches >= 3:
                    continue

                grown = _grow_across_yellow_to_dark(comp, dark_line, yellow_wall, h, w)
                raw_boundary = _trace_outer_boundary(grown)
                if len(raw_boundary) < 12:
                    continue

                poly_raw = Polygon(raw_boundary)
                area = float(poly_raw.area)
                peri = float(poly_raw.length)
                if area < img_area * 0.015 or area > img_area * 0.78 or peri <= 0:
                    continue

                eps = max(2.5, min(6.5, peri * 0.003))
                dp = _douglas_peucker(raw_boundary, eps)
                if len(dp) < 3:
                    continue
                simp = _simplify_parcel_polygon(dp, img_diag, min_edge_ratio=0.011, angle_deg=11.0)
                snapped = _snap_polygon_to_straight_lines(simp, gray, yellow_wall, dark_mask=dark_line)
                cleaned = _simplify_parcel_polygon(snapped, img_diag, min_edge_ratio=0.012, angle_deg=12.0)
                pts_final = cleaned if len(cleaned) >= 3 and Polygon(cleaned).is_valid else snapped
                if len(pts_final) < 3:
                    continue

                poly_final = Polygon(pts_final)
                if not poly_final.is_valid or poly_final.area < img_area * 0.015:
                    continue

                ym, yf, dm, dmin = _score_inner_yellow_wall(pts_final, dark_line, yellow_wall, w, h)
                if yf < 0.15 and ym < 0.06 and dm < 0.50:
                    continue

                compactness = (4.0 * np.pi * float(poly_final.area)) / max(1.0, float(poly_final.length) ** 2)
                yellow_bonus = 120.0 if (yf >= 0.30 or ym >= 0.14) else 0.0
                priority = (
                    yellow_bonus
                    + ym * 260.0
                    + yf * 220.0
                    + dm * 180.0
                    + dmin * 140.0
                    + 10.0 * compactness
                ) * ((float(poly_final.area) / img_area) ** 0.16)

                conf = min(0.99, 0.80 + 0.12 * yf + 0.07 * dm)
                stage_cands.append(
                    DetectedCandidate(
                        index=1,
                        object_type="land_parcel",
                        confidence_score=round(conf, 5),
                        pixel_points=pts_final,
                        pixel_area=round(float(poly_final.area), 2),
                        pixel_perimeter=round(float(poly_final.length), 2),
                        priority_score=round(priority, 4),
                    )
                )

            if stage_cands:
                results.extend(stage_cands)
                stage_cands.sort(key=lambda c: c.priority_score, reverse=True)
                best_top = stage_cands[0]
                ym_b, yf_b, dm_b, _ = _score_inner_yellow_wall(best_top.pixel_points, dark_line, yellow_wall, w, h)
                if yf_b >= 0.55 and dm_b >= 0.50:
                    return results
        if results:
            break
    return results


def _detect_yellow_parcels(
    rgb: np.ndarray, gray: np.ndarray, hsv: Tuple[np.ndarray, np.ndarray, np.ndarray], thick_dark: np.ndarray
) -> List[DetectedCandidate]:
    """Detect yellow-highlighted parcel loops (without premature ConvexHull)."""
    h, w = gray.shape
    img_area = float(h * w)
    img_diag = float((h * h + w * w) ** 0.5)
    hue, sat, val = hsv
    median_s = float(np.median(sat))

    results: List[DetectedCandidate] = []
    for s_off, v_min, r_ratio in ((28, 110, 0.006), (18, 120, 0.011)):
        s_min = max(42, int(median_s + s_off))
        if s_min >= 240:
            continue
        ymask = (hue >= 14) & (hue <= 52) & (sat >= s_min) & (val >= v_min)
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
            if len(xs) < img_area * 0.015:
                continue
            bx, by, bx2, by2 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
            touches = int(bx <= 2) + int(by <= 2) + int(bx2 >= w - 3) + int(by2 >= h - 3)
            if touches >= 3:
                continue
            cand = _build_candidate(comp, gray, ymask, thick_dark, img_area, img_diag, eps_ratio=0.007, base_bonus=25.0)
            if cand is not None:
                results.append(cand)
        if results:
            break
    return results


def _detect_yellow_hull_fallback(
    gray: np.ndarray, yellow_mask: np.ndarray
) -> List[DetectedCandidate]:
    """Last-resort fallback when yellow border has a wide open gap (e.g. dashed 4th edge)."""
    h, w = gray.shape
    img_area = float(h * w)
    img_diag = float((h * h + w * w) ** 0.5)
    k_rad = max(2, int(round(min(h, w) * 0.008)))
    closed = ndimage.binary_closing(yellow_mask, structure=_disk_kernel(k_rad), iterations=2)
    c_labels, c_n = ndimage.label(closed)
    results: List[DetectedCandidate] = []

    # Merge non-noise yellow components if individual fragments are small
    counts = np.bincount(c_labels.ravel())
    valid_mask = (c_labels > 0) & (counts[c_labels] >= 18)
    ys_all, xs_all = np.nonzero(valid_mask)
    if len(xs_all) >= 20:
        bx, by, bx2, by2 = int(xs_all.min()), int(ys_all.min()), int(xs_all.max()), int(ys_all.max())
        bbox_area = float((bx2 - bx + 1) * (by2 - by + 1))
        if img_area * 0.02 <= bbox_area <= img_area * 0.78:
            pts_xy = np.column_stack([xs_all, ys_all])
            try:
                hull = ConvexHull(pts_xy)
                hpts = [(int(pts_xy[i, 0]), int(pts_xy[i, 1])) for i in hull.vertices]
                simp = _simplify_parcel_polygon(_douglas_peucker(hpts, max(6.0, img_diag * 0.015)), img_diag)
                snapped = _snap_polygon_to_straight_lines(simp, gray, yellow_mask)
                if len(snapped) >= 3:
                    poly_h = Polygon(snapped)
                    if poly_h.is_valid and poly_h.area >= img_area * 0.015:
                        results.append(
                            DetectedCandidate(
                                index=1,
                                object_type="land_parcel",
                                confidence_score=0.88,
                                pixel_points=snapped,
                                pixel_area=round(float(poly_h.area), 2),
                                pixel_perimeter=round(float(poly_h.length), 2),
                                priority_score=round(60.0 * ((float(poly_h.area) / img_area) ** 0.18), 4),
                            )
                        )
            except Exception:
                pass
    if results:
        return results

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
        simp = _simplify_parcel_polygon(_douglas_peucker(hpts, max(6.0, img_diag * 0.015)), img_diag)
        snapped = _snap_polygon_to_straight_lines(simp, gray, yellow_mask)
        if len(snapped) >= 3:
            poly_h = Polygon(snapped)
            if poly_h.is_valid and poly_h.area >= img_area * 0.015:
                results.append(
                    DetectedCandidate(
                        index=len(results) + 1,
                        object_type="land_parcel",
                        confidence_score=0.90,
                        pixel_points=snapped,
                        pixel_area=round(float(poly_h.area), 2),
                        pixel_perimeter=round(float(poly_h.length), 2),
                        priority_score=round(60.0 * ((float(poly_h.area) / img_area) ** 0.18), 4),
                    )
                )
    return results


def _detect_thick_dark_parcels(
    gray: np.ndarray, yellow_mask: np.ndarray, thick_dark: np.ndarray
) -> List[DetectedCandidate]:
    """Detect parcels enclosed by thick dark ink borders (e.g. parcel 05709)."""
    h, w = gray.shape
    img_area = float(h * w)
    img_diag = float((h * h + w * w) ** 0.5)

    close_rad = max(2, int(round(min(h, w) * 0.007)))
    closed = ndimage.binary_closing(thick_dark, structure=_disk_kernel(close_rad), iterations=2)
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
            comp_solid, gray, yellow_mask, thick_dark, img_area, img_diag, eps_ratio=0.025, base_bonus=120.0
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
    img_diag = float((h * h + w * w) ** 0.5)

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
            comp_solid, gray, yellow_mask, thick_dark, img_area, img_diag, eps_ratio=0.015, base_bonus=0.0
        )
        if cand is not None:
            results.append(cand)
    return results


def _detect_polygons_internal(rgb: np.ndarray) -> Tuple[List[DetectedCandidate], bytes]:
    """Internal polygon detection using pure NumPy + SciPy + Pillow + Shapely."""
    rgb = _auto_enhance_for_detection(rgb)
    gray = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    hsv = _rgb_to_hsv_np(rgb)
    dark_line, yellow_strong, yellow_wall = _compute_wall_and_line_masks(rgb, gray, hsv)

    h, w = gray.shape
    very_dark = gray < 105
    if min(h, w) < 600:
        thick_struct = np.ones((2, 2), dtype=bool)
    elif min(h, w) < 1100:
        thick_struct = _disk_kernel(1)
    else:
        thick_struct = _disk_kernel(2)
    thick_dark = ndimage.binary_opening(very_dark, structure=thick_struct)

    candidates: List[DetectedCandidate] = []
    candidates.extend(_detect_yellow_wall_black_line_parcels(gray, dark_line, yellow_wall, thick_dark))
    if not candidates:
        candidates.extend(_detect_yellow_parcels(rgb, gray, hsv, thick_dark))
    candidates.extend(_detect_thick_dark_parcels(gray, yellow_wall, thick_dark))
    if not candidates:
        candidates.extend(_detect_closed_interior_parcels(gray, yellow_wall, thick_dark))
    if not candidates:
        candidates.extend(_detect_yellow_hull_fallback(gray, yellow_strong))

    candidates.sort(key=lambda c: (c.priority_score, c.pixel_area), reverse=True)
    candidates = candidates[:1]  # 1 map = 1 best parcel polygon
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
