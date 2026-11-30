// 3D DXF -> line segments, for the viewer's 3D view (site/app.js shows them as a wireframe).
// dxf-viewer draws a DXF flat, from the top. A drawing whose geometry has height (a 3D wireframe,
// 3D faces, tilted circles) is instead turned here into plain line segments in world coordinates,
// in mm, grouped by layer and colour. Runs in a worker (wire-worker-entry.js); also usable from Node.
import { Matrix4, Vector3 } from "three";

// $INSUNITS -> [name, mm per unit]. Not set (0) or unusual: read as mm.
const UNITS = { 1: ["in", 25.4], 2: ["ft", 304.8], 4: ["mm", 1], 5: ["cm", 10], 6: ["m", 1000], 8: ["µin", 25.4e-6], 9: ["mil", 0.0254], 10: ["yd", 914.4], 13: ["µm", 0.001], 14: ["dm", 100] };
const ARC_SEGS = 64;      // segments for a full circle
const MAX_DEPTH = 16;     // nested block inserts

/** Quick look at the raw text: does any geometry have height? True when the Z coordinates in
 *  ENTITIES/BLOCKS span more than a tiny fraction of the XY size, or an entity is tilted out of
 *  the XY plane (its extrusion direction has an X or Y part). Avoids a full parse for flat drawings. */
export function hasDepth(text) {
  const L = text.split(/\r\n|\n|\r/);
  let sec = null, wantName = false, tilted = false;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 1 < L.length; i += 2) {
    const code = parseInt(L[i], 10), val = L[i + 1].trim();
    if (code === 0) { if (val === "SECTION") wantName = true; else if (val === "ENDSEC") sec = null; continue; }
    if (wantName && code === 2) { sec = val; wantName = false; continue; }
    if (sec !== "ENTITIES" && sec !== "BLOCKS") continue;
    const k = code >= 10 && code <= 18 ? 0 : code >= 20 && code <= 28 ? 1 : (code >= 30 && code <= 38) ? 2 : -1;
    if (k >= 0) { const v = parseFloat(val); if (Number.isFinite(v)) { if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } }
    else if ((code === 210 || code === 220) && Math.abs(parseFloat(val)) > 1e-9) tilted = true;
  }
  if (tilted) return true;
  if (!(hi[2] > lo[2])) return false;
  const xy = Math.max(hi[0] - lo[0], hi[1] - lo[1], 0);
  return hi[2] - lo[2] > Math.max(1e-4 * xy, 1e-9);
}

// Object Coordinate System of a planar entity -> world, by the DXF "arbitrary axis algorithm".
function ocs(ext) {
  if (!ext) return null;
  const az = new Vector3(ext.x ?? 0, ext.y ?? 0, ext.z ?? 0);
  if (az.x === 0 && az.y === 0 && az.z > 0) return null;
  const len = az.length(); if (!len || !Number.isFinite(len)) return null;
  az.divideScalar(len);
  const ax = Math.abs(az.x) < 1 / 64 && Math.abs(az.y) < 1 / 64 ? new Vector3(0, 1, 0).cross(az) : new Vector3(0, 0, 1).cross(az);
  ax.normalize();
  const ay = new Vector3().crossVectors(az, ax).normalize();
  return new Matrix4().makeBasis(ax, ay, az);
}
const P = (p) => new Vector3(p?.x ?? 0, p?.y ?? 0, p?.z ?? 0);

// Points along a polyline with bulges (arcs between vertices), in the polyline's own plane.
function bulgePath(verts, closed, z) {
  const out = [], n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i], b = verts[(i + 1) % n];
    out.push(new Vector3(a.x, a.y, z));
    if (i === n - 1 && !closed) break;
    const bulge = a.bulge || 0;
    if (Math.abs(bulge) > 1e-9) {
      const th = 4 * Math.atan(bulge), dx = b.x - a.x, dy = b.y - a.y, c = Math.hypot(dx, dy);
      if (c > 0) {
        const r = c / (2 * Math.sin(th / 2)), h = r * Math.cos(th / 2); // signed: centre is left of the chord for bulge > 0
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, cx = mx - (h * dy) / c, cy = my + (h * dx) / c;
        const a0 = Math.atan2(a.y - cy, a.x - cx), steps = Math.max(2, Math.ceil((Math.abs(th) / (2 * Math.PI)) * ARC_SEGS));
        for (let s = 1; s < steps; s++) { const t = a0 + (th * s) / steps; out.push(new Vector3(cx + Math.abs(r) * Math.cos(t), cy + Math.abs(r) * Math.sin(t), z)); }
      }
    }
  }
  if (closed && n > 1) out.push(out[0].clone());
  return out;
}

