"""SQLAlchemy ORM model for processing_logs."""

from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import BigInteger, Enum, ForeignKey, Index, Integer, String, TIMESTAMP, Text, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import LogLevel

if TYPE_CHECKING:
    from app.models.digitization_job import DigitizationJob


class ProcessingLog(Base):
    """Activity log for AI digitization processing stages."""

    __tablename__ = "processing_logs"
    __table_args__ = (
        Index("idx_processing_logs_job_id", "job_id"),
        {
            "mysql_engine": "InnoDB",
            "mysql_charset": "utf8mb4",
            "mysql_collate": "utf8mb4_unicode_ci",
        },
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    job_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("digitization_jobs.id", ondelete="CASCADE", onupdate="CASCADE"),
        nullable=False,
    )
    stage: Mapped[str] = mapped_column(String(100), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    progress: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    log_level: Mapped[LogLevel] = mapped_column(
        Enum(LogLevel, name="log_level_enum"),
        nullable=False,
        default=LogLevel.info,
        server_default=LogLevel.info.value,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )

    job: Mapped["DigitizationJob"] = relationship(back_populates="processing_logs")
