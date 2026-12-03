"""Idempotent Python database seeder for AI Geospatial Digitizer."""

from datetime import datetime
from decimal import Decimal

from sqlalchemy import select

from app.database import SessionLocal, transaction_scope
from app.models import (
    DetectedObject,
    DigitizationJob,
    DigitizedFeature,
    ExportHistory,
    ProcessingLog,
    Project,
    ProjectCollaborator,
    UploadedFile,
    User,
)
from app.models.enums import (
    CollaboratorPermission,
    DetectedValidationStatus,
    ExportFormat,
    ExportStatus,
    FeatureValidationStatus,
    LogLevel,
    ProcessingStatus,
    ProjectStatus,
    UploadStatus,
    UserRole,
)
from app.utils.security import hash_password
from app.utils.spatial import prepare_multipolygon_for_db


def seed_database() -> None:
    """Insert initial test data if the database is empty."""
    db = SessionLocal()
    try:
        existing_admin = db.scalar(
            select(User).where(User.email == "admin@geodigitizer.id")
        )
        if existing_admin is not None:
            print("Database already seeded. Skipping.")
            return

        with transaction_scope(db):
            # 1. Users: 1 admin, 2 operators, 2 viewers
            admin = User(
                name="Admin Geospatial",
                email="admin@geodigitizer.id",
                password=hash_password("Admin123!"),
                role=UserRole.admin,
                avatar="/avatars/admin.png",
                is_active=True,
            )
            op1 = User(
                name="Rina Operator",
                email="operator1@geodigitizer.id",
                password=hash_password("Operator123!"),
                role=UserRole.operator,
                avatar="/avatars/operator1.png",
                is_active=True,
            )
            op2 = User(
                name="Budi Operator",
                email="operator2@geodigitizer.id",
                password=hash_password("Operator123!"),
                role=UserRole.operator,
                avatar="/avatars/operator2.png",
                is_active=True,
            )
            vw1 = User(
                name="Sari Viewer",
                email="viewer1@geodigitizer.id",
                password=hash_password("Viewer123!"),
                role=UserRole.viewer,
                is_active=True,
            )
            vw2 = User(
                name="Andi Viewer",
                email="viewer2@geodigitizer.id",
                password=hash_password("Viewer123!"),
                role=UserRole.viewer,
                is_active=True,
            )
            db.add_all([admin, op1, op2, vw1, vw2])
            db.flush()

            # 2. 3 Projects
            prj1 = Project(
                user_id=admin.id,
                project_code="PRJ-2026-001",
                project_name="Digitasi Peta Persil Jakarta Pusat",
                description="Digitasi otomatis bidang tanah wilayah Gambir dan sekitarnya.",
                map_type="Peta Persil Tanah",
                coordinate_system="EPSG:4326",
                status=ProjectStatus.completed,
            )
            prj2 = Project(
                user_id=op1.id,
                project_code="PRJ-2026-002",
                project_name="Pemetaan Kawasan Industri Cikarang",
                description="Ekstraksi poligon bangunan pabrik dan zona industri.",
                map_type="Peta Tata Ruang",
                coordinate_system="EPSG:4326",
                status=ProjectStatus.processing,
            )
            prj3 = Project(
                user_id=op2.id,
                project_code="PRJ-2026-003",
                project_name="Inventarisasi Lahan Pertanian Karawang",
                description="Digitasi petak sawah dari citra drone ortofoto.",
                map_type="Citra Ortofoto",
                coordinate_system="EPSG:4326",
                status=ProjectStatus.draft,
            )
            db.add_all([prj1, prj2, prj3])
            db.flush()

            # 3. Project Collaborators
            db.add_all(
                [
                    ProjectCollaborator(project_id=prj1.id, user_id=admin.id, permission=CollaboratorPermission.owner),
                    ProjectCollaborator(project_id=prj1.id, user_id=op1.id, permission=CollaboratorPermission.editor),
                    ProjectCollaborator(project_id=prj1.id, user_id=vw1.id, permission=CollaboratorPermission.viewer),
                    ProjectCollaborator(project_id=prj2.id, user_id=op1.id, permission=CollaboratorPermission.owner),
                    ProjectCollaborator(project_id=prj2.id, user_id=op2.id, permission=CollaboratorPermission.editor),
                    ProjectCollaborator(project_id=prj2.id, user_id=vw2.id, permission=CollaboratorPermission.viewer),
                    ProjectCollaborator(project_id=prj3.id, user_id=op2.id, permission=CollaboratorPermission.owner),
                    ProjectCollaborator(project_id=prj3.id, user_id=admin.id, permission=CollaboratorPermission.editor),
                ]
            )

            # 4. Uploaded Files
            file1 = UploadedFile(
                project_id=prj1.id,
                uploaded_by=admin.id,
                original_filename="peta_persil_gambir_01.tif",
                stored_filename="20261203_gambir_01.tif",
                file_path="/storage/projects/1/20261203_gambir_01.tif",
                file_type="geotiff",
                file_size=45829120,
                total_pages=1,
                selected_page=1,
                image_width=8192,
                image_height=8192,
                coordinate_system="EPSG:4326",
                upload_status=UploadStatus.completed,
            )
            file2 = UploadedFile(
                project_id=prj1.id,
                uploaded_by=op1.id,
                original_filename="lampiran_peta_blok_a.pdf",
                stored_filename="20261203_blok_a.pdf",
                file_path="/storage/projects/1/20261203_blok_a.pdf",
                file_type="pdf",
                file_size=12450816,
                total_pages=4,
                selected_page=2,
                image_width=4960,
                image_height=3508,
                coordinate_system="EPSG:4326",
                upload_status=UploadStatus.completed,
            )
            file3 = UploadedFile(
                project_id=prj2.id,
                uploaded_by=op1.id,
                original_filename="cikarang_zone_b.tif",
                stored_filename="20261203_cikarang_b.tif",
                file_path="/storage/projects/2/20261203_cikarang_b.tif",
                file_type="geotiff",
                file_size=68157440,
                total_pages=1,
                selected_page=1,
                image_width=10240,
                image_height=10240,
                coordinate_system="EPSG:4326",
                upload_status=UploadStatus.processing,
            )
            file4 = UploadedFile(
                project_id=prj3.id,
                uploaded_by=op2.id,
                original_filename="karawang_sawah_tile1.png",
                stored_filename="20261203_karawang_t1.png",
                file_path="/storage/projects/3/20261203_karawang_t1.png",
                file_type="png",
                file_size=18432000,
                total_pages=1,
                selected_page=1,
                image_width=4096,
                image_height=4096,
                coordinate_system="EPSG:4326",
                upload_status=UploadStatus.uploaded,
            )
            db.add_all([file1, file2, file3, file4])
            db.flush()

            # 5. Digitization Jobs
            job1 = DigitizationJob(
                project_id=prj1.id,
                file_id=file1.id,
                user_id=admin.id,
                job_code="JOB-2026-0001",
                processing_type="parcel_segmentation",
                ai_model="SAM-Geospatial-v2",
                processing_status=ProcessingStatus.completed,
                progress=100,
                total_detected=2,
                total_polygons=2,
                started_at=datetime(2026, 12, 1, 9, 0, 0),
                completed_at=datetime(2026, 12, 1, 9, 4, 32),
            )
            job2 = DigitizationJob(
                project_id=prj2.id,
                file_id=file3.id,
                user_id=op1.id,
                job_code="JOB-2026-0002",
                processing_type="building_footprint",
                ai_model="MaskRCNN-Geo-v3",
                processing_status=ProcessingStatus.processing,
                progress=65,
                total_detected=1,
                total_polygons=1,
                started_at=datetime(2026, 12, 2, 14, 15, 0),
            )
            db.add_all([job1, job2])
            db.flush()

            # 6. Detected Objects & Digitized Features (processed via Shapely + PyProj)
            g1 = prepare_multipolygon_for_db(
                {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [106.8260, -6.1750],
                            [106.8270, -6.1750],
                            [106.8270, -6.1760],
                            [106.8260, -6.1760],
                            [106.8260, -6.1750],
                        ]
                    ],
                }
            )
            g2 = prepare_multipolygon_for_db(
                {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [106.8272, -6.1750],
                            [106.8280, -6.1750],
                            [106.8280, -6.1758],
                            [106.8272, -6.1758],
                            [106.8272, -6.1750],
                        ]
                    ],
                }
            )
            g3 = prepare_multipolygon_for_db(
                {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [107.1420, -6.2890],
                            [107.1432, -6.2890],
                            [107.1432, -6.2900],
                            [107.1420, -6.2900],
                            [107.1420, -6.2890],
                        ]
                    ],
                }
            )

            det1 = DetectedObject(
                job_id=job1.id,
                object_type="land_parcel",
                confidence_score=Decimal("0.96450"),
                geometry=g1.wkt_text,
                geometry_geojson=g1.geojson_text,
                area=g1.area_sqm,
                perimeter=g1.perimeter_m,
                validation_status=DetectedValidationStatus.approved,
            )
            det2 = DetectedObject(
                job_id=job1.id,
                object_type="land_parcel",
                confidence_score=Decimal("0.91280"),
                geometry=g2.wkt_text,
                geometry_geojson=g2.geojson_text,
                area=g2.area_sqm,
                perimeter=g2.perimeter_m,
                validation_status=DetectedValidationStatus.approved,
            )
            det3 = DetectedObject(
                job_id=job2.id,
                object_type="industrial_building",
                confidence_score=Decimal("0.88750"),
                geometry=g3.wkt_text,
                geometry_geojson=g3.geojson_text,
                area=g3.area_sqm,
                perimeter=g3.perimeter_m,
                validation_status=DetectedValidationStatus.pending,
            )
            db.add_all([det1, det2, det3])
            db.flush()

            feat1 = DigitizedFeature(
                project_id=prj1.id,
                job_id=job1.id,
                detected_object_id=det1.id,
                feature_code="PARCEL-GMB-001",
                feature_name="Bidang Tanah Gambir Blok A1",
                feature_type="land_parcel",
                geometry=g1.wkt_text,
                geometry_geojson=g1.geojson_text,
                area=g1.area_sqm,
                perimeter=g1.perimeter_m,
                coordinate_system=g1.coordinate_system,
                validation_status=FeatureValidationStatus.approved,
                created_by=admin.id,
            )
            feat2 = DigitizedFeature(
                project_id=prj1.id,
                job_id=job1.id,
                detected_object_id=det2.id,
                feature_code="PARCEL-GMB-002",
                feature_name="Bidang Tanah Gambir Blok A2",
                feature_type="land_parcel",
                geometry=g2.wkt_text,
                geometry_geojson=g2.geojson_text,
                area=g2.area_sqm,
                perimeter=g2.perimeter_m,
                coordinate_system=g2.coordinate_system,
                validation_status=FeatureValidationStatus.approved,
                created_by=op1.id,
            )
            db.add_all([feat1, feat2])

            # 7. Processing Logs
            db.add_all(
                [
                    ProcessingLog(
                        job_id=job1.id,
                        stage="preprocessing",
                        message="Memuat citra GeoTIFF dan melakukan koreksi radiometrik.",
                        progress=20,
                        log_level=LogLevel.info,
                    ),
                    ProcessingLog(
                        job_id=job1.id,
                        stage="ai_inference",
                        message="Menjalankan segmentasi SAM-Geospatial-v2 pada 16 tile.",
                        progress=65,
                        log_level=LogLevel.info,
                    ),
                    ProcessingLog(
                        job_id=job1.id,
                        stage="vectorization",
                        message="Konversi mask menjadi poligon Shapely dan simplifikasi Douglas-Peucker.",
                        progress=90,
                        log_level=LogLevel.info,
                    ),
                    ProcessingLog(
                        job_id=job1.id,
                        stage="completed",
                        message="Selesai: 2 objek terdeteksi dan disimpan ke database.",
                        progress=100,
                        log_level=LogLevel.info,
                    ),
                    ProcessingLog(
                        job_id=job2.id,
                        stage="preprocessing",
                        message="Memuat citra kawasan industri Cikarang.",
                        progress=25,
                        log_level=LogLevel.info,
                    ),
                    ProcessingLog(
                        job_id=job2.id,
                        stage="ai_inference",
                        message="Deteksi footprint bangunan sedang berjalan (tile 10/16).",
                        progress=65,
                        log_level=LogLevel.info,
                    ),
                ]
            )

            # 8. Export History
            db.add_all(
                [
                    ExportHistory(
                        project_id=prj1.id,
                        user_id=admin.id,
                        export_format=ExportFormat.geojson,
                        file_path="/storage/exports/PRJ-2026-001_features.geojson",
                        export_status=ExportStatus.completed,
                    ),
                    ExportHistory(
                        project_id=prj1.id,
                        user_id=op1.id,
                        export_format=ExportFormat.shp,
                        file_path="/storage/exports/PRJ-2026-001_features.zip",
                        export_status=ExportStatus.completed,
                    ),
                ]
            )

        print("Seed data inserted successfully.")
    finally:
        db.close()


if __name__ == "__main__":
    seed_database()
