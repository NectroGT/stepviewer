// Worker side: parses the DXF and builds the scene off the main thread. Imports only the
// worker half of dxf-viewer (what DxfViewer.SetupWorker() runs), so the renderer stays out.
import { DxfWorker } from "dxf-viewer/src/DxfWorker.js";

new DxfWorker(self, true);
