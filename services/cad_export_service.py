"""Stateless CAD (DXF/DWG) and GIS (GeoJSON/Shapefile/GeoPackage) export service."""

import json
import math
import os
import shutil
import subprocess
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import ezdxf
from ezdxf import bbox
import geopandas as gpd
from pyproj import CRS, Transformer
from shapely.geometry import Polygon, mapping


# Approximate coordinates of Sampang, Jawa Timur (lon, lat)
SAMPANG_LON = 113.2394
SAMPANG_LAT = -7.1872


@dataclass
class CadExportResult:
    file_path: Path
    actual_format: str
    filename: str
    note: Optional[str] = None


@dataclass
class ParcelForExport:
    parcel_id: int
    k_id: str
    pixel_points: List[Tuple[float, float]]
    attributes: Dict[str, str]
    official_area_m2: Optional[float] = None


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


def get_provisional_origin(target_projected_crs: str = "EPSG:23836") -> Tuple[float, float]:
    """Return approximate Sampang easting/northing in the target projected CRS."""
    transformer = Transformer.from_crs("EPSG:4326", target_projected_crs, always_xy=True)
    x, y = transformer.transform(SAMPANG_LON, SAMPANG_LAT)
    return float(x), float(y)


def _metric_crs(value: str) -> CRS:
    crs = CRS.from_user_input(value)
    if not crs.is_projected or any(axis.unit_conversion_factor != 1 for axis in crs.axis_info):
        raise ValueError("Gunakan CRS proyeksi dengan satuan meter.")
    return crs


def calibrated_area(points: List[Tuple[float, float]], factor: float) -> float:
    if len(points) < 3:
        return 0.0
    x, y = points[0]
    twice_area = math.fsum((ax - x) * (by - y) - (ay - y) * (bx - x)
                          for (ax, ay), (bx, by) in zip(points[1:], points[2:]))
    return abs(twice_area) / 2 * factor


def _check_projected_area(poly: Polygon, area: float, label: str) -> None:
    if not poly.is_valid or not poly.area or not math.isfinite(area) or area <= 0 or not math.isclose(
        poly.area, area, rel_tol=1e-9, abs_tol=1e-6
    ):
        raise ValueError(f"Geometri {label} tidak valid atau kehilangan presisi saat ekspor.")


def pixels_to_projected_polygon(
    pixel_points: List[Tuple[float, float]],
    meters_per_pixel: float = 0.25,
    target_projected_crs: str = "EPSG:23835",
    anchor_x: Optional[float] = None,
    anchor_y: Optional[float] = None,
    reference_pixel: Optional[Tuple[float, float]] = None,
) -> Polygon:
    """Place an image polygon on a projected grid at a common uniform scale."""
    if len(pixel_points) < 3:
        raise ValueError("Minimal 3 titik poligon.")

    if anchor_x is None or anchor_y is None:
        origin_x, origin_y = get_provisional_origin(target_projected_crs)
    else:
        origin_x, origin_y = float(anchor_x), float(anchor_y)

    ref_px, ref_py = reference_pixel if reference_pixel is not None else pixel_points[0]
    coords: List[Tuple[float, float]] = []
    for px, py in pixel_points:
        mx = origin_x + (float(px) - float(ref_px)) * meters_per_pixel
        my = origin_y - (float(py) - float(ref_py)) * meters_per_pixel
        coords.append((mx, my))

    if coords[0] != coords[-1]:
        coords.append(coords[0])
    return Polygon(coords)


def _save_parcel_dxf(doc, path: Path) -> None:
    """Frame the projected parcels in model space, without translating their vertices."""
    model = doc.modelspace()
    boundaries = bbox.extents(model.query("LWPOLYLINE"))
    if not boundaries.has_data:
        raise ValueError("Tidak ada batas bidang untuk ditampilkan di DXF.")
    model.reset_extents(boundaries.extmin, boundaries.extmax)
    # ezdxf skips zero vectors when copying layout extents into the header.
    doc.header["$EXTMIN"] = boundaries.extmin
    doc.header["$EXTMAX"] = boundaries.extmax
    doc.header["$TILEMODE"] = 1
    doc.set_modelspace_vport(
        height=1.2 * max(boundaries.size.x, boundaries.size.y), center=boundaries.center.xy,
        dxfattribs={"aspect_ratio": 1.0},
    )
    doc.saveas(path)


