"""CAD (DWG/DXF) and GeoJSON export service using ezdxf and optional ODAFileConverter."""

import json
import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional

import ezdxf
from pyproj import Transformer
from shapely.geometry import shape

from app.models.digitized_feature import DigitizedFeature


@dataclass
class CadExportResult:
    file_path: Path
    actual_format: str  # "dwg" | "dxf" | "geojson"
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


def export_features_to_cad(
    features: List[DigitizedFeature],
    export_format: str,
    output_dir: Path,
    filename_stem: str,
    target_projected_crs: str = "EPSG:32748",
) -> CadExportResult:
    """
    Export DigitizedFeature geometries to DXF (via ezdxf) or DWG (via ODAFileConverter
    when installed, otherwise falls back to AutoCAD-compatible DXF with a clear note).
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
                    "id": f.id,
                    "geometry": json.loads(f.geometry_geojson),
                    "properties": {
                        "feature_code": f.feature_code,
                        "feature_name": f.feature_name,
                        "feature_type": f.feature_type,
                        "area_sqm": f.area,
                        "perimeter_m": f.perimeter,
                        "coordinate_system": f.coordinate_system,
                        "validation_status": f.validation_status.value,
                    },
                }
                for f in features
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

    for feat in features:
        geom = shape(json.loads(feat.geometry_geojson))
        polys = [geom] if geom.geom_type == "Polygon" else list(geom.geoms)
        for poly in polys:
            ext_pts = [
                transformer.transform(x, y) for x, y in poly.exterior.coords
            ]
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
            note=(
                "ODAFileConverter.exe tidak terpasang di sistem sehingga file CAD "
                "diekspor dalam format .dxf (dapat langsung dibuka di AutoCAD dan Save As .dwg)."
            ),
        )

    raise ValueError(f"Unsupported export format: {export_format}")
