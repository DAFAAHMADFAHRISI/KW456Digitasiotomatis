"""Pydantic schemas for DigitizedFeature."""

from datetime import datetime
from typing import Any, Dict, Optional

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import FeatureValidationStatus


class DigitizedFeatureCreate(BaseModel):
    project_id: int
    job_id: int
    detected_object_id: Optional[int] = None
    feature_code: str = Field(..., min_length=1, max_length=100)
    feature_name: Optional[str] = Field(default=None, max_length=200)
    feature_type: str = Field(..., min_length=1, max_length=100)
    geojson: Dict[str, Any]
    source_crs: str = Field(default="EPSG:4326", max_length=100)
    projected_crs: Optional[str] = Field(default=None, max_length=100)
    validation_status: FeatureValidationStatus = FeatureValidationStatus.pending
    created_by: int


class DigitizedFeatureUpdate(BaseModel):
    feature_name: Optional[str] = Field(default=None, max_length=200)
    feature_type: Optional[str] = Field(default=None, max_length=100)
    geojson: Optional[Dict[str, Any]] = None
    source_crs: str = Field(default="EPSG:4326", max_length=100)
    validation_status: Optional[FeatureValidationStatus] = None


class DigitizedFeatureRead(BaseModel):
    id: int
    project_id: int
    job_id: int
    detected_object_id: Optional[int] = None
    feature_code: str
    feature_name: Optional[str] = None
    feature_type: str
    geometry: str
    geometry_geojson: str
    area: Optional[float] = None
    perimeter: Optional[float] = None
    coordinate_system: str
    validation_status: FeatureValidationStatus
    created_by: int
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)
