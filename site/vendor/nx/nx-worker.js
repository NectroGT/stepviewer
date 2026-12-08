// Converts a Siemens NX .prt to STEP off the page's main thread, with nx2step.wasm (cadmpeg's NX
// reader and STEP writer compiled to WebAssembly; source and build: tools/nx-bundle).
// In:  { wasm: absolute URL of nx2step.wasm, buf: ArrayBuffer of the .prt }
// Out: { stage: "converting" } once the converter is ready, then
//      { step: ArrayBuffer, incomplete } or { error, notNx }
let compiled = null;

self.onmessage = async (e) => {
  let loaded = false;
  try {
    compiled ||= fetch(e.data.wasm)
      .then((r) => { if (!r.ok) throw new Error(`nx2step.wasm: HTTP ${r.status}`); return r.arrayBuffer(); })
      .then((b) => WebAssembly.compile(b));
    const mod = await compiled;
    loaded = true;
    self.postMessage({ stage: "converting" });
    // The module lists a few imports left over from a helper library (wasm-bindgen, via zip);
    // the NX path never calls them, so each is a stand-in that fails loudly if it ever is.
    const imports = {};
    for (const i of WebAssembly.Module.imports(mod)) {
      if (i.kind !== "function") continue;
      (imports[i.module] ||= {})[i.name] = () => { throw new Error(`unexpected call to ${i.module}.${i.name}`); };
    }
    // a fresh instance per file, so its memory is released with it
    const x = (await WebAssembly.instantiate(mod, imports)).exports;
    const prt = new Uint8Array(e.data.buf);
    const p = x.nx_alloc(prt.length);
    new Uint8Array(x.memory.buffer, p, prt.length).set(prt);
    const status = x.nx_convert(p, prt.length);
    const out = new Uint8Array(x.memory.buffer, x.nx_out_ptr(), x.nx_out_len()).slice();
    if (status === 0) self.postMessage({ step: out.buffer, incomplete: !!(x.nx_flags() & 1) }, [out.buffer]);
    else self.postMessage({ error: new TextDecoder().decode(out), notNx: status === 2 });
  } catch (err) {
    if (!loaded) compiled = null; // try the download again next time
    const msg = String((err && err.message) || err);
    // a panic inside the converter ends as a WebAssembly trap such as "unreachable"
    self.postMessage({ error: err instanceof WebAssembly.RuntimeError ? `the converter stopped (${msg})` : msg });
  }
};
