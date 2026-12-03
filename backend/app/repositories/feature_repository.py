"""Repository for DigitizedFeature spatial and attribute queries."""

from typing import List

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.digitized_feature import DigitizedFeature
from app.repositories.base import BaseRepository


class DigitizedFeatureRepository(BaseRepository[DigitizedFeature]):
    """Data access methods for confirmed digitized features."""

    def __init__(self, db: Session) -> None:
        super().__init__(DigitizedFeature, db)

    def list_by_project(
        self, project_id: int, offset: int = 0, limit: int = 500
    ) -> List[DigitizedFeature]:
        """List digitized features belonging to a project."""
        stmt = (
            select(DigitizedFeature)
            .where(DigitizedFeature.project_id == project_id)
            .offset(offset)
            .limit(limit)
        )
        return list(self.db.scalars(stmt).all())

    def find_within_bbox(
        self,
        project_id: int,
        min_lon: float,
        min_lat: float,
        max_lon: float,
        max_lat: float,
    ) -> List[DigitizedFeature]:
        """
        Query features intersecting a bounding box using MySQL 8.0 SPATIAL INDEX
        via MBRIntersects + ST_GeomFromText(..., 4326, 'axis-order=long-lat').
        """
        bbox_wkt = (
            f"POLYGON(({min_lon} {min_lat}, {max_lon} {min_lat}, "
            f"{max_lon} {max_lat}, {min_lon} {max_lat}, {min_lon} {min_lat}))"
        )
        bbox_geom = func.ST_GeomFromText(bbox_wkt, 4326, "axis-order=long-lat")
        stmt = select(DigitizedFeature).where(
            DigitizedFeature.project_id == project_id,
            func.MBRIntersects(bbox_geom, DigitizedFeature.geometry),
        )
        return list(self.db.scalars(stmt).all())
