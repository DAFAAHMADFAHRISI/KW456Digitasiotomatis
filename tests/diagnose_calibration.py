"""Run with a [digitasi:calibration] JSON snapshot (or pass --cad DXF files)."""

import argparse
from decimal import Decimal
import json
import math
from pathlib import Path


def shoelace(vertices):
    points = [(Decimal(str(x)), Decimal(str(y))) for x, y in vertices]
    if len(points) < 3:
        raise ValueError("A polygon needs at least three vertices.")
    return abs(sum(x * v - y * u for (x, y), (u, v) in zip(points, points[1:] + points[:1]))) / 2


def diagnose(snapshot, target, truth):
    parcels = {parcel["id"]: parcel for parcel in snapshot["parcels"]}
    reference = parcels[snapshot["referenceId"]]
    selected = parcels[target]
    reference_px = shoelace(reference["vertices"])
    target_px = shoelace(selected["vertices"])
    if reference_px <= 0 or target_px <= 0:
        raise ValueError("Both polygons must have positive pixel area.")
    reference_m2 = Decimal(str(snapshot["referenceAreaM2"]))
    if reference_m2 <= 0:
        raise ValueError("A positive reference area is required.")
    factor = reference_m2 / reference_px
    independent = target_px * factor
    application = Decimal(str(selected["calculatedAreaM2"]))
    application_factor = Decimal(str(snapshot["areaFactor"]))
    result = {
        "reference": reference,
        "target": selected,
        "referenceAreaM2": reference_m2,
        "shoelaceReferencePx2": reference_px,
        "shoelaceTargetPx2": target_px,
        "pixelAreaRatio": target_px / reference_px,
        "applicationFactor": application_factor,
        "independentFactor": factor,
        "factorRelativeDifference": abs(application_factor / factor - 1),
        "applicationM2": application,
        "independentM2": independent,
        "applicationMinusIndependentM2": application - independent,
    }
    if truth is not None:
        error = abs(independent - truth)
        result.update(evaluationM2=truth, absoluteErrorM2=error, relativeErrorPct=100 * error / truth)
    return result


def cad_report(path):
    import ezdxf
    from ezdxf import units

    doc = ezdxf.readfile(path)
    unit = doc.header.get("$INSUNITS", 0)
    try:
        to_meters = units.conversion_factor(unit, units.M) if unit else None
    except (TypeError, ValueError, IndexError):
        to_meters = None
    polygons = []
    for entity in doc.modelspace().query("LWPOLYLINE POLYLINE"):
        if entity.dxftype() == "LWPOLYLINE" and entity.closed:
            points = list(entity.get_points("xyb"))
        elif entity.dxftype() == "POLYLINE" and entity.is_2d_polyline and entity.is_closed:
            points = [(v.dxf.location.x, v.dxf.location.y, v.dxf.get("bulge", 0)) for v in entity.vertices]
        else:
            continue
        if len(points) < 2:
            continue
        # Integrate the signed circular segment between a bulged arc and its chord.
        x0, y0, _ = points[0]
        area = 0.0
        for (x, y, bulge), (u, v, _) in zip(points, points[1:] + points[:1]):
            area += ((x - x0) * (v - y0) - (u - x0) * (y - y0)) / 2
            if bulge:
                theta = 4 * math.atan(bulge)
                radius = math.hypot(u - x, v - y) * (1 + bulge**2) / (4 * abs(bulge))
                segment = theta - math.sin(theta) if abs(theta) >= 1e-3 else theta**3 / 6
                area += radius**2 * segment / 2
        polygons.append({
            "handle": entity.dxf.handle, "layer": entity.dxf.layer,
            "verticesXYBulge": points, "geometricAreaDrawingUnits2": abs(area),
            "geometricAreaM2": abs(area) * to_meters**2 if to_meters is not None else None,
            "extrusion": list(entity.dxf.extrusion),
        })
    notes = [e.plain_text() if e.dxftype() == "MTEXT" else e.dxf.text for e in doc.modelspace().query("TEXT MTEXT")]
    # An area or EPSG written in an annotation does not verify area or placement.
    return {"file": str(path), "insunits": unit, "metersPerDrawingUnit": to_meters,
            "closedPlanarPolylines": polygons, "annotations": notes}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshots", nargs="*", type=Path, help="Calibration JSON snapshots for the same photo")
    parser.add_argument("--target", default="K2")
    parser.add_argument("--truth", type=Decimal, help="Comparison only; never used to determine scale")
    parser.add_argument("--tolerance", type=Decimal, default=Decimal(5))
    parser.add_argument("--gate", action="store_true", help="Fail if any supplied snapshot exceeds the truth tolerance")
    parser.add_argument("--cad", type=Path, nargs="+", default=[], help="DXF files; convert DWG to DXF first")
    args = parser.parse_args()
    if not (args.snapshots or args.cad):
        parser.error("provide a calibration snapshot or --cad DXF files")
    if args.truth is not None and args.truth <= 0:
        parser.error("--truth must be positive")
    if args.gate and (args.truth is None or not args.snapshots):
        parser.error("--gate requires a snapshot and --truth")
    results = [dict(file=str(path), **diagnose(json.loads(path.read_text(encoding="utf-8-sig")), args.target, args.truth))
               for path in args.snapshots]
    print(json.dumps({"calibration": results, "cad": [cad_report(path) for path in args.cad]}, indent=2, default=str))
    return int(any(r["factorRelativeDifference"] > Decimal("1e-12") or
                   abs(r["applicationMinusIndependentM2"]) > Decimal("0.000001") or
                   (args.gate and r["absoluteErrorM2"] > args.tolerance) for r in results))


if __name__ == "__main__":
    raise SystemExit(main())
