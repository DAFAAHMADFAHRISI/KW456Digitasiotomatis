"""Read the artifacts from DIGITASI_BENCH_DIR independently and exercise FastAPI."""

import argparse
import copy
import json
import math
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import ezdxf
import geopandas as gpd
from fastapi.testclient import TestClient
from shapely.geometry import Polygon, shape

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


def check_dxf(path, parcels):
    doc = ezdxf.readfile(path)
    assert doc.units == 6
    lines = list(doc.modelspace().query("LWPOLYLINE"))
    assert len(lines) == len(parcels)
    labels = [dict(row.split(": ", 1) for row in text.plain_text().splitlines())
              for text in doc.modelspace().query("MTEXT")]
    polygons, areas, sides = [], [], []
    for line, parcel in zip(lines, parcels):
        m = parcel["measurement"]
        assert line.closed and not line.has_arc and line.dxf.layer == "PARCEL_" + parcel["k_id"]
        assert doc.layers.get(line.dxf.layer).color == 5
        annotation = next(row for row in labels if row["id"] == parcel["k_id"])
        assert annotation["metode"] == m["method"] and annotation["crs"] == "LOCAL_M"
        assert float(annotation["luas_m2"]) == m["area"]
        if "official_area_m2" in parcel:
            assert float(annotation["luas_resmi_m2"]) == parcel["official_area_m2"]
        vertices = list(line.get_points("xy"))
        assert len(vertices) == len(m["points"]) == len(set(vertices))
        assert all(math.dist(p, q) < 1e-9 for p, q in zip(vertices, m["points"]))
        poly = Polygon(vertices)
        assert poly.is_valid and not poly.is_empty
        polygons.append(poly)
        areas.append(abs(poly.area - m["area"]))
        measured = [math.dist(a, b) for a, b in zip(vertices, vertices[1:] + vertices[:1])]
        assert len(measured) == len(m["lengths"])
        sides.extend(abs(a - b) for a, b in zip(measured, m["lengths"]))
    common = polygons[0].intersection(polygons[1])
    assert common.geom_type == "LineString" and common.area == 0
    assert abs(common.length - parcels[0]["measurement"]["lengths"][1]) < 1e-9
    assert max(areas) <= 0.001 and max(sides) < 1e-8
    return {"max_area_m2": max(areas), "max_edge_m": max(sides), "shared_m": common.length}


def export(client, payload, fmt):
    result = client.post("/api/export/batch", json={**payload, "export_format": fmt})
    assert result.status_code == 200, result.text
    path = main.EXPORTS_DIR / result.json()["filename"]
    assert client.get(result.json()["download_url"]).content == path.read_bytes()
    return path


def verify(folder):
    with TemporaryDirectory() as tmp, patch.object(main, "EXPORTS_DIR", Path(tmp) / "files"), \
            patch.object(main, "OUTPUT_DIR", Path(tmp) / "mirror"), TestClient(main.app) as client:
        for case in ("before", "A", "B", "C", "C_partial", "D"):
            payload = json.loads((folder / f"{case}.json").read_text(encoding="utf-8"))
            parcels = payload["parcels"]
            browser = check_dxf(folder / f"{case}.dxf", parcels)
            server = check_dxf(export(client, payload, "dxf"), parcels)
            print(case, "browser:", browser, "FastAPI:", server)
            geo = json.loads(export(client, payload, "geojson").read_text(encoding="utf-8"))
            assert geo["crs"] is None and geo["units"] == "m" and len(geo["features"]) == len(parcels)
            for feature, parcel in zip(geo["features"], parcels):
                m = parcel["measurement"]
                assert shape(feature["geometry"]).equals_exact(Polygon(m["points"]), 1e-9)
                assert feature["properties"]["luas_m2"] == m["area"]
                assert feature["properties"].get("luas_resmi_m2") == parcel.get("official_area_m2")
            if case != "C":
                continue
            for fmt in ("geopackage", "shapefile"):
                path = export(client, payload, fmt)
                frame = gpd.read_file(path)
                assert len(frame) == 2 and (frame.crs is None or frame.crs.to_epsg() is None)
                for row, parcel in zip(frame.itertuples(), parcels):
                    assert row.geometry.equals(Polygon(parcel["measurement"]["points"]))
                    assert abs(row.geometry.area - row.luas_m2) < 1e-7 and row.metode == "rekonstruksi"
            for field in ("area", "lengths", "points", "official_area_m2", "area_scale_factor", "split", "new_contact", "bent"):
                bad = copy.deepcopy(payload)
                right = bad["parcels"][1]
                m = right["measurement"]
                if field == "points":
                    m[field][0][0] += 0.01
                elif field == "split":
                    m["nodes"] = [n + 10 for n in m["nodes"]]
                    m["points"] = [[x+1, y] for x, y in m["points"]]
                elif field == "new_contact":
                    right["pixel_points"] = [[x+10, y] for x, y in right["pixel_points"]]
                    m["nodes"] = [n + 10 for n in m["nodes"]]
                elif field == "bent":
                    bad["parcels"] = [right]
                    a, b = m["points"][:2]
                    p = [(a[0]+b[0])/2, (a[1]+b[1])/2+0.0001]
                    m["points"].insert(1, p)
                    m["nodes"].insert(1, 20)
                    m["starts"] = [0, 2, 3, 4]
                    m["lengths"][0] = math.dist(a, p) + math.dist(p, b)
                    right["official_area_m2"] = m["area"] = Polygon(m["points"]).area
                elif field == "lengths":
                    m[field][0] += 0.01
                elif field == "area":
                    m[field] += 0.0009
                elif field == "official_area_m2":
                    right[field] += 1
                else:
                    bad[field] *= 2
                assert client.post("/api/export/batch", json=bad).status_code == 422, field
        placed = json.loads((folder / "controls.json").read_text(encoding="utf-8"))
        geo = json.loads(export(client, placed, "geojson").read_text(encoding="utf-8"))
        assert geo["crs"]["properties"]["name"] == placed["projected_crs"]
        assert geo["features"][0]["properties"]["geo_status"] == "verified_controls"
        assert geo["features"][0]["geometry"]["coordinates"][0][2] == [410014, 9200007]
        subset = {**placed, "parcels": placed["parcels"][1:]}
        assert json.loads(export(client, subset, "geojson").read_text(encoding="utf-8"))["features"] == geo["features"][1:]
        for controls in [[], placed["control_points"][:1], placed["control_points"][:1]*2]:
            assert client.post("/api/export/batch", json={**placed, "control_points": controls}).status_code == 422
        placed["control_points"][1]["xy"][0] += 1
        assert client.post("/api/export/batch", json=placed).status_code == 422
        print("GeoJSON, GPKG, Shapefile, control points, subsets and rejected inconsistent payloads: OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    verify(parser.parse_args().folder)
