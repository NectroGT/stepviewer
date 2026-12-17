# ConnectIQ STP Viewer

A phone-friendly web page for opening STEP (also IGES/BREP and Siemens NX .prt) files, browsing the part tree, and
measuring part sizes, hole diameters and distances.

It also opens meshes: STL (binary and text), OBJ, 3MF and glTF / GLB (`mesh.js`). A mesh is only triangles, so
its faces are worked out from them: triangles meeting at less than 30° form one face, which makes flat faces and
hole walls pickable and measurable, but sizes are as exact as the mesh is fine. STL and OBJ have no units and are
read as millimetres; 3MF states its unit; glTF is in metres (a model over 10 units across is taken as millimetres,
as several CAD exporters write it) and is turned from Y up to Z up. Compressed glTF (Draco, meshopt) and glTF
with a separate .bin file are not read: save as .glb.

Tapping a curved face in Face / hole mode fits it as a cylinder, cone, sphere or torus and shows its sizes:
hole and shaft diameters, countersink and chamfer angles, spherical radii and ring fillets. Holes that a STEP file
splits into two halves are joined. Each face is fitted by least squares on its mesh points, and the kept fit is the
one whose surface normals match the mesh normals.

In Distance mode, tapping a face highlights it and shows its points as dots: centres of holes, bosses and
round edges (at both ends of a hole), corners (where faces meet at an angle), midpoints of straight edges and the
quadrant points of circles (0°, 90°, 180° and 270° from the model's X axis). Tap a dot to measure from it; a tap
right on a point takes it at once, and tapping the same spot twice measures from exactly where you tapped. The
readout names both ends ("Centre Ø18.000 → Corner"). Centres come from circle fits on the face's outline,
checked against the face beside it (a cylinder, cone, sphere or ring), so a hole that a slot cuts into still
gives its centre; smooth joins, such as a hole's two halves or pieces of one curved wall, are not corners.

In Pocket mode, tapping the floor of a pocket (or one of its walls) highlights the whole pocket and shows the
area to mill, the depth and the volume of material to remove, with the floor and wall areas. The pocket is found
by walking from the floor across shared edges to the walls that rise from it, fillets along the floor and lower
steps inside; faces that dip below the floor are left out. The area to mill is the pocket's outline seen square to
the floor. The volume is measured up to a flat lid at the top of the walls, and islands that reach the lid are
left out of it. If the pocket opens below its floor (a through hole or an open side) or its rim is not level, the
readout says the volume is an estimate.

In Face / hole mode, a flat face shows its length × width beside its area. The size is measured in the face's own
plane, as the smallest rectangle around it, so a face at an angle reads its true size. A round flat face shows its
diameter instead.

## How-to guide

`help.html` is the user guide: a section per feature with steps and screenshots (`help/*.webp`, taken on an
example plate). The start screen links to it. It loads nothing but this site's fonts, icons, `theme.js` and its
images, under the same kind of Content Security Policy as the viewer. When a feature changes, update its section.

## Privacy

- Files you open are read and processed inside your browser. Nothing is uploaded.
- Every script, font and file the page uses is served from this site. No CDNs, analytics or trackers.
- The page sets a Content Security Policy (`connect-src 'self' blob:`, `img-src 'self' data: blob:`), so the
  browser refuses any attempt to send data to another server, even from tampered code. (`blob:` lets the
  DXF reader fetch an opened file from a blob: address, which only ever points at data already in the page.)
- Files are read in a background worker so the page stays responsive. The worker is started in a way
  that makes it follow the same policy, so it can't connect anywhere else either.
- The only things stored are your display settings (mm/in, light/dark, dimension lines on/off,
  details panel open/closed, cut direction, and the default material/density used for weight estimates), in
  your browser's local storage. No file names or file contents are stored. Materials chosen for single parts
  are kept only until the page is reloaded.

## Third-party code

- `vendor/three.min.js`, `vendor/OrbitControls.js`: [three.js](https://threejs.org) r147, MIT (`vendor/three.LICENSE`).
- `occt-import-js.js` / `.wasm`: [occt-import-js](https://github.com/kovacsv/occt-import-js) (Open CASCADE),
  LGPL-2.1 (`license.occt-import-js.txt`, `license.occt.txt`).
- `fonts/`: IBM Plex, SIL Open Font License 1.1 (`fonts/OFL.txt`).
- `vendor/dxf/dxf-viewer.js`, `vendor/dxf/dxf-worker.js`, `vendor/dxf/dxf-wire-worker.js`: [dxf-viewer](https://github.com/vagran/dxf-viewer)
  1.0.51 (MPL-2.0, unmodified source at that link), bundled with three.js r186, opentype.js, earcut and
  loglevel (MIT/ISC). Licences in `vendor/dxf/LICENSES.txt`. Built by `tools/dxf-bundle` (see its README);
  loaded only when a DXF file is opened.
- `vendor/dxf/DejaVuSans.ttf`: subset of DejaVu Sans, used for text in DXF drawings
  (Bitstream Vera / DejaVu licence, `vendor/dxf/DejaVuSans.LICENSE`).
- `vendor/nx/nx2step.wasm`: [cadmpeg](https://github.com/cadmpeg/cadmpeg) 0.7.0 (its NX reader and STEP
  writer), Apache-2.0 (`vendor/nx/LICENSE-cadmpeg.txt`), compiled to WebAssembly unmodified with a small
  wrapper by `tools/nx-bundle` (see its README); loaded only when a .prt file is opened.

## DXF drawings

A `.dxf` opens as a 2D drawing in its own tab: pan and zoom, FIT, layers on and off in the drawer
(Layers), and two taps measure the straight distance between them (points don't snap). Sizes are in
mm or inches when the file sets `$INSUNITS`, otherwise in drawing units. ASCII DXF only; binary DXF
and DWG are not supported. Compare and the 3D tools apply to STEP/IGES/BREP models and meshes only.

A DXF whose geometry has height (a 3D wireframe, 3D faces, circles tilted out of the XY plane) opens in
the 3D view instead, as lines (`dxf-wire-worker.js`, from `tools/dxf-bundle/wire.js`): the views, FIT and
DIM work as for models, the drawer lists layers, and two taps measure point to point, snapping to line
ends. Lines, 3D faces, polylines (also polyface meshes), circles, arcs, ellipses, splines and block
inserts are drawn; text, hatches, solids and polygon meshes are listed under "Not drawn". Sizes are in
mm, converted from the file's `$INSUNITS`; with no units set, one drawing unit is read as 1 mm.

## Siemens NX parts (.prt)

A `.prt` from Siemens NX is converted to STEP in the browser, then opens like any STEP file under its own
name. The converter (`vendor/nx/nx-worker.js` running `vendor/nx/nx2step.wasm`, about 28 MB, sent
compressed at about 6 MB) is downloaded the first time a `.prt` is opened and kept by the browser; the part
itself never leaves the device. A typical part takes a few seconds.

While an NX part's tab is open, the **STEP** button in the top bar saves the converted part as a `.step`
file (a download in the browser, a Save dialog in the desktop app), the same file the viewer is showing.

Only the solid geometry comes across: no colours, assembly placement, PMI or feature history. cadmpeg's NX
support is young; when it reports parts of the model it couldn't rebuild, the viewer says the model may be
missing faces, so check against a STEP export from NX before trusting measurements. PTC Creo also uses
`.prt`; Creo parts are recognised and refused with a message asking for a STEP export.
