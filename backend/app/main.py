"""FastAPI application entrypoint with PDF 3rd-image detection, GeoJSON, and DWG/DXF export."""

import json
import re
import uuid
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db, transaction_scope
from app.models.detected_object import DetectedObject
from app.models.digitization_job import DigitizationJob
from app.models.digitized_feature import DigitizedFeature
from app.models.enums import (
    DetectedValidationStatus,
    ExportFormat,
    ExportStatus,
    FeatureValidationStatus,
    LogLevel,
    ProcessingStatus,
    UploadStatus,
)
from app.models.export_history import ExportHistory
from app.models.processing_log import ProcessingLog
from app.models.project import Project
from app.models.uploaded_file import UploadedFile
from app.repositories.project_repository import ProjectRepository
from app.schemas.digitization_job import DigitizationJobRead
from app.schemas.processing_log import ProcessingLogRead
from app.schemas.project import ProjectCreate, ProjectRead
from app.services.cad_export_service import export_features_to_cad
from app.services.digitization_service import DigitizationService
from app.services.pdf_vision_service import (
    decode_direct_image,
    detect_land_parcels,
    extract_last_image_from_pdf,
    pixel_polygon_to_wgs84_geojson,
)
from app.utils.spatial import prepare_multipolygon_for_db

settings = get_settings()
STORAGE_ROOT = Path(__file__).resolve().parent.parent / "storage"
UPLOADS_DIR = STORAGE_ROOT / "uploads"
EXPORTS_DIR = STORAGE_ROOT / "exports"
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
EXPORTS_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title=settings.APP_NAME, version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/storage", StaticFiles(directory=str(STORAGE_ROOT)), name="storage")


class UpdatePixelsRequest(BaseModel):
    pixel_points: List[List[int]]
    image_width: int
    image_height: int
    meters_per_pixel: float = 0.25


class PromoteRequest(BaseModel):
    project_id: int
    feature_code: str
    feature_name: Optional[str] = None
    created_by: int = 1
    geojson: Optional[Dict[str, Any]] = None
    projected_crs: str = "EPSG:32748"


class ExportRequest(BaseModel):
    user_id: int = 1
    export_format: str = "dwg"
    projected_crs: str = "EPSG:32748"
    custom_filename: Optional[str] = None
    feature_ids: Optional[List[int]] = None


@app.get("/health")
def health_check(db: Session = Depends(get_db)) -> dict:
    """Verify FastAPI and MySQL 8.0+ database connectivity."""
    version = db.execute(text("SELECT VERSION()")).scalar_one()
    return {"status": "ok", "database": "mysql", "version": version}


@app.get("/api/projects", response_model=List[ProjectRead])
def list_projects(db: Session = Depends(get_db)) -> List[ProjectRead]:
    """Return all digitization projects."""
    return ProjectRepository(db).list_all()


@app.post("/api/projects", response_model=ProjectRead, status_code=201)
def create_project(payload: ProjectCreate, db: Session = Depends(get_db)) -> ProjectRead:
    """Create a new digitization project."""
    repo = ProjectRepository(db)
    if repo.get_by_code(payload.project_code) is not None:
        raise HTTPException(status_code=409, detail="project_code already exists")
    with transaction_scope(db):
        project = Project(**payload.model_dump())
        return repo.add(project)


