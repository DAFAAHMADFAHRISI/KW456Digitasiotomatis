"""SQLAlchemy ORM model for projects."""

from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import BigInteger, Enum, ForeignKey, Index, String, TIMESTAMP, Text, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import ProjectStatus

if TYPE_CHECKING:
    from app.models.digitization_job import DigitizationJob
    from app.models.digitized_feature import DigitizedFeature
    from app.models.export_history import ExportHistory
    from app.models.project_collaborator import ProjectCollaborator
    from app.models.uploaded_file import UploadedFile
    from app.models.user import User


class Project(Base):
    """Geospatial digitization project."""

    __tablename__ = "projects"
    __table_args__ = (
        Index("idx_projects_user_id", "user_id"),
        {
            "mysql_engine": "InnoDB",
            "mysql_charset": "utf8mb4",
            "mysql_collate": "utf8mb4_unicode_ci",
        },
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.id", ondelete="RESTRICT", onupdate="CASCADE"),
        nullable=False,
    )
    project_code: Mapped[str] = mapped_column(
        String(50), nullable=False, unique=True, index=True
    )
    project_name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    map_type: Mapped[str] = mapped_column(String(100), nullable=False)
    coordinate_system: Mapped[Optional[str]] = mapped_column(
        String(100), nullable=True, default="EPSG:4326", server_default="EPSG:4326"
    )
    status: Mapped[ProjectStatus] = mapped_column(
        Enum(ProjectStatus, name="project_status_enum"),
        nullable=False,
        default=ProjectStatus.draft,
        server_default=ProjectStatus.draft.value,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP,
        nullable=False,
        server_default=text("CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"),
    )

    owner: Mapped["User"] = relationship(
        back_populates="projects", foreign_keys=[user_id]
    )
    uploaded_files: Mapped[List["UploadedFile"]] = relationship(
        back_populates="project"
    )
    digitization_jobs: Mapped[List["DigitizationJob"]] = relationship(
        back_populates="project"
    )
    digitized_features: Mapped[List["DigitizedFeature"]] = relationship(
        back_populates="project"
    )
    export_histories: Mapped[List["ExportHistory"]] = relationship(
        back_populates="project"
    )
    collaborators: Mapped[List["ProjectCollaborator"]] = relationship(
        back_populates="project", cascade="all, delete-orphan"
    )
