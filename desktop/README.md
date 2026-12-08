# ConnectIQ STP Viewer: desktop app

The same viewer as the website, as a Windows program. It shows the files in `../site` in its own
window, works offline, and opens `.stp` / `.step` (and IGES, BREP) files you double-click in Windows.
Unlike the website it also opens Siemens NX `.prt` parts (see [NX parts](#nx-parts-prt)).

## Run it from source

```
cd desktop
npm install      # first time only
npm run fetch-cadmpeg   # first time only: the NX .prt converter (about 80 MB download)
npm start        # opens the app; add a file path to open it: npm start -- "C:\path\part.stp"
```

## Build the installer

```
cd desktop
npm run dist     # fetches cadmpeg if needed, then runs electron-builder --win nsis
```

The installer is written to `dist/ConnectIQ.STP.Viewer.Setup.exe` (about 200 MB with the NX converter). It installs for
the current user, adds Start-menu and desktop shortcuts, and registers the viewer for STEP, IGES and BREP
files. Meshes (STL, OBJ, 3MF, glTF) open from File > Open or by dragging them in; the viewer is not registered for
them, so it does not take them over from a slicer or 3D printing app. To release a new version, raise `version` in `package.json` first.

The installer isn't code-signed, so Windows SmartScreen shows "Windows protected your PC" the first time:
click **More info**, then **Run anyway**. Signing needs a paid code-signing certificate.

## Publish a download (GitHub Releases)

GitHub can build the installer and put it on the repo's Releases page
(`https://github.com/NectroGT/stepviewer/releases`), so other computers can download it:

- On GitHub: **Actions** -> **Release desktop app** -> **Run workflow**, enter a new version (e.g. `1.0.1`), or
- from a terminal: `git tag v1.0.1` then `git push origin v1.0.1`.

The build takes about 5 minutes. The version you enter is used for the installer, so `package.json`
doesn't need editing. Each version number can be released once.

Links to share (they always point at the newest release):

- page: `https://github.com/NectroGT/stepviewer/releases/latest`
- direct download: `https://github.com/NectroGT/stepviewer/releases/latest/download/ConnectIQ.STP.Viewer.Setup.exe`
  (the old name `Pocket.STEP.Viewer.Setup.exe` still works: each release includes a copy under it)

The direct link works because the installer's file name has no version in it (`artifactName` in
`package.json`); the version shows in the installer and in Help > About.

## How it works

- `main.js`: creates the window, serves `../site` at `app://viewer/`, handles File > Open, double-clicked
  files and a second launch (which adds the file as a tab in the open window).
- `preload.js`: the only bridge to the page; it delivers opened files and asks `main.js` to convert NX parts.
- `fetch-cadmpeg.js`: downloads the NX converter into `cadmpeg/` (version and checksum pinned; not in git).
- `start.js`: used by `npm start`. VS Code's terminal sets `ELECTRON_RUN_AS_NODE=1`, which stops Electron
  opening a window, so this starts it without that setting.
- The viewer page keeps its Content Security Policy and runs sandboxed, with no access to the computer
  beyond the files you open. Web links open in your normal browser.

## NX parts (.prt)

The page can't read Siemens NX parts itself. When one is opened, `main.js` writes it to a temporary
folder, converts it to STEP with [cadmpeg](https://github.com/cadmpeg/cadmpeg) (Apache-2.0, shipped in the
installer under `resources/cadmpeg`), and sends the STEP back to the viewer, which opens it under the
`.prt` name. Nothing leaves the computer. Notes:

- Only the solid geometry comes across: no colours, assembly placement, PMI or feature history.
- cadmpeg's NX support is young. If it reports parts it couldn't rebuild, the viewer says the model
  may be missing faces; check against a STEP export from NX before trusting measurements.
- PTC Creo also uses `.prt`. cadmpeg recognises Creo parts but can't rebuild their solids, so the
  viewer refuses them with a message asking for a STEP export.
- `.prt` isn't registered as a file type (NX owns it on machines that have NX); open parts with
  File > Open, by dragging them in, or with "Open with".
- To update cadmpeg, change `VERSION` and `SHA256` in `fetch-cadmpeg.js` (the `.sha256` file on its release page).