// B-spline by de Boor (weights are not read by the parser, so rational splines are drawn as plain ones).
function splinePoints(e) {
  const cp = (e.controlPoints || []).map(P), k = e.knotValues || [], d = e.degreeOfSplineCurve || 3;
  if (cp.length < 2 || k.length !== cp.length + d + 1) return (e.fitPoints || e.controlPoints || []).map(P);
  const t0 = k[d], t1 = k[cp.length], n = Math.max(16, cp.length * 8), out = [];
  for (let s = 0; s <= n; s++) {
    const t = Math.min(t0 + ((t1 - t0) * s) / n, t1 - 1e-12 * Math.abs(t1 || 1));
    let j = d; while (j < cp.length - 1 && t >= k[j + 1]) j++;
    const D = []; for (let i = 0; i <= d; i++) D.push(cp[j - d + i].clone());
    for (let r = 1; r <= d; r++) for (let i = d; i >= r; i--) {
      const den = k[i + j - r + 1] - k[i + j - d], a = den ? (t - k[i + j - d]) / den : 0;
      D[i].multiplyScalar(a).addScaledVector(D[i - 1], 1 - a);
    }
    out.push(D[d]);
  }
  return out;
}

/** Turn a parsed DXF (dxf-viewer's DxfParser) into line segments.
 * @returns {{parts: {layer: string, color: number, positions: Float32Array}[], layers: {name: string, visible: boolean}[],
 *   units: ?string, skipped: Object<string, number>, segments: number}} */
