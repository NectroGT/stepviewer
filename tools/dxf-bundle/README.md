# dxf-bundle

Builds `site/vendor/dxf/`, the DXF drawing viewer used by the STEP viewer page (`site/app.js`):

| File | What |
| --- | --- |
| `dxf-viewer.js` | Page side: [dxf-viewer](https://github.com/vagran/dxf-viewer) and its own three.js, exposed as `window.DxfLib`. |
| `dxf-worker.js` | Worker side: reads the DXF and builds the scene. `app.js` starts it from a blob: URL so it follows the page's CSP. |
| `dxf-wire-worker.js` | 3D DXFs: checks whether the geometry has height and, if so, turns it into line segments in mm for the 3D view (`wire.js`, using dxf-viewer's parser). |
| `DejaVuSans.ttf` | Font for text in drawings. A subset of DejaVu Sans that still has ∅ ⌀ ° ± (IBM Plex, used by the page, has no ∅). |
| `LICENSES.txt`, `DejaVuSans.LICENSE` | Licences of everything bundled. |

The built files are committed, like the rest of `site/vendor/`, so the site deploys without a build
step. Rebuild after changing a version in `package.json`:

```
cd tools/dxf-bundle
npm ci
npm run build
```

The font subset needs Python with fontTools (`pip install fonttools`); without it the committed font is kept.

dxf-viewer is MPL-2.0 and is bundled unmodified. If you ever patch it, publish the changed source files
(MPL-2.0 section 3.2).
