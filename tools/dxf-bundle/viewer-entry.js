// Page side: exposes window.DxfLib for site/app.js. Bundles its own three.js (dxf-viewer needs
// a newer one than the r147 copy the 3D viewer uses); the two never share objects.
import { DxfViewer } from "dxf-viewer";
import { Color } from "three";

window.DxfLib = { DxfViewer, Color };