export function extractWire(dxf) {
  // layer names as written, minus padding some exporters add ("  0")
  const tbl = {};
  Object.values((dxf.tables && dxf.tables.layer && dxf.tables.layer.layers) || {}).forEach((l) => { tbl[String(l.name).trim()] = l; });
  const u = UNITS[dxf.header && dxf.header.$INSUNITS] || null, scale = u ? u[1] : 1;
  const parts = new Map(), skipped = {};
  const skip = (t) => { skipped[t] = (skipped[t] || 0) + 1; };
  let segments = 0;
  const seg = (layer, color, a, b) => {
    const key = layer + "\u0000" + color;
    let p = parts.get(key); if (!p) parts.set(key, (p = { layer, color, pos: [] }));
    p.pos.push(a.x, a.y, a.z, b.x, b.y, b.z); segments++;
  };
  const path = (layer, color, pts, M) => {
    const q = pts.map((p) => p.clone().applyMatrix4(M));
    for (let i = 0; i + 1 < q.length; i++) if (!q[i].equals(q[i + 1])) seg(layer, color, q[i], q[i + 1]);
  };
  const arc = (c, r, a0, a1) => { // points of an arc in its own plane
    let span = a1 - a0; while (span <= 0) span += 2 * Math.PI;
    const n = Math.max(2, Math.ceil((span / (2 * Math.PI)) * ARC_SEGS)), out = [];
    for (let s = 0; s <= n; s++) { const t = a0 + (span * s) / n; out.push(new Vector3(c.x + r * Math.cos(t), c.y + r * Math.sin(t), c.z)); }
    return out;
  };
  const withOcs = (M, e) => { const o = ocs(e.extrusionDirection); return o ? M.clone().multiply(o) : M; };

  function emit(e, M, inLayer, inColor, depth) {
    // block contents on layer 0 take the insert's layer; ByBlock colour takes the insert's colour
    const own = String(e.layer ?? "").trim() || "0";
    const layer = own === "0" && inLayer ? inLayer : own;
    const lc = tbl[layer] ? tbl[layer].color : 0xffffff;
    const color = e.colorIndex === 0 ? (inColor ?? lc) : e.color !== undefined && e.colorIndex !== 256 ? e.color : lc;
    switch (e.type) {
    case "LINE": if (e.vertices.length >= 2) path(layer, color, [P(e.vertices[0]), P(e.vertices[1])], M); break;
    case "3DFACE": {
      const v = e.vertices.filter(Boolean).map(P);
      if (v.length === 4 && v[3].equals(v[2])) v.pop();
      const hidden = e.invisibleEdges || 0;
      v.forEach((a, i) => { if (!(hidden & (1 << i))) path(layer, color, [a, v[(i + 1) % v.length]], M); });
      break;
    }
    case "CIRCLE": path(layer, color, arc(P(e.center), e.radius, 0, 2 * Math.PI), withOcs(M, e)); break;
    case "ARC": path(layer, color, arc(P(e.center), e.radius, e.startAngle, e.endAngle), withOcs(M, e)); break;
    case "ELLIPSE": {
      const c = P(e.center), maj = P(e.majorAxisEndPoint), nrm = P(e.extrusionDirection || { z: 1 }).normalize();
      const min = new Vector3().crossVectors(nrm, maj).setLength(maj.length() * (e.axisRatio || 1));
      let a0 = e.startAngle ?? 0, a1 = e.endAngle ?? 2 * Math.PI; while (a1 <= a0) a1 += 2 * Math.PI;
      const n = Math.max(8, Math.ceil(((a1 - a0) / (2 * Math.PI)) * ARC_SEGS)), pts = [];
      for (let s = 0; s <= n; s++) { const t = a0 + ((a1 - a0) * s) / n; pts.push(c.clone().addScaledVector(maj, Math.cos(t)).addScaledVector(min, Math.sin(t))); }
      path(layer, color, pts, M); break;
    }
    case "LWPOLYLINE": if (e.vertices && e.vertices.length) path(layer, color, bulgePath(e.vertices, e.shape, e.elevation || 0), withOcs(M, e)); break;
    case "POLYLINE": {
      const vs = (e.vertices || []).filter((v) => !v.splineControlPoint);
      if (e.isPolyfaceMesh) {
        const pos = vs.filter((v) => !v.faces).map(P);
        vs.filter((v) => v.faces).forEach((f) => {
          const ix = f.faces.filter((i) => i); // 1-based; negative = edge not drawn
          ix.forEach((i, k) => { const a = pos[Math.abs(i) - 1], b = pos[Math.abs(ix[(k + 1) % ix.length]) - 1]; if (i > 0 && a && b) path(layer, color, [a, b], M); });
        });
      } else if (e.is3dPolygonMesh) skip("POLYLINE (polygon mesh)");
      else if (e.is3dPolyline) path(layer, color, vs.map(P).concat(e.shape && vs.length > 2 ? [P(vs[0])] : []), M);
      else path(layer, color, bulgePath(vs, e.shape, e.elevation || (vs[0] && vs[0].z) || 0), withOcs(M, e));
      break;
    }
    case "SPLINE": path(layer, color, splinePoints(e), M); break;
    case "INSERT": case "DIMENSION": {
      const b = dxf.blocks && dxf.blocks[e.type === "INSERT" ? e.name : e.block];
      if (!b || !b.entities || depth >= MAX_DEPTH) { skip(e.type); break; }
      if (e.type === "DIMENSION") { b.entities.forEach((c) => emit(c, M, layer, color, depth + 1)); break; } // its block is in world coordinates
      const base = P(b.position), sc = new Vector3(e.xScale ?? 1, e.yScale ?? 1, e.zScale ?? 1);
      const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
      for (let ci = 0; ci < cols; ci++) for (let ri = 0; ri < rows; ri++) {
        const T = withOcs(M, e).clone()
          .multiply(new Matrix4().makeTranslation(e.position?.x ?? 0, e.position?.y ?? 0, e.position?.z ?? 0))
          .multiply(new Matrix4().makeRotationZ(((e.rotation || 0) * Math.PI) / 180))
          .multiply(new Matrix4().makeTranslation(ci * (e.columnSpacing || 0), ri * (e.rowSpacing || 0), 0))
          .multiply(new Matrix4().makeScale(sc.x, sc.y, sc.z))
          .multiply(new Matrix4().makeTranslation(-base.x, -base.y, -base.z));
        b.entities.forEach((c) => emit(c, T, layer, color, depth + 1));
      }
      break;
    }
    default: skip(e.type);
    }
  }
  const top = new Matrix4().makeScale(scale, scale, scale); // drawing units -> mm
  (dxf.entities || []).forEach((e) => emit(e, top, null, null, 0));

  // Float32 is precise to about 7 digits: move far-off drawings (e.g. site coordinates) near the origin
  let big = 0; parts.forEach((p) => { for (const v of p.pos) if (Math.abs(v) > big) big = Math.abs(v); });
  const off = [0, 0, 0];
  if (big > 1e5) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    parts.forEach((p) => p.pos.forEach((v, i) => { const k = i % 3; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }));
    for (let k = 0; k < 3; k++) off[k] = Math.round((lo[k] + hi[k]) / 2);
  }
  const order = Object.keys(tbl);
  return {
    parts: [...parts.values()].map((p) => ({ layer: p.layer, color: p.color, positions: Float32Array.from(p.pos, (v, i) => v - off[i % 3]) })),
    layers: [...new Set([...order, ...[...parts.values()].map((p) => p.layer)])]
      .filter((n) => [...parts.values()].some((p) => p.layer === n))
      .map((n) => ({ name: n, visible: !tbl[n] || tbl[n].visible !== false })),
    units: u ? u[0] : null, skipped, segments, offset: off,
  };
}