@app.post("/api/digitize/upload")
async def upload_and_detect(
    file: UploadFile = File(...),
    project_id: int = Form(1),
    user_id: int = Form(1),
    meters_per_pixel: float = Form(0.25),
    db: Session = Depends(get_db),
) -> dict:
    """
    Upload a PDF (or image), automatically select the image/page containing
    land-parcel boundary lines, detect polygons via OpenCV, and store in MySQL.
    """
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="File kosong.")

    filename = file.filename or "upload.pdf"
    ext = Path(filename).suffix.lower()

    if ext == ".pdf":
        extracted = extract_last_image_from_pdf(raw_bytes)
        file_type = "pdf"
    else:
        extracted = decode_direct_image(raw_bytes)
        file_type = ext.lstrip(".") or "png"

    candidates, overlay_png = detect_land_parcels(extracted.image_bytes)

    token = uuid.uuid4().hex[:10]
    raw_store_name = f"{token}_{Path(filename).name}"
    orig_png_name = f"{token}_page{extracted.selected_index}.png"
    overlay_png_name = f"{token}_overlay.png"

    (UPLOADS_DIR / raw_store_name).write_bytes(raw_bytes)
    (UPLOADS_DIR / orig_png_name).write_bytes(extracted.image_bytes)
    (UPLOADS_DIR / overlay_png_name).write_bytes(overlay_png)

    job_code = f"JOB-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{token[:4].upper()}"
    now = datetime.utcnow()

    detected_payloads = []
    with transaction_scope(db):
        uploaded = UploadedFile(
            project_id=project_id,
            uploaded_by=user_id,
            original_filename=filename,
            stored_filename=raw_store_name,
            file_path=f"/storage/uploads/{raw_store_name}",
            file_type=file_type,
            file_size=len(raw_bytes),
            total_pages=extracted.total_pages,
            selected_page=extracted.selected_index,
            image_width=extracted.width,
            image_height=extracted.height,
            coordinate_system="EPSG:4326",
            upload_status=UploadStatus.completed,
        )
        db.add(uploaded)
        db.flush()

        job = DigitizationJob(
            project_id=project_id,
            file_id=uploaded.id,
            user_id=user_id,
            job_code=job_code,
            processing_type="pdf_third_image_parcel_detection"
            if file_type == "pdf"
            else "image_parcel_detection",
            ai_model="OpenCV-Contour-Parcel-v1",
            processing_status=ProcessingStatus.completed,
            progress=100,
            total_detected=len(candidates),
            total_polygons=len(candidates),
            started_at=now,
            completed_at=now,
        )
        db.add(job)
        db.flush()

        for cand in candidates:
            raw_geojson = pixel_polygon_to_wgs84_geojson(
                cand.pixel_points,
                extracted.width,
                extracted.height,
                meters_per_pixel=meters_per_pixel,
            )
            processed = prepare_multipolygon_for_db(raw_geojson)
            det = DetectedObject(
                job_id=job.id,
                object_type=cand.object_type,
                confidence_score=Decimal(str(cand.confidence_score)),
                geometry=processed.wkt_text,
                geometry_geojson=processed.geojson_text,
                area=processed.area_sqm,
                perimeter=processed.perimeter_m,
                validation_status=DetectedValidationStatus.pending,
            )
            db.add(det)
            db.flush()
            detected_payloads.append(
                {
                    "id": det.id,
                    "index": cand.index,
                    "object_type": det.object_type,
                    "confidence_score": float(det.confidence_score),
                    "pixel_points": cand.pixel_points,
                    "pixel_area": cand.pixel_area,
                    "area_sqm": det.area,
                    "perimeter_m": det.perimeter,
                    "geojson": json.loads(det.geometry_geojson or "{}"),
                    "validation_status": det.validation_status.value,
                }
            )

        db.add(
            ProcessingLog(
                job_id=job.id,
                stage="pdf_extract_and_detect",
                message=(
                    f"Ekstrak gambar/halaman ke-{extracted.selected_index} "
                    f"({extracted.source_mode}) dari {extracted.total_pages} halaman; "
                    f"terdeteksi {len(candidates)} kandidat poligon."
                ),
                progress=100,
                log_level=LogLevel.info,
            )
        )

    return {
        "file_id": uploaded.id,
        "job_id": job.id,
        "job_code": job.job_code,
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


@app.put("/api/detected-objects/{detected_id}/pixels")
def update_detected_pixels(
    detected_id: int, payload: UpdatePixelsRequest, db: Session = Depends(get_db)
) -> dict:
    """Update a detected_object geometry from user-edited pixel vertices."""
    detected = db.get(DetectedObject, detected_id)
    if detected is None:
        raise HTTPException(status_code=404, detail="DetectedObject not found")
    if len(payload.pixel_points) < 3:
        raise HTTPException(status_code=400, detail="Minimal 3 titik poligon.")

    pts = [(int(p[0]), int(p[1])) for p in payload.pixel_points]
    raw_geojson = pixel_polygon_to_wgs84_geojson(
        pts,
        payload.image_width,
        payload.image_height,
        meters_per_pixel=payload.meters_per_pixel,
    )
    processed = prepare_multipolygon_for_db(raw_geojson)

    with transaction_scope(db):
        detected.geometry = processed.wkt_text
        detected.geometry_geojson = processed.geojson_text
        detected.area = processed.area_sqm
        detected.perimeter = processed.perimeter_m
        detected.validation_status = DetectedValidationStatus.corrected

    return {
        "id": detected.id,
        "pixel_points": pts,
        "area_sqm": detected.area,
        "perimeter_m": detected.perimeter,
        "geojson": json.loads(processed.geojson_text),
        "validation_status": detected.validation_status.value,
    }


@app.post("/api/detected-objects/{detected_id}/promote")
def promote_detected(
    detected_id: int, payload: PromoteRequest, db: Session = Depends(get_db)
) -> dict:
    """Promote a selected detected_object (with optional edited GeoJSON) into digitized_features."""
    detected = db.get(DetectedObject, detected_id)
    if detected is None:
        raise HTTPException(status_code=404, detail="DetectedObject not found")

    if payload.geojson is not None:
        processed = prepare_multipolygon_for_db(
            payload.geojson,
            source_crs="EPSG:4326",
            storage_crs="EPSG:4326",
            projected_crs=payload.projected_crs,
        )
        with transaction_scope(db):
            detected.validation_status = DetectedValidationStatus.corrected
            feature = DigitizedFeature(
                project_id=payload.project_id,
                job_id=detected.job_id,
                detected_object_id=detected.id,
                feature_code=payload.feature_code,
                feature_name=payload.feature_name,
                feature_type=detected.object_type,
                geometry=processed.wkt_text,
                geometry_geojson=processed.geojson_text,
                area=processed.area_sqm,
                perimeter=processed.perimeter_m,
                coordinate_system=processed.coordinate_system,
                validation_status=FeatureValidationStatus.approved,
                created_by=payload.created_by,
            )
            db.add(feature)
            db.flush()
    else:
        feature = DigitizationService(db).promote_detected_object(
            detected_object_id=detected_id,
            project_id=payload.project_id,
            feature_code=payload.feature_code,
            feature_name=payload.feature_name,
            created_by=payload.created_by,
            projected_crs=payload.projected_crs,
        )

    return {
        "feature_id": feature.id,
        "feature_code": feature.feature_code,
        "feature_name": feature.feature_name,
        "area_sqm": feature.area,
        "perimeter_m": feature.perimeter,
        "coordinate_system": feature.coordinate_system,
    }


@app.get("/api/projects/{project_id}/geojson")
def get_project_geojson(project_id: int, db: Session = Depends(get_db)) -> dict:
    """Return all digitized features of a project as GeoJSON FeatureCollection."""
    project = ProjectRepository(db).get_by_id(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return DigitizationService(db).export_project_geojson(project_id)


@app.post("/api/projects/{project_id}/export")
def export_project(
    project_id: int, payload: ExportRequest, db: Session = Depends(get_db)
) -> dict:
    """Export digitized_features to DWG, DXF, or GeoJSON and record in export_history."""
    project = ProjectRepository(db).get_by_id(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")

    stmt = select(DigitizedFeature).where(DigitizedFeature.project_id == project_id)
    if payload.feature_ids:
        stmt = stmt.where(DigitizedFeature.id.in_(payload.feature_ids))
    features = list(db.scalars(stmt).all())
    if not features:
        raise HTTPException(
            status_code=400, detail="Belum ada polygon final untuk diekspor."
        )

    raw_stem = (payload.custom_filename or "").strip()
    if raw_stem:
        clean_stem = Path(raw_stem).stem
        clean_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", clean_stem).strip("._-")
    else:
        clean_stem = ""
    stem = clean_stem or f"{project.project_code}_{datetime.utcnow().strftime('%Y%m%d%H%M%S')}"

    result = export_features_to_cad(
        features=features,
        export_format=payload.export_format,
        output_dir=EXPORTS_DIR,
        filename_stem=stem,
        target_projected_crs=payload.projected_crs,
    )

    with transaction_scope(db):
        history = ExportHistory(
            project_id=project_id,
            user_id=payload.user_id,
            export_format=ExportFormat(result.actual_format),
            file_path=f"/storage/exports/{result.filename}",
            export_status=ExportStatus.completed,
        )
        db.add(history)
        db.flush()

    return {
        "export_id": history.id,
        "requested_format": payload.export_format,
        "actual_format": result.actual_format,
        "filename": result.filename,
        "download_url": f"/api/exports/download/{result.filename}",
        "note": result.note,
    }


@app.get("/api/projects/{project_id}/exports")
def list_project_exports(project_id: int, db: Session = Depends(get_db)) -> List[dict]:
    """Return export history records for a project."""
    rows = list(
        db.scalars(
            select(ExportHistory)
            .where(ExportHistory.project_id == project_id)
            .order_by(ExportHistory.id.desc())
        ).all()
    )
    return [
        {
            "id": r.id,
            "project_id": r.project_id,
            "user_id": r.user_id,
            "export_format": r.export_format.value,
            "filename": Path(r.file_path).name,
            "download_url": f"/api/exports/download/{Path(r.file_path).name}",
            "export_status": r.export_status.value,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in rows
    ]


def _parse_dxf_for_preview(dxf_path: Path) -> List[dict]:
    """Parse LWPOLYLINE and MTEXT entities from a DXF file for SVG preview."""
    import ezdxf

    doc = ezdxf.readfile(str(dxf_path))
    msp = doc.modelspace()
    labels: List[str] = [e.plain_text().split("\n")[0] for e in msp.query("MTEXT")]
    polygons: List[dict] = []
    for idx, entity in enumerate(msp.query("LWPOLYLINE")):
        pts = [[float(p[0]), float(p[1])] for p in entity.get_points("xy")]
        if pts and pts[0] != pts[-1]:
            pts.append(pts[0])
        polygons.append(
            {
                "label": labels[idx] if idx < len(labels) else f"CAD-{idx + 1}",
                "area_sqm": None,
                "points": pts,
            }
        )
    return polygons


def _build_preview_payload(filename: str, fmt: str, size_bytes: int, polygons: List[dict]) -> dict:
    all_pts = [pt for poly in polygons for pt in poly["points"]]
    if all_pts:
        xs = [p[0] for p in all_pts]
        ys = [p[1] for p in all_pts]
        bounds = {"min_x": min(xs), "min_y": min(ys), "max_x": max(xs), "max_y": max(ys)}
    else:
        bounds = {"min_x": 0.0, "min_y": 0.0, "max_x": 1.0, "max_y": 1.0}
    return {
        "filename": filename,
        "format": fmt,
        "file_size_bytes": size_bytes,
        "total_entities": len(polygons),
        "bounds": bounds,
        "polygons": polygons,
    }


@app.post("/api/exports/preview-upload")
async def preview_uploaded_cad(file: UploadFile = File(...)) -> dict:
    """Parse a user-selected .dwg or .dxf file and return geometry preview data."""
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="File kosong.")

    filename = file.filename or "model.dwg"
    ext = Path(filename).suffix.lower()
    if ext not in (".dwg", ".dxf"):
        raise HTTPException(status_code=400, detail="Pilih file dengan format .dwg atau .dxf.")

    temp_path = EXPORTS_DIR / f"_preview_{uuid.uuid4().hex[:8]}{ext}"
    temp_path.write_bytes(raw_bytes)
    try:
        if ext == ".dxf":
            polygons = _parse_dxf_for_preview(temp_path)
            return _build_preview_payload(filename, "dxf", len(raw_bytes), polygons)

        # For .dwg: try matching DXF in exports dir or ODAFileConverter if installed
        companion_dxf = EXPORTS_DIR / f"{Path(filename).stem}.dxf"
        if companion_dxf.is_file():
            polygons = _parse_dxf_for_preview(companion_dxf)
            return _build_preview_payload(filename, "dwg", len(raw_bytes), polygons)

        raise HTTPException(
            status_code=400,
            detail=(
                "File .dwg biner memerlukan ODAFileConverter.exe untuk dibaca. "
                "Silakan pilih file .dxf atau pasang ODAFileConverter."
            ),
        )
    finally:
        temp_path.unlink(missing_ok=True)


@app.get("/api/exports/preview/{filename}")
def preview_export(filename: str) -> dict:
    """Return CAD/GeoJSON geometry preview data for an exported file."""
    target = (EXPORTS_DIR / filename).resolve()
    if not target.is_file() or target.parent != EXPORTS_DIR.resolve():
        raise HTTPException(status_code=404, detail="Export file not found")

    ext = target.suffix.lower()
    polygons: List[dict] = []

    if ext == ".geojson":
        data = json.loads(target.read_text(encoding="utf-8"))
        for idx, feat in enumerate(data.get("features", []), start=1):
            geom = feat.get("geometry", {})
            props = feat.get("properties", {})
            coords = geom.get("coordinates", [])
            rings = (
                [coords[0]]
                if geom.get("type") == "Polygon" and coords
                else [poly[0] for poly in coords if poly]
            )
            for ring in rings:
                polygons.append(
                    {
                        "label": props.get("feature_code") or f"F-{idx}",
                        "area_sqm": props.get("area_sqm"),
                        "points": [[float(pt[0]), float(pt[1])] for pt in ring],
                    }
                )
    elif ext in (".dxf", ".dwg"):
        dxf_source = target if ext == ".dxf" else target.with_suffix(".dxf")
        if dxf_source.is_file():
            polygons = _parse_dxf_for_preview(dxf_source)

    return _build_preview_payload(target.name, ext.lstrip("."), target.stat().st_size, polygons)


@app.get("/api/exports/download/{filename}")
def download_export(filename: str) -> FileResponse:
    """Download an exported CAD/GeoJSON file."""
    target = (EXPORTS_DIR / filename).resolve()
    if not target.is_file() or target.parent != EXPORTS_DIR.resolve():
        raise HTTPException(status_code=404, detail="Export file not found")
    return FileResponse(path=str(target), filename=filename)


@app.get("/api/projects/{project_id}/jobs", response_model=List[DigitizationJobRead])
def list_project_jobs(
    project_id: int, db: Session = Depends(get_db)
) -> List[DigitizationJobRead]:
    """Return AI digitization jobs for a project."""
    stmt = (
        select(DigitizationJob)
        .where(DigitizationJob.project_id == project_id)
        .order_by(DigitizationJob.id.desc())
    )
    return list(db.scalars(stmt).all())


@app.get("/api/jobs/{job_id}/logs", response_model=List[ProcessingLogRead])
def list_job_logs(
    job_id: int, db: Session = Depends(get_db)
) -> List[ProcessingLogRead]:
    """Return processing logs for a digitization job."""
    stmt = (
        select(ProcessingLog)
        .where(ProcessingLog.job_id == job_id)
        .order_by(ProcessingLog.id.asc())
    )
    return list(db.scalars(stmt).all())
