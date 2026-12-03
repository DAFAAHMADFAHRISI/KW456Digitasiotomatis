"""Pydantic schemas for Project."""

from datetime import datetime
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import ProjectStatus


class ProjectBase(BaseModel):
    project_code: str = Field(..., min_length=1, max_length=50)
    project_name: str = Field(..., min_length=1, max_length=200)
    description: Optional[str] = None
    map_type: str = Field(..., min_length=1, max_length=100)
    coordinate_system: Optional[str] = Field(default="EPSG:4326", max_length=100)
    status: ProjectStatus = ProjectStatus.draft


class ProjectCreate(ProjectBase):
    user_id: int


class ProjectUpdate(BaseModel):
    project_name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    description: Optional[str] = None
    map_type: Optional[str] = Field(default=None, min_length=1, max_length=100)
    coordinate_system: Optional[str] = Field(default=None, max_length=100)
    status: Optional[ProjectStatus] = None


class ProjectRead(ProjectBase):
    id: int
    user_id: int
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)
