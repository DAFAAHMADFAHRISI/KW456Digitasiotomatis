"""Unified database-free FastAPI application for Land Digitizer."""

import json
import re
import uuid
from datetime import datetime
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from services.cad_export_service import (
    compute_metric_stats,
    export_polygon_to_cad,
    geojson_from_pixels,
)
from services.pdf_vision_service import (
    decode_direct_image,
    detect_land_parcels,
    pixel_polygon_to_wgs84_geojson,
)

ROOT_DIR = Path(__file__).resolve().parent
STORAGE_ROOT = ROOT_DIR / "storage"
UPLOADS_DIR = STORAGE_ROOT / "uploads"
EXPORTS_DIR = STORAGE_ROOT / "exports"
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"

UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
EXPORTS_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Land Digitizer (Stateless)", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/storage", StaticFiles(directory=str(STORAGE_ROOT)), name="storage")


class ExportPayload(BaseModel):
    pixel_points: List[List[int]]
    meters_per_pixel: float = 0.25
    projected_crs: str = "EPSG:32748"
    custom_filename: Optional[str] = None
    export_format: str = "dwg"


@app.get("/health")
def health_check() -> dict:
    """Verify API readiness (stateless, no database required)."""
    return {"status": "ok", "mode": "stateless"}


@app.post("/api/digitize/upload")
async def upload_and_detect(
    file: UploadFile = File(...),
    meters_per_pixel: float = Form(0.25),
) -> dict:
    """
    Upload a PDF (or image), automatically extract the last image in PDF,
    and detect the thickest yellow-border land parcel polygon via OpenCV.
    """
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="File kosong.")

    filename = file.filename or "upload.png"
    ext = Path(filename).suffix.lower()
    allowed_exts = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"}
    if ext not in allowed_exts:
        raise HTTPException(
            status_code=400,
            detail="Hanya file gambar yang didukung (.png, .jpg, .jpeg, .tif, .tiff, .bmp, .webp).",
        )

    extracted = decode_direct_image(raw_bytes)

    candidates, overlay_png = detect_land_parcels(extracted.image_bytes)

    token = uuid.uuid4().hex[:10]
    orig_png_name = f"{token}_page{extracted.selected_index}.png"
    overlay_png_name = f"{token}_overlay.png"

    (UPLOADS_DIR / orig_png_name).write_bytes(extracted.image_bytes)
    (UPLOADS_DIR / overlay_png_name).write_bytes(overlay_png)

    detected_payloads = []
    for cand in candidates:
        area_sqm, perimeter_m = compute_metric_stats(
            cand.pixel_points, meters_per_pixel=meters_per_pixel
        )
        geojson_geom = pixel_polygon_to_wgs84_geojson(
            cand.pixel_points,
            extracted.width,
            extracted.height,
            meters_per_pixel=meters_per_pixel,
        )
        detected_payloads.append(
            {
                "id": cand.index,
                "index": cand.index,
                "object_type": cand.object_type,
                "confidence_score": float(cand.confidence_score),
                "pixel_points": cand.pixel_points,
                "pixel_area": cand.pixel_area,
                "area_sqm": area_sqm,
                "perimeter_m": perimeter_m,
                "geojson": geojson_geom,
                "validation_status": "ready",
            }
        )

    return {
        "original_filename": filename,
        "total_pages": extracted.total_pages,
        "selected_page": extracted.selected_index,
        "source_mode": extracted.source_mode,
        "image_width": extracted.width,
        "image_height": extracted.height,
        "original_image_url": f"/storage/uploads/{orig_png_name}",
        "overlay_image_url": f"/storage/uploads/{overlay_png_name}",
        "detected_objects": detected_payloads,
    }


@app.post("/api/export")
def export_cad(payload: ExportPayload) -> dict:
    """Export edited pixel polygon directly to DWG/DXF/GeoJSON without database."""
    if len(payload.pixel_points) < 3:
        raise HTTPException(status_code=400, detail="Minimal 3 titik poligon.")

    pts = [(int(p[0]), int(p[1])) for p in payload.pixel_points]
    geojson_geom = geojson_from_pixels(pts, meters_per_pixel=payload.meters_per_pixel)

    raw_stem = (payload.custom_filename or "").strip()
    if raw_stem:
        clean_stem = Path(raw_stem).stem
        clean_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", clean_stem).strip("._-")
    else:
        clean_stem = ""
    stem = clean_stem or f"hasil_digitasi_{datetime.utcnow().strftime('%Y%m%d%H%M%S')}"

    result = export_polygon_to_cad(
        geojson_geom=geojson_geom,
        export_format=payload.export_format,
        output_dir=EXPORTS_DIR,
        filename_stem=stem,
        target_projected_crs=payload.projected_crs,
    )

    return {
        "requested_format": payload.export_format,
        "actual_format": result.actual_format,
        "filename": result.filename,
        "download_url": f"/api/exports/download/{result.filename}",
        "note": result.note,
    }


@app.get("/api/exports/download/{filename}")
def download_export(filename: str) -> FileResponse:
    """Download an exported CAD/GeoJSON file."""
    target = (EXPORTS_DIR / filename).resolve()
    if not target.is_file() or target.parent != EXPORTS_DIR.resolve():
        raise HTTPException(status_code=404, detail="Export file not found")
    return FileResponse(path=str(target), filename=filename)


@app.post("/api/exports/preview-upload")
async def preview_uploaded_cad(file: UploadFile = File(...)) -> dict:
    """Parse a user-selected .dwg or .dxf file and return geometry preview data."""
    import ezdxf

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="File kosong.")

    filename = file.filename or "model.dwg"
    ext = Path(filename).suffix.lower()
    if ext not in (".dwg", ".dxf"):
        raise HTTPException(
            status_code=400, detail="Pilih file dengan format .dwg atau .dxf."
        )

    temp_path = EXPORTS_DIR / f"_preview_{uuid.uuid4().hex[:8]}{ext}"
    temp_path.write_bytes(raw_bytes)
    try:
        dxf_source = (
            temp_path if ext == ".dxf" else EXPORTS_DIR / f"{Path(filename).stem}.dxf"
        )
        if not dxf_source.is_file():
            raise HTTPException(
                status_code=400,
                detail="File .dwg biner memerlukan ODAFileConverter.exe atau file .dxf.",
            )

        doc = ezdxf.readfile(str(dxf_source))
        msp = doc.modelspace()
        polygons: List[dict] = []
        for idx, entity in enumerate(msp.query("LWPOLYLINE")):
            pts = [[float(p[0]), float(p[1])] for p in entity.get_points("xy")]
            if pts and pts[0] != pts[-1]:
                pts.append(pts[0])
            polygons.append(
                {
                    "label": f"CAD-{idx + 1}",
                    "area_sqm": None,
                    "points": pts,
                }
            )

        all_pts = [pt for poly in polygons for pt in poly["points"]]
        if all_pts:
            xs = [p[0] for p in all_pts]
            ys = [p[1] for p in all_pts]
            bounds = {
                "min_x": min(xs),
                "min_y": min(ys),
                "max_x": max(xs),
                "max_y": max(ys),
            }
        else:
            bounds = {"min_x": 0.0, "min_y": 0.0, "max_x": 1.0, "max_y": 1.0}

        return {
            "filename": filename,
            "format": ext.lstrip("."),
            "file_size_bytes": len(raw_bytes),
            "total_entities": len(polygons),
            "bounds": bounds,
            "polygons": polygons,
        }
    finally:
        temp_path.unlink(missing_ok=True)


if FRONTEND_DIST.is_dir():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
