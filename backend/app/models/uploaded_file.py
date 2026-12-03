"""SQLAlchemy ORM model for uploaded_files."""

from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import BigInteger, Enum, ForeignKey, Index, Integer, String, TIMESTAMP, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import UploadStatus

if TYPE_CHECKING:
    from app.models.digitization_job import DigitizationJob
    from app.models.project import Project
    from app.models.user import User


class UploadedFile(Base):
    """Metadata and storage path for uploaded map files."""

    __tablename__ = "uploaded_files"
    __table_args__ = (
        Index("idx_uploaded_files_project_id", "project_id"),
        Index("idx_uploaded_files_uploaded_by", "uploaded_by"),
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
    uploaded_by: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.id", ondelete="RESTRICT", onupdate="CASCADE"),
        nullable=False,
    )
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    stored_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    file_path: Mapped[str] = mapped_column(String(500), nullable=False)
    file_type: Mapped[str] = mapped_column(String(50), nullable=False)
    file_size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    total_pages: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    selected_page: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    image_width: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    image_height: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    coordinate_system: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    upload_status: Mapped[UploadStatus] = mapped_column(
        Enum(UploadStatus, name="upload_status_enum"),
        nullable=False,
        default=UploadStatus.uploaded,
        server_default=UploadStatus.uploaded.value,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )

    project: Mapped["Project"] = relationship(back_populates="uploaded_files")
    uploader: Mapped["User"] = relationship(back_populates="uploaded_files")
    digitization_jobs: Mapped[List["DigitizationJob"]] = relationship(
        back_populates="uploaded_file"
    )
