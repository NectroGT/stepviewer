"""MCP server that measures CAD parts: holes, bosses and arcs grouped by diameter.

Run over stdio:  python server.py
All lengths are millimetres. Files: STEP, IGES, BREP, Siemens NX .prt (via cadmpeg).
"""
from mcp.server.mcpserver import MCPServer

import cadgeom

server = MCPServer("cad-measure")


@server.tool()
def part_info(path: str) -> dict:
    """Overall size, bounding box, volume, surface area and face/edge counts of a CAD part.

    path: absolute path to a .step/.stp, .iges/.igs, .brep or NX .prt file.
    """
    return cadgeom.part_info(path)


@server.tool()
def list_curves(path: str, min_diameter: float = 0.0, max_diameter: float | None = None,
                include_edges: bool = True) -> dict:
    """Every cylindrical feature of a part grouped by diameter, for CNC milling estimates.

    Returns cylindrical_features: holes, bosses/pins, concave arcs (slot ends, inner corners)
    and convex arcs (rounded corners), each group with diameter, depth or length along the axis,
    swept angle, count, face ids and axes. With include_edges, also circular_edges: circular
    edges grouped by diameter with full-circle/arc counts and total length, which is the
    toolpath length around those curves.
    Use min_diameter / max_diameter (mm) to filter.
    """
    return cadgeom.list_curves(path, min_diameter, max_diameter, include_edges)


@server.tool()
def measure_distance(path: str, face_a: int, face_b: int) -> dict:
    """Minimum distance between two faces of a part, with the closest points.

    Face ids come from list_curves (face_ids) and are stable for the same file.
    """
    return cadgeom.measure_distance(path, face_a, face_b)


if __name__ == "__main__":
    server.run()
