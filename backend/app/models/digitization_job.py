"""SQLAlchemy ORM model for digitization_jobs."""

from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import BigInteger, DateTime, Enum, ForeignKey, Index, Integer, String, TIMESTAMP, Text, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import ProcessingStatus

if TYPE_CHECKING:
    from app.models.detected_object import DetectedObject
    from app.models.digitized_feature import DigitizedFeature
    from app.models.processing_log import ProcessingLog
    from app.models.project import Project
    from app.models.uploaded_file import UploadedFile
    from app.models.user import User


class DigitizationJob(Base):
    """AI processing job for map digitization."""

    __tablename__ = "digitization_jobs"
    __table_args__ = (
        Index("idx_digitization_jobs_project_id", "project_id"),
        Index("idx_digitization_jobs_file_id", "file_id"),
        Index("idx_digitization_jobs_user_id", "user_id"),
        Index("idx_digitization_jobs_processing_status", "processing_status"),
        {
            "mysql_engine": "InnoDB",
            "mysql_charset": "utf8mb4",
            "mysql_collate": "utf8mb4_unicode_ci",
        },
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("projects.id", ondelete="RESTRICT", onupdate="CASCADE"),
        nullable=False,
    )
    file_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("uploaded_files.id", ondelete="RESTRICT", onupdate="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.id", ondelete="RESTRICT", onupdate="CASCADE"),
        nullable=False,
    )
    job_code: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    processing_type: Mapped[str] = mapped_column(String(100), nullable=False)
    ai_model: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    processing_status: Mapped[ProcessingStatus] = mapped_column(
        Enum(ProcessingStatus, name="processing_status_enum"),
        nullable=False,
        default=ProcessingStatus.queued,
        server_default=ProcessingStatus.queued.value,
    )
    progress: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    total_detected: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    total_polygons: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )

    project: Mapped["Project"] = relationship(back_populates="digitization_jobs")
    uploaded_file: Mapped["UploadedFile"] = relationship(back_populates="digitization_jobs")
    user: Mapped["User"] = relationship(back_populates="digitization_jobs")
    detected_objects: Mapped[List["DetectedObject"]] = relationship(
        back_populates="job", cascade="all, delete-orphan"
    )
    digitized_features: Mapped[List["DigitizedFeature"]] = relationship(
        back_populates="job"
    )
    processing_logs: Mapped[List["ProcessingLog"]] = relationship(
        back_populates="job", cascade="all, delete-orphan"
    )
