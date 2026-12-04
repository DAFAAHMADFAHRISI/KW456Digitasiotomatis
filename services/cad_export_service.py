"""Stateless CAD (DWG/DXF) and GeoJSON export service using ezdxf."""

import json
import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

import ezdxf
from pyproj import Transformer
from shapely.geometry import Polygon, mapping


@dataclass
class CadExportResult:
    file_path: Path
    actual_format: str
    filename: str
    note: Optional[str] = None


def _find_oda_converter() -> Optional[Path]:
    """Locate ODAFileConverter.exe if installed on Windows."""
    env_path = os.getenv("ODA_CONVERTER_PATH")
    if env_path and Path(env_path).is_file():
        return Path(env_path)

    candidates = list(Path("C:/Program Files/ODA").glob("**/ODAFileConverter.exe"))
    if candidates:
        return candidates[0]
    which = shutil.which("ODAFileConverter")
    return Path(which) if which else None


def export_polygon_to_cad(
    geojson_geom: dict,
    export_format: str,
    output_dir: Path,
    filename_stem: str,
    target_projected_crs: str = "EPSG:32748",
) -> CadExportResult:
    """
    Export a polygon GeoJSON geometry directly to DXF (or DWG via ODAFileConverter
    when installed) with blue LWPOLYLINE outlines on layer PARCEL_BOUNDARY.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    fmt = export_format.lower()

    if fmt == "geojson":
        out_path = output_dir / f"{filename_stem}.geojson"
        fc = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": geojson_geom,
                    "properties": {"coordinate_system": "EPSG:4326"},
                }
            ],
        }
        out_path.write_text(json.dumps(fc, indent=2), encoding="utf-8")
        return CadExportResult(
            file_path=out_path, actual_format="geojson", filename=out_path.name
        )

    doc = ezdxf.new("R2010")
    msp = doc.modelspace()
    doc.layers.add("PARCEL_BOUNDARY", color=5)  # 5 = Blue in AutoCAD ACI

    transformer = Transformer.from_crs("EPSG:4326", target_projected_crs, always_xy=True)

    coords = geojson_geom.get("coordinates", [])
    rings = (
        [coords[0]]
        if geojson_geom.get("type") == "Polygon" and coords
        else [poly[0] for poly in coords if poly]
    )
    for ring in rings:
        ext_pts = [transformer.transform(float(x), float(y)) for x, y in ring]
        msp.add_lwpolyline(
            ext_pts, close=True, dxfattribs={"layer": "PARCEL_BOUNDARY", "color": 5}
        )

    dxf_path = output_dir / f"{filename_stem}.dxf"
    doc.saveas(str(dxf_path))

    if fmt == "dxf":
        return CadExportResult(
            file_path=dxf_path, actual_format="dxf", filename=dxf_path.name
        )

    if fmt == "dwg":
        oda_exe = _find_oda_converter()
        if oda_exe is not None:
            dwg_dir = output_dir / "dwg_out"
            dwg_dir.mkdir(parents=True, exist_ok=True)
            subprocess.run(
                [
                    str(oda_exe),
                    str(output_dir),
                    str(dwg_dir),
                    "ACAD2018",
                    "DWG",
                    "0",
                    "1",
                    dxf_path.name,
                ],
                check=True,
                timeout=60,
            )
            dwg_path = dwg_dir / f"{filename_stem}.dwg"
            if dwg_path.is_file():
                final_dwg = output_dir / f"{filename_stem}.dwg"
                shutil.move(str(dwg_path), str(final_dwg))
                return CadExportResult(
                    file_path=final_dwg, actual_format="dwg", filename=final_dwg.name
                )

        return CadExportResult(
            file_path=dxf_path,
            actual_format="dxf",
            filename=dxf_path.name,
            note=None,
        )

    raise ValueError(f"Unsupported export format: {export_format}")


def compute_metric_stats(
    pixel_points: List[Tuple[int, int]],
    meters_per_pixel: float = 0.25,
) -> Tuple[float, float]:
    """Compute approximate area (m^2) and perimeter (m) from calibrated pixel points."""
    if len(pixel_points) < 3:
        return 0.0, 0.0
    metric_pts = [(x * meters_per_pixel, y * meters_per_pixel) for x, y in pixel_points]
    poly = Polygon(metric_pts)
    return round(float(poly.area), 2), round(float(poly.length), 2)


def geojson_from_pixels(
    pixel_points: List[Tuple[int, int]],
    meters_per_pixel: float = 0.25,
    origin_lon: float = 106.8260,
    origin_lat: float = -6.1750,
) -> dict:
    """Convert pixel vertices into a valid closed WGS84 GeoJSON Polygon."""
    import numpy as np

    deg_per_meter_lat = 1.0 / 111320.0
    deg_per_meter_lon = 1.0 / (111320.0 * abs(np.cos(np.radians(origin_lat))))
    ring = []
    for px, py in pixel_points:
        lon = origin_lon + (px * meters_per_pixel) * deg_per_meter_lon
        lat = origin_lat - (py * meters_per_pixel) * deg_per_meter_lat
        ring.append([float(lon), float(lat)])
    if ring[0] != ring[-1]:
        ring.append(ring[0])
    poly = Polygon(ring)
    return mapping(poly)
