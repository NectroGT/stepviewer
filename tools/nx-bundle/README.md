# nx-bundle

Builds `site/vendor/nx/nx2step.wasm`, which lets the viewer page (`site/app.js`) open Siemens NX `.prt`
parts: it converts a part to STEP in the browser, and the page then reads the STEP as usual.

- The converter is [cadmpeg](https://github.com/cadmpeg/cadmpeg) 0.7.0 (Apache-2.0): its NX reader
  (`cadmpeg-codec-nx`) and STEP writer (`cadmpeg-codec-step`), compiled to WebAssembly unmodified.
- `src/lib.rs` is the small wrapper the page calls: `nx_alloc`, `nx_convert` (0 = STEP ready, 1 = failed,
  2 = not an NX part, e.g. a Creo part), `nx_out_ptr` / `nx_out_len` (the STEP text or the message) and
  `nx_flags` (bit 0: cadmpeg reported parts it couldn't rebuild). `site/vendor/nx/nx-worker.js` drives it.
- `build.mjs` downloads cadmpeg's source (checksum-pinned) next to this file, runs
  `cargo build --release --target wasm32-unknown-unknown`, and copies the result and cadmpeg's licence into
  `site/vendor/nx/`.

## Build

Needs [Rust](https://rustup.rs) (the toolchain in `rust-toolchain.toml` is installed on first use) and Node 18+.

```
cd tools/nx-bundle
node build.mjs
```

The first build is slow (about 90 minutes on a desktop PC): cadmpeg is several hundred thousand lines,
and the release profile optimises the whole program (`lto`, one codegen unit) for a smaller, faster file.
Later builds after changing only `src/lib.rs` take a few minutes.

To update cadmpeg, change `VERSION` and `SHA256` in `build.mjs` (the `source.tar.gz.sha256` on its release
page) and the `cadmpeg-<version>` paths in `Cargo.toml`, then run `cargo update` and the build.

The `.wasm` lists four imports left over from `wasm-bindgen` (pulled in through `zip` -> `getrandom`); the
NX path never calls them, and `nx-worker.js` supplies stand-ins that throw if one ever is.
