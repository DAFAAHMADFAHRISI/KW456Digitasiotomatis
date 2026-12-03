"""Service layer for AI digitization and spatial feature workflows."""

import json
from typing import Any, Dict, Optional

from sqlalchemy.orm import Session

from app.database import transaction_scope
from app.models.detected_object import DetectedObject
from app.models.digitized_feature import DigitizedFeature
from app.models.enums import DetectedValidationStatus, FeatureValidationStatus
from app.repositories.feature_repository import DigitizedFeatureRepository
from app.schemas.digitized_feature import DigitizedFeatureCreate
from app.utils.spatial import prepare_multipolygon_for_db


class DigitizationService:
    """Business logic for validating AI detections and exporting features."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.feature_repo = DigitizedFeatureRepository(db)

    def create_feature(self, payload: DigitizedFeatureCreate) -> DigitizedFeature:
        """Validate geometry, compute projected metrics, and persist feature."""
        processed = prepare_multipolygon_for_db(
            payload.geojson,
            source_crs=payload.source_crs,
            storage_crs="EPSG:4326",
            projected_crs=payload.projected_crs,
        )

        with transaction_scope(self.db):
            feature = DigitizedFeature(
                project_id=payload.project_id,
                job_id=payload.job_id,
                detected_object_id=payload.detected_object_id,
                feature_code=payload.feature_code,
                feature_name=payload.feature_name,
                feature_type=payload.feature_type,
                geometry=processed.wkt_text,
                geometry_geojson=processed.geojson_text,
                area=processed.area_sqm,
                perimeter=processed.perimeter_m,
                coordinate_system=processed.coordinate_system,
                validation_status=payload.validation_status,
                created_by=payload.created_by,
            )
            return self.feature_repo.add(feature)

    def promote_detected_object(
        self,
        detected_object_id: int,
        project_id: int,
        feature_code: str,
        feature_name: Optional[str],
        created_by: int,
        projected_crs: Optional[str] = None,
    ) -> DigitizedFeature:
        """Approve a detected_object and convert it into a digitized_feature atomically."""
        detected = self.db.get(DetectedObject, detected_object_id)
        if detected is None:
            raise ValueError(f"DetectedObject {detected_object_id} not found.")
        if not (detected.geometry_geojson or detected.geometry):
            raise ValueError("DetectedObject has no geometry to promote.")

        geom_input = detected.geometry_geojson or detected.geometry
        processed = prepare_multipolygon_for_db(
            geom_input,
            source_crs="EPSG:4326",
            storage_crs="EPSG:4326",
            projected_crs=projected_crs,
        )

        with transaction_scope(self.db):
            detected.validation_status = DetectedValidationStatus.approved
            feature = DigitizedFeature(
                project_id=project_id,
                job_id=detected.job_id,
                detected_object_id=detected.id,
                feature_code=feature_code,
                feature_name=feature_name,
                feature_type=detected.object_type,
                geometry=processed.wkt_text,
                geometry_geojson=processed.geojson_text,
                area=processed.area_sqm,
                perimeter=processed.perimeter_m,
                coordinate_system=processed.coordinate_system,
                validation_status=FeatureValidationStatus.approved,
                created_by=created_by,
            )
            return self.feature_repo.add(feature)

    def export_project_geojson(self, project_id: int) -> Dict[str, Any]:
        """Build a GeoJSON FeatureCollection for all features in a project."""
        features = self.feature_repo.list_by_project(project_id)
        return {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": feat.id,
                    "geometry": json.loads(feat.geometry_geojson),
                    "properties": {
                        "feature_code": feat.feature_code,
                        "feature_name": feat.feature_name,
                        "feature_type": feat.feature_type,
                        "area_sqm": feat.area,
                        "perimeter_m": feat.perimeter,
                        "coordinate_system": feat.coordinate_system,
                        "validation_status": feat.validation_status.value,
                    },
                }
                for feat in features
            ],
        }
