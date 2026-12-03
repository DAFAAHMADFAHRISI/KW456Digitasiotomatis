"""SQLAlchemy ORM model for users."""

from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import BigInteger, Boolean, Enum, String, TIMESTAMP, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import UserRole

if TYPE_CHECKING:
    from app.models.digitization_job import DigitizationJob
    from app.models.digitized_feature import DigitizedFeature
    from app.models.export_history import ExportHistory
    from app.models.project import Project
    from app.models.project_collaborator import ProjectCollaborator
    from app.models.uploaded_file import UploadedFile


class User(Base):
    """Application user account."""

    __tablename__ = "users"
    __table_args__ = {
        "mysql_engine": "InnoDB",
        "mysql_charset": "utf8mb4",
        "mysql_collate": "utf8mb4_unicode_ci",
    }

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    email: Mapped[str] = mapped_column(String(150), nullable=False, unique=True, index=True)
    password: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[UserRole] = mapped_column(
        Enum(UserRole, name="user_role_enum"),
        nullable=False,
        default=UserRole.viewer,
        server_default=UserRole.viewer.value,
    )
    avatar: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("1")
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP,
        nullable=False,
        server_default=text("CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"),
    )

    projects: Mapped[List["Project"]] = relationship(
        back_populates="owner", foreign_keys="Project.user_id"
    )
    uploaded_files: Mapped[List["UploadedFile"]] = relationship(
        back_populates="uploader", foreign_keys="UploadedFile.uploaded_by"
    )
    digitization_jobs: Mapped[List["DigitizationJob"]] = relationship(
        back_populates="user", foreign_keys="DigitizationJob.user_id"
    )
    digitized_features: Mapped[List["DigitizedFeature"]] = relationship(
        back_populates="creator", foreign_keys="DigitizedFeature.created_by"
    )
    export_histories: Mapped[List["ExportHistory"]] = relationship(
        back_populates="user", foreign_keys="ExportHistory.user_id"
    )
    collaborations: Mapped[List["ProjectCollaborator"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
