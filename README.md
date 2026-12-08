# ConnectIQ STP Viewer

## Install the Windows app

**[Download ConnectIQ STP Viewer for Windows](https://github.com/NectroGT/stepviewer/releases/latest/download/ConnectIQ.STP.Viewer.Setup.exe)** (latest version, about 120 MB)

Run the downloaded `ConnectIQ.STP.Viewer.Setup.exe`. It installs for your user account and adds Start-menu and
desktop shortcuts; installing a newer version over an older one updates it. The installer isn't code-signed, so
Windows may show "Windows protected your PC": click **More info**, then **Run anyway**.

All versions and release notes: [Releases](https://github.com/NectroGT/stepviewer/releases).
No install needed for the web version: https://nectrogt.github.io/stepviewer/

## What's here

| Folder | What it is |
| --- | --- |
| [`site/`](site/) | The viewer: open STEP, IGES, BREP and Siemens NX .prt files (and STL, OBJ, 3MF and glTF meshes, and DXF drawings) in the browser, then measure, cut, estimate weight and compare. Published to GitHub Pages at https://nectrogt.github.io/stepviewer/. |
| [`desktop/`](desktop/) | The same viewer as a Windows program (Electron). Installers are on the [Releases](https://github.com/NectroGT/stepviewer/releases/latest) page. |

The viewer runs entirely in the browser (or in the desktop app); files are never uploaded.
