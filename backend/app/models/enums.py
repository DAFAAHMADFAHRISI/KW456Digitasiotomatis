"""Enumeration types shared across ORM models and Pydantic schemas."""

import enum


class UserRole(str, enum.Enum):
    admin = "admin"
    operator = "operator"
    viewer = "viewer"


class ProjectStatus(str, enum.Enum):
    draft = "draft"
    processing = "processing"
    completed = "completed"
    archived = "archived"


class UploadStatus(str, enum.Enum):
    uploaded = "uploaded"
    processing = "processing"
    completed = "completed"
    failed = "failed"


class ProcessingStatus(str, enum.Enum):
    queued = "queued"
    processing = "processing"
    completed = "completed"
    failed = "failed"
    cancelled = "cancelled"


class DetectedValidationStatus(str, enum.Enum):
    pending = "pending"
    approved = "approved"
    rejected = "rejected"
    corrected = "corrected"


class FeatureValidationStatus(str, enum.Enum):
    pending = "pending"
    approved = "approved"
    rejected = "rejected"


class LogLevel(str, enum.Enum):
    info = "info"
    warning = "warning"
    error = "error"


class ExportFormat(str, enum.Enum):
    geojson = "geojson"
    shp = "shp"
    gpkg = "gpkg"
    kml = "kml"
    dwg = "dwg"
    dxf = "dxf"


class ExportStatus(str, enum.Enum):
    processing = "processing"
    completed = "completed"
    failed = "failed"


class CollaboratorPermission(str, enum.Enum):
    owner = "owner"
    editor = "editor"
    viewer = "viewer"
