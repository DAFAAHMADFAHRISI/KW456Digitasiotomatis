"""SQLAlchemy ORM model for digitized_features."""

from datetime import datetime
from typing import TYPE_CHECKING, Optional

from sqlalchemy import BigInteger, Enum, ForeignKey, Index, String, TIMESTAMP, text
from sqlalchemy.dialects.mysql import DOUBLE, LONGTEXT
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import FeatureValidationStatus
from app.models.spatial_types import MySQLGeometry

if TYPE_CHECKING:
    from app.models.detected_object import DetectedObject
    from app.models.digitization_job import DigitizationJob
    from app.models.project import Project
    from app.models.user import User


class DigitizedFeature(Base):
    """Confirmed and validated digitized geospatial feature."""

    __tablename__ = "digitized_features"
    __table_args__ = (
        Index("idx_digitized_features_project_id", "project_id"),
        Index("idx_digitized_features_job_id", "job_id"),
        Index("idx_digitized_features_detected_object_id", "detected_object_id"),
        Index("idx_digitized_features_created_by", "created_by"),
        Index("idx_digitized_features_geometry", "geometry", mysql_prefix="SPATIAL"),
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
    job_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("digitization_jobs.id", ondelete="RESTRICT", onupdate="CASCADE"),
        nullable=False,
    )
    detected_object_id: Mapped[Optional[int]] = mapped_column(
        BigInteger,
        ForeignKey("detected_objects.id", ondelete="SET NULL", onupdate="CASCADE"),
        nullable=True,
    )
    feature_code: Mapped[str] = mapped_column(String(100), nullable=False)
    feature_name: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    feature_type: Mapped[str] = mapped_column(String(100), nullable=False)
    geometry: Mapped[str] = mapped_column(
        MySQLGeometry("MULTIPOLYGON", srid=4326), nullable=False
    )
    geometry_geojson: Mapped[str] = mapped_column(LONGTEXT, nullable=False)
    area: Mapped[Optional[float]] = mapped_column(DOUBLE, nullable=True)
    perimeter: Mapped[Optional[float]] = mapped_column(DOUBLE, nullable=True)
    coordinate_system: Mapped[str] = mapped_column(
        String(100), nullable=False, default="EPSG:4326", server_default="EPSG:4326"
    )
    validation_status: Mapped[FeatureValidationStatus] = mapped_column(
        Enum(FeatureValidationStatus, name="feature_validation_status_enum"),
        nullable=False,
        default=FeatureValidationStatus.pending,
        server_default=FeatureValidationStatus.pending.value,
    )
    created_by: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.id", ondelete="RESTRICT", onupdate="CASCADE"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP,
        nullable=False,
        server_default=text("CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"),
    )

    project: Mapped["Project"] = relationship(back_populates="digitized_features")
    job: Mapped["DigitizationJob"] = relationship(back_populates="digitized_features")
    detected_object: Mapped[Optional["DetectedObject"]] = relationship(
        back_populates="digitized_feature"
    )
    creator: Mapped["User"] = relationship(back_populates="digitized_features")
