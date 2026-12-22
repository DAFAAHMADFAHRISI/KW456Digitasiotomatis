"""Unified database-free FastAPI application for Land Digitizer."""

import json
import logging
import re
import uuid
from pathlib import Path
from typing import List, Literal, Optional, Tuple

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, FiniteFloat
from pyproj.exceptions import CRSError

from services.cad_export_service import (
    ControlPoint,
    MeasurementForExport,
    ParcelForExport,
    compute_metric_stats,
    export_parcel_batch,
    export_parcel_data,
)
from services.pdf_vision_service import (
    decode_direct_image,
    detect_land_parcels,
)

ROOT_DIR = Path(__file__).resolve().parent
STORAGE_ROOT = ROOT_DIR / "storage"
UPLOADS_DIR = STORAGE_ROOT / "uploads"
EXPORTS_DIR = STORAGE_ROOT / "exports"
OUTPUT_DIR = ROOT_DIR / "output"
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"

UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Land Digitizer (Stateless)", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/storage", StaticFiles(directory=str(STORAGE_ROOT)), name="storage")


def normalize_export_stem(custom_filename: Optional[str]) -> str:
    """Use a safe basename, removing an export extension before appending the chosen one."""
    name = (custom_filename or "").strip().replace("\\", "/").split("/")[-1]
    name = re.sub(r"(?:_shp\.zip|\.geojson|\.gpkg|\.dxf|\.dwg|\.shp|\.zip)+$", "", name, flags=re.IGNORECASE)
    return re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._-")[:100].strip("._-") or "hasil_digitasi"


class ExportPayload(BaseModel):
    pixel_points: List[Tuple[FiniteFloat, FiniteFloat]]
    meters_per_pixel: FiniteFloat = Field(default=0.25, gt=0)
    projected_crs: str = "EPSG:23836"
    custom_filename: Optional[str] = None
    export_format: str = "dxf"
    anchor_x: Optional[FiniteFloat] = None
    anchor_y: Optional[FiniteFloat] = None
    nama_pemilik: Optional[str] = None
    no_hak: Optional[str] = None
    nib: Optional[str] = None
    desa: Optional[str] = None
    kecamatan: Optional[str] = None
    keterangan: Optional[str] = None


class BatchAttributes(BaseModel):
    nama_pemilik: str = ""
    no_hak: str = ""
    nib: str = ""
    desa: str = ""
    kecamatan: str = ""
    keterangan: str = ""


class MeasurementPayload(BaseModel):
    points: List[Tuple[FiniteFloat, FiniteFloat]] = Field(min_length=3)
    nodes: List[int] = Field(min_length=3)
    starts: List[int] = Field(min_length=3)
    lengths: List[FiniteFloat] = Field(min_length=3)
    area: FiniteFloat = Field(gt=0)
    method: str
    sources: List[str]
    constrained: bool


class BatchParcelPayload(BaseModel):
    parcel_id: int = Field(ge=0)
    k_id: str = Field(pattern=r"^K[0-9]+$", max_length=20)
    pixel_points: List[Tuple[FiniteFloat, FiniteFloat]] = Field(min_length=3)
    attributes: BatchAttributes = Field(default_factory=BatchAttributes)
    official_area_m2: Optional[FiniteFloat] = Field(default=None, gt=0)
    measurement: Optional[MeasurementPayload] = None


class ControlPayload(BaseModel):
    node: int = Field(ge=0)
    pixel: Tuple[FiniteFloat, FiniteFloat]
    xy: Tuple[FiniteFloat, FiniteFloat]


