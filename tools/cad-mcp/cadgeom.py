"""Exact measurements on CAD models with OpenCASCADE (OCP), for the cad-measure MCP server.

Reads STEP, IGES and BREP files, and Siemens NX .prt parts (converted to STEP with cadmpeg first).
All lengths are in millimetres (OpenCASCADE converts STEP/IGES units to mm on import).
"""
from __future__ import annotations

import math
import os
import shutil
import subprocess
import tempfile
from collections import defaultdict

from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Builder
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRepGProp import BRepGProp
from OCP.BRepLProp import BRepLProp_SLProps
from OCP.BRepTools import BRepTools
from OCP.GeomAbs import (GeomAbs_BSplineSurface, GeomAbs_Circle, GeomAbs_Cone, GeomAbs_Cylinder,
                         GeomAbs_Plane, GeomAbs_Sphere, GeomAbs_Torus)
from OCP.GProp import GProp_GProps
from OCP.gp import gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.IGESControl import IGESControl_Reader
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_REVERSED, TopAbs_SOLID
from OCP.TopExp import TopExp
from OCP.TopoDS import TopoDS, TopoDS_Shape
from OCP.TopTools import TopTools_IndexedMapOfShape

TOL = 1e-3  # mm: diameters and depths closer than this are treated as equal

SURFACE_NAMES = {GeomAbs_Plane: "plane", GeomAbs_Cylinder: "cylinder", GeomAbs_Cone: "cone",
                 GeomAbs_Sphere: "sphere", GeomAbs_Torus: "torus", GeomAbs_BSplineSurface: "bspline"}


# ---------- loading ----------
_cache: dict[tuple[str, float], "Model"] = {}


class Model:
    def __init__(self, path: str, shape: TopoDS_Shape, note: str = ""):
        self.path, self.shape, self.note = path, shape, note
        self.faces = TopTools_IndexedMapOfShape()
        self.edges = TopTools_IndexedMapOfShape()
        TopExp.MapShapes_s(shape, TopAbs_FACE, self.faces)
        TopExp.MapShapes_s(shape, TopAbs_EDGE, self.edges)

    def face(self, i: int):
        if not 1 <= i <= self.faces.Extent():
            raise ValueError(f"face {i} doesn't exist (the model has faces 1 to {self.faces.Extent()})")
        return TopoDS.Face_s(self.faces.FindKey(i))


def load(path: str) -> Model:
    """Read a model (cached until the file changes)."""
    path = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(path):
        raise FileNotFoundError(f"No such file: {path}")
    key = (path, os.path.getmtime(path))
    if key not in _cache:
        _cache[key] = _read(path)
    return _cache[key]


def _read(path: str) -> Model:
    ext = os.path.splitext(path)[1].lower()
    if ext in (".stp", ".step"):
        return Model(path, _read_step(path))
    if ext in (".igs", ".iges"):
        r = IGESControl_Reader()
        if r.ReadFile(path) != IFSelect_RetDone:
            raise ValueError(f"Couldn't read the IGES file {path}")
        r.TransferRoots()
        return Model(path, r.OneShape())
    if ext in (".brep", ".brp"):
        shape = TopoDS_Shape()
        if not BRepTools.Read_s(shape, path, BRep_Builder()):
            raise ValueError(f"Couldn't read the BREP file {path}")
        return Model(path, shape)
    if ext == ".prt":
        return Model(path, _read_prt(path), "Converted from NX .prt with cadmpeg; solid geometry only.")
    raise ValueError(f"Unsupported file type {ext}: use STEP, IGES, BREP or Siemens NX .prt")


def _read_step(path: str) -> TopoDS_Shape:
    r = STEPControl_Reader()
    if r.ReadFile(path) != IFSelect_RetDone:
        raise ValueError(f"Couldn't read the STEP file {path}")
    r.TransferRoots()
    return r.OneShape()


def _cadmpeg() -> str:
    exe = os.environ.get("CADMPEG") or shutil.which("cadmpeg") \
        or os.path.expanduser(r"~\tools\cadmpeg\cadmpeg.exe")
    if not os.path.isfile(exe):
        raise RuntimeError("Opening .prt files needs cadmpeg (https://github.com/cadmpeg/cadmpeg): "
                           "put it on PATH or set CADMPEG to its path, or export STEP from NX.")
    return exe


