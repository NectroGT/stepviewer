// Worker for 3D DXF files: { buf: ArrayBuffer } in; out either { flat: true } (no height: the page
// shows it with dxf-viewer in 2D) or the wireframe from wire.js, with its arrays transferred.
import DxfParser from "dxf-viewer/src/parser/DxfParser.js";
import { hasDepth, extractWire } from "./wire.js";

self.onmessage = (e) => {
  try {
    const text = new TextDecoder("utf-8").decode(e.data.buf);
    if (!hasDepth(text)) { self.postMessage({ flat: true }); return; }
    const res = extractWire(new DxfParser().parseSync(text));
    self.postMessage(res, res.parts.map((p) => p.positions.buffer));
  } catch (err) {
    self.postMessage({ error: String((err && err.message) || err) });
  }
};
