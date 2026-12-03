"""Pydantic schemas for ProcessingLog."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import LogLevel


class ProcessingLogCreate(BaseModel):
    job_id: int
    stage: str = Field(..., min_length=1, max_length=100)
    message: str = Field(..., min_length=1)
    progress: int = Field(default=0, ge=0, le=100)
    log_level: LogLevel = LogLevel.info


class ProcessingLogRead(ProcessingLogCreate):
    id: int
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)
