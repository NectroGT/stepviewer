// node build.mjs: build site/vendor/nx/ (the Siemens NX .prt -> STEP converter for the viewer page).
// 1. downloads cadmpeg's source (https://github.com/cadmpeg/cadmpeg, Apache-2.0), checksum-pinned,
//    into ./cadmpeg-<version>/ (not in git)
// 2. compiles src/lib.rs with it to WebAssembly (cargo, toolchain from rust-toolchain.toml)
// 3. copies nx2step.wasm and cadmpeg's licence into site/vendor/nx/
// Needs Rust (rustup) and Node 18+. The first build takes a long time (about 90 minutes here):
// cadmpeg is large and the release profile optimises the whole program for size and speed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.7.0";
const SHA256 = "fbdc5b717ed640475047d9999be794863bc1a26b68bc32fccee7b7dde1538a5a"; // source.tar.gz of that release
const URL_ = `https://github.com/cadmpeg/cadmpeg/releases/download/v${VERSION}/source.tar.gz`;

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, `cadmpeg-${VERSION}`);
const OUT = join(HERE, "..", "..", "site", "vendor", "nx");

if (!existsSync(join(SRC, "Cargo.toml"))) {
  console.log(`Downloading ${URL_}`);
  const r = await fetch(URL_);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const tgz = Buffer.from(await r.arrayBuffer());
  const got = createHash("sha256").update(tgz).digest("hex");
  if (got !== SHA256) throw new Error(`Checksum mismatch: expected ${SHA256}, got ${got}`);
  const file = join(HERE, "cadmpeg-source.tar.gz");
  writeFileSync(file, tgz);
  rmSync(SRC, { recursive: true, force: true });
  execFileSync("tar", ["-xzf", "cadmpeg-source.tar.gz"], { cwd: HERE, stdio: "inherit" });
  rmSync(file);
  if (!existsSync(join(SRC, "Cargo.toml"))) throw new Error(`The archive didn't unpack to ${SRC}`);
}

console.log("Compiling to WebAssembly (slow the first time)…");
execFileSync("cargo", ["build", "--release", "--lib", "--locked", "--target", "wasm32-unknown-unknown"],
  { cwd: HERE, stdio: "inherit" });

mkdirSync(OUT, { recursive: true });
const wasm = join(HERE, "target", "wasm32-unknown-unknown", "release", "nx2step.wasm");
copyFileSync(wasm, join(OUT, "nx2step.wasm"));
copyFileSync(join(SRC, "LICENSE"), join(OUT, "LICENSE-cadmpeg.txt"));
const bytes = readFileSync(wasm);
console.log(`site/vendor/nx/nx2step.wasm: ${(bytes.length / 1048576).toFixed(1)} MB, sha256 ${createHash("sha256").update(bytes).digest("hex")}`);
