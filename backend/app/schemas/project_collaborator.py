"""Pydantic schemas for ProjectCollaborator."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict

from app.models.enums import CollaboratorPermission


class ProjectCollaboratorCreate(BaseModel):
    project_id: int
    user_id: int
    permission: CollaboratorPermission = CollaboratorPermission.viewer


class ProjectCollaboratorUpdate(BaseModel):
    permission: CollaboratorPermission


class ProjectCollaboratorRead(ProjectCollaboratorCreate):
    id: int
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)
