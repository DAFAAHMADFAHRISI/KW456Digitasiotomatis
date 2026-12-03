"""Geospatial validation, CRS transformation, and metric calculation utilities."""

import json
import math
from dataclasses import dataclass
from typing import Any, Dict, Optional, Union

from pyproj import CRS, Transformer
from shapely import make_valid, wkt
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import transform as shapely_transform


@dataclass(frozen=True)
class ProcessedGeometry:
    """Normalized spatial payload ready for MySQL 8.0+ storage."""

    wkt_text: str
    geojson_text: str
    area_sqm: float
    perimeter_m: float
    coordinate_system: str


def _parse_geometry(geom_input: Union[str, Dict[str, Any], BaseGeometry]) -> BaseGeometry:
    """Parse GeoJSON dict/string, WKT string, or Shapely geometry."""
    if isinstance(geom_input, BaseGeometry):
        return geom_input
    if isinstance(geom_input, dict):
        return shape(geom_input)
    if isinstance(geom_input, str):
        stripped = geom_input.strip()
        if stripped.startswith("{"):
            return shape(json.loads(stripped))
        return wkt.loads(stripped)
    raise ValueError("Unsupported geometry input type.")


def _auto_utm_crs(lon: float, lat: float) -> str:
    """Determine the appropriate UTM EPSG code for a given longitude/latitude."""
    zone = int(math.floor((lon + 180.0) / 6.0) + 1)
    epsg = (32600 + zone) if lat >= 0 else (32700 + zone)
    return f"EPSG:{epsg}"


def transform_geometry(
    geom: BaseGeometry, source_crs: str, target_crs: str
) -> BaseGeometry:
    """Reproject a Shapely geometry between coordinate reference systems."""
    src = CRS.from_user_input(source_crs)
    dst = CRS.from_user_input(target_crs)
    if src == dst:
        return geom
    transformer = Transformer.from_crs(src, dst, always_xy=True)
    return shapely_transform(transformer.transform, geom)


def normalize_to_multipolygon(geom: BaseGeometry) -> MultiPolygon:
    """Validate and coerce Polygon or GeometryCollection into a valid MultiPolygon."""
    if not geom.is_valid:
        geom = make_valid(geom)

    if isinstance(geom, Polygon):
        return MultiPolygon([geom])
    if isinstance(geom, MultiPolygon):
        return geom
    if geom.geom_type == "GeometryCollection":
        polys = [g for g in geom.geoms if isinstance(g, (Polygon, MultiPolygon))]
        flattened = []
        for p in polys:
            if isinstance(p, Polygon):
                flattened.append(p)
            else:
                flattened.extend(p.geoms)
        if flattened:
            return MultiPolygon(flattened)

    raise ValueError(
        f"Expected Polygon or MultiPolygon geometry, got '{geom.geom_type}'."
    )


def prepare_multipolygon_for_db(
    geom_input: Union[str, Dict[str, Any], BaseGeometry],
    source_crs: str = "EPSG:4326",
    storage_crs: str = "EPSG:4326",
    projected_crs: Optional[str] = None,
) -> ProcessedGeometry:
    """
    Validate, normalize to MultiPolygon in storage_crs, and compute accurate
    metric area (m^2) and perimeter (m) using a projected CRS.
    """
    raw_geom = _parse_geometry(geom_input)
    reprojected_storage = transform_geometry(raw_geom, source_crs, storage_crs)
    multipolygon = normalize_to_multipolygon(reprojected_storage)

    if multipolygon.is_empty:
        raise ValueError("Geometry cannot be empty.")

    centroid = multipolygon.centroid
    target_metric_crs = projected_crs or _auto_utm_crs(centroid.x, centroid.y)
    if CRS.from_user_input(target_metric_crs).is_geographic:
        raise ValueError(
            f"Projected CRS required for area/perimeter calculation, got '{target_metric_crs}'."
        )

    metric_geom = transform_geometry(multipolygon, storage_crs, target_metric_crs)
    return ProcessedGeometry(
        wkt_text=multipolygon.wkt,
        geojson_text=json.dumps(mapping(multipolygon)),
        area_sqm=round(float(metric_geom.area), 4),
        perimeter_m=round(float(metric_geom.length), 4),
        coordinate_system=storage_crs,
    )
