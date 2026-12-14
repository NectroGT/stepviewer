# cad-measure MCP server

An MCP server that measures CAD parts for CNC milling estimates. It lists every hole, boss and arc **grouped by diameter**: count, depth, swept angle, and the total length of the circular edges. All values are in millimetres.

It reads STEP, IGES and BREP files using OpenCASCADE (OCP). It reads Siemens NX `.prt` files by converting them with [cadmpeg](https://github.com/cadmpeg/cadmpeg) first. Creo `.prt` files are refused.

## Tools

| Tool | What it returns |
|---|---|
| `part_info(path)` | Size, bounding box, volume, surface area, solid/face/edge counts |
| `list_curves(path, min_diameter=0, max_diameter=None, include_edges=True)` | Cylindrical features grouped by kind and diameter, plus circular edges grouped by diameter |
| `measure_distance(path, face_a, face_b)` | Minimum distance between two faces, with the closest points |

The feature kinds are:

- `hole`: a full 360° concave cylinder. Split halves are merged.
- `boss / pin`: a full convex cylinder.
- `concave arc`: a slot end, inner corner or fillet. These set the minimum cutter radius.
- `convex arc`: a rounded outside corner or edge fillet.

## Setup

```sh
cd tools/cad-mcp
python -m venv .venv
.venv/Scripts/pip install -r requirements.txt   # on Linux/macOS: .venv/bin/pip
```

For NX parts, the server needs `cadmpeg` on PATH or the `CADMPEG` environment variable pointing at it.

Register it with Claude Code:

```sh
claude mcp add cad-measure -- <abs path>/tools/cad-mcp/.venv/Scripts/python.exe <abs path>/tools/cad-mcp/server.py
```

## Measurement-only Claude Code

`measure.ps1` starts Claude Code locked to measuring. The session gets:

- only the cad-measure tools, with no built-in tools (no file access, shell or web) and no other MCP servers;
- no slash commands;
- the system prompt in `measure-prompt.md`, which declines anything that isn't a measurement question.

```powershell
powershell -ExecutionPolicy Bypass -File tools\cad-mcp\measure.ps1                 # interactive
powershell -ExecutionPolicy Bypass -File tools\cad-mcp\measure.ps1 -p "What hole diameters are in C:\parts\x.step?"
```

## Checked against

NIST CTC-03 (`nist_ctc_03.prt`):

- Size: 302.963 × 485.445 × 162.680
- Volume: 331,938.27 mm³
- The Ø50.800 hole is 1.908 deep.
- Six hole sizes (Ø4.775–Ø50.8), concave arcs from Ø6.5 to Ø19.05, and 53 cylindrical faces in total.
