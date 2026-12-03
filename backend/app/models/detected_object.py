"""SQLAlchemy ORM model for detected_objects."""

from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Optional

from sqlalchemy import BigInteger, Enum, ForeignKey, Index, Numeric, String, TIMESTAMP, text
from sqlalchemy.dialects.mysql import DOUBLE, LONGTEXT
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import DetectedValidationStatus
from app.models.spatial_types import MySQLGeometry

if TYPE_CHECKING:
    from app.models.digitization_job import DigitizationJob
    from app.models.digitized_feature import DigitizedFeature


class DetectedObject(Base):
    """AI-detected spatial object before human validation."""

    __tablename__ = "detected_objects"
    __table_args__ = (
        Index("idx_detected_objects_job_id", "job_id"),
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
    object_type: Mapped[str] = mapped_column(String(100), nullable=False)
    confidence_score: Mapped[Decimal] = mapped_column(Numeric(6, 5), nullable=False)
    geometry: Mapped[Optional[str]] = mapped_column(
        MySQLGeometry("MULTIPOLYGON", srid=4326), nullable=True
    )
    geometry_geojson: Mapped[Optional[str]] = mapped_column(LONGTEXT, nullable=True)
    area: Mapped[Optional[float]] = mapped_column(DOUBLE, nullable=True)
    perimeter: Mapped[Optional[float]] = mapped_column(DOUBLE, nullable=True)
    validation_status: Mapped[DetectedValidationStatus] = mapped_column(
        Enum(DetectedValidationStatus, name="detected_validation_status_enum"),
        nullable=False,
        default=DetectedValidationStatus.pending,
        server_default=DetectedValidationStatus.pending.value,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP,
        nullable=False,
        server_default=text("CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"),
    )

    job: Mapped["DigitizationJob"] = relationship(back_populates="detected_objects")
    digitized_feature: Mapped[Optional["DigitizedFeature"]] = relationship(
        back_populates="detected_object", uselist=False
    )
