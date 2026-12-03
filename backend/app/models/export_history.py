"""SQLAlchemy ORM model for export_history."""

from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import BigInteger, Enum, ForeignKey, Index, String, TIMESTAMP, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import ExportFormat, ExportStatus

if TYPE_CHECKING:
    from app.models.project import Project
    from app.models.user import User


class ExportHistory(Base):
    """History of geospatial data exports."""

    __tablename__ = "export_history"
    __table_args__ = (
        Index("idx_export_history_project_id", "project_id"),
        Index("idx_export_history_user_id", "user_id"),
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
    user_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.id", ondelete="RESTRICT", onupdate="CASCADE"),
        nullable=False,
    )
    export_format: Mapped[ExportFormat] = mapped_column(
        Enum(ExportFormat, name="export_format_enum"), nullable=False
    )
    file_path: Mapped[str] = mapped_column(String(500), nullable=False)
    export_status: Mapped[ExportStatus] = mapped_column(
        Enum(ExportStatus, name="export_status_enum"),
        nullable=False,
        default=ExportStatus.processing,
        server_default=ExportStatus.processing.value,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )

    project: Mapped["Project"] = relationship(back_populates="export_histories")
    user: Mapped["User"] = relationship(back_populates="export_histories")
