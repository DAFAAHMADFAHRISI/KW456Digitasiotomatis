"""Custom SQLAlchemy spatial column type for MySQL 8.0+ native geometry."""

from typing import Any, Optional
from sqlalchemy import func
from sqlalchemy.types import UserDefinedType


class MySQLGeometry(UserDefinedType):
    """
    SQLAlchemy type mapping to MySQL 8.0+ native spatial types:
    POINT, LINESTRING, POLYGON, MULTIPOLYGON with explicit SRID.

    Reads/writes WKT strings in (longitude, latitude) order using
    MySQL 8.0+ 'axis-order=long-lat' so GeoJSON and Shapely stay consistent.
    """

    cache_ok = True
    SUPPORTED_TYPES = {"POINT", "LINESTRING", "POLYGON", "MULTIPOLYGON", "GEOMETRY"}

    def __init__(self, geometry_type: str = "MULTIPOLYGON", srid: int = 4326) -> None:
        geom_upper = geometry_type.upper()
        if geom_upper not in self.SUPPORTED_TYPES:
            raise ValueError(f"Unsupported MySQL geometry type: {geometry_type}")
        self.geometry_type = geom_upper
        self.srid = srid

    def get_col_spec(self, **kw: Any) -> str:
        """Return MySQL DDL column specification with SRID."""
        return f"{self.geometry_type} SRID {self.srid}"

    def bind_expression(self, bindvalue: Any) -> Any:
        """Convert WKT string parameter into MySQL spatial value on INSERT/UPDATE."""
        return func.ST_GeomFromText(bindvalue, self.srid, "axis-order=long-lat")

    def column_expression(self, col: Any) -> Any:
        """Convert MySQL spatial value into WKT string on SELECT."""
        return func.ST_AsText(col, "axis-order=long-lat")

    def bind_processor(self, dialect: Any):
        """Pass WKT string (or None) through to ST_GeomFromText."""
        def process(value: Optional[str]) -> Optional[str]:
            return value
        return process

    def result_processor(self, dialect: Any, coltype: Any):
        """Return WKT string (or None) from ST_AsText."""
        def process(value: Optional[str]) -> Optional[str]:
            return value
        return process
