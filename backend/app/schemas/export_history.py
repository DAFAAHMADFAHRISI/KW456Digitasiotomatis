"""Pydantic schemas for ExportHistory."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import ExportFormat, ExportStatus


class ExportHistoryCreate(BaseModel):
    project_id: int
    user_id: int
    export_format: ExportFormat
    file_path: str = Field(..., max_length=500)
    export_status: ExportStatus = ExportStatus.processing


class ExportHistoryRead(ExportHistoryCreate):
    id: int
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)