def export_parcel_batch(
    parcels: List[ParcelForExport],
    export_format: str,
    output_dir: Path,
    filename_stem: str,
    meters_per_pixel: float,
    target_projected_crs: str,
    reference_pixel: Tuple[float, float],
    anchor_x: Optional[float],
    anchor_y: Optional[float],
    extra_output_dir: Path,
    area_scale_factor: Optional[float] = None,
) -> CadExportResult:
    """Export one dataset, using a common pixel origin for all its polygons."""
    crs = _metric_crs(target_projected_crs)
    square = meters_per_pixel * meters_per_pixel
    factor = square if area_scale_factor is None else area_scale_factor
    if meters_per_pixel <= 0 or not math.isfinite(factor) or factor <= 0 or not math.isclose(square, factor, rel_tol=1e-12):
        raise ValueError("Faktor skala luas tidak sesuai dengan skala panjang.")
    if (anchor_x is None) != (anchor_y is None):
        raise ValueError("Isi kedua koordinat titik acuan.")
    source = "provisional_origin" if anchor_x is None else "single_anchor"
    if anchor_x is None or anchor_y is None:
        anchor_x, anchor_y = get_provisional_origin(target_projected_crs)

    def records():
        ids, labels = set(), set()
        for parcel in parcels:
            if parcel.parcel_id in ids or parcel.k_id in labels:
                raise ValueError(f"Identitas bidang {parcel.k_id} duplikat.")
            ids.add(parcel.parcel_id)
            labels.add(parcel.k_id)
            if len(set(parcel.pixel_points)) != len(parcel.pixel_points):
                raise ValueError(f"Geometri {parcel.k_id} memiliki vertex duplikat.")
            poly = pixels_to_projected_polygon(
                parcel.pixel_points, meters_per_pixel, target_projected_crs,
                anchor_x, anchor_y, reference_pixel,
            )
            area_m2 = calibrated_area(parcel.pixel_points, factor)
            _check_projected_area(poly, area_m2, parcel.k_id)
            attrs = {k: v.strip() for k, v in parcel.attributes.items() if v.strip()}
            if export_format == "shapefile":
                for key, value in attrs.items():
                    if len(value.encode("utf-8")) > 254:
                        raise ValueError(f"{parcel.k_id}: atribut {key} melebihi batas Shapefile (254 byte). Gunakan GeoJSON atau GeoPackage.")
            if parcel.official_area_m2 is not None and (not math.isfinite(parcel.official_area_m2) or parcel.official_area_m2 <= 0):
                raise ValueError(f"Luas resmi {parcel.k_id} tidak valid.")
            yield poly, {
                **attrs, "id": parcel.k_id, "parcel_id": parcel.parcel_id,
                "crs": target_projected_crs, "geo_status": source,
                "luas_m2": area_m2,
                **({"luas_resmi_m2": parcel.official_area_m2} if parcel.official_area_m2 is not None else {}),
            }

    output_dir.mkdir(parents=True, exist_ok=True)
    extra_output_dir.mkdir(parents=True, exist_ok=True)
    suffix = {"geojson": ".geojson", "geopackage": ".gpkg", "dxf": ".dxf", "shapefile": "_shp.zip"}[export_format]
    filename = filename_stem + suffix
    with tempfile.TemporaryDirectory(dir=output_dir) as tmpdir:
        tmp = Path(tmpdir) / filename
        if export_format == "geojson":
            metadata = {
                "type": "FeatureCollection", "name": filename_stem,
                "crs": {"type": "name", "properties": {"name": target_projected_crs}},
            }
            with tmp.open("w", encoding="utf-8") as out:
                out.write(json.dumps(metadata)[:-1] + ',"features":[')
                separator = ""
                for poly, props in records():
                    out.write(separator)
                    json.dump({"type": "Feature", "geometry": mapping(poly), "properties": props}, out, ensure_ascii=False, allow_nan=False)
                    separator = ","
                out.write("]}")
        elif export_format == "dxf":
            doc = ezdxf.new("R2010", units=6)  # meters
            doc.layers.add("PARCEL_INFO", color=7)
            msp = doc.modelspace()
            for poly, props in records():
                layer = f"PARCEL_{props['id']}"
                doc.layers.add(layer, color=5)
                msp.add_lwpolyline(list(poly.exterior.coords)[:-1], close=True, dxfattribs={"layer": layer})
                lines = []
                for key, value in props.items():
                    escaped = _escape_mtext(str(value))
                    lines.append(f"{key}: {escaped}")
                msp.add_mtext("\\P".join(lines), dxfattribs={
                    "layer": "PARCEL_INFO", "char_height": max(0.6, (poly.area ** 0.5) * 0.04),
                }).set_location((poly.centroid.x, poly.centroid.y))
            _save_parcel_dxf(doc, tmp)
        else:
            rows, geometry = [], []
            for poly, props in records():
                rows.append(props)
                geometry.append(poly)
            frame = gpd.GeoDataFrame(rows, geometry=geometry, crs=crs)
            if export_format == "geopackage":
                frame.to_file(tmp, driver="GPKG", layer="bidang_tanah", index=False)
            else:
                shp_dir = Path(tmpdir) / "shapefile"
                shp_dir.mkdir()
                frame.rename(columns={"nama_pemilik": "nama_pemil", "luas_resmi_m2": "resmi_m2"}).to_file(
                    shp_dir / f"{filename_stem}.shp", driver="ESRI Shapefile", encoding="UTF-8", index=False,
                )
                with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as archive:
                    for part in sorted(shp_dir.iterdir()):
                        archive.write(part, arcname=part.name)

        shutil.copy2(tmp, extra_output_dir / filename)
        tmp.replace(output_dir / filename)
    return CadExportResult(output_dir / filename, export_format, filename)


