// `npm run fetch-cadmpeg`: download cadmpeg (https://github.com/cadmpeg/cadmpeg, Apache-2.0) into
// desktop/cadmpeg/. The app runs it to turn Siemens NX .prt files into STEP, and electron-builder
// packs that folder into the installer. The version and checksum are pinned: change both together.
// Windows only, like the installer.
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const VERSION = "0.7.0";
const ZIP = "cadmpeg-x86_64-pc-windows-msvc.zip";
const SHA256 = "3d787036237a65fa1facf6deeca986b64f23f520c9d2fe69fbd6fe9ecba48385";
const URL = `https://github.com/cadmpeg/cadmpeg/releases/download/v${VERSION}/${ZIP}`;
const DIR = path.join(__dirname, "cadmpeg");

(async () => {
  const exe = path.join(DIR, "cadmpeg.exe");
  if (fs.existsSync(exe) && fs.readFileSync(path.join(DIR, "VERSION"), "utf8").trim() === VERSION) {
    console.log(`cadmpeg ${VERSION} is already in ${DIR}`);
    return;
  }
  console.log(`Downloading ${URL}`);
  const r = await fetch(URL);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const zip = Buffer.from(await r.arrayBuffer());
  const got = crypto.createHash("sha256").update(zip).digest("hex");
  if (got !== SHA256) throw new Error(`Checksum mismatch for ${ZIP}: expected ${SHA256}, got ${got}`);

  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true });
  const zipPath = path.join(DIR, ZIP);
  fs.writeFileSync(zipPath, zip);
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${DIR}' -Force`], { stdio: "inherit" });
  fs.rmSync(zipPath);
  if (!fs.existsSync(exe)) throw new Error(`cadmpeg.exe not found in ${ZIP}`);
  fs.writeFileSync(path.join(DIR, "VERSION"), VERSION + "\n");
  console.log(`cadmpeg ${VERSION} is ready in ${DIR}`);
})().catch((e) => { console.error(e.message || e); process.exit(1); });
