// Builds site/vendor/dxf/: dxf-viewer.js (page), dxf-worker.js (worker), dxf-wire-worker.js
// (3D DXF -> wireframe for the 3D view, wire.js), the licences of
// everything bundled, and a subset of DejaVu Sans for drawing text.
//   cd tools/dxf-bundle && npm ci && npm run build
// The font subset needs Python with fontTools (pip install fonttools); it is skipped with a
// warning when that is missing and the committed font is kept.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "..", "site", "vendor", "dxf");
const nm = (...p) => join(here, "node_modules", ...p);
mkdirSync(out, { recursive: true });

const common = { bundle: true, minify: true, format: "iife", target: "es2020", legalComments: "none", logLevel: "info" };
await build({ ...common, entryPoints: [join(here, "viewer-entry.js")], outfile: join(out, "dxf-viewer.js") });
await build({ ...common, entryPoints: [join(here, "worker-entry.js")], outfile: join(out, "dxf-worker.js") });
await build({ ...common, entryPoints: [join(here, "wire-worker-entry.js")], outfile: join(out, "dxf-wire-worker.js") });

// Licences of the bundled code, one file.
const pkg = (name) => JSON.parse(readFileSync(nm(name, "package.json"), "utf8"));
const parts = [
  ["dxf-viewer", "LICENSE", "Source: https://github.com/vagran/dxf-viewer (unmodified)"],
  ["three", "LICENSE", "https://threejs.org"],
  ["opentype.js", "LICENSE", "https://github.com/opentypejs/opentype.js"],
  ["earcut", "LICENSE", "https://github.com/mapbox/earcut"],
  ["loglevel", "LICENSE-MIT", "https://github.com/pimterry/loglevel"],
].map(([name, file, note]) => `==== ${name} ${pkg(name).version} (${pkg(name).license}) — ${note}\n\n${readFileSync(nm(name, file), "utf8").trim()}\n`);
writeFileSync(join(out, "LICENSES.txt"),
  "Third-party code bundled into dxf-viewer.js, dxf-worker.js and dxf-wire-worker.js (built by tools/dxf-bundle).\n\n" + parts.join("\n"));

// Drawing text: DejaVu Sans, cut down to Latin, Greek, Cyrillic and the technical symbols
// drawings use (degree, plus-minus, diameter ∅/⌀, arrows, maths).
copyFileSync(nm("dejavu-fonts-ttf", "LICENSE"), join(out, "DejaVuSans.LICENSE"));
const ranges = "U+0020-007E,U+00A0-024F,U+0370-03FF,U+0400-04FF,U+2000-214F,U+2190-23FF,U+25A0-25FF,U+FFFD";
try {
  execFileSync("python", ["-m", "fontTools.subset", nm("dejavu-fonts-ttf", "ttf", "DejaVuSans.ttf"),
    `--unicodes=${ranges}`, "--layout-features=*", `--output-file=${join(out, "DejaVuSans.ttf")}`], { stdio: "inherit" });
} catch (err) {
  console.warn("Font subset skipped (needs: pip install fonttools). Keeping the existing DejaVuSans.ttf.", err.message);
}