def _escape_mtext(value: str) -> str:
    return (value.replace("\\", "\\\\").replace("{", "\\{").replace("}", "\\}")
            .replace("\r\n", "\\P").replace("\r", "\\P").replace("\n", "\\P"))


def export_parcel_data(
    pixel_points: List[Tuple[float, float]],
    export_format: str,
    output_dir: Path,
    filename_stem: str,
    meters_per_pixel: float = 0.25,
    target_projected_crs: str = "EPSG:23835",
    anchor_x: Optional[float] = None,
    anchor_y: Optional[float] = None,
    attributes: Optional[Dict[str, str]] = None,
    extra_output_dir: Optional[Path] = None,
) -> CadExportResult:
    """
    Export polygon to GeoJSON, Shapefile (.zip), GeoPackage (.gpkg), or DXF/DWG
    in projected meter coordinates (e.g. EPSG:23835).
    Non-empty attributes are written as columns in GIS formats and MTEXT in DXF.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    fmt = export_format.lower().strip()
    _metric_crs(target_projected_crs)
    if (anchor_x is None) != (anchor_y is None):
        raise ValueError("Isi kedua koordinat titik acuan.")
    poly = pixels_to_projected_polygon(
        pixel_points=pixel_points,
        meters_per_pixel=meters_per_pixel,
        target_projected_crs=target_projected_crs,
        anchor_x=anchor_x,
        anchor_y=anchor_y,
    )
    area = calibrated_area(pixel_points, meters_per_pixel * meters_per_pixel)
    _check_projected_area(poly, area, "K1")
    source = "provisional_origin" if anchor_x is None else "single_anchor"

    clean_attrs: Dict[str, object] = {}
    if attributes:
        for k, v in attributes.items():
            val = (v or "").strip()
            if val:
                clean_attrs[k] = val

    def _mirror_to_extra(src_path: Path) -> None:
        if extra_output_dir is not None:
            extra_output_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(src_path), str(extra_output_dir / src_path.name))

    if fmt == "geojson":
        out_path = output_dir / f"{filename_stem}.geojson"
        props = {
            "id": "K1",
            "crs": target_projected_crs,
            "luas_m2": area, "geo_status": source,
            **clean_attrs,
        }
        fc = {
            "type": "FeatureCollection",
            "name": filename_stem,
            "crs": {
                "type": "name",
                "properties": {"name": target_projected_crs},
            },
            "features": [
                {
                    "type": "Feature",
                    "geometry": mapping(poly),
                    "properties": props,
                }
            ],
        }
        out_path.write_text(json.dumps(fc, indent=2), encoding="utf-8")
        _mirror_to_extra(out_path)
        return CadExportResult(
            file_path=out_path, actual_format="geojson", filename=out_path.name
        )

    if fmt in ("shapefile", "shp", "zip"):
        zip_path = output_dir / f"{filename_stem}_shp.zip"
        row = {"id": "K1", "luas_m2": area, "geo_status": source, **clean_attrs}
        gdf = gpd.GeoDataFrame([row], geometry=[poly], crs=target_projected_crs)
        with tempfile.TemporaryDirectory() as tmpdir:
            shp_path = Path(tmpdir) / f"{filename_stem}.shp"
            gdf.to_file(str(shp_path), driver="ESRI Shapefile", encoding="utf-8")
            with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
                for item in Path(tmpdir).iterdir():
                    if item.is_file():
                        zf.write(item, arcname=item.name)
        _mirror_to_extra(zip_path)
        return CadExportResult(
            file_path=zip_path, actual_format="shapefile", filename=zip_path.name
        )

    if fmt in ("geopackage", "gpkg"):
        gpkg_path = output_dir / f"{filename_stem}.gpkg"
        row = {"id": "K1", "luas_m2": area, "geo_status": source, **clean_attrs}
        gdf = gpd.GeoDataFrame([row], geometry=[poly], crs=target_projected_crs)
        gdf.to_file(str(gpkg_path), driver="GPKG", layer="bidang_tanah")
        _mirror_to_extra(gpkg_path)
        return CadExportResult(
            file_path=gpkg_path, actual_format="geopackage", filename=gpkg_path.name
        )

    if fmt in ("dxf", "dwg"):
        doc = ezdxf.new("R2010", units=6)
        msp = doc.modelspace()
        doc.layers.add("PARCEL_BOUNDARY", color=5)  # Blue
        doc.layers.add("PARCEL_INFO", color=7)

        ext_pts = list(poly.exterior.coords)
        msp.add_lwpolyline(
            ext_pts, close=True, dxfattribs={"layer": "PARCEL_BOUNDARY", "color": 5}
        )

        properties = {**clean_attrs, "id": "K1", "crs": target_projected_crs, "geo_status": source, "luas_m2": area}
        lines = [f"{key}: {_escape_mtext(str(value))}" for key, value in properties.items()]
        msp.add_mtext("\\P".join(lines), dxfattribs={
            "layer": "PARCEL_INFO", "char_height": max(0.6, (poly.area ** 0.5) * 0.04),
        }).set_location((poly.centroid.x, poly.centroid.y))

        dxf_path = output_dir / f"{filename_stem}.dxf"
        _save_parcel_dxf(doc, dxf_path)

        if fmt == "dxf":
            _mirror_to_extra(dxf_path)
            return CadExportResult(
                file_path=dxf_path, actual_format="dxf", filename=dxf_path.name
            )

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
                _mirror_to_extra(final_dwg)
                return CadExportResult(
                    file_path=final_dwg, actual_format="dwg", filename=final_dwg.name
                )

        _mirror_to_extra(dxf_path)
        return CadExportResult(
            file_path=dxf_path,
            actual_format="dxf",
            filename=dxf_path.name,
            note=None,
        )

    raise ValueError(f"Unsupported export format: {export_format}")


def export_polygon_to_cad(
    geojson_geom: dict,
    export_format: str,
    output_dir: Path,
    filename_stem: str,
    target_projected_crs: str = "EPSG:32748",
) -> CadExportResult:
    """Backward-compatible wrapper for CAD export from GeoJSON geometry."""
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

    doc = ezdxf.new("R2010", units=6)
    msp = doc.modelspace()
    doc.layers.add("PARCEL_BOUNDARY", color=5)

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
    _save_parcel_dxf(doc, dxf_path)

    return CadExportResult(
        file_path=dxf_path,
        actual_format="dxf",
        filename=dxf_path.name,
        note=None,
    )


def compute_metric_stats(
    pixel_points: List[Tuple[float, float]],
    meters_per_pixel: float = 0.25,
) -> Tuple[float, float]:
    """Compute approximate area (m^2) and perimeter (m) from calibrated pixel points."""
    if len(pixel_points) < 3:
        return 0.0, 0.0
    return calibrated_area(pixel_points, meters_per_pixel * meters_per_pixel), Polygon(pixel_points).length * meters_per_pixel


def geojson_from_pixels(
    pixel_points: List[Tuple[int, int]],
    meters_per_pixel: float = 0.25,
    origin_lon: float = SAMPANG_LON,
    origin_lat: float = SAMPANG_LAT,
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
