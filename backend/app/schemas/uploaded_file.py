"""Pydantic schemas for UploadedFile."""

from datetime import datetime
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import UploadStatus


class UploadedFileBase(BaseModel):
    original_filename: str = Field(..., max_length=255)
    stored_filename: str = Field(..., max_length=255)
    file_path: str = Field(..., max_length=500)
    file_type: str = Field(..., max_length=50)
    file_size: int = Field(..., ge=0)
    total_pages: Optional[int] = Field(default=None, ge=1)
    selected_page: Optional[int] = Field(default=None, ge=1)
    image_width: Optional[int] = Field(default=None, ge=1)
    image_height: Optional[int] = Field(default=None, ge=1)
    coordinate_system: Optional[str] = Field(default=None, max_length=100)
    upload_status: UploadStatus = UploadStatus.uploaded


class UploadedFileCreate(UploadedFileBase):
    project_id: int
    uploaded_by: int


class UploadedFileUpdate(BaseModel):
    selected_page: Optional[int] = Field(default=None, ge=1)
    coordinate_system: Optional[str] = Field(default=None, max_length=100)
    upload_status: Optional[UploadStatus] = None


class UploadedFileRead(UploadedFileBase):
    id: int
    project_id: int
    uploaded_by: int
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)