class BatchExportPayload(BaseModel):
    parcels: List[BatchParcelPayload] = Field(min_length=1)
    reference_pixel: Tuple[FiniteFloat, FiniteFloat]
    meters_per_pixel: FiniteFloat = Field(gt=0)
    area_scale_factor: Optional[FiniteFloat] = Field(default=None, gt=0)
    georeferenced: bool = False
    control_points: List[ControlPayload] = Field(default_factory=list)
    projected_crs: str = Field(pattern=r"^EPSG:[0-9]+$")
    custom_filename: str = ""
    export_format: Literal["geojson", "shapefile", "geopackage", "dxf"]
    anchor_x: Optional[FiniteFloat] = None
    anchor_y: Optional[FiniteFloat] = None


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

    try:
        extracted = decode_direct_image(raw_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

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
        local = [(x * meters_per_pixel, -y * meters_per_pixel) for x, y in cand.pixel_points]
        geojson_geom = {"type": "Polygon", "coordinates": [local + local[:1]]}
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
                "geo_status": "local",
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


@app.post("/api/digitize/decode")
def decode_tiff_for_browser(file: UploadFile = File(...)) -> Response:
    """Decode TIFF variants that browser codecs cannot open, without storing uploads."""
    if Path(file.filename or "").suffix.lower() not in {".tif", ".tiff"}:
        raise HTTPException(status_code=400, detail="Hanya TIFF yang didukung oleh endpoint ini.")
    try:
        extracted = decode_direct_image(file.file.read(), formats=("TIFF",))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(content=extracted.image_bytes, media_type="image/png")


@app.post("/api/export")
def export_cad(payload: ExportPayload) -> dict:
    """Export edited pixel polygon to GeoJSON/Shapefile/GeoPackage/DXF without database."""
    if len(payload.pixel_points) < 3:
        raise HTTPException(status_code=400, detail="Minimal 3 titik poligon.")

    stem = normalize_export_stem(payload.custom_filename)

    attributes = {
        "nama_pemilik": payload.nama_pemilik or "",
        "no_hak": payload.no_hak or "",
        "nib": payload.nib or "",
        "desa": payload.desa or "",
        "kecamatan": payload.kecamatan or "",
        "keterangan": payload.keterangan or "",
    }

    try:
        result = export_parcel_data(
            pixel_points=payload.pixel_points,
            export_format=payload.export_format,
            output_dir=EXPORTS_DIR,
            filename_stem=stem,
            meters_per_pixel=payload.meters_per_pixel,
            target_projected_crs=payload.projected_crs,
            anchor_x=payload.anchor_x,
            anchor_y=payload.anchor_y,
            attributes=attributes,
            extra_output_dir=OUTPUT_DIR,
        )
    except (ValueError, CRSError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    return {
        "requested_format": payload.export_format,
        "actual_format": result.actual_format,
        "filename": result.filename,
        "download_url": f"/api/exports/download/{result.filename}",
        "output_path": f"output/{result.filename}",
        "note": result.note,
    }


@app.post("/api/export/batch")
def export_batch(payload: BatchExportPayload, response: Response) -> dict:
    if (payload.anchor_x is None) != (payload.anchor_y is None):
        raise HTTPException(status_code=422, detail="Isi kedua koordinat acuan X dan Y.")
    stem = normalize_export_stem(payload.custom_filename)
    try:
        result = export_parcel_batch(
            parcels=[
                ParcelForExport(p.parcel_id, p.k_id, p.pixel_points, p.attributes.model_dump(), p.official_area_m2,
                                MeasurementForExport(**p.measurement.model_dump()) if p.measurement else None)
                for p in payload.parcels
            ],
            export_format=payload.export_format,
            output_dir=EXPORTS_DIR,
            filename_stem=stem,
            meters_per_pixel=payload.meters_per_pixel,
            area_scale_factor=payload.area_scale_factor,
            georeferenced=payload.georeferenced,
            control_points=[ControlPoint(**c.model_dump()) for c in payload.control_points],
            target_projected_crs=payload.projected_crs,
            reference_pixel=payload.reference_pixel,
            anchor_x=payload.anchor_x,
            anchor_y=payload.anchor_y,
            extra_output_dir=OUTPUT_DIR,
        )
    except CRSError as exc:
        raise HTTPException(status_code=422, detail="Kode CRS proyeksi tidak dikenal.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logging.getLogger(__name__).exception("Gagal membuat ekspor batch %s", payload.export_format)
        raise HTTPException(status_code=500, detail=f"Gagal membuat file {payload.export_format}. Periksa format atau ruang penyimpanan server.") from exc
    response.headers["X-Digitasi-Export"] = "export_parcel_batch:measurement-v2"
    return {
        "requested_format": payload.export_format,
        "actual_format": result.actual_format,
        "filename": result.filename,
        "download_url": f"/api/exports/download/{result.filename}",
        "output_path": f"output/{result.filename}",
        "note": result.note,
    }


@app.get("/api/exports/download/{filename}")
def download_export(filename: str) -> FileResponse:
    """Download an exported CAD/GeoJSON file."""
    target = (EXPORTS_DIR / filename).resolve()
    if not target.is_file() or target.parent != EXPORTS_DIR.resolve():
        raise HTTPException(status_code=404, detail="Export file not found")
    # The same filename can represent a newer export after another edit.
    return FileResponse(path=str(target), filename=filename, headers={"Cache-Control": "no-store"})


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
    @app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
    @app.api_route("/index.html", methods=["GET", "HEAD"], include_in_schema=False)
    def frontend_entry() -> FileResponse:
        # Revalidate the document that selects the hashed app and worker bundles.
        return FileResponse(FRONTEND_DIST / "index.html", headers={"Cache-Control": "no-cache"})

    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
