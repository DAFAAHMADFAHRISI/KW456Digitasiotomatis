"""Pydantic schemas for DigitizationJob."""

from datetime import datetime
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import ProcessingStatus


class DigitizationJobBase(BaseModel):
    job_code: str = Field(..., min_length=1, max_length=100)
    processing_type: str = Field(..., min_length=1, max_length=100)
    ai_model: Optional[str] = Field(default=None, max_length=150)


class DigitizationJobCreate(DigitizationJobBase):
    project_id: int
    file_id: int
    user_id: int


class DigitizationJobUpdate(BaseModel):
    processing_status: Optional[ProcessingStatus] = None
    progress: Optional[int] = Field(default=None, ge=0, le=100)
    total_detected: Optional[int] = Field(default=None, ge=0)
    total_polygons: Optional[int] = Field(default=None, ge=0)
    error_message: Optional[str] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None


class DigitizationJobRead(DigitizationJobBase):
    id: int
    project_id: int
    file_id: int
    user_id: int
    processing_status: ProcessingStatus
    progress: int
    total_detected: int
    total_polygons: int
    error_message: Optional[str] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)
