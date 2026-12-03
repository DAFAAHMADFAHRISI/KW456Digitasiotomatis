"""Pydantic schemas for DetectedObject."""

from datetime import datetime
from decimal import Decimal
from typing import Any, Dict, Optional

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import DetectedValidationStatus


class DetectedObjectCreate(BaseModel):
    job_id: int
    object_type: str = Field(..., max_length=100)
    confidence_score: Decimal = Field(..., ge=0, le=1)
    geojson: Optional[Dict[str, Any]] = None
    source_crs: str = Field(default="EPSG:4326", max_length=100)
    validation_status: DetectedValidationStatus = DetectedValidationStatus.pending


class DetectedObjectUpdate(BaseModel):
    object_type: Optional[str] = Field(default=None, max_length=100)
    geojson: Optional[Dict[str, Any]] = None
    validation_status: Optional[DetectedValidationStatus] = None


class DetectedObjectRead(BaseModel):
    id: int
    job_id: int
    object_type: str
    confidence_score: Decimal
    geometry: Optional[str] = None
    geometry_geojson: Optional[str] = None
    area: Optional[float] = None
    perimeter: Optional[float] = None
    validation_status: DetectedValidationStatus
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)