def _read_prt(path: str) -> TopoDS_Shape:
    with tempfile.TemporaryDirectory(prefix="cad-mcp-") as d:
        out = os.path.join(d, "part.step")
        res = subprocess.run([_cadmpeg(), "convert", path, "-o", out], capture_output=True, text=True,
                             timeout=600, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        report = (res.stdout or "") + (res.stderr or "")
        if "decode report (creo)" in report:
            raise ValueError("This is a PTC Creo part; only Siemens NX .prt files can be read. Export it as STEP.")
        if res.returncode != 0 or not os.path.isfile(out):
            raise ValueError(f"cadmpeg couldn't convert {os.path.basename(path)} (exit {res.returncode}).")
        return _read_step(out)


# ---------- helpers ----------
def _r(x: float, n: int = 3) -> float:
    return round(x + 0.0, n)


def _vec(p) -> list[float]:
    return [_r(p.X()), _r(p.Y()), _r(p.Z())]


def _surface_kind(face) -> str:
    return SURFACE_NAMES.get(BRepAdaptor_Surface(face, True).GetType(), "other")


# ---------- tools ----------
def part_info(path: str) -> dict:
    m = load(path)
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(m.shape, box, False, False)
    xmin, ymin, zmin, xmax, ymax, zmax = box.Get()
    vol, area = GProp_GProps(), GProp_GProps()
    BRepGProp.VolumeProperties_s(m.shape, vol)
    BRepGProp.SurfaceProperties_s(m.shape, area)
    solids = TopTools_IndexedMapOfShape()
    TopExp.MapShapes_s(m.shape, TopAbs_SOLID, solids)
    kinds: dict[str, int] = defaultdict(int)
    for i in range(1, m.faces.Extent() + 1):
        kinds[_surface_kind(m.face(i))] += 1
    out = {
        "file": m.path, "units": "mm",
        "size": {"x": _r(xmax - xmin), "y": _r(ymax - ymin), "z": _r(zmax - zmin)},
        "bounding_box": {"min": [_r(xmin), _r(ymin), _r(zmin)], "max": [_r(xmax), _r(ymax), _r(zmax)]},
        "volume_mm3": _r(vol.Mass(), 2) if solids.Extent() else None,
        "surface_area_mm2": _r(area.Mass(), 2),
        "solids": solids.Extent(), "faces": m.faces.Extent(), "edges": m.edges.Extent(),
        "faces_by_surface": dict(sorted(kinds.items())),
    }
    if m.note:
        out["note"] = m.note
    return out


def _cylinder_faces(m: Model) -> list[dict]:
    """Every cylindrical face: radius, axis, axial span, angle swept, and whether it is concave (a hole)."""
    faces = []
    for i in range(1, m.faces.Extent() + 1):
        f = m.face(i)
        s = BRepAdaptor_Surface(f, True)
        if s.GetType() != GeomAbs_Cylinder:
            continue
        cyl = s.Cylinder()
        ax = cyl.Axis()
        loc, d = ax.Location(), ax.Direction()
        umin, umax, vmin, vmax = BRepTools.UVBounds_s(f)
        # concave (material outside the cylinder, i.e. a hole) when the outward normal points at the axis
        u, v = (umin + umax) / 2, (vmin + vmax) / 2
        props = BRepLProp_SLProps(s, u, v, 1, 1e-6)
        n = props.Normal()
        if f.Orientation() == TopAbs_REVERSED:
            n.Reverse()
        p = props.Value()
        lp = gp_Vec(loc, p)
        radial = lp - gp_Vec(d) * lp.Dot(gp_Vec(d))
        concave = gp_Vec(n).Dot(radial) < 0
        faces.append({"id": i, "r": cyl.Radius(), "loc": loc, "dir": d, "v": (vmin, vmax),
                      "angle": umax - umin, "concave": concave})
    return faces


def _same_axis(a: dict, b: dict) -> bool:
    if abs(a["r"] - b["r"]) > TOL or abs(abs(a["dir"].Dot(b["dir"])) - 1) > 1e-6:
        return False
    w = gp_Vec(a["loc"], b["loc"])
    off = w - gp_Vec(a["dir"]) * w.Dot(gp_Vec(a["dir"]))
    return off.Magnitude() < TOL


def _merge(faces: list[dict]) -> list[dict]:
    """Join faces of one cylinder (OpenCASCADE often splits a hole into two halves)."""
    feats: list[dict] = []
    for f in faces:
        d = gp_Vec(f["dir"])
        lo = gp_Vec(f["loc"].XYZ()).Dot(d)  # axial position of the face's v = 0 along its own direction
        span = (lo + f["v"][0], lo + f["v"][1])
        for g in feats:
            if g["concave"] == f["concave"] and _same_axis(g, f):
                sign = 1 if gp_Vec(g["dir"]).Dot(d) > 0 else -1
                a, b = sorted((sign * span[0], sign * span[1]))
                same_span = abs(a - g["span"][0]) < TOL and abs(b - g["span"][1]) < TOL
                if same_span:  # another sector of the same ring, e.g. the second half of a hole
                    g["ids"].append(f["id"])
                    g["angle"] = min(2 * math.pi, g["angle"] + f["angle"])
                    break
                if a <= g["span"][1] + TOL and b >= g["span"][0] - TOL:  # the next segment along the axis
                    g["ids"].append(f["id"])
                    g["span"] = (min(g["span"][0], a), max(g["span"][1], b))
                    g["angle"] = max(g["angle"], f["angle"])
                    break
        else:
            feats.append({**f, "ids": [f["id"]], "span": span})
    return feats


def _kind(f: dict) -> str:
    full = f["angle"] >= 2 * math.pi - 1e-3
    if f["concave"]:
        return "hole" if full else "concave arc (slot end, inner corner or fillet)"
    return "boss / pin" if full else "convex arc (rounded corner or edge fillet)"


def list_curves(path: str, min_diameter: float = 0.0, max_diameter: float | None = None,
                include_edges: bool = True) -> dict:
    m = load(path)
    hi = math.inf if max_diameter is None else max_diameter
    groups: dict[tuple, dict] = {}
    for f in _merge(_cylinder_faces(m)):
        dia = 2 * f["r"]
        if not (min_diameter - TOL <= dia <= hi + TOL):
            continue
        depth = f["span"][1] - f["span"][0]
        kind = _kind(f)
        angle = min(360.0, math.degrees(f["angle"]))
        key = (kind, _r(dia), _r(depth), _r(angle, 1))
        g = groups.setdefault(key, {"kind": kind, "diameter": _r(dia), "radius": _r(f["r"]),
                                    "depth_or_length": _r(depth), "angle_deg": _r(angle, 1),
                                    "count": 0, "face_ids": [], "axes": []})
        g["count"] += 1
        g["face_ids"] += f["ids"]
        if len(g["axes"]) < 10:
            g["axes"].append({"point": _vec(f["loc"]), "direction": _vec(f["dir"])})
    feats = sorted(groups.values(), key=lambda g: (g["kind"], g["diameter"], g["depth_or_length"]))
    out = {"file": m.path, "units": "mm", "cylindrical_features": feats}

    if include_edges:
        eg: dict[float, dict] = {}
        for i in range(1, m.edges.Extent() + 1):
            c = BRepAdaptor_Curve(TopoDS.Edge_s(m.edges.FindKey(i)))
            if c.GetType() != GeomAbs_Circle:
                continue
            r = c.Circle().Radius()
            if not (min_diameter - TOL <= 2 * r <= hi + TOL):
                continue
            sweep = abs(c.LastParameter() - c.FirstParameter())
            e = eg.setdefault(_r(2 * r), {"diameter": _r(2 * r), "radius": _r(r), "edges": 0,
                                          "full_circles": 0, "arcs": 0, "total_length": 0.0})
            e["edges"] += 1
            e["full_circles" if sweep >= 2 * math.pi - 1e-6 else "arcs"] += 1
            e["total_length"] += r * sweep
        for e in eg.values():
            e["total_length"] = _r(e["total_length"])
        out["circular_edges"] = sorted(eg.values(), key=lambda e: e["diameter"])
        out["edges_note"] = ("Each circular edge of the model, grouped by diameter; a hole usually has one "
                             "at each end, and OpenCASCADE may split a circle into two arcs.")
    if m.note:
        out["note"] = m.note
    return out


def measure_distance(path: str, face_a: int, face_b: int) -> dict:
    m = load(path)
    a, b = m.face(face_a), m.face(face_b)
    dist = BRepExtrema_DistShapeShape(a, b)
    if not dist.IsDone():
        raise RuntimeError("The distance couldn't be computed.")
    return {"file": m.path, "units": "mm", "face_a": face_a, "face_b": face_b,
            "face_a_surface": _surface_kind(a), "face_b_surface": _surface_kind(b),
            "min_distance": _r(dist.Value(), 4),
            "closest_points": {"on_a": _vec(dist.PointOnShape1(1)), "on_b": _vec(dist.PointOnShape2(1))}}
