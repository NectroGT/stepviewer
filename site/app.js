(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const stage = $("stage"), readout = $("readout"), overlay = $("overlay"), label3d = $("label3d");

  // ---------- settings ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  };
  let unit = store.get("unit", "mm");
  const fmtLen = (mm, dp) => {
    if (unit === "in") return (mm / 25.4).toFixed(dp ?? 4) + " in";
    return mm.toFixed(dp ?? 3) + " mm";
  };
  const num = (mm) => unit === "in" ? (mm / 25.4).toFixed(4) : mm.toFixed(3);
  const fmtArea = (a) => unit === "in" ? (a / 645.16).toFixed(3) + " in²" : a.toFixed(1) + " mm²";
  const fmtVol = (v) => unit === "in" ? (v / 16387.064).toFixed(3) + " in³" : (v / 1000).toFixed(3) + " cm³";
  const sizeStr = (s) => `${num(s.x)} × ${num(s.y)} × ${num(s.z)}`;

  // ---------- three.js setup ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  stage.prepend(renderer.domElement);
  renderer.domElement.classList.add("c3d"); // hidden while a DXF drawing is shown (index.html)
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
  camera.up.set(0, 0, 1);
  camera.position.set(200, -300, 200);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8892a0, 0.75));
  const sun = new THREE.DirectionalLight(0xffffff, 0.75);
  sun.position.set(0.5, 0.3, 1);
  camera.add(sun);
  scene.add(camera);
  const controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true;

  const markGroup = new THREE.Group(); // each open file has its own group, added while its tab is active
  scene.add(markGroup);
  let edgeMat = new THREE.LineBasicMaterial({ color: 0x2b3742, transparent: true, opacity: 0.55 });
  let markColor = new THREE.Color(0xe0560b), accentColor = new THREE.Color(0x1f5fd1);

  let dirty = true;
  const requestRender = () => { dirty = true; };
  controls.addEventListener("change", requestRender);

  function resize() {
    const w = stage.clientWidth, h = stage.clientHeight;
    renderer.setSize(w, h, false);
    const p = panes()[0]; // whole stage, or one half while comparing
    camera.aspect = p.w / Math.max(p.h, 1);
    camera.updateProjectionMatrix();
    layoutPanes();
    requestRender();
  }
  new ResizeObserver(resize).observe(stage);

  function applyTheme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    scene.background = new THREE.Color(v("--viewport") || "#dde3e9");
    edgeMat.color.set(v("--edge") || "#2b3742");
    markColor.set(v("--mark") || "#e0560b");
    accentColor.set(v("--accent") || "#1f5fd1");
    dimMat.color.set(v("--dim") || "#2f4a63");
    stockMat.color.set(v("--stock") || "#0f9d8a"); stockLineMat.color.copy(stockMat.color);
    markGroup.children.forEach((m) => m.material && m.material.color && m.material.color.copy(markColor));
    faceOverlays.forEach((o) => o.material.color.copy(accentColor));
    selected.forEach((m) => m.material.emissive.copy(accentColor));
    docs.forEach((d) => d.dxf && d.viewer.SetClearColor(v("--viewport") || "#dde3e9"));
    docs.forEach((d) => d.wire && d.meshes.forEach((m) => m.material.color.set(wireColor(m.userData.rgb))));
    requestRender();
  }
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  // theme button: Light (default) <-> Dark; the icon shows the current mode
  const THEMES = {
    light: { label: "Light mode", icon: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>' },
    dark: { label: "Dark mode", icon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>' },
  };
  const ORDER = ["light", "dark"];
  let theme = store.get("theme", "light"); if (!THEMES[theme]) theme = "light"; // older saved "auto" becomes light
  function setTheme(t) {
    theme = t; store.set("theme", t);
    if (window.stepTheme) window.stepTheme.apply(t);
    const b = $("themeBtn");
    b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${THEMES[t].icon}</svg>`;
    b.title = THEMES[t].label;
    b.setAttribute("aria-label", `${THEMES[t].label}. Tap for ${t === "light" ? "dark" : "light"} mode.`);
  }
  $("themeBtn").addEventListener("click", () => setTheme(ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length]));
  setTheme(theme);

  // ---------- model state ----------
  // docs: one per open file (tab). `meshes` always points at the active file's meshes.
  let docs = [], active = null;
  let meshes = [];          // THREE.Mesh per occt mesh
  let modelBox = new THREE.Box3();
  let modelRadius = 100;
  let mode = "part";
  let selected = [], selectedGroup = null, faceOverlays = [];
  let picks = [];
  let cands = null; // Distance: points offered on the tapped face { mesh, fi, list, x, y }
  let currentFace = null;
  let currentPocket = null; // [mesh, pocket] shown in Pocket mode
  let measureLine = null, labelPos = null;

  function buildDoc(res, file) {
    const doc = { name: file.name, size: file.size, root: res.root, group: new THREE.Group(), meshes: [],
      tree: document.createElement("div"), treeBuilt: false, view: null };
    res.meshes.forEach((om, i) => {
      const g = new THREE.BufferGeometry();
      const f32 = (a) => (a instanceof Float32Array ? a : new Float32Array(a)); // the worker already sends typed arrays
      g.setAttribute("position", new THREE.BufferAttribute(f32(om.attributes.position.array), 3));
      const ix = om.index.array;
      g.setIndex(new THREE.BufferAttribute(ix instanceof Uint32Array ? ix : Uint32Array.from(ix), 1));
      if (om.attributes.normal) g.setAttribute("normal", new THREE.BufferAttribute(f32(om.attributes.normal.array), 3));
      else g.computeVertexNormals();
      // The worker sends bounds, volume/area and outline edges ready-made (om.prep), so the page
      // doesn't freeze working them out. Without a worker they're computed here as before.
      const pr = om.prep;
      if (pr) {
        g.boundingBox = new THREE.Box3(new THREE.Vector3(pr.box[0], pr.box[1], pr.box[2]), new THREE.Vector3(pr.box[3], pr.box[4], pr.box[5]));
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(pr.sphere[0], pr.sphere[1], pr.sphere[2]), pr.sphere[3]);
      } else { g.computeBoundingBox(); g.computeBoundingSphere(); }
      const c = om.color || (om.brep_faces.find((f) => f.color) || {}).color || [0.72, 0.75, 0.79];
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(c[0], c[1], c[2]), metalness: 0.15, roughness: 0.6, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.userData = { index: i, name: om.name || `Body ${i + 1}`, faces: om.brep_faces, faceCache: new Map() };
      if (pr) mesh.userData.stats = { volume: pr.volume, area: pr.area }; // read by meshStats()
      let eg;
      if (pr) {
        eg = new THREE.BufferGeometry(); eg.setAttribute("position", new THREE.BufferAttribute(pr.edges, 3));
        eg.boundingSphere = g.boundingSphere.clone(); // edges lie on the part, so its sphere covers them
      }
      else eg = new THREE.EdgesGeometry(g, 30);
      const edges = new THREE.LineSegments(eg, edgeMat);
      edges.raycast = () => {};
      mesh.add(edges);
      doc.group.add(mesh);
      doc.meshes.push(mesh);
      // memory estimate: model data kept by the page, plus the same again on the graphics chip
      const bytes = (geo) => Object.values(geo.attributes).concat(geo.index || []).reduce((t, a) => t + a.array.byteLength, 0);
      doc.mem = (doc.mem || 0) + 2 * (bytes(g) + bytes(eg));
    });
    return doc;
  }

  // ---------- memory warning ----------
  // With two or more files open, warn once their models together are likely to strain the device.
  // Phones (touch screens) get a lower limit; a phone that reports little memory, lower still.
  const MB = (b) => Math.round(b / 1048576);
  const memText = (b) => (b < 1048576 ? "under 1 MB" : `about ${MB(b)} MB`);
  const memLimit = (() => {
    let mb = matchMedia("(pointer: coarse)").matches ? 300 : 1000;
    if (navigator.deviceMemory && navigator.deviceMemory <= 2) mb = Math.min(mb, 150);
    return mb * 1048576;
  })();
  const memwarn = $("memwarn");
  function checkMemory(fromLoad) {
    const total = docs.reduce((t, d) => t + (d.mem || 0), 0);
    if (docs.length < 2 || total < memLimit) { memwarn.hidden = true; return; }
    if (memwarn.hidden && !fromLoad) return; // dismissed: wait for the next file to be opened
    const big = docs.reduce((a, b) => (b.mem > a.mem ? b : a));
    memwarn.innerHTML = `<div><b>${docs.length} files open, about ${MB(total)} MB of memory.</b>
      On a phone this can make the page reload and lose your open tabs. Close files you're not using.
      <span class="mw-big">Largest: ${esc(big.name)} (${memText(big.mem)})</span></div>
      <button type="button" class="mw-x" aria-label="Dismiss warning">×</button>`;
    memwarn.hidden = false;
  }
  memwarn.addEventListener("click", (e) => { if (e.target.closest(".mw-x")) memwarn.hidden = true; });

  // ---------- compare (two files side by side) ----------
  // While comparing, the canvas is split in two: the active tab (A) and another tab (B). Both
  // use the same view: camB copies the main camera's angle and zoom but centres on B's own model,
  // so two files placed at different coordinates still line up. Viewing only: tapping parts and
  // the Part/Face/Distance modes are off until compare ends.
  let cmp = null, lastActive = null; // cmp = { b: doc }
  const camB = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
  function panes() {
    const W = stage.clientWidth, H = stage.clientHeight;
    if (!cmp) return [{ x: 0, y: 0, w: W, h: H }];
    if (H > W) { const h = Math.floor(H / 2); return [{ x: 0, y: 0, w: W, h }, { x: 0, y: h, w: W, h: H - h }]; } // phone upright: top / bottom
    const w = Math.floor(W / 2); return [{ x: 0, y: 0, w, h: H }, { x: w, y: 0, w: W - w, h: H }];          // wide: left / right
  }
  const paneNames = [0, 1].map(() => { const el = document.createElement("div"); el.className = "panename"; el.hidden = true; return el; });
  const paneDiv = document.createElement("div"); paneDiv.className = "panediv"; paneDiv.hidden = true;
  renderer.domElement.after(paneDiv, ...paneNames);
  function layoutPanes() {
    const ps = panes();
    paneDiv.hidden = !cmp; paneNames.forEach((el) => (el.hidden = !cmp));
    if (!cmp) return;
    [active, cmp.b].forEach((d, i) => {
      const el = paneNames[i], p = ps[i];
      el.innerHTML = `<b>${i ? "B" : "A"}</b>${esc(d.name)}`;
      el.style.left = p.x + 12 + "px"; el.style.top = p.y + 10 + "px"; el.style.maxWidth = Math.max(p.w - 90, 80) + "px";
    });
    const b = ps[1];
    Object.assign(paneDiv.style, b.x ? { left: b.x + "px", top: "0px", width: "1px", height: "100%" } : { left: "0px", top: b.y + "px", width: "100%", height: "1px" });
  }
  const visibleBox = (list) => { const b = new THREE.Box3(); list.forEach((m) => { if (m.visible) b.union(m.geometry.boundingBox); }); return b; };
  function enterCompare(b) {
    if (!active || !b || b === active || !solid(active) || !solid(b)) return; // solid and mesh models only
    if (cut.on) setCut(false);
    if (stock.on) setStock(false);
    clearSelection(); clearMarks();
    if (cmp) scene.remove(cmp.b.group);
    cmp = { b }; b.group.visible = false; scene.add(b.group);
    document.querySelector(".app").classList.add("comparing");
    resize(); frame(); compareReadout(); renderTabs();
  }
  function exitCompare() {
    if (!cmp) return;
    scene.remove(cmp.b.group); cmp.b.group.visible = true; active.group.visible = true;
    cmp = null; renderer.setScissorTest(false);
    document.querySelector(".app").classList.remove("comparing");
    resize(); frame(); showHint(); renderTabs();
  }
  function compareReadout() {
    if (!cmp) return;
    const A = visibleBox(meshes), B = visibleBox(cmp.b.meshes);
    const size = (bx) => (bx.isEmpty() ? null : bx.getSize(new THREE.Vector3()));
    const sa = size(A), sb = size(B);
    const delta = (a, b) => { const d = b - a; return Math.abs(d) < 5e-4 ? "same" : (d > 0 ? "+" : "−") + num(Math.abs(d)); };
    const vol = (list) => list.reduce((t, m) => t + (m.visible ? meshStats(m).volume : 0), 0);
    const count = (list) => list.filter((m) => m.visible).length;
    const rows = !sa || !sb ? `<dt>Note</dt><dd>${!sa ? "A" : "B"} has no parts shown</dd>` : ["x", "y", "z"].map((k) =>
      `<dt>${k.toUpperCase()}</dt><dd>${num(sa[k])} → ${num(sb[k])} (${delta(sa[k], sb[k])})</dd>`).join("");
    setReadout(`${head("B vs A", `${active.name} ↔ ${cmp.b.name}`)}
      <div class="big cmpbig">${sa && sb ? ["x", "y", "z"].map((k) => `<span>Δ${k.toUpperCase()} ${delta(sa[k], sb[k])}</span>`).join("") + `<small>${unit}</small>` : "–"}</div>
      <dl class="kv">${rows}<dt>Parts shown</dt><dd>${count(meshes)} → ${count(cmp.b.meshes)}</dd>
      <dt>Total volume</dt><dd>${fmtVol(vol(meshes))} → ${fmtVol(vol(cmp.b.meshes))}</dd>
      <dt>Weight</dt><dd>${fmtMass(gramsOf(meshes.filter((m) => m.visible)))} → ${fmtMass(gramsOf(cmp.b.meshes.filter((m) => m.visible)))}</dd></dl>`);
  }
  function renderCompare() {
    const [pa, pb] = panes(), H = stage.clientHeight;
    // camera B: same angle, zoom and pan as A, but around B's own centre
    const ca = visibleBox(meshes).getCenter(new THREE.Vector3()), cbx = visibleBox(cmp.b.meshes);
    const cb = cbx.isEmpty() ? ca : cbx.getCenter(new THREE.Vector3());
    const tB = cb.clone().add(controls.target.clone().sub(ca));
    camB.fov = camera.fov; camB.aspect = pb.w / Math.max(pb.h, 1); camB.near = camera.near; camB.far = camera.far;
    camB.up.copy(camera.up); camB.position.copy(tB).add(camera.position.clone().sub(controls.target)); camB.lookAt(tB);
    camB.updateProjectionMatrix(); camB.updateMatrixWorld(); // labels are placed before the render updates it
    renderer.setScissorTest(true);
    [[pa, camera, active, dimLabels], [pb, camB, cmp.b, dimLabelsB]].forEach(([p, cam, doc, labels]) => {
      active.group.visible = doc === active; cmp.b.group.visible = doc === cmp.b;
      drawDims(doc.meshes, cam, p, labels);
      const y = H - p.y - p.h; renderer.setViewport(p.x, y, p.w, p.h); renderer.setScissor(p.x, y, p.w, p.h);
      renderer.render(scene, cam);
    });
    renderer.setScissorTest(false);
    active.group.visible = true; cmp.b.group.visible = false;
  }

  // ---------- tabs ----------
  // Kinds of tab: solid/mesh models (the default), 2D drawings (doc.dxf, dxf-viewer) and 3D DXF
  // wireframes (doc.wire: line segments in the 3D view). Compare is for solid models only.
  const solid = (d) => !d.dxf && !d.wire;
  function activate(doc) {
    if (active === doc) return;
    if (cmp) exitCompare();
    lastActive = active;
    clearSelection(); clearMarks();
    if (active && active.dxf) { active.el.hidden = true; active.tree.remove(); }
    else if (active) {
      active.view = { pos: camera.position.clone(), target: controls.target.clone(), up: camera.up.clone(), near: camera.near, far: camera.far };
      scene.remove(active.group); active.tree.remove();
    }
    active = doc;
    setDocMode(doc);
    if (doc.dxf) {
      meshes = []; doc.el.hidden = false; $("tree").appendChild(doc.tree);
      $("fileName").textContent = doc.name; dxfReadout(doc); renderTabs();
      return;
    }
    meshes = doc.meshes;
    if (doc.wire) { if (cut.on) setCut(false); if (stock.on) setStock(false); } // not for bare lines
    scene.add(doc.group);
    if (!doc.treeBuilt) { buildTree(doc.root, doc.tree); doc.treeBuilt = true; }
    $("tree").appendChild(doc.tree);
    relabelDims(); syncChecks(); updateMatTags();
    $("fileName").textContent = doc.name;
    const v = doc.view;
    if (v) {
      camera.position.copy(v.pos); camera.up.copy(v.up); camera.near = v.near; camera.far = v.far;
      camera.updateProjectionMatrix(); controls.target.copy(v.target); controls.update();
      updateModelBox();
    } else frame(...VIEWS.iso);
    showHint(); renderTabs(); requestRender();
  }
  function closeDoc(doc) {
    const i = docs.indexOf(doc); if (i < 0) return;
    if (cmp && (doc === active || doc === cmp.b)) exitCompare();
    if (active === doc) {
      clearSelection(); clearMarks();
      if (doc.dxf) doc.el.hidden = true; else scene.remove(doc.group);
      doc.tree.remove();
      active = null; meshes = [];
    }
    if (doc.dxf) disposeDxf(doc);
    else doc.meshes.forEach((m) => { m.geometry.dispose(); m.material.dispose(); m.children.forEach((c) => c.geometry.dispose()); });
    docs.splice(i, 1);
    if (!active) {
      if (docs.length) activate(docs[Math.min(i, docs.length - 1)]);
      else { setDocMode(null); $("fileName").textContent = "No file"; showStart(); }
    }
    renderTabs(); requestRender(); checkMemory(false);
  }
  function renderTabs() {
    const el = $("tabs");
    el.hidden = docs.length < 2;
    const ab = (d) => (!cmp ? "" : d === active ? '<b class="ab">A</b>' : d === cmp.b ? '<b class="ab">B</b>' : "");
    el.innerHTML = docs.map((d, i) => `<span class="tab${d === active ? " on" : cmp && d === cmp.b ? " onb" : ""}"><button class="tn" type="button" role="tab" aria-selected="${d === active}" data-tab="${i}" title="${esc(d.name)}${d.mem ? ` · ${memText(d.mem)} of memory` : ""}">${ab(d)}${esc(d.name)}</button><button class="tx" type="button" data-close="${i}" aria-label="Close ${esc(d.name)}">×</button></span>`).join("")
      + (docs.filter(solid).length >= 2 && active && solid(active) ? `<button class="cmp" type="button" data-compare aria-pressed="${!!cmp}">${cmp ? "End compare" : "Compare"}</button>` : "");
    const on = el.querySelector(".on"); if (on && !el.hidden) on.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  $("tabs").addEventListener("click", (e) => {
    const t = e.target.closest("[data-tab]"), x = e.target.closest("[data-close]"), c = e.target.closest("[data-compare]");
    if (c) {
      if (cmp) exitCompare();
      else enterCompare(lastActive && lastActive !== active && solid(lastActive) && docs.includes(lastActive) ? lastActive : docs.find((d) => d !== active && solid(d)));
    } else if (t) {
      const d = docs[+t.dataset.tab];
      if (!cmp || !solid(d)) activate(d); // a drawing ends compare
      else if (d !== active && d !== cmp.b) enterCompare(d); // while comparing, a third tab replaces B
    } else if (x) closeDoc(docs[+x.dataset.close]);
  });

  function updateModelBox(only) {
    modelBox = new THREE.Box3();
    (only || meshes).forEach((m) => { if (m.visible) modelBox.union(m.geometry.boundingBox); });
    if (modelBox.isEmpty()) modelBox.set(new THREE.Vector3(-50, -50, -50), new THREE.Vector3(50, 50, 50));
    modelRadius = Math.max(modelBox.getBoundingSphere(new THREE.Sphere()).radius, 1);
  }

  // ---------- overall dimensions ----------
  // Dimension lines for the X, Y and Z size of the shown parts, drawn along the box edges on the
  // side facing the camera (re-chosen as the view turns), with extension lines, arrowheads and a
  // label each. A dimension seen end-on (e.g. Z from the top) is hidden.
  let dimsOn = store.get("dims", "1") === "1";
  const dimMat = new THREE.LineBasicMaterial({ color: 0x2f4a63, depthTest: false, transparent: true, opacity: 0.9 });
  const dimLines = new THREE.LineSegments(new THREE.BufferGeometry(), dimMat);
  dimLines.renderOrder = 8; dimLines.frustumCulled = false;
  scene.add(dimLines);
  const makeLabels = () => ["X", "Y", "Z"].map(() => { const el = document.createElement("div"); el.className = "dimlabel"; el.hidden = true; return el; });
  const dimLabels = makeLabels(), dimLabelsB = makeLabels(); // B: second pane while comparing
  renderer.domElement.after(...dimLabels, ...dimLabelsB);
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
  // rect = the pane (in stage pixels) the camera draws into
  const toScreen = (p, cam, rect) => { const q = p.clone().project(cam); return { x: rect.x + (q.x + 1) / 2 * rect.w, y: rect.y + (1 - q.y) / 2 * rect.h, behind: q.z > 1 }; };
  const viewsEl = document.querySelector(".views");
  const viewsBox = () => ({ left: viewsEl.offsetLeft, bottom: viewsEl.offsetTop + viewsEl.offsetHeight });
  function drawDims(list, cam, rect, labels) {
    const box = new THREE.Box3();
    if (dimsOn) list.forEach((m) => { if (m.visible) box.union(m.geometry.boundingBox); });
    const camera = cam, dimLabels = labels; // the code below draws for this pane
    const toScr = (p) => toScreen(p, cam, rect);
    if (box.isEmpty()) { dimLines.visible = false; dimLabels.forEach((l) => (l.hidden = true)); return; }
    const mn = box.min, mx = box.max, c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const sx = camera.position.x >= c.x ? 1 : -1, sy = camera.position.y >= c.y ? 1 : -1;
    const X = sx > 0 ? mx.x : mn.x, Y = sy > 0 ? mx.y : mn.y, Yback = sy > 0 ? mn.y : mx.y;
    const gap = Math.max(size.x, size.y, size.z) * 0.1;
    const dims = [
      // each line is pushed out diagonally from its edge, so it stands clear of the model in
      // straight-on views too (e.g. X under the model in the front view)
      { axis: "X", a: V3(mn.x, Y, mn.z), b: V3(mx.x, Y, mn.z), off: V3(0, sy, -1).normalize(), len: size.x },
      { axis: "Y", a: V3(X, mn.y, mn.z), b: V3(X, mx.y, mn.z), off: V3(sx, 0, -1).normalize(), len: size.y },
      { axis: "Z", a: V3(X, Yback, mn.z), b: V3(X, Yback, mx.z), off: V3(sx, -sy, 0).normalize(), len: size.z },
    ];
    const pos = [], seg = (p, q) => pos.push(p.x, p.y, p.z, q.x, q.y, q.z);
    dims.forEach((d, i) => {
      const label = dimLabels[i];
      const A = d.a.clone().addScaledVector(d.off, gap), B = d.b.clone().addScaledVector(d.off, gap);
      const M = A.clone().lerp(B, 0.5), sa = toScr(A), sb = toScr(B), mid = toScr(M), out = toScr(M.clone().addScaledVector(d.off, gap));
      if (d.len <= 0 || Math.hypot(sb.x - sa.x, sb.y - sa.y) < 28 || sa.behind || sb.behind) { label.hidden = true; return; }
      // extension lines (box edge out a little past the dimension line), the line, arrowheads
      seg(d.a, d.a.clone().addScaledVector(d.off, gap * 1.2));
      seg(d.b, d.b.clone().addScaledVector(d.off, gap * 1.2));
      seg(A, B);
      const dir = B.clone().sub(A).normalize(), h = Math.min(gap * 0.4, d.len * 0.2);
      [[A, dir], [B, dir.clone().negate()]].forEach(([P, t]) => {
        seg(P, P.clone().addScaledVector(t, h).addScaledVector(d.off, h * 0.35));
        seg(P, P.clone().addScaledVector(t, h).addScaledVector(d.off, -h * 0.35));
      });
      const text = `<b>${d.axis}</b>${fmtLen(d.len, unit === "in" ? 3 : 2)}`;
      if (label.dataset.t !== text) { label.innerHTML = text; label.dataset.t = text; }
      // put the label beside the line, on the side away from the model
      label.hidden = false;
      let ox = out.x - mid.x, oy = out.y - mid.y; const ol = Math.hypot(ox, oy) || 1; ox /= ol; oy /= ol;
      const push = Math.abs(ox) * label.offsetWidth / 2 + Math.abs(oy) * label.offsetHeight / 2 + 4;
      const hw = label.offsetWidth / 2 + 6, hh = label.offsetHeight / 2 + 6; // keep it on screen
      const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
      const top = clamp(mid.y + oy * push, rect.y + hh, rect.y + rect.h - hh);
      // stay clear of the FIT/ISO/... buttons on the right edge where the label is level with them
      const vb = viewsBox(), rightEdge = rect.x + rect.w >= stage.clientWidth - 1 && top - hh < vb.bottom ? vb.left - 4 : rect.x + rect.w;
      label.style.left = clamp(mid.x + ox * push, rect.x + hw, rightEdge - hw) + "px";
      label.style.top = top + "px";
    });
    dimLines.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    dimLines.visible = pos.length > 0;
  }

  // ---------- camera views ----------
  function frame(dir, up) {
    updateModelBox();
    let radius = modelRadius; // while comparing, leave room for the bigger of the two models
    if (cmp) { const bb = visibleBox(cmp.b.meshes); if (!bb.isEmpty()) radius = Math.max(radius, bb.getBoundingSphere(new THREE.Sphere()).radius); }
    if (stock.on) { updateStock(); const st = stockOf(stock.shape); if (st) radius = Math.max(radius, st.radius); } // the stock fits in view too
    const center = modelBox.getCenter(new THREE.Vector3());
    const d = dir ? dir.clone().normalize() : camera.position.clone().sub(controls.target).normalize();
    const fov = THREE.MathUtils.degToRad(camera.fov);
    const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * camera.aspect));
    const dist = radius / Math.sin(fit / 2) * (dimsOn ? 1.5 : 1.05); // room for the dimension lines and labels
    camera.up.copy(up || new THREE.Vector3(0, 0, 1));
    camera.position.copy(center).addScaledVector(d, dist);
    camera.near = dist / 1000; camera.far = dist * 100;
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    controls.update();
    requestRender();
  }
  const VIEWS = {
    iso: [new THREE.Vector3(1, -1, 0.8)],
    top: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)],
    front: [new THREE.Vector3(0, -1, 0)],
    right: [new THREE.Vector3(1, 0, 0)],
  };
  document.querySelectorAll(".views button").forEach((b) => b.addEventListener("click", () => {
    const v = b.dataset.view;
    if (active && active.dxf) { if (v === "fit") dxfFit(active); return; } // only FIT is shown for drawings
    if (v === "dims") {
      dimsOn = !dimsOn; store.set("dims", dimsOn ? "1" : "0");
      b.setAttribute("aria-pressed", String(dimsOn)); requestRender();
    } else if (v === "cut") { if (!cmp) setCut(!cut.on); }
    else if (v === "stock") { if (!cmp) setStock(!stock.on); }
    else if (v === "fit") frame(); else frame(...VIEWS[v]);
  }));

  // ---------- cut plane ----------
  // A plane through the model along X, Y or Z. Model faces and outlines beyond it are clipped
  // away; the inside walls you then look into are drawn flat in the section colour, so a cut
  // part looks solid. The dimension lines are not cut.
  renderer.localClippingEnabled = true;
  const cut = { on: false, axis: store.get("cutAxis", "x"), t: 0.5, flip: false };
  if (!["x", "y", "z"].includes(cut.axis)) cut.axis = "x";
  const cutPlane = new THREE.Plane(), cutPlanes = [cutPlane];
  const capMat = new THREE.MeshBasicMaterial({ color: 0xc8553d, side: THREE.BackSide, clippingPlanes: cutPlanes });
  const cutOutline = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xc8553d, transparent: true, opacity: 0.8, depthTest: false }));
  cutOutline.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
  cutOutline.visible = false; cutOutline.frustumCulled = false; cutOutline.renderOrder = 7;
  scene.add(cutOutline);
  function cutDoc(doc, on) {
    if (doc.wire) return;
    doc.meshes.forEach((m) => {
      m.material.clippingPlanes = on ? cutPlanes : null;
      m.material.side = on ? THREE.FrontSide : THREE.DoubleSide; // back faces become the section fill
      m.material.needsUpdate = true;
      if (on && !m.userData.cap) { const c = new THREE.Mesh(m.geometry, capMat); c.raycast = () => {}; m.add(c); m.userData.cap = c; }
      if (!on && m.userData.cap) { m.remove(m.userData.cap); m.userData.cap = null; }
    });
  }
  function setCut(on) {
    cut.on = on;
    docs.forEach((d) => cutDoc(d, on));
    edgeMat.clippingPlanes = on ? cutPlanes : null; edgeMat.needsUpdate = true;
    faceOverlays.forEach((o) => { o.material.clippingPlanes = on ? cutPlanes : null; o.material.needsUpdate = true; });
    $("cutbar").hidden = !on; cutOutline.visible = on;
    document.querySelector('.views [data-view="cut"]').setAttribute("aria-pressed", String(on));
    syncCutBar(); requestRender();
  }
  function syncCutBar() {
    document.querySelectorAll("#cutbar [data-axis]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.axis === cut.axis)));
    $("cutPos").value = Math.round(cut.t * 1000);
    $("cutFlip").setAttribute("aria-pressed", String(cut.flip));
  }
  function updateCut() { // place the plane and its outline for the shown parts (every render while on)
    const box = visibleBox(meshes); if (box.isEmpty()) return;
    const k = cut.axis, [a, b] = ["x", "y", "z"].filter((q) => q !== k);
    const span = box.max[k] - box.min[k], pos = box.min[k] + span * cut.t;
    const n = new THREE.Vector3(); n[k] = cut.flip ? 1 : -1; // keep the side the normal points to
    cutPlane.normal.copy(n); cutPlane.constant = -n[k] * pos;
    const pad = 0.04 * Math.max(span, box.max[a] - box.min[a], box.max[b] - box.min[b]);
    const arr = cutOutline.geometry.attributes.position.array;
    [[box.min[a] - pad, box.min[b] - pad], [box.max[a] + pad, box.min[b] - pad], [box.max[a] + pad, box.max[b] + pad], [box.min[a] - pad, box.max[b] + pad]]
      .forEach(([u, v], i) => { const p = new THREE.Vector3(); p[k] = pos; p[a] = u; p[b] = v; p.toArray(arr, i * 3); });
    cutOutline.geometry.attributes.position.needsUpdate = true;
  }
  $("cutbar").addEventListener("click", (e) => {
    const ax = e.target.closest("[data-axis]");
    if (ax) { cut.axis = ax.dataset.axis; store.set("cutAxis", cut.axis); }
    else if (e.target.closest("#cutFlip")) cut.flip = !cut.flip;
    else return;
    syncCutBar(); requestRender();
  });
  $("cutPos").addEventListener("input", (e) => { cut.t = e.target.value / 1000; requestRender(); });
  document.querySelector('.views [data-view="dims"]').setAttribute("aria-pressed", String(dimsOn));

  // ---------- raw material (stock) ----------
  // A see-through round bar, block or cube around the shown parts, centred on them and just big
  // enough to hold them (plus an optional allowance on every side), with a table comparing the three:
  // stock size, stock weight and how much of it would be machined away. Taps pass through it.
  const stock = { on: false, shape: store.get("stockShape", "round"), axis: null, allow: parseFloat(store.get("stockAllow", "0")) || 0, fit: null, sig: "" };
  if (!["round", "block", "cube"].includes(stock.shape)) stock.shape = "round";
  const stockMat = new THREE.MeshBasicMaterial({ color: 0x0f9d8a, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide });
  const stockLineMat = new THREE.LineBasicMaterial({ color: 0x0f9d8a, transparent: true, opacity: 0.85 });
  const stockObj = new THREE.Group(); stockObj.visible = false; stockObj.renderOrder = 6;
  const unitGeo = { round: new THREE.CylinderGeometry(1, 1, 1, 72, 1), box: new THREE.BoxGeometry(1, 1, 1) };
  const stockParts = {};
  for (const [k, g] of Object.entries(unitGeo)) {
    const mesh = new THREE.Mesh(g, stockMat), lines = new THREE.LineSegments(new THREE.EdgesGeometry(g, 20), stockLineMat);
    mesh.raycast = () => {}; lines.raycast = () => {}; mesh.renderOrder = 6;
    const holder = new THREE.Group(); holder.add(mesh, lines); holder.visible = false; stockObj.add(holder); stockParts[k] = holder;
  }
  scene.add(stockObj);

  // smallest stock of each shape around the shown parts (sizes in mm, before the allowance)
  function stockFit(list) {
    const box = visibleBox(list); if (box.isEmpty()) return null;
    const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    // round bar along each axis: centred on the box, radius = farthest point from that axis
    const r2 = { x: 0, y: 0, z: 0 };
    list.forEach((m) => {
      if (!m.visible) return;
      const p = m.geometry.attributes.position.array;
      for (let i = 0; i < p.length; i += 3) {
        const dx = p[i] - c.x, dy = p[i + 1] - c.y, dz = p[i + 2] - c.z;
        const yz = dy * dy + dz * dz, xz = dx * dx + dz * dz, xy = dx * dx + dy * dy;
        if (yz > r2.x) r2.x = yz; if (xz > r2.y) r2.y = xz; if (xy > r2.z) r2.z = xy;
      }
    });
    const round = {}; ["x", "y", "z"].forEach((k) => { round[k] = { r: Math.sqrt(r2[k]), len: s[k] }; });
    return { center: c, size: s, round, best: ["x", "y", "z"].reduce((a, k) => (round[k].r ** 2 * round[k].len < round[a].r ** 2 * round[a].len ? k : a), "x") };
  }
  const stockAxis = () => stock.axis || (stock.fit && stock.fit.best) || "z";
  // one shape's stock with the allowance: { dims for the label, volume mm³, half-size for framing }
  function stockOf(shape) {
    const f = stock.fit, a = stock.allow; if (!f) return null;
    if (shape === "round") {
      const k = stockAxis(), r = f.round[k].r + a, len = f.round[k].len + 2 * a;
      return { shape, k, r, len, vol: Math.PI * r * r * len, radius: Math.hypot(r, len / 2) };
    }
    if (shape === "block") {
      const x = f.size.x + 2 * a, y = f.size.y + 2 * a, z = f.size.z + 2 * a;
      return { shape, x, y, z, vol: x * y * z, radius: Math.hypot(x, y, z) / 2 };
    }
    const e = Math.max(f.size.x, f.size.y, f.size.z) + 2 * a;
    return { shape, e, vol: e ** 3, radius: e * Math.sqrt(3) / 2 };
  }
  const stockLen = (mm) => (unit === "in" ? (mm / 25.4).toFixed(3) : mm.toFixed(mm >= 1000 ? 0 : 1));
  function stockSize(st) {
    if (st.shape === "round") return `Ø${stockLen(2 * st.r)} × ${stockLen(st.len)} <small>${unit} · along ${st.k.toUpperCase()}</small>`;
    if (st.shape === "block") return `${[st.x, st.y, st.z].sort((p, q) => q - p).map(stockLen).join(" × ")} <small>${unit}</small>`;
    return `${stockLen(st.e)} <small>${unit} cube</small>`;
  }

  function setStock(on) {
    stock.on = on; stock.sig = "";
    $("stockbar").hidden = !on; stockObj.visible = on;
    document.querySelector('.views [data-view="stock"]').setAttribute("aria-pressed", String(on));
    if (on) updateStock(true);
    requestRender();
  }
  // refit when the shown parts change (tab, hiding parts), then place the shape (every render while on)
  function updateStock(force) {
    let sig = active ? docs.indexOf(active) + ":" : "-";
    meshes.forEach((m, i) => { if (m.visible) sig += i.toString(36) + ","; });
    if (force || sig !== stock.sig) { stock.sig = sig; stock.fit = stockFit(meshes); stock.axis = null; }
    const st = stockOf(stock.shape);
    stockParts.round.visible = !!st && st.shape === "round"; stockParts.box.visible = !!st && st.shape !== "round";
    if (st) {
      const c = stock.fit.center;
      if (st.shape === "round") {
        const h = stockParts.round; h.position.copy(c); h.rotation.set(0, 0, 0);
        if (st.k === "x") h.rotation.z = Math.PI / 2; else if (st.k === "z") h.rotation.x = Math.PI / 2; // the cylinder is built along Y
        h.scale.set(st.r, st.len, st.r);
      } else {
        const h = stockParts.box; h.position.copy(c); h.rotation.set(0, 0, 0);
        if (st.shape === "block") h.scale.set(st.x, st.y, st.z); else h.scale.setScalar(st.e);
      }
    }
    renderStockBar();
  }
  // the stock weighs as much as its volume in the parts' material (or the default one if they differ)
  function stockDensity(list) { const d = new Set(list.map(partDensity)); return d.size === 1 ? [...d][0] : density(); }
  function renderStockBar() {
    const shown = meshes.filter((m) => m.visible);
    document.querySelectorAll("#stockbar .seg [data-shape]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.shape === stock.shape)));
    const k = stockAxis();
    document.querySelectorAll("#stockbar [data-saxis]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.saxis === k)));
    $("stockAxis").hidden = stock.shape !== "round";
    $("stockAllowUnit").textContent = unit;
    const allowIn = document.activeElement === $("stockAllow");
    if (!allowIn) $("stockAllow").value = unit === "in" ? +(stock.allow / 25.4).toFixed(4) : +stock.allow.toFixed(3);
    let html;
    if (!stock.fit || !shown.length) html = `<p class="stocknote">No parts shown.</p>`;
    else {
      const partVol = shown.reduce((t, m) => t + meshStats(m).volume, 0), dens = stockDensity(shown);
      const mixed = new Set(shown.map(partDensity)).size > 1;
      const rows = ["round", "block", "cube"].map((sh) => {
        const st = stockOf(sh), g = (st.vol / 1000) * dens, waste = Math.max(0, 1 - partVol / st.vol);
        return `<tr data-shape="${sh}" class="${sh === stock.shape ? "on" : ""}" title="Stock volume ${fmtVol(st.vol)}">
          <th>${{ round: "Round bar", block: "Block", cube: "Cube" }[sh]}</th><td class="sz">${stockSize(st)}</td>
          <td>${fmtMass(g)}</td><td>${Math.round(waste * 100)}%</td></tr>`;
      }).join("");
      html = `<table class="stocktab"><thead><tr><th></th><th>Stock size</th><th>Weight</th><th>Cut away</th></tr></thead><tbody>${rows}</tbody></table>
        <p class="stocknote">${shown.length === meshes.length ? "All parts" : `${shown.length} of ${meshes.length} parts`} · part ${fmtMass(gramsOf(shown))} · ${mixed ? `stock in ${esc(materialName())}` : esc(partMatName(shown[0]) || materialName())}</p>`;
    }
    const el = $("stockTable"); if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
  }
  $("stockbar").addEventListener("click", (e) => {
    const sh = e.target.closest("[data-shape]"), ax = e.target.closest("[data-saxis]");
    if (sh) { stock.shape = sh.dataset.shape; store.set("stockShape", stock.shape); }
    else if (ax) stock.axis = ax.dataset.saxis;
    else return;
    updateStock(); requestRender();
  });
  $("stockAllow").addEventListener("input", (e) => {
    const v = parseFloat(e.target.value);
    stock.allow = v >= 0 ? (unit === "in" ? v * 25.4 : v) : 0; store.set("stockAllow", String(stock.allow));
    updateStock(); requestRender();
  });
  // weights follow material changes made in the parts list or the measurement panel
  document.addEventListener("change", () => { if (stock.on) { renderStockBar(); } });

  // ---------- geometry helpers ----------
  function faceIndexOf(mesh, tri) {
    const f = mesh.userData.faces; let lo = 0, hi = f.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (tri < f[m].first) hi = m - 1; else if (tri > f[m].last) lo = m + 1; else return m;
    }
    return -1;
  }

  function eigenSym3(a) { // Jacobi; returns {values, vectors(columns)}
    const A = a.map((r) => r.slice()), V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 50; sweep++) {
      const off = Math.abs(A[0][1]) + Math.abs(A[0][2]) + Math.abs(A[1][2]);
      if (off < 1e-14) break;
      for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
        if (Math.abs(A[p][q]) < 1e-18) continue;
        const th = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = A[k][p], akq = A[k][q];
          A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = A[p][k], aqk = A[q][k];
          A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq;
        }
      }
    }
    return { values: [A[0][0], A[1][1], A[2][2]], vectors: [0, 1, 2].map((j) => new THREE.Vector3(V[0][j], V[1][j], V[2][j])) };
  }

  function solve3(M, b) { // Cramer's rule
    const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det(M); if (Math.abs(D) < 1e-20) return null;
    return [0, 1, 2].map((i) => det(M.map((r, k) => r.map((v, j) => (j === i ? b[k] : v)))) / D);
  }

  // Least-squares cylinder fit (Levenberg-Marquardt over axis tilt, axis position and radius).
  function fitCylinder(pts, axis0) {
    const u = new THREE.Vector3().crossVectors(axis0, Math.abs(axis0.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
    const w = new THREE.Vector3().crossVectors(axis0, u);
    const o = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / pts.length);
    const loc = pts.map((p) => { const d = p.clone().sub(o); return [d.dot(u), d.dot(w), d.dot(axis0)]; });
    // start: circle fit in the plane across axis0
    let Sxx = 0, Sxy = 0, Syy = 0, Sx = 0, Sy = 0, Sxz = 0, Syz = 0, Sz = 0;
    loc.forEach(([x, y]) => { const z = x * x + y * y; Sxx += x * x; Sxy += x * y; Syy += y * y; Sx += x; Sy += y; Sxz += x * z; Syz += y * z; Sz += z; });
    const s0 = solve3([[Sxx, Sxy, Sx], [Sxy, Syy, Sy], [Sx, Sy, loc.length]], [-Sxz, -Syz, -Sz]);
    if (!s0) return null;
    let prm = [0, 0, -s0[0] / 2, -s0[1] / 2, 0];
    prm[4] = Math.sqrt(Math.max(prm[2] ** 2 + prm[3] ** 2 - s0[2], 1e-12));
    const resid = (q) => {
      const a = [q[0], q[1], 1], n = Math.hypot(a[0], a[1], a[2]); a[0] /= n; a[1] /= n; a[2] /= n;
      return loc.map(([x, y, z]) => {
        const dx = x - q[2], dy = y - q[3], dz = z, t = dx * a[0] + dy * a[1] + dz * a[2];
        return Math.hypot(dx - t * a[0], dy - t * a[1], dz - t * a[2]) - q[4];
      });
    };
    const sse = (r) => r.reduce((s, v) => s + v * v, 0);
    let r = resid(prm), cost = sse(r), lambda = 1e-3;
    for (let it = 0; it < 60; it++) {
      const J = [];
      for (let k = 0; k < 5; k++) {
        const h = k < 2 ? 1e-7 : 1e-7 * Math.max(1, Math.abs(prm[4]));
        const q = prm.slice(); q[k] += h;
        const rk = resid(q); J.push(rk.map((v, i) => (v - r[i]) / h));
      }
      const A = [...Array(5)].map((_, p) => [...Array(5)].map((_, q) => J[p].reduce((s, v, i) => s + v * J[q][i], 0)));
      const g = [...Array(5)].map((_, p) => -J[p].reduce((s, v, i) => s + v * r[i], 0));
      let improved = false;
      for (let tries = 0; tries < 8 && !improved; tries++) {
        const Ad = A.map((row, p) => row.map((v, q) => (p === q ? v * (1 + lambda) + 1e-15 : v)));
        const step = solveN(Ad, g); if (!step) break;
        const q = prm.map((v, k) => v + step[k]);
        const rq = resid(q), cq = sse(rq);
        if (cq < cost) { prm = q; r = rq; const dc = cost - cq; cost = cq; lambda = Math.max(lambda / 4, 1e-9); improved = true; if (dc < 1e-18) it = 99; }
        else lambda *= 8;
      }
      if (!improved) break;
    }
    const a = new THREE.Vector3().addScaledVector(u, prm[0]).addScaledVector(w, prm[1]).add(axis0).normalize();
    const point = o.clone().addScaledVector(u, prm[2]).addScaledVector(w, prm[3]);
    return { axis: a, point, radius: Math.abs(prm[4]), rms: Math.sqrt(cost / loc.length) };
  }
  function solveN(A, b) { // Gaussian elimination with partial pivoting
    const n = b.length, M = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
      if (Math.abs(M[p][c]) < 1e-30) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let i = c + 1; i < n; i++) { const f = M[i][c] / M[c][c]; for (let j = c; j <= n; j++) M[i][j] -= f * M[c][j]; }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; }
    return x;
  }

  function analyzeFace(mesh, fi) {
    if (mesh.userData.faceCache.has(fi)) return mesh.userData.faceCache.get(fi);
    const g = mesh.geometry, P = g.attributes.position.array, N = g.attributes.normal.array, I = g.index.array;
    const { first, last } = mesh.userData.faces[fi];
    const vset = new Set(); let area = 0;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = first; t <= last; t++) {
      const i0 = I[3 * t], i1 = I[3 * t + 1], i2 = I[3 * t + 2];
      a.fromArray(P, 3 * i0); b.fromArray(P, 3 * i1); c.fromArray(P, 3 * i2);
      area += b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
      vset.add(i0); vset.add(i1); vset.add(i2);
    }
    const vs = [...vset];
    const box = new THREE.Box3();
    const pts = vs.map((v) => { const p = new THREE.Vector3().fromArray(P, 3 * v); box.expandByPoint(p); return p; });
    const nrm = vs.map((v) => new THREE.Vector3().fromArray(N, 3 * v).normalize());
    const nbar = nrm.reduce((s, n) => s.add(n), new THREE.Vector3()).normalize();
    const minDot = nrm.reduce((m, n) => Math.min(m, n.dot(nbar)), 1);
    let info = { type: "curved", area, box, faceNo: fi + 1 };

    if (minDot > 0.99995) {
      info = { type: "plane", area, box, normal: nbar, point: pts[0], faceNo: fi + 1 };
    } else {
      const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      nrm.forEach((n) => { const v = [n.x, n.y, n.z]; for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) M[r][k] += v[r] * v[k]; });
      const e = eigenSym3(M);
      const kmin = e.values.indexOf(Math.min(...e.values));
      const axis0 = e.vectors[kmin].normalize();
      const maxAxial = nrm.reduce((m, n) => Math.max(m, Math.abs(n.dot(axis0))), 0);
      const cyl = maxAxial < 0.1 && pts.length >= 6 ? fitCylinder(pts, axis0) : null;
      if (cyl && cyl.rms < Math.max(0.0001 * cyl.radius, 0.0005)) { // mesh nodes sit on the true surface, so a real cylinder fits almost exactly
        const { axis, radius } = cyl;
        const u = new THREE.Vector3().crossVectors(axis, Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
        const w = new THREE.Vector3().crossVectors(axis, u);
        const ang = [], ax = [];
        let inward = 0, minRadial = 1;
        pts.forEach((p, k) => {
          const d = p.clone().sub(cyl.point);
          const along = d.dot(axis); ax.push(along);
          const radial = d.addScaledVector(axis, -along);
          ang.push(Math.atan2(radial.dot(w), radial.dot(u)));
          const nr = nrm[k].dot(radial) / (radial.length() || 1);
          minRadial = Math.min(minRadial, Math.abs(nr));
          inward += nr < 0 ? 1 : -1;
        });
        const sweep = sweepOf(ang);
        const amin = Math.min(...ax), amax = Math.max(...ax);
        const center = cyl.point.clone().addScaledVector(axis, (amin + amax) / 2);
        // surface normals of a true cylinder point straight out from the axis
        if (minRadial > 0.995) info = { type: "cyl", area, box, axis, center, radius, length: amax - amin,
          sweep, inner: inward > 0, faceNo: fi + 1, verts: vs };
      }
    }
    mesh.userData.faceCache.set(fi, info);
    return info;
  }

  // Angle covered by points around an axis. The mesh places points at most ~20° apart on a
  // circle, so a largest gap below that means the circle is closed.
  function sweepOf(ang) {
    ang.sort((a, b) => a - b);
    let gap = ang[0] + 2 * Math.PI - ang[ang.length - 1];
    for (let k = 1; k < ang.length; k++) gap = Math.max(gap, ang[k] - ang[k - 1]);
    return gap < 0.4 ? 360 : 360 - THREE.MathUtils.radToDeg(gap);
  }

  function faceBoxes(mesh) {
    if (mesh.userData.faceBoxes) return mesh.userData.faceBoxes;
    const P = mesh.geometry.attributes.position.array, I = mesh.geometry.index.array, v = new THREE.Vector3();
    return (mesh.userData.faceBoxes = mesh.userData.faces.map(({ first, last }) => {
      const b = new THREE.Box3();
      for (let k = 3 * first; k < 3 * (last + 1); k++) b.expandByPoint(v.fromArray(P, 3 * I[k]));
      return b;
    }));
  }

  // STEP files usually split a hole into two or more faces; join coaxial faces of the same radius.
  function holeGroup(mesh, fi, f) {
    const P = mesh.geometry.attributes.position.array;
    const probe = f.box.clone().expandByScalar(2 * f.radius + f.length);
    const faces = [fi];
    faceBoxes(mesh).forEach((b, j) => {
      if (j === fi || !b.intersectsBox(probe)) return;
      const g = analyzeFace(mesh, j);
      if (g.type !== "cyl" || g.inner !== f.inner) return;
      if (Math.abs(g.radius - f.radius) > Math.max(0.001 * f.radius, 0.003)) return;
      if (Math.abs(g.axis.dot(f.axis)) < 0.9999) return;
      const w = g.center.clone().sub(f.center); w.addScaledVector(f.axis, -w.dot(f.axis));
      if (w.length() > Math.max(0.002 * f.radius, 0.01)) return;
      faces.push(j);
    });
    const axis = f.axis;
    const u = new THREE.Vector3().crossVectors(axis, Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
    const w = new THREE.Vector3().crossVectors(axis, u);
    const ang = [], ax = [], p = new THREE.Vector3();
    faces.forEach((j) => analyzeFace(mesh, j).verts.forEach((vi) => {
      const d = p.fromArray(P, 3 * vi).sub(f.center); const along = d.dot(axis); ax.push(along);
      d.addScaledVector(axis, -along); ang.push(Math.atan2(d.dot(w), d.dot(u)));
    }));
    const amin = Math.min(...ax), amax = Math.max(...ax);
    return { ...f, faces, sweep: sweepOf(ang), length: amax - amin,
      center: f.center.clone().addScaledVector(axis, (amin + amax) / 2) };
  }

  // Curved faces that are not cylinders: their diameter changes along them. Tested in turn, using
  // the mesh points and normals (both lie on the true surface):
  //   sphere: every normal line passes through one point (the centre);
  //   cone:   every normal makes the same angle with the axis, and the radius grows linearly;
  //   torus:  stepping in from the surface by the tube radius lands on one circle (the spine);
  //   anything else is freeform (B-spline blends, variable fillets, ...).
  function faceSamples(mesh, fi) {
    const g = mesh.geometry, P = g.attributes.position.array, N = g.attributes.normal.array, I = g.index.array;
    const { first, last } = mesh.userData.faces[fi];
    const vset = new Set();
    for (let k = 3 * first; k < 3 * (last + 1); k++) vset.add(I[k]);
    const vs = [...vset];
    return { vs, pts: vs.map((v) => new THREE.Vector3().fromArray(P, 3 * v)), nrm: vs.map((v) => new THREE.Vector3().fromArray(N, 3 * v).normalize()) };
  }
  const basisOf = (a) => { const u = new THREE.Vector3().crossVectors(a, Math.abs(a.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize(); return [u, new THREE.Vector3().crossVectors(a, u)]; };
  const rmsOf = (xs, m) => Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
  const meanOf = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
  function covEig(vs) { // principal axes of a point/vector cloud; values ascending with vectors
    const m = vs.reduce((s, v) => s.add(v), new THREE.Vector3()).multiplyScalar(1 / vs.length), M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    vs.forEach((v) => { const d = [v.x - m.x, v.y - m.y, v.z - m.z]; for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) M[r][k] += d[r] * d[k]; });
    const e = eigenSym3(M), o = [0, 1, 2].sort((p, q) => e.values[p] - e.values[q]);
    return { mean: m, values: o.map((k) => e.values[k] / vs.length), vectors: o.map((k) => e.vectors[k].normalize()) };
  }
  function circleIn(pts, a) { // circle fit in the plane across a; null if the points are not on one
    const [u, w] = basisOf(a), o = pts[0];
    const loc = pts.map((p) => { const d = p.clone().sub(o); return [d.dot(u), d.dot(w)]; });
    let Sxx = 0, Sxy = 0, Syy = 0, Sx = 0, Sy = 0, Sxz = 0, Syz = 0, Sz = 0;
    loc.forEach(([x, y]) => { const z = x * x + y * y; Sxx += x * x; Sxy += x * y; Syy += y * y; Sx += x; Sy += y; Sxz += x * z; Syz += y * z; Sz += z; });
    const s = solve3([[Sxx, Sxy, Sx], [Sxy, Syy, Sy], [Sx, Sy, loc.length]], [-Sxz, -Syz, -Sz]);
    if (!s) return null;
    const cx = -s[0] / 2, cy = -s[1] / 2, R = Math.sqrt(Math.max(cx * cx + cy * cy - s[2], 0));
    const res = rmsOf(loc.map(([x, y]) => Math.hypot(x - cx, y - cy)), R);
    return { center: o.clone().addScaledVector(u, cx).addScaledVector(w, cy), R, res };
  }
  function analyzeCurved(mesh, fi) {
    const c = mesh.userData.curvedCache || (mesh.userData.curvedCache = new Map());
    if (c.has(fi)) return c.get(fi);
    const f = analyzeFace(mesh, fi), { vs, pts, nrm } = faceSamples(mesh, fi);
    const size = f.box.getSize(new THREE.Vector3()).length(), tol = Math.max(2e-4 * size, 5e-4);
    let info = { type: "free", area: f.area, box: f.box, faceNo: fi + 1 };
    if (pts.length >= 8) {
      // A thin band (e.g. a 1 mm chamfer) is meshed with points on its two edge circles only, and two
      // coaxial circles lie on a sphere and a torus as well as a cone. The points fit all of them, so
      // keep the shape whose own normals best match the mesh normals.
      const fits = [fitSphere(pts, nrm, tol), fitCone(pts, nrm, tol), fitTorus(pts, nrm, tol, size)].filter(Boolean);
      if (fits.length) info = fits.reduce((p, q) => (q.nerr < p.nerr ? q : p));
    }
    Object.assign(info, { area: f.area, box: f.box, faceNo: fi + 1, verts: vs });
    c.set(fi, info);
    return info;
  }
  // Levenberg-Marquardt on a residual function (numeric Jacobian), as in fitCylinder.
  function lmFit(resid, p0) {
    const sse = (r) => r.reduce((t, v) => t + v * v, 0);
    let prm = p0.slice(), r = resid(prm), cost = sse(r), lambda = 1e-3;
    for (let it = 0; it < 80; it++) {
      const J = prm.map((v, k) => { const h = 1e-7 * Math.max(1, Math.abs(v)), q = prm.slice(); q[k] += h; const rk = resid(q); return rk.map((x, i) => (x - r[i]) / h); });
      const n = prm.length;
      const A = [...Array(n)].map((_, p) => [...Array(n)].map((_, q) => J[p].reduce((t, v, i) => t + v * J[q][i], 0)));
      const g = [...Array(n)].map((_, p) => -J[p].reduce((t, v, i) => t + v * r[i], 0));
      let improved = false;
      for (let tries = 0; tries < 8 && !improved; tries++) {
        const step = solveN(A.map((row, p) => row.map((v, q) => (p === q ? v * (1 + lambda) + 1e-15 : v))), g); if (!step) break;
        const q = prm.map((v, k) => v + step[k]), rq = resid(q), cq = sse(rq);
        if (cq < cost) { const dc = cost - cq; prm = q; r = rq; cost = cq; lambda = Math.max(lambda / 4, 1e-9); improved = true; if (dc < 1e-20) it = 99; }
        else lambda *= 8;
      }
      if (!improved) break;
    }
    return { p: prm, rms: Math.sqrt(cost / r.length) };
  }
  // mean misfit (1 - |cos|) between the mesh normals and a fitted shape's normals
  const normalErr = (pts, nrm, nAt) => meanOf(pts.map((p, i) => 1 - Math.abs(nrm[i].dot(nAt(p).normalize()))));
  // Normals point out of the material: into the hole, pocket or fillet when it is concave.
  const pointsInward = (pts, nrm, at) => pts.reduce((t, p, i) => t + (nrm[i].dot(at(p)) < 0 ? 1 : -1), 0) > 0;
  function fitSphere(pts, nrm, tol) { // algebraic sphere through the points: x²+y²+z² + Dx + Ey + Fz + G = 0
    const A = [...Array(4)].map(() => [0, 0, 0, 0]), b = [0, 0, 0, 0];
    pts.forEach((p) => { const row = [p.x, p.y, p.z, 1], rhs = -(p.x * p.x + p.y * p.y + p.z * p.z); for (let r = 0; r < 4; r++) { b[r] += row[r] * rhs; for (let k = 0; k < 4; k++) A[r][k] += row[r] * row[k]; } });
    const s = solveN(A, b); if (!s) return null;
    const C = new THREE.Vector3(-s[0] / 2, -s[1] / 2, -s[2] / 2), d = pts.map((p) => p.distanceTo(C)), R = meanOf(d);
    if (!(R > tol) || rmsOf(d, R) > tol) return null;
    return { type: "sphere", nerr: normalErr(pts, nrm, (p) => p.clone().sub(C)), center: C, radius: R, inner: pointsInward(pts, nrm, (p) => p.clone().sub(C)) };
  }
  function fitCone(pts, nrm, tol) {
    // first guess from the normals: all at one angle to the axis, all lines through it
    const e = covEig(nrm), a0 = e.vectors[0], cs = nrm.map((n) => n.dot(a0)), cm = meanOf(cs);
    if (Math.abs(cm) < 0.01 || Math.abs(cm) > 0.995 || rmsOf(cs, cm) > 0.03) return null;
    const [u, w] = basisOf(a0);
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
    pts.forEach((p, i) => {
      let dx = nrm[i].dot(u), dy = nrm[i].dot(w); const l = Math.hypot(dx, dy); if (l < 1e-9) return; dx /= l; dy /= l;
      const qx = p.dot(u), qy = p.dot(w), m11 = 1 - dx * dx, m12 = -dx * dy, m22 = 1 - dy * dy;
      a11 += m11; a12 += m12; a22 += m22; b1 += m11 * qx + m12 * qy; b2 += m12 * qx + m22 * qy;
    });
    const det = a11 * a22 - a12 * a12; if (Math.abs(det) < 1e-12) return null;
    const X0 = new THREE.Vector3().addScaledVector(u, (a22 * b1 - a12 * b2) / det).addScaledVector(w, (a11 * b2 - a12 * b1) / det);
    // then fit the points: radius from the axis = r0 + k·(distance along it)
    const geo = (q) => {
      const a = a0.clone().addScaledVector(u, q[0]).addScaledVector(w, q[1]).normalize();
      const X = X0.clone().addScaledVector(u, q[2]).addScaledVector(w, q[3]);
      return { a, X, zr: pts.map((p) => { const d = p.clone().sub(X), z = d.dot(a); return [z, d.addScaledVector(a, -z).length()]; }) };
    };
    const g0 = geo([0, 0, 0, 0]), zm = meanOf(g0.zr.map((v) => v[0])), rm = meanOf(g0.zr.map((v) => v[1]));
    const k0 = g0.zr.reduce((t, [z, r]) => t + (z - zm) * (r - rm), 0) / (g0.zr.reduce((t, [z]) => t + (z - zm) ** 2, 0) || 1e-30);
    const fit = lmFit((q) => geo(q).zr.map(([z, r]) => r - (q[4] + q[5] * z)), [0, 0, 0, 0, rm - k0 * zm, k0]);
    const q = fit.p, k = q[5];
    if (fit.rms > tol || Math.abs(k) < 0.01) return null; // not a cone, or really a cylinder
    const { a, X, zr } = geo(q), [uu, ww] = basisOf(a);
    const zs = zr.map((v) => v[0]), zmin = Math.min(...zs), zmax = Math.max(...zs);
    const rA = q[4] + k * zmin, rB = q[4] + k * zmax;
    const ang = pts.map((p) => { const d = p.clone().sub(X); d.addScaledVector(a, -d.dot(a)); return Math.atan2(d.dot(ww), d.dot(uu)); });
    const coneN = (p) => { const d = p.clone().sub(X); d.addScaledVector(a, -d.dot(a)).normalize(); return d.addScaledVector(a, -k); };
    return { type: "cone", nerr: normalErr(pts, nrm, coneN), axis: a, rMax: Math.max(rA, rB), rMin: Math.max(Math.min(rA, rB), 0), length: zmax - zmin,
      angle: 2 * THREE.MathUtils.radToDeg(Math.atan(Math.abs(k))), sweep: sweepOf(ang),
      center: X.clone().addScaledVector(a, (zmin + zmax) / 2),
      inner: pointsInward(pts, nrm, (p) => { const d = p.clone().sub(X); return d.addScaledVector(a, -d.dot(a)); }) };
  }
  function fitTorus(pts, nrm, tol, size) {
    // first guess from the normals: stepping in by the tube radius lands on one circle (the spine)
    const spineFit = (r, sgn) => {
      const q = pts.map((p, i) => p.clone().addScaledVector(nrm[i], -sgn * r));
      const e = covEig(q), c = circleIn(q, e.vectors[0]);
      return c ? { err: Math.hypot(Math.sqrt(Math.max(e.values[0], 0)), c.res), axis: e.vectors[0], c } : null;
    };
    let best = null;
    for (const sgn of [1, -1]) for (let i = 0; i <= 48; i++) {
      const r = size * 1e-3 * Math.pow(1e3, i / 48), s = spineFit(r, sgn);
      if (s && (!best || s.err < best.err)) best = { ...s, r };
    }
    if (!best || best.err > 0.05 * size || best.c.R < tol) return null;
    // then fit the points: distance from the spine circle = tube radius
    const a0 = best.axis, [u, w] = basisOf(a0), C0 = best.c.center;
    const geo = (q) => {
      const a = a0.clone().addScaledVector(u, q[0]).addScaledVector(w, q[1]).normalize();
      const C = C0.clone().addScaledVector(u, q[2]).addScaledVector(w, q[3]).addScaledVector(a0, q[4]);
      return { a, C, d: pts.map((p) => { const d = p.clone().sub(C), z = d.dot(a); return Math.hypot(d.addScaledVector(a, -z).length() - q[5], z) - q[6]; }) };
    };
    const fit = lmFit((q) => geo(q).d, [0, 0, 0, 0, 0, best.c.R, best.r]);
    const q = fit.p;
    if (fit.rms > tol || q[6] < tol || q[5] < tol) return null;
    const { a, C } = geo(q), [uu, ww] = basisOf(a);
    const ang = pts.map((p) => { const d = p.clone().sub(C); return Math.atan2(d.dot(ww), d.dot(uu)); });
    // concave fillet: the tube centre is in front of the surface (outside the material)
    const inner = pointsInward(pts, nrm, (p) => { const d = p.clone().sub(C), z = d.dot(a); d.addScaledVector(a, -z); const s = d.clone().setLength(q[5]).add(C); return p.clone().sub(s); });
    const torusN = (p) => { const d = p.clone().sub(C), z = d.dot(a); d.addScaledVector(a, -z); return p.clone().sub(d.setLength(q[5]).add(C)); };
    return { type: "torus", nerr: normalErr(pts, nrm, torusN), axis: a, center: C, radius: Math.abs(q[6]), ringR: q[5], inner, sweep: sweepOf(ang) };
  }

  function meshStats(mesh) {
    if (mesh.userData.stats) return mesh.userData.stats;
    const P = mesh.geometry.attributes.position.array, I = mesh.geometry.index.array;
    let vol = 0, area = 0;
    for (let t = 0; t < I.length; t += 3) {
      const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
      const ax = P[a], ay = P[a + 1], az = P[a + 2], bx = P[b], by = P[b + 1], bz = P[b + 2], cx = P[c], cy = P[c + 1], cz = P[c + 2];
      vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
      area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
    return (mesh.userData.stats = { volume: Math.abs(vol / 6), area });
  }

  // ---------- selection & marks ----------
  function clearSelection() {
    selected.forEach((m) => m.material.emissive.setRGB(0, 0, 0));
    selected = []; selectedGroup = null;
    faceOverlays.forEach((o) => { o.geometry.dispose(); o.material.dispose(); o.parent.remove(o); }); faceOverlays = [];
    currentFace = null; currentPocket = null;
    document.querySelectorAll(".row.sel").forEach((r) => r.classList.remove("sel"));
    requestRender();
  }
  function selectMeshes(list, row) {
    clearSelection();
    selected = list;
    list.forEach((m) => { m.material.emissive.copy(accentColor); m.material.emissiveIntensity = 0.35; });
    if (row) row.classList.add("sel");
    requestRender();
  }
  function selectMesh(mesh) {
    selectMeshes([mesh], document.querySelector(`.row[data-mesh="${mesh.userData.index}"]`));
  }
  function selectGroup(ids, name, row) {
    ids.forEach((i) => { meshes[i].visible = true; });
    syncChecks();
    selectMeshes(ids.map((i) => meshes[i]), row);
    selectedGroup = { ids, name };
    groupReadout(selectedGroup);
  }

  // Bodies with the same triangle count, the same dimensions (in any orientation) and the
  // same volume are treated as identical copies, e.g. the teeth on a comb or repeated bolts.
  function sigOf(mesh) {
    if (mesh.userData.sig) return mesh.userData.sig;
    const d = mesh.geometry.boundingBox.getSize(new THREE.Vector3()).toArray().map((v) => v.toFixed(2)).sort();
    return (mesh.userData.sig = `${mesh.geometry.index.count}|${d.join("x")}|${meshStats(mesh).volume.toPrecision(5)}`);
  }
  const twinsOf = (mesh) => meshes.filter((m) => sigOf(m) === sigOf(mesh));
  function highlightFace(mesh, fis) { highlightFaces([[mesh, fis]]); }
  function highlightFaces(pairs) { // [[mesh, face index or indices], ...]
    clearSelection();
    pairs.forEach(([mesh, fis]) => {
      const src = mesh.geometry.index.array, parts = [];
      [].concat(fis).forEach((fi) => { const { first, last } = mesh.userData.faces[fi]; parts.push(src.slice(3 * first, 3 * (last + 1))); });
      const I = new Uint32Array(parts.reduce((n, a) => n + a.length, 0));
      parts.reduce((o, a) => (I.set(a, o), o + a.length), 0);
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", mesh.geometry.attributes.position);
      g.setIndex(new THREE.Uint32BufferAttribute(I, 1));
      const o = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
        color: accentColor, transparent: true, opacity: 0.6, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false,
      }));
      o.raycast = () => {};
      if (cut.on) o.material.clippingPlanes = cutPlanes;
      mesh.add(o); faceOverlays.push(o);
    });
    requestRender();
  }
  function clearMarks() {
    markGroup.children.slice().forEach((m) => { m.geometry.dispose(); m.material.dispose(); markGroup.remove(m); });
    measureLine = null; labelPos = null; label3d.hidden = true; picks = []; cands = null;
    requestRender();
  }
  const dotGeo = new THREE.SphereGeometry(1, 16, 12);
  function addDot(p) {
    const m = new THREE.Mesh(dotGeo.clone(), new THREE.MeshBasicMaterial({ color: markColor, depthTest: false }));
    m.position.copy(p); m.renderOrder = 10; m.userData.dot = true;
    markGroup.add(m);
  }
  function addLine(p1, p2) {
    const g = new THREE.BufferGeometry().setFromPoints([p1, p2]);
    measureLine = new THREE.Line(g, new THREE.LineBasicMaterial({ color: markColor, depthTest: false }));
    measureLine.renderOrder = 9;
    markGroup.add(measureLine);
  }

  // ---------- readouts ----------
  let detailsOpen = store.get("details", "1") === "1"; // details shown unless the user closed them
  function setReadout(html) {
    readout.innerHTML = html; readout.hidden = !html;
    const more = readout.querySelector("[data-more]");
    if (more && !readout.querySelector(".kv")) more.remove();
    syncDetails();
  }

  // Movable panel: drag it (anywhere but its buttons) off the part you're looking at. It stays
  // there, kept inside the 3D view, until the page is reloaded; double-tap it to put it back.
  let rdx = 0, rdy = 0, rdrag = null, lastTap = 0, shownX = 0, shownY = 0; // shown = offset currently drawn
  function clampReadout() {
    if (readout.hidden || (!rdx && !rdy && !shownX && !shownY)) return;
    const s = stage.getBoundingClientRect(), r = readout.getBoundingClientRect();
    const bl = r.left - shownX, bt = r.top - shownY; // where it sits when not moved
    rdx = Math.max(Math.min(rdx, s.right - 4 - (bl + r.width)), s.left + 4 - bl);
    rdy = Math.max(Math.min(rdy, s.bottom - 4 - (bt + r.height)), s.top + 4 - bt);
    shownX = rdx; shownY = rdy;
    readout.style.transform = rdx || rdy ? `translate(${rdx}px, ${rdy}px)` : "";
  }
  readout.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, a, input, select, label") || (e.pointerType === "mouse" && e.button !== 0)) return;
    rdrag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: rdx, dy: rdy, moved: false };
    readout.setPointerCapture(e.pointerId);
  });
  readout.addEventListener("pointermove", (e) => {
    const d = rdrag; if (!d || d.id !== e.pointerId) return;
    const mx = e.clientX - d.x, my = e.clientY - d.y;
    if (!d.moved && Math.hypot(mx, my) < 5) return; // small wobble = still a tap
    d.moved = true; readout.classList.add("dragging");
    rdx = d.dx + mx; rdy = d.dy + my; clampReadout();
  });
  const endDrag = (e) => {
    const d = rdrag; if (!d || d.id !== e.pointerId) return;
    rdrag = null; readout.classList.remove("dragging");
    if (d.moved || e.type === "pointercancel") return;
    const now = performance.now();
    if (now - lastTap < 350) { rdx = rdy = shownX = shownY = 0; readout.style.transform = ""; lastTap = 0; } // double-tap: back to the bottom
    else lastTap = now;
  };
  readout.addEventListener("pointerup", endDrag);
  readout.addEventListener("pointercancel", endDrag);
  new ResizeObserver(clampReadout).observe(readout); // content changed size (e.g. Details opened)
  new ResizeObserver(clampReadout).observe(stage);   // screen rotated or resized
  function syncDetails() {
    readout.classList.toggle("open", detailsOpen);
    const more = readout.querySelector("[data-more]");
    if (more) { more.setAttribute("aria-expanded", String(detailsOpen)); more.textContent = detailsOpen ? "Less" : "Details"; }
  }
  function hintFor(m) {
    return {
      part: "Tap a part to see its size. Drag to turn, pinch to zoom, two fingers to pan.",
      face: "Tap a face to see its size, or a hole to get its diameter.",
      pocket: "Tap the floor of a pocket to see the area to mill, its depth and the volume to remove.",
      dist: "Tap a face to show its points (centres, corners, midpoints, quadrants), then tap a point. Do it twice. Tapping the same spot again measures from exactly there.",
    }[m];
  }
  function showHint() {
    if (active && active.wire) { wireReadout(active); return; }
    setReadout(`<div class="hint">${hintFor(mode)}</div>`);
  }
  const head = (kind, name) => `<div class="head"><span class="kind">${kind}</span><span class="name">${esc(name)}</span><button class="more" type="button" data-more>Details</button><button class="x" aria-label="Clear" data-clear>×</button></div>`;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  readout.addEventListener("click", (e) => {
    if (e.target.closest("[data-more]")) { detailsOpen = !detailsOpen; store.set("details", detailsOpen ? "1" : "0"); syncDetails(); return; }
    if (e.target.closest("[data-clear]")) { if (active && active.dxf) { setDxfPicks(active, []); return; } if (cmp) { exitCompare(); return; } clearSelection(); clearMarks(); showHint(); }
    const tw = e.target.closest("[data-twins]");
    if (tw) {
      const m = meshes[+tw.dataset.twins], ids = twinsOf(m).map((x) => x.userData.index);
      const grpRow = [...document.querySelectorAll(".tree .row.grp")].find((r) => r.dataset.ids === ids.join(","));
      selectGroup(ids, grpRow ? grpRow.querySelector(".nm").textContent : m.userData.name, grpRow);
      if (drawerOpen()) revealSelected(true);
    }
  });

  function partReadout(mesh) {
    const s = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
    const st = meshStats(mesh);
    setReadout(`${head("Part", mesh.userData.name)}
      <div class="big">${sizeStr(s)} <small>${unit}</small></div>
      ${weightRow([mesh])}
      <dl class="kv">${twinsOf(mesh).length > 1 ? `<dt>Identical in file</dt><dd><button class="link" type="button" data-twins="${mesh.userData.index}">Select all ${twinsOf(mesh).length}</button></dd>` : ""}<dt>Volume</dt><dd>${fmtVol(st.volume)}</dd><dt>Surface area</dt><dd>${fmtArea(st.area)}</dd>
      <dt>Faces</dt><dd>${mesh.userData.faces.length}</dd></dl>`);
  }

  function groupReadout({ ids, name }) {
    const list = ids.map((i) => meshes[i]);
    const box = new THREE.Box3(); list.forEach((m) => box.union(m.geometry.boundingBox));
    const vol = list.reduce((t, m) => t + meshStats(m).volume, 0);
    const same = list.every((m) => sigOf(m) === sigOf(list[0]));
    const each = list[0].geometry.boundingBox.getSize(new THREE.Vector3());
    setReadout(`${head(same ? `${list.length} identical` : "Group", name)}
      <div class="big">${sizeStr(box.getSize(new THREE.Vector3()))} <small>${unit}</small></div>
      ${weightRow(list, "total")}
      <dl class="kv"><dt>Parts</dt><dd>${list.length}</dd>${same ? `<dt>Each part</dt><dd>${sizeStr(each)}</dd>` : ""}
      <dt>Total volume</dt><dd>${fmtVol(vol)}</dd></dl>`);
  }

  function describeFace(f, mesh) {
    if (f.type === "cyl") {
      const full = f.sweep > 350;
      const what = full ? (f.inner ? "Hole" : "Shaft / boss") : (f.inner ? "Inside radius" : "Outside radius");
      const main = full ? `Ø ${fmtLen(2 * f.radius)}` : `R ${fmtLen(f.radius)}`;
      return { what, main, rows: [["Radius", fmtLen(f.radius)], ["Diameter", fmtLen(2 * f.radius)], ["Depth / length", fmtLen(f.length)],
        ["Arc", full ? "full 360°" : f.sweep.toFixed(1) + "°"], ["Axis", vecStr(f.axis)], ["Centre", ptStr(f.center)]] };
    }
    const sweepRow = f.sweep != null ? [["Arc", f.sweep > 350 ? "full 360°" : f.sweep.toFixed(1) + "°"]] : [];
    if (f.type === "cone") {
      return { what: f.inner ? "Countersink / chamfer" : "Outside taper / chamfer", main: `Ø ${num(2 * f.rMax)} → ${num(2 * f.rMin)} <small>${unit}</small>`,
        rows: [["Large diameter", fmtLen(2 * f.rMax)], ["Small diameter", fmtLen(2 * f.rMin)], ["Included angle", f.angle.toFixed(2) + "°"],
          ["Depth / length", fmtLen(f.length)], ...sweepRow, ["Axis", vecStr(f.axis)]] };
    }
    if (f.type === "sphere") {
      return { what: f.inner ? "Spherical pocket" : "Ball / dome", main: "SR " + fmtLen(f.radius),
        rows: [["Sphere radius", fmtLen(f.radius)], ["Sphere diameter", fmtLen(2 * f.radius)], ["Centre", ptStr(f.center)]] };
    }
    if (f.type === "torus") {
      return { what: f.inner ? "Inside ring fillet" : "Outside ring round", main: "R " + fmtLen(f.radius),
        rows: [["Fillet radius", fmtLen(f.radius)], ["Centre circle Ø", fmtLen(2 * f.ringR)], ...sweepRow, ["Axis", vecStr(f.axis)], ["Centre", ptStr(f.center)]] };
    }
    const s = f.box.getSize(new THREE.Vector3());
    const withSize = (dims) => `${fmtArea(f.area)} <span class="bigsub">· ${dims.map(num).join(" × ")} <small>${unit}</small></span>`;
    if (f.type === "plane") {
      const r = mesh ? planeRect(mesh, f) : null;
      const sz = !r ? [] : r.round ? [["Outside diameter", fmtLen(r.round)]] : [["Length × width", `${num(r.len)} × ${num(r.wid)} ${unit}`]];
      return { what: r && r.round ? "Round flat face" : "Flat face",
        main: !r ? fmtArea(f.area) : r.round ? `${fmtArea(f.area)} <span class="bigsub">· Ø${num(r.round)} <small>${unit}</small></span>` : withSize([r.len, r.wid]),
        rows: [...sz, ["Extent X · Y · Z", `${num(s.x)} · ${num(s.y)} · ${num(s.z)}`], ["Normal", vecStr(f.normal)]] };
    }
    const dims = [s.x, s.y, s.z].filter((v) => v > 1e-6).sort((a, b) => b - a);
    return { what: f.type === "free" ? "Freeform face" : "Curved face", main: withSize(dims), rows: [["Extent X · Y · Z", `${num(s.x)} · ${num(s.y)} · ${num(s.z)}`]] };
  }
  // Length × width of a flat face in its own plane: the smallest rectangle around it (rotating
  // calipers on the convex hull), so a face at an angle to X, Y and Z still reads its true size.
  function planeRect(mesh, f) {
    if (f.rect) return f.rect;
    const [u, w] = basisOf(f.normal);
    const q = faceSamples(mesh, f.faceNo - 1).pts.map((p) => [p.dot(u), p.dot(w)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of q) { while (lower.length > 1 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
    for (const p of q.slice().reverse()) { while (upper.length > 1 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
    let best = null;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < 1e-9) continue;
      const ex = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of hull) { const x = p[0] * ex[0] + p[1] * ex[1], y = -p[0] * ex[1] + p[1] * ex[0]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      const A = (x1 - x0) * (y1 - y0);
      if (!best || A < best.A - 1e-9) best = { A, len: Math.max(x1 - x0, y1 - y0), wid: Math.min(x1 - x0, y1 - y0) };
    }
    // a round face (end of a shaft, top of a boss, washer face): its outline is a circle
    if (hull.length >= 8) {
      const c = circleIn(hull.map(([x, y]) => u.clone().multiplyScalar(x).addScaledVector(w, y)), f.normal);
      if (c && c.res < Math.max(1e-4 * c.R, 5e-4)) return (f.rect = { ...best, round: 2 * c.R });
    }
    return (f.rect = best);
  }
  const vecStr = (v) => `${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)}`;
  const ptStr = (p) => `${num(p.x)}, ${num(p.y)}, ${num(p.z)}`;

  function faceReadout(mesh, f) {
    const d = describeFace(f, mesh);
    setReadout(`${head(d.what, mesh.userData.name + (f.faces && f.faces.length > 1 ? ` · ${f.faces.length} faces` : " · face " + f.faceNo))}
      <div class="big">${d.main}</div>
      <dl class="kv">${d.rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}
      <dt>Area</dt><dd>${fmtArea(f.area)}</dd></dl>`);
  }

  function distReadout() {
    if (picks.length === 1) {
      setReadout(`${head("Distance", picks[0].pt ? pointLabel(picks[0].pt) + " set" : "Point 1 set")}<div class="hint">Tap the second point.</div>`);
      return;
    }
    const [A, B] = picks;
    const dv = B.point.clone().sub(A.point);
    let special = null;
    const fa = A.pt || B.pt ? null : A.face, fb = A.pt || B.pt ? null : B.face; // chosen points: measure between them
    if (fa && fb && fa.type === "plane" && fb.type === "plane" && Math.abs(fa.normal.dot(fb.normal)) > 0.9995) {
      const gap = Math.abs(fb.point.clone().sub(fa.point).dot(fa.normal));
      if (gap > 1e-4) special = ["Face to face (parallel)", gap]; // same plane: fall back to point to point
    } else if (fa && fb && fa.type === "cyl" && fb.type === "cyl" && Math.abs(fa.axis.dot(fb.axis)) > 0.9995) {
      const w = fb.center.clone().sub(fa.center); w.addScaledVector(fa.axis, -w.dot(fa.axis));
      special = ["Centre to centre", w.length()];
    } else if (fa && fb && ((fa.type === "cyl" && fb.type === "plane") || (fa.type === "plane" && fb.type === "cyl"))) {
      const cy = fa.type === "cyl" ? fa : fb, pl = fa.type === "plane" ? fa : fb;
      if (Math.abs(cy.axis.dot(pl.normal)) < 0.0005) special = ["Hole centre to face", Math.abs(cy.center.clone().sub(pl.point).dot(pl.normal))];
    }
    const pp = dv.length();
    label3d.textContent = fmtLen(special ? special[1] : pp, unit === "in" ? 4 : 2);
    setReadout(`${head("Distance", special ? special[0] : "Point to point")}
      <div class="big">${fmtLen(special ? special[1] : pp)}</div>
      <dl class="kv">${A.pt || B.pt ? `<dt>From</dt><dd>${A.pt ? pointLabel(A.pt) : "tapped point"}</dd><dt>To</dt><dd>${B.pt ? pointLabel(B.pt) : "tapped point"}</dd>` : ""}${special ? `<dt>Point to point</dt><dd>${fmtLen(pp)}</dd>` : ""}
      <dt>ΔX</dt><dd>${fmtLen(Math.abs(dv.x))}</dd><dt>ΔY</dt><dd>${fmtLen(Math.abs(dv.y))}</dd><dt>ΔZ</dt><dd>${fmtLen(Math.abs(dv.z))}</dd></dl>`);
  }

  // ---------- pocket ----------
  // Tap the floor of a pocket (or one of its walls). Pockets are found by walking from face to face
  // across shared edges, with heights measured along the floor's normal:
  //   1. from the floor, take the walls that rise from it, flat faces level with it and fillets or
  //      blends along it. The top of those walls is the rim. A flat face at the rim that has walls
  //      rising above it is a step of a deeper pocket, so take it in and go on from there.
  //   2. below the floor, take in what is closed off (a deeper step with its own floor). What
  //      reaches the part's underside or its outside (a through hole, an open side) is an opening:
  //      left out, and the volume is then an estimate.
  //   3. anything else around the pocket that sits below the rim means the rim is not level; a face
  //      turned back towards the floor means it is not an open pocket at all (a side wall was taken
  //      for the floor).
  // The pocket is closed by a flat lid at the rim. By the divergence theorem the volume inside is
  // the sum over the pocket's triangles of (height of the triangle's centre below the lid) × (its
  // area projected on the floor). That is exact for flat triangles; the lid adds nothing (its height
  // below the lid is 0), and nor does an island top level with the rim, so islands are left out.
  function posKey(mesh) { // the same point on two faces gives the same key
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const q = Math.max(mesh.geometry.boundingBox.getSize(new THREE.Vector3()).length() * 1e-6, 1e-6);
    return (x, y, z) => `${Math.round(x / q)},${Math.round(y / q)},${Math.round(z / q)}`;
  }
  function faceNeighbours(mesh) { // faces sharing a mesh point (tessellated faces meet on the same edge points)
    if (mesh.userData.faceNbrs) return mesh.userData.faceNbrs;
    const P = mesh.geometry.attributes.position.array, I = mesh.geometry.index.array, faces = mesh.userData.faces, pk = posKey(mesh);
    const owner = new Map(), nb = faces.map(() => new Set());
    faces.forEach(({ first, last }, fi) => {
      for (let k = 3 * first; k < 3 * (last + 1); k++) {
        const v = I[k], key = pk(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
        const o = owner.get(key);
        if (o === undefined) owner.set(key, fi);
        else if (Array.isArray(o)) { if (!o.includes(fi)) { o.forEach((j) => { nb[j].add(fi); nb[fi].add(j); }); o.push(fi); } }
        else if (o !== fi) { nb[o].add(fi); nb[fi].add(o); owner.set(key, [o, fi]); }
      }
    });
    mesh.userData.pointOwners = owner; // point key -> face, or faces where two or more meet
    return (mesh.userData.faceNbrs = nb);
  }
  function spanAlong(mesh, fi, n) { // a face's height range along n, and how far its normals turn towards / away from n
    const { pts, nrm } = faceSamples(mesh, fi);
    let lo = Infinity, hi = -Infinity, up = -1, dn = 1;
    pts.forEach((p) => { const h = p.dot(n); lo = Math.min(lo, h); hi = Math.max(hi, h); });
    nrm.forEach((v) => { const d = v.dot(n); up = Math.max(up, d); dn = Math.min(dn, d); });
    return { lo, hi, up, dn };
  }
  function findPocket(mesh, fi) {
    const f0 = analyzeFace(mesh, fi);
    if (f0.type !== "plane") return null;
    const n = f0.normal, h0 = f0.point.dot(n), nb = faceNeighbours(mesh);
    const eps = Math.max(mesh.geometry.boundingBox.getSize(new THREE.Vector3()).length() * 1e-5, 1e-3);
    const spans = new Map(), sp = (j) => { let s = spans.get(j); if (!s) spans.set(j, (s = spanAlong(mesh, j, n))); return s; };
    const upPlane = (j) => { const g = analyzeFace(mesh, j); return g.type === "plane" && g.normal.dot(n) > 0.9999; };
    const sideways = (s) => s.up <= 0.1 && s.dn >= -0.1; // a wall, upright within ~6°
    const levels = [h0]; // floor heights: the tapped floor and any steps above it
    const atLevel = (h) => levels.some((l) => Math.abs(h - l) <= eps);
    const grow = (set, ok) => { const q = [...set]; while (q.length) for (const j of nb[q.pop()]) if (!set.has(j) && ok(j)) { set.add(j); q.push(j); } return set; };
    const fromFloor = (j) => {
      const s = sp(j);
      if (s.lo < h0 - eps) return false; // below the floor: see step 2
      if (upPlane(j)) return atLevel(s.lo); // more floor
      if (sideways(s)) return true; // wall
      return s.dn >= -0.1 && atLevel(s.lo); // fillet, blend or drafted wall along a floor
    };
    const set = grow(new Set([fi]), fromFloor);
    let h1 = -Infinity;
    for (let pass = 0; pass < 20; pass++) {
      h1 = -Infinity;
      set.forEach((j) => { if (!upPlane(j)) h1 = Math.max(h1, sp(j).hi); });
      if (!(h1 > h0 + eps)) return null; // nothing rises from this face
      const steps = [];
      set.forEach((j) => nb[j].forEach((k) => {
        if (set.has(k) || steps.includes(k) || !upPlane(k) || Math.abs(sp(k).lo - h1) > eps) return;
        let rises = false;
        const ok = [...nb[k]].every((m) => {
          if (set.has(m)) return true;
          const s = sp(m);
          if (upPlane(m)) return Math.abs(s.lo - h1) <= eps;
          if (s.lo >= h1 - eps && s.hi > h1 + eps && s.dn >= -0.1) { rises = true; return true; }
          return false;
        });
        if (ok && rises) steps.push(k);
      }));
      if (!steps.length) break;
      levels.push(h1); steps.forEach((k) => set.add(k)); grow(set, fromFloor);
    }
    // 2. below the floor
    let openBelow = false;
    const leaked = new Set();
    set.forEach((j) => nb[j].forEach((b) => {
      if (set.has(b) || leaked.has(b) || sp(b).lo >= h0 - eps) return;
      const comp = new Set(), q = [b]; let leak = false;
      while (q.length) {
        const j2 = q.pop();
        if (comp.has(j2) || set.has(j2)) continue;
        const s = sp(j2);
        if (s.hi > h1 + eps || s.dn < -0.1) { leak = true; continue; } // reaches above the rim, or the underside
        if (upPlane(j2) && s.lo >= h1 - eps) continue; // level with the rim
        comp.add(j2); nb[j2].forEach((m) => q.push(m));
      }
      if (leak) { openBelow = true; comp.forEach((m) => leaked.add(m)); } else comp.forEach((m) => set.add(m));
    }));
    // 3. the rim
    let rimUneven = false, covered = false;
    set.forEach((j) => nb[j].forEach((k) => {
      if (set.has(k) || leaked.has(k)) return;
      const s = sp(k);
      if (s.dn < -0.1 && s.lo <= h1 + eps) covered = true; // faces back at the floor: a closed-over space (or a side wall taken for a floor)
      if (!(upPlane(k) && Math.abs(s.lo - h1) <= eps) && s.lo < h1 - eps) rimUneven = true;
    }));
    if (covered) return null;
    const P = mesh.geometry.attributes.position.array, I = mesh.geometry.index.array;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), box = new THREE.Box3();
    let vol = 0, plan = 0, floorA = 0, wallA = 0;
    set.forEach((j) => {
      const { first, last } = mesh.userData.faces[j], floor = upPlane(j);
      for (let t = first; t <= last; t++) {
        a.fromArray(P, 3 * I[3 * t]); b.fromArray(P, 3 * I[3 * t + 1]); c.fromArray(P, 3 * I[3 * t + 2]);
        box.expandByPoint(a); box.expandByPoint(b); box.expandByPoint(c);
        const av = b.clone().sub(a).cross(c.clone().sub(a)).multiplyScalar(0.5), an = av.dot(n);
        vol += ((a.dot(n) + b.dot(n) + c.dot(n)) / 3 - h1) * an;
        plan += an;
        if (floor) floorA += av.length(); else wallA += av.length();
      }
    });
    // The mesh outlines each floor with straight edges, so along a curved wall each edge cuts across
    // the arc. Put back the sliver between edge and arc: a circular segment whose angle is the turn
    // of the wall's normals from one end of the edge to the other (mesh points and normals lie on
    // the true surface). It adds floor where the floor runs into the bulge (a hole or a pocket's
    // round corner seen from its floor) and takes it off round an island or a deeper step.
    const pk = posKey(mesh), kOf = (p) => pk(p.x, p.y, p.z);
    const wallN = new Map(); // point of a wall -> [[face, normal], ...]
    set.forEach((j) => {
      if (upPlane(j)) return;
      const { pts, nrm } = faceSamples(mesh, j);
      pts.forEach((p, k) => { const kk = kOf(p); if (!wallN.has(kk)) wallN.set(kk, []); wallN.get(kk).push([j, nrm[k]]); });
    });
    let dA = 0, dV = 0;
    set.forEach((j) => {
      if (!upPlane(j)) return;
      const hp = sp(j).lo, edges = new Map(), { first, last } = mesh.userData.faces[j]; // an outline edge belongs to one triangle only
      for (let t = first; t <= last; t++) {
        const tri = [0, 1, 2].map((m) => new THREE.Vector3().fromArray(P, 3 * I[3 * t + m]));
        for (let m = 0; m < 3; m++) {
          const u = tri[m], v = tri[(m + 1) % 3], ku = kOf(u), kv = kOf(v), ek = ku < kv ? ku + "|" + kv : kv + "|" + ku;
          if (edges.has(ek)) edges.delete(ek); else edges.set(ek, [u, v, ku, kv]);
        }
      }
      edges.forEach(([u, v, ku, kv]) => {
        const A = wallN.get(ku), B = wallN.get(kv);
        if (!A || !B) return;
        for (const [w, na] of A) {
          const other = B.find(([k]) => k === w); if (!other) continue;
          const a2 = na.clone().addScaledVector(n, -na.dot(n)), b2 = other[1].clone().addScaledVector(n, -other[1].dot(n));
          if (a2.length() < 0.5 || b2.length() < 0.5) break; // a fillet along the floor: its normal points up there
          a2.normalize(); b2.normalize();
          const th = Math.acos(Math.min(1, a2.dot(b2)));
          if (th > 1e-6) {
            const ch = v.clone().sub(u), r = ch.length() / (2 * Math.sin(th / 2)), seg = (r * r / 2) * (th - Math.sin(th));
            let sgn = b2.clone().sub(a2).dot(ch) < 0 ? 1 : -1; // normals closing in: the wall curves round the space in front of it
            if (sp(w).hi <= hp + eps) sgn = -sgn; // the wall drops away from this floor (a deeper step): the floor is behind it
            dA += sgn * seg; dV += sgn * seg * (h1 - hp);
          }
          break;
        }
      });
    });
    let lowest = h0;
    set.forEach((j) => { lowest = Math.min(lowest, sp(j).lo); });
    return { faces: [...set], normal: n, depth: h1 - lowest, volume: Math.abs(vol) + dV, plan: Math.abs(plan) + dA, floorA: floorA + dA, wallA, box, openBelow, rimUneven };
  }
  function pocketAt(mesh, fi) {
    // the tapped face as the floor, and each flat face the tapped face rises from (a wall was tapped).
    // Keep one whose rim closes and that has no opening; between equals, the one with the larger area
    // to mill (a slot open at the top and at one end reads as a pocket either way; it is milled from
    // the top, not through its narrow end)
    const cands = [fi], g0 = analyzeFace(mesh, fi);
    for (const j of faceNeighbours(mesh)[fi]) {
      const g = analyzeFace(mesh, j);
      if (g.type !== "plane" || (g0.type === "plane" && Math.abs(g0.normal.dot(g.normal)) > 0.1)) continue;
      const s = spanAlong(mesh, fi, g.normal), h = g.point.dot(g.normal);
      if (s.up <= 0.1 && s.dn >= -0.1 && s.lo >= h - 1e-3 && s.hi > h + 1e-3) cands.push(j);
    }
    let best = null, bestScore = -1;
    cands.forEach((j) => {
      const p = findPocket(mesh, j);
      if (!p) return;
      const score = (p.rimUneven ? 0 : 2) + (p.openBelow ? 0 : 1);
      if (score > bestScore || (score === bestScore && p.plan > best.plan)) { best = p; bestScore = score; }
    });
    return best;
  }
  function pocketReadout(mesh, p) {
    const size = p.box.getSize(new THREE.Vector3());
    const notes = [];
    if (p.openBelow) notes.push("It opens below the floor (a through hole or an open side), so the volume is only an estimate.");
    if (p.rimUneven) notes.push("The rim is not level; the volume is measured up to its highest point.");
    setReadout(`${head("Pocket", mesh.userData.name + ` · ${p.faces.length} faces`)}
      <div class="big">${fmtArea(p.plan)} <small>·</small> ${fmtVol(p.volume)}</div>
      <dl class="kv"><dt>Area to mill</dt><dd>${fmtArea(p.plan)}</dd><dt>Depth</dt><dd>${fmtLen(p.depth)}</dd>
      <dt>Volume to remove</dt><dd>${fmtVol(p.volume)}${unit === "mm" ? ` (${Math.round(p.volume).toLocaleString("en-US")} mm³)` : ""}</dd>
      <dt>Floor area</dt><dd>${fmtArea(p.floorA)}</dd><dt>Wall area</dt><dd>${fmtArea(p.wallA)}</dd>
      <dt>Extent X · Y · Z</dt><dd>${num(size.x)} · ${num(size.y)} · ${num(size.z)}</dd>
      ${notes.length ? `<dt>Note</dt><dd>${notes.join(" ")}</dd>` : ""}</dl>`);
  }
  function pocketTap(mesh, fi) {
    const p = fi >= 0 ? pocketAt(mesh, fi) : null;
    if (!p) { clearSelection(); setReadout(`<div class="hint">No pocket here: nothing rises above this face. Tap the floor of a pocket.</div>`); return; }
    highlightFace(mesh, p.faces); currentPocket = [mesh, p]; pocketReadout(mesh, p);
  }

  // ---------- points to measure between (Distance) ----------
  // Tapping a face in Distance mode offers its points as dots: centres of holes, bosses and arcs
  // (at both ends of a hole; for flat faces, of each round edge), corners (where three or more
  // faces meet, or where the outline turns), midpoints of straight edges and the quadrant points of
  // circles (0°, 90°, 180°, 270° from the model's X axis). Mesh points lie on the true edges, so the
  // centres come from circle fits that are exact for a circular edge.
  function outlineLoops(mesh, fis) { // a face's (or faces') outline as loops of mesh points, in order
    const P = mesh.geometry.attributes.position.array, I = mesh.geometry.index.array, pk = posKey(mesh);
    const edges = new Map(), pt = new Map();
    fis.forEach((j) => {
      const { first, last } = mesh.userData.faces[j];
      for (let t = first; t <= last; t++) for (let m = 0; m < 3; m++) {
        const va = I[3 * t + m], vb = I[3 * t + (m + 1) % 3];
        const ka = pk(P[3 * va], P[3 * va + 1], P[3 * va + 2]), kb = pk(P[3 * vb], P[3 * vb + 1], P[3 * vb + 2]);
        if (!pt.has(ka)) pt.set(ka, new THREE.Vector3().fromArray(P, 3 * va));
        const ek = ka < kb ? ka + "|" + kb : kb + "|" + ka;
        if (edges.has(ek)) edges.delete(ek); else edges.set(ek, [ka, kb]);
      }
    });
    const next = new Map(); edges.forEach(([ka, kb]) => next.set(ka, kb));
    const loops = [];
    while (next.size) {
      const start = next.keys().next().value, loop = [];
      let k = start;
      while (next.has(k)) { loop.push(k); const n = next.get(k); next.delete(k); k = n; if (k === start) break; }
      if (loop.length >= 2) loops.push(loop.map((key) => ({ k: key, p: pt.get(key) })));
    }
    return loops;
  }
  function pointNormals(mesh) { // point key -> [[face, surface normal there], ...]
    if (mesh.userData.pointNormals) return mesh.userData.pointNormals;
    const P = mesh.geometry.attributes.position.array, N = mesh.geometry.attributes.normal.array, I = mesh.geometry.index.array, pk = posKey(mesh), m = new Map();
    mesh.userData.faces.forEach(({ first, last }, j) => {
      const seen = new Set();
      for (let k = 3 * first; k < 3 * (last + 1); k++) {
        const v = I[k]; if (seen.has(v)) continue; seen.add(v);
        const key = pk(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
        if (!m.has(key)) m.set(key, []);
        m.get(key).push([j, new THREE.Vector3().fromArray(N, 3 * v).normalize()]);
      }
    });
    return (mesh.userData.pointNormals = m);
  }
  function quadDirs(axis) { // the model's X (or Y) axis turned square to the circle, and 90° on
    const ref = Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const u = ref.addScaledVector(axis, -ref.dot(axis)).normalize(), w = new THREE.Vector3().crossVectors(axis, u);
    return [u, w, u.clone().negate(), w.clone().negate()];
  }
  const PT_RANK = { centre: 0, corner: 1, quad: 2, mid: 3 };
  function pointLabel(c) {
    if (c.kind === "centre") return `${c.arc ? "Arc centre R" + num(c.r) : "Centre Ø" + num(2 * c.r)}`;
    return { corner: "Corner", quad: "Quadrant", mid: "Midpoint" }[c.kind];
  }
  function snapPoints(mesh, fi) {
    const cache = mesh.userData.snapCache || (mesh.userData.snapCache = new Map());
    if (cache.has(fi)) return cache.get(fi);
    const f0 = analyzeFace(mesh, fi), out = new Map(), pk = posKey(mesh);
    const add = (p, kind, extra) => {
      const k = pk(Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000, Math.round(p.z * 1000) / 1000), old = out.get(k);
      if (old && kind === "centre" && old.kind === "centre") { old.span += extra.span; return; } // one circle split in pieces
      if (!old || PT_RANK[kind] < PT_RANK[old.kind]) out.set(k, { p, kind, ...extra });
    };
    const owners = (faceNeighbours(mesh), mesh.userData.pointOwners);
    let fis = [fi];
    if (f0.type === "cyl") {
      const g = holeGroup(mesh, fi, f0), pts = [];
      fis = g.faces;
      fis.forEach((j) => analyzeFace(mesh, j).verts.forEach((v) => pts.push(new THREE.Vector3().fromArray(mesh.geometry.attributes.position.array, 3 * v))));
      for (const s of [-1, 1]) {
        const c = g.center.clone().addScaledVector(g.axis, s * g.length / 2);
        add(c, "centre", { r: g.radius, span: THREE.MathUtils.degToRad(g.sweep) });
        for (const d of quadDirs(g.axis)) {
          const q = c.clone().addScaledVector(d, g.radius);
          if (pts.some((p) => p.distanceTo(q) < 0.25 * g.radius)) add(q, "quad");
        }
      }
    }
    // Where three or more faces meet, it is a corner only if the faces beside this one meet at an
    // angle there: a smooth join (a hole's two halves, pieces of one curved wall) is not.
    const pn = pointNormals(mesh), cosSmooth = Math.cos(THREE.MathUtils.degToRad(5));
    const flat = f0.type === "plane" ? f0.normal : null; // on a flat face, compare the normals across it only
    const smooth = (key) => {
      const ns = (pn.get(key) || []).filter(([j]) => !fis.includes(j)).map(([, nv]) => (flat ? nv.clone().addScaledVector(flat, -nv.dot(flat)).normalize() : nv));
      return ns.every((nv) => nv.dot(ns[0]) > cosSmooth);
    };
    // a round edge of a flat face: the face beside it is a cylinder, cone, sphere or ring
    const roundBeside = (pts) => {
      const o = owners.get(pk(pts[pts.length >> 1].x, pts[pts.length >> 1].y, pts[pts.length >> 1].z));
      return (Array.isArray(o) ? o : [o]).some((j) => j != null && !fis.includes(j) && (analyzeFace(mesh, j).type === "cyl" || ["cone", "sphere", "torus"].includes(analyzeCurved(mesh, j).type)));
    };
    const normal = f0.type === "plane" ? f0.normal : null, cosTurn = Math.cos(THREE.MathUtils.degToRad(20));
    outlineLoops(mesh, fis).forEach((loop) => {
      const n = loop.length;
      if (n < 3) return;
      // edge ends: where three or more faces meet; corners: those where the outline turns
      const sharp = loop.map((v, i) => {
        const o = owners.get(v.k);
        if (Array.isArray(o) && o.length >= 3 && !smooth(v.k)) return true; // faces meet at an angle here
        const a = loop[(i - 1 + n) % n].p, b = loop[(i + 1) % n].p;
        return v.p.clone().sub(a).normalize().dot(b.clone().sub(v.p).normalize()) < cosTurn; // the outline turns
      });
      const brk = loop.map((v, i) => { const o = owners.get(v.k); return sharp[i] || (Array.isArray(o) && o.length >= 3); });
      if (f0.type !== "cyl") loop.forEach((v, i) => { if (sharp[i]) add(v.p, "corner"); });
      if (f0.type === "cyl") return; // its centres and quadrants are above
      const starts = brk.map((b, i) => (b ? i : -1)).filter((i) => i >= 0);
      const runs = [];
      if (!starts.length) runs.push({ pts: loop.map((v) => v.p), closed: true });
      else starts.forEach((s, m) => {
        const e = starts[(m + 1) % starts.length], pts = [];
        for (let i = s; ; i = (i + 1) % n) { pts.push(loop[i].p); if (i === e && pts.length > 1) break; }
        runs.push({ pts, closed: false });
      });
      runs.forEach(({ pts, closed }) => {
        if (pts.length < 2) return;
        const A = pts[0], B = pts[pts.length - 1], L = A.distanceTo(B);
        if (!closed) {
          const dir = B.clone().sub(A).normalize();
          const dev = Math.max(...pts.map((p) => { const d = p.clone().sub(A); return d.addScaledVector(dir, -d.dot(dir)).length(); }));
          if (L > 1e-6 && dev < Math.max(1e-4 * L, 1e-4)) { add(A.clone().add(B).multiplyScalar(0.5), "mid"); return; } // straight edge
        }
        if (!normal || pts.length < 3 || !roundBeside(pts)) return;
        const c = circleIn(pts, normal);
        if (!c || !(c.res < Math.max(1e-4 * c.R, 5e-4))) return; // not a circular edge
        // angles walked along the run: its span, and which quadrant points lie on it
        const [u, w] = basisOf(normal), ang = [];
        let prev = null, acc = 0;
        pts.forEach((p) => { const d = p.clone().sub(c.center), t = Math.atan2(d.dot(w), d.dot(u)); if (prev != null) { let dt = t - prev; dt -= 2 * Math.PI * Math.round(dt / (2 * Math.PI)); acc += dt; } else acc = t; prev = t; ang.push(acc); });
        const lo = Math.min(...ang), hi = Math.max(...ang);
        add(c.center, "centre", { r: c.R, span: closed ? 2 * Math.PI : hi - lo });
        quadDirs(normal).forEach((d) => {
          const t = Math.atan2(d.dot(w), d.dot(u));
          if (closed || [-1, 0, 1].some((k) => t + 2 * Math.PI * k >= lo - 1e-6 && t + 2 * Math.PI * k <= hi + 1e-6)) add(c.center.clone().addScaledVector(d, c.R), "quad");
        });
      });
    });
    let list = [...out.values()];
    list = list.filter((c) => c.kind !== "centre" || c.span > THREE.MathUtils.degToRad(40)); // a slight curve: its centre is no use
    list.forEach((c) => { if (c.kind === "centre") c.arc = c.span < Math.PI; }); // a hole cut into by a slot is still a hole
    if (list.length > 300) list = list.filter((c) => c.kind === "centre" || c.kind === "corner"); // a busy face: keep the main points
    list.fis = fis;
    cache.set(fi, list);
    return list;
  }
  function screenOf(p) {
    const r = renderer.domElement.getBoundingClientRect(), s = p.clone().project(camera);
    return [(s.x + 1) / 2 * r.width + r.left, (1 - s.y) / 2 * r.height + r.top];
  }
  function nearestPoint(list, x, y, px) {
    let best = null, bd = px;
    list.forEach((c) => { const [sx, sy] = screenOf(c.p), d = Math.hypot(sx - x, sy - y); if (d < bd) { bd = d; best = c; } });
    return best;
  }
  function clearCands() {
    markGroup.children.filter((m) => m.userData.cand).forEach((m) => { m.material.dispose(); markGroup.remove(m); });
    cands = null;
  }
  function showCands(mesh, fi, list, x, y) {
    clearCands(); clearSelection();
    highlightFace(mesh, list.fis || [fi]); // the face whose points are offered
    cands = { mesh, fi, list, x, y };
    list.forEach((c) => {
      const m = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: accentColor, depthTest: false, transparent: true, opacity: 0.85 }));
      m.position.copy(c.p); m.renderOrder = 11; m.userData.dot = true; m.userData.cand = true;
      markGroup.add(m);
    });
    const kinds = ["centre", "corner", "mid", "quad"].map((k) => [k, list.filter((c) => c.kind === k).length]).filter(([, n]) => n);
    const names = { centre: "centre", corner: "corner", mid: "midpoint", quad: "quadrant" };
    setReadout(`${head("Distance", picks.length === 1 ? "Pick point 2" : "Pick point 1")}
      <div class="hint">Tap a dot: ${kinds.map(([k, n]) => `${n} ${names[k]}${n > 1 ? "s" : ""}`).join(", ")} on this face. Or tap the same spot again to measure from exactly there.</div>`);
    requestRender();
  }
  function pickPoint(p, c, f, mesh) {
    clearCands(); clearSelection();
    if (picks.length >= 2) clearMarks();
    picks.push({ point: p.clone(), face: f, mesh, pt: c });
    addDot(p);
    if (picks.length === 2) { addLine(picks[0].point, picks[1].point); labelPos = picks[0].point.clone().add(picks[1].point).multiplyScalar(0.5); label3d.hidden = false; }
    distReadout();
    requestRender();
  }
  function distTap(res, x, y, mesh, fi, f) {
    const free = () => pickPoint(snapPoint(res, x, y), null, f, mesh);
    if (cands) {
      const c = nearestPoint(cands.list, x, y, 24);
      if (c) { pickPoint(c.p, c, f, mesh); return; }
      if (Math.hypot(x - cands.x, y - cands.y) < 14) { free(); return; } // same spot again: as tapped
    }
    const list = fi >= 0 ? snapPoints(mesh, fi) : [];
    const c = nearestPoint(list, x, y, 14);
    if (c) { pickPoint(c.p, c, f, mesh); return; } // right on a point: take it
    if (!list.length) { free(); return; }
    showCands(mesh, fi, list, x, y);
  }

  // ---------- tapping ----------
  const raycaster = new THREE.Raycaster();
  function pick(clientX, clientY) {
    const r = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(meshes.filter((m) => m.visible), false);
    const hit = cut.on ? hits.find((h) => cutPlane.distanceToPoint(h.point) >= -1e-6) : hits[0]; // skip the cut-away part
    return hit ? { hit, ndc, rect: r } : null;
  }
  function snapPoint(res, clientX, clientY) {
    const { hit, rect } = res, mesh = hit.object, P = mesh.geometry.attributes.position.array;
    let best = null, bestD = 28;
    [hit.face.a, hit.face.b, hit.face.c].forEach((vi) => {
      const p = new THREE.Vector3().fromArray(P, 3 * vi);
      const s = p.clone().project(camera);
      const sx = (s.x + 1) / 2 * rect.width + rect.left, sy = (1 - s.y) / 2 * rect.height + rect.top;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d < bestD) { bestD = d; best = p; }
    });
    return best || hit.point.clone();
  }
  function onTap(x, y) {
    if (!meshes.length || cmp) return; // comparing is view-only
    if (active.wire) { wireTap(x, y); return; }
    const res = pick(x, y);
    if (!res) { if (mode !== "dist") { clearSelection(); showHint(); } else if (cands) { clearCands(); clearSelection(); if (picks.length) distReadout(); else showHint(); requestRender(); } return; }
    const mesh = res.hit.object, fi = faceIndexOf(mesh, res.hit.faceIndex);
    if (mode === "part") { selectMesh(mesh); partReadout(mesh); if (drawerOpen()) revealSelected(true); return; }
    if (mode === "pocket") { pocketTap(mesh, fi); return; }
    let f = fi >= 0 ? analyzeFace(mesh, fi) : null;
    if (f && f.type === "cyl") f = holeGroup(mesh, fi, f);
    else if (f && f.type === "curved" && mode === "face") f = analyzeCurved(mesh, fi); // cone, sphere, ring fillet or freeform
    if (mode === "face") { if (f) { highlightFace(mesh, f.faces || fi); currentFace = [mesh, f]; faceReadout(mesh, f); } return; }
    distTap(res, x, y, mesh, fi, f);
  }
  let down = null;
  renderer.domElement.addEventListener("pointerdown", (e) => {
    down = down ? { multi: true } : { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
  });
  renderer.domElement.addEventListener("pointerup", (e) => {
    const d = down; down = null;
    if (!d || d.multi || d.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8 && performance.now() - d.t < 400) onTap(e.clientX, e.clientY);
  });
  renderer.domElement.addEventListener("pointercancel", () => { down = null; });

  document.querySelectorAll(".mode").forEach((b) => b.addEventListener("click", () => {
    mode = b.dataset.mode;
    document.querySelectorAll(".mode").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    clearSelection(); clearMarks(); showHint();
  }));

  $("unitBtn").textContent = unit;
  $("unitBtn").addEventListener("click", () => {
    unit = unit === "mm" ? "in" : "mm"; store.set("unit", unit); $("unitBtn").textContent = unit;
    relabelDims(); requestRender(); // dimension labels follow the unit
    refreshReadout();
    if (stock.on) renderStockBar();
  });
  // re-draw whatever the panel is showing (after a unit or material change)
  function refreshReadout() {
    if (active && active.dxf) dxfReadout(active);
    else if (active && active.wire) { if (picks.length) distReadout(); else showHint(); }
    else if (cmp) compareReadout();
    else if (mode === "dist" && picks.length) distReadout();
    else if (selectedGroup) groupReadout(selectedGroup);
    else if (selected.length) partReadout(selected[0]);
    else if (faceOverlays.length && currentFace) faceReadout(...currentFace);
    else if (faceOverlays.length && currentPocket) pocketReadout(...currentPocket);
    else showHint();
  }

  // ---------- weight estimate ----------
  // Weight = volume of the 3D model x density. Each part uses its own material if one was chosen
  // for it (mesh.userData.mat, kept until reload), otherwise the default material (chosen at the
  // top of the Parts list, remembered on the device). It's an estimate: it assumes solid parts.
  const MATERIALS = [
    ["steel", "Steel", 7.85], ["stainless", "Stainless steel", 8.0], ["aluminium", "Aluminium", 2.7],
    ["cast-iron", "Cast iron", 7.2], ["brass", "Brass", 8.5], ["copper", "Copper", 8.96], ["titanium", "Titanium", 4.43],
    ["abs", "ABS plastic", 1.04], ["pla", "PLA plastic", 1.24], ["nylon", "Nylon", 1.14], ["acetal", "Acetal (POM)", 1.41],
    ["wood", "Wood (pine)", 0.5],
  ];
  let material = store.get("material", "steel");
  if (material !== "custom" && !MATERIALS.some((m) => m[0] === material)) material = "steel";
  let customDensity = parseFloat(store.get("density", "7.85")) || 7.85;
  const density = () => (material === "custom" ? customDensity : MATERIALS.find((m) => m[0] === material)[2]);
  const materialName = () => (material === "custom" ? `${customDensity} g/cm³` : MATERIALS.find((m) => m[0] === material)[1]);
  const matByKey = (k) => MATERIALS.find((m) => m[0] === k);
  const partDensity = (m) => { const o = m.userData.mat; return !o ? density() : o.key === "custom" ? o.density : matByKey(o.key)[2]; };
  const partMatName = (m) => { const o = m.userData.mat; return !o ? null : o.key === "custom" ? `${o.density} g/cm³` : matByKey(o.key)[1]; };
  const gramsOf = (list) => list.reduce((t, m) => t + (meshStats(m).volume / 1000) * partDensity(m), 0); // mm³ -> cm³ -> g
  // what a set of parts is set to: "default" (none set), a material key, or "mixed"
  const matOf = (m) => (m.userData.mat ? m.userData.mat.key + (m.userData.mat.key === "custom" ? ":" + m.userData.mat.density : "") : "default");
  function matState(list) { const s = new Set(list.map(matOf)); return s.size === 1 ? [...s][0] : "mixed"; }
  function fmtMass(g) {
    if (unit === "in") { const lb = g / 453.59237; return lb >= 1 ? lb.toFixed(lb >= 100 ? 1 : 2) + " lb" : (lb * 16).toFixed(2) + " oz"; }
    return g >= 1000 ? (g / 1000).toFixed(g >= 100000 ? 1 : 2) + " kg" : g.toFixed(g >= 100 ? 0 : 1) + " g";
  }
  const matOptions = (sel) => MATERIALS.map(([k, n, d]) => `<option value="${k}"${k === sel ? " selected" : ""}>${n} · ${d} g/cm³</option>`).join("")
    + `<option value="custom"${sel === "custom" ? " selected" : ""}>Custom density…</option>`;
  // weight line for one part or a group: total weight + a box that sets the material of those parts
  function weightRow(list, total) {
    const st = matState(list), key = st.split(":")[0];
    const opts = `<option value="default"${st === "default" ? " selected" : ""}>Default (${esc(materialName())})</option>`
      + (st === "mixed" ? `<option value="mixed" selected disabled>Mixed materials</option>` : "") + matOptions(key);
    const dens = key === "custom" ? parseFloat(st.split(":")[1]) || customDensity : null;
    const what = total ? `all ${list.length} parts` : "this part";
    return `<div class="weight"><span>${total ? "Total ≈ " : "≈ "}<b>${fmtMass(gramsOf(list))}</b></span>
      <select data-material aria-label="Material for ${what}" title="Material for ${what}">${opts}</select>
      ${dens ? `<label class="dens"><input data-density type="number" inputmode="decimal" min="0.01" step="0.01" value="${dens}" aria-label="Density for ${what}"> g/cm³</label>` : ""}</div>`;
  }
  readout.addEventListener("change", (e) => {
    const targets = selected; // the part, or all parts of the selected group
    if (e.target.matches("[data-material]")) {
      const v = e.target.value;
      targets.forEach((m) => { m.userData.mat = v === "default" ? null : v === "custom" ? { key: "custom", density: m.userData.mat?.density || customDensity } : { key: v }; });
      refreshReadout(); updateMatTags();
      if (v === "custom") readout.querySelector("[data-density]")?.focus();
    } else if (e.target.matches("[data-density]")) {
      const v = parseFloat(e.target.value);
      if (v > 0) targets.forEach((m) => { m.userData.mat = { key: "custom", density: v }; });
      refreshReadout(); updateMatTags();
    }
  });
  // default material: top of the Parts list
  function syncDefaultMat() {
    $("defMat").innerHTML = matOptions(material);
    $("defDensity").hidden = material !== "custom"; $("defDensity").value = customDensity;
  }
  $("defMat").addEventListener("change", (e) => {
    material = e.target.value; store.set("material", material); syncDefaultMat(); refreshReadout();
    if (material === "custom") $("defDensity").focus();
  });
  $("defDensity").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    if (v > 0) { customDensity = v; store.set("density", String(v)); }
    syncDefaultMat(); refreshReadout();
  });
  syncDefaultMat();
  // small material tag on rows whose parts have their own material
  function updateMatTags() {
    if (!active) return;
    active.tree.querySelectorAll(".row").forEach((row) => {
      const list = row.dataset.ids.split(",").map((i) => meshes[+i]), st = matState(list);
      const tag = st === "default" ? "" : st === "mixed" ? (list.some((m) => m.userData.mat) ? "mixed" : "") : partMatName(list[0]);
      const el = row.querySelector(".mt"); if (el.textContent !== tag) el.textContent = tag;
    });
  }

  // ---------- parts tree ----------
  function meshesUnder(node) {
    const out = [...node.meshes];
    node.children.forEach((c) => out.push(...meshesUnder(c)));
    return out;
  }
  function makeRow(name, ids, depth, isAsm, meshIdx) {
    const row = document.createElement(isAsm ? "summary" : "div");
    row.className = "row" + (isAsm ? " asm" : "");
    row.style.paddingLeft = (8 + depth * 14) + "px";
    row.dataset.ids = ids.join(",");
    if (meshIdx !== undefined) row.dataset.mesh = meshIdx;
    row.innerHTML = `<span class="caret">${isAsm ? "▶" : ""}</span><input type="checkbox" checked aria-label="Show ${esc(name)}"><span class="nm">${esc(name)}</span><span class="mt"></span>${isAsm ? `<span class="ct">${ids.length}</span>` : ""}<button type="button">Isolate</button>`;
    return row;
  }
  function buildTree(root, tree) {
    let top = root;
    while (top && !top.meshes.length && top.children.length === 1 && !top.name) top = top.children[0];
    const add = (node, depth, parent) => {
      const ids = meshesUnder(node);
      if (!ids.length) return;
      const leaf = !node.children.length && node.meshes.length === 1;
      if (leaf) {
        const mi = node.meshes[0];
        parent.appendChild(makeRow(node.name || meshes[mi].userData.name, ids, depth, false, mi));
        if (node.name) meshes[mi].userData.name = node.name;
        return;
      }
      // CAD exporters often name a plain bag of solids "COMPOUND" or "SOLID"; show it as "Bodies" and open it
      const generic = /^(compound|compsolid|solid|shell)$/i.test((node.name || "").trim());
      const det = document.createElement("details");
      det.open = depth < 1 || generic;
      det.appendChild(makeRow(generic ? "Bodies" : node.name || "Assembly", ids, depth, true));
      const leaves = [];
      node.children.forEach((c) => {
        if (!c.children.length && c.meshes.length === 1) {
          if (c.name) meshes[c.meshes[0]].userData.name = c.name;
          leaves.push(c.meshes[0]);
        } else add(c, depth + 1, det);
      });
      leaves.push(...node.meshes);
      addLeaves(leaves, depth + 1, det);
      parent.appendChild(det);
    };
    // list single parts, putting identical copies together under one collapsible row
    const addLeaves = (list, depth, parent) => {
      const groups = new Map();
      list.forEach((mi) => { const k = sigOf(meshes[mi]); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(mi); });
      // groups first (largest first), then single bodies in file order
      const ordered = [...groups.values()].sort((a, b) => (b.length > 1) - (a.length > 1) || (b.length > 1 ? b.length - a.length : 0));
      ordered.forEach((g) => {
        if (g.length < 2) { parent.appendChild(makeRow(meshes[g[0]].userData.name, g, depth, false, g[0])); return; }
        const names = new Set(g.map((i) => meshes[i].userData.name));
        const nm = names.size === 1 ? [...names][0] : dimsLabel(g[0]);
        const det = document.createElement("details");
        const row = makeRow(nm, g, depth, true);
        row.classList.add("grp");
        if (names.size !== 1) row.dataset.dims = g[0]; // label is a size, so it follows the unit setting
        row.querySelector(".ct").textContent = "×" + g.length;
        det.appendChild(row);
        g.forEach((mi) => det.appendChild(makeRow(meshes[mi].userData.name, [mi], depth + 1, false, mi)));
        parent.appendChild(det);
      });
    };
    if (top) add(top, 0, tree);
    if (!tree.children.length) tree.innerHTML = `<div class="hint" style="padding:14px">No parts in this file.</div>`;
  }
  // e.g. "120 × 40.5 × 6.0 mm" or "4.72 × 1.59 × 0.24 in", largest first
  function dimsLabel(mi) {
    const big = unit === "in" ? 10 : 100;
    return meshes[mi].geometry.boundingBox.getSize(new THREE.Vector3()).toArray()
      .map((v) => (unit === "in" ? v / 25.4 : v)).sort((a, b) => b - a)
      .map((v) => v.toFixed(v >= big ? (unit === "in" ? 1 : 0) : (unit === "in" ? 2 : 1))).join(" × ") + " " + unit;
  }
  function relabelDims() {
    document.querySelectorAll(".tree .row[data-dims]").forEach((row) => {
      const nm = dimsLabel(+row.dataset.dims), el = row.querySelector(".nm");
      if (selectedGroup && selectedGroup.name === el.textContent) selectedGroup.name = nm;
      el.textContent = nm;
      row.querySelector("input").setAttribute("aria-label", `Show ${nm}`);
    });
  }
  function syncChecks() {
    document.querySelectorAll(".tree .row").forEach((row) => {
      const ids = row.dataset.ids.split(",").map(Number);
      const vis = ids.filter((i) => meshes[i].visible).length;
      const cb = row.querySelector("input");
      cb.checked = vis === ids.length; cb.indeterminate = vis > 0 && vis < ids.length;
    });
    if (cmp) compareReadout(); // shown parts changed
    else if (active && active.wire && !picks.length) wireReadout(active); // its size changed
  }
  function setVisible(ids, on) {
    ids.forEach((i) => { meshes[i].visible = on; });
    if (selected.some((m) => !m.visible)) { clearSelection(); showHint(); }
    syncChecks(); requestRender();
  }
  $("tree").addEventListener("click", (e) => {
    if (active && active.dxf) { layerClick(e); return; }
    const row = e.target.closest(".row"); if (!row) return;
    const ids = row.dataset.ids.split(",").map(Number);
    if (e.target.matches("input")) { e.stopPropagation(); setVisible(ids, e.target.checked); return; }
    if (e.target.matches("button")) {
      e.preventDefault();
      meshes.forEach((m, i) => { m.visible = ids.includes(i); });
      syncChecks(); frame(); closeDrawer(); return;
    }
    if (cmp || active.wire) return; // comparing is view-only; a wireframe's rows are layers
    if (row.tagName === "SUMMARY") {
      if (mode !== "part") document.querySelector('.mode[data-mode="part"]').click();
      selectGroup(ids, row.querySelector(".nm").textContent, row);
      return; // the summary still opens/closes its list
    }
    if (row.dataset.mesh !== undefined) {
      const m = meshes[+row.dataset.mesh];
      if (!m.visible) setVisible([+row.dataset.mesh], true);
      if (mode !== "part") document.querySelector('.mode[data-mode="part"]').click();
      selectMesh(m); partReadout(m);
    }
  });
  $("showAll").addEventListener("click", () => {
    if (active && active.dxf) { showLayers(active, () => true); dxfFit(active); return; }
    setVisible(meshes.map((_, i) => i), true); frame();
  });
  $("hideAll").addEventListener("click", () => {
    if (active && active.dxf) { showLayers(active, () => false); return; }
    setVisible(meshes.map((_, i) => i), false);
  });
  // Show the selected part's row in the parts list: open the folded lists it sits in and
  // scroll it to the middle. Used when the part was picked outside the list (3D view, links).
  const drawerOpen = () => $("drawer").classList.contains("open");
  function revealSelected(smooth) {
    const row = $("tree").querySelector(".row.sel"); if (!row) return;
    // a group's own row is its <summary>; only open the lists around it, not the group itself
    let d = (row.tagName === "SUMMARY" ? row.parentElement.parentElement : row.parentElement).closest("details");
    for (; d; d = d.parentElement.closest("details")) d.open = true;
    const tree = $("tree"), r = row.getBoundingClientRect(), t = tree.getBoundingClientRect();
    tree.scrollTo({ top: tree.scrollTop + (r.top - t.top) - (t.height - r.height) / 2, behavior: smooth ? "smooth" : "auto" });
  }
  const openDrawer = () => { $("drawer").classList.add("open"); $("scrim").hidden = false; revealSelected(false); };
  const closeDrawer = () => { $("drawer").classList.remove("open"); $("scrim").hidden = true; };
  $("partsBtn").addEventListener("click", openDrawer);
  $("closeDrawer").addEventListener("click", closeDrawer);
  $("scrim").addEventListener("click", closeDrawer);

  // ---------- loading files ----------
  // The CAD engine runs in a Web Worker (worker.js) so the page keeps responding while a file
  // is read. The worker is started from a blob: URL so it inherits this page's Content
  // Security Policy. After each file it is replaced by a fresh one, which frees its memory.
  const BASE = new URL(".", location.href).href;
  let workerUrl = null, enginePromise = null, job = null, mainOcct = null;
  function startEngine() {
    workerUrl ||= fetch("worker.js").then((r) => { if (!r.ok) throw new Error(`worker.js: HTTP ${r.status}`); return r.text(); })
      .then((src) => URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
    return workerUrl.then((url) => new Promise((resolve, reject) => {
      const w = new Worker(url);
      w.onmessage = (e) => { if (e.data.ready) resolve(w); else { w.terminate(); reject(new Error(e.data.initError)); } };
      w.onerror = (e) => { e.preventDefault(); w.terminate(); reject(new Error(e.message || "The CAD engine didn't start.")); };
      w.postMessage({ init: BASE });
    }));
  }
  const engine = () => (enginePromise ||= startEngine());
  function freshEngine() {
    const old = enginePromise; enginePromise = null;
    if (old) old.then((w) => w.terminate(), () => {});
    engine().catch(() => {});
  }
  async function parse(ext, buf, params) {
    let w;
    try { w = await engine(); } catch (err) {
      // no worker support: read on the main thread as before (the page pauses while it reads)
      console.warn("CAD worker unavailable, reading on the main thread.", err);
      if (MeshFiles.EXTS.includes(ext)) { await nextPaint(); return MeshFiles.read(ext, buf); }
      const occt = await (mainOcct ||= occtimportjs({ locateFile: (p) => p }));
      await nextPaint();
      const data = new Uint8Array(buf);
      return ext === "stp" || ext === "step" ? occt.ReadStepFile(data, params)
        : ext === "igs" || ext === "iges" ? occt.ReadIgesFile(data, params) : occt.ReadBrepFile(data, params);
    }
    return new Promise((resolve, reject) => {
      job = { w, reject };
      w.onmessage = (e) => { job = null; e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.res); };
      w.onerror = (e) => { e.preventDefault(); job = null; reject(new Error("The CAD engine stopped. The file may be too large for this device.")); };
      w.postMessage({ ext, buf, params }, [buf]);
    });
  }
  function cancelLoad() {
    if (dxfJob) { const j = dxfJob; dxfJob = null; j.reject(Object.assign(new Error("Cancelled"), { cancelled: true })); return true; }
    if (nxJob) { const j = nxJob; nxJob = null; j.reject(Object.assign(new Error("Cancelled"), { cancelled: true })); return true; }
    if (!job) return false;
    const j = job; job = null;
    enginePromise = null; j.w.terminate(); engine().catch(() => {});
    j.reject(Object.assign(new Error("Cancelled"), { cancelled: true }));
    return true;
  }

  function busy(text) { $("overlayText").innerHTML = text; overlay.hidden = false; }
  function done() { overlay.hidden = true; }
  const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  // ---------- Siemens NX parts (.prt) ----------
  // An NX part is turned into STEP on this device, then read like any STEP file. The browser uses
  // vendor/nx/nx2step.wasm (cadmpeg's NX reader and STEP writer, built by tools/nx-bundle) in a
  // worker, loaded with the first .prt; the desktop app converts with its own copy of cadmpeg.
  // Creo parts share the extension but can't be read.
  let nxWorkerUrl = null, nxWorker = null, nxJob = null;
  async function convertPrt(buf, file, of) {
    const card = (what, hint) => busy(`<div class="spin"></div><div>${what} ${of}<b>${esc(file.name)}</b>…</div><div class="hint">${hint}</div><button class="btn" type="button" data-cancel>Cancel</button>`);
    const converting = () => card("Converting NX part", `${(file.size / 1048576).toFixed(1)} MB. The part is turned into STEP on this device first.`);
    const cancelled = new Promise((_, reject) => { nxJob = { reject }; });
    cancelled.catch(() => {});
    let r;
    if (window.desktop && window.desktop.convertPrt) {
      // the desktop app runs its own cadmpeg (desktop/main.js); its messages are already complete
      converting();
      try { r = await Promise.race([cancelled, window.desktop.convertPrt(buf, file.name)]); } finally { nxJob = null; }
      if (r.error) throw new Error(r.error);
      return { step: r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength), incomplete: !!r.incomplete };
    }
    // in the browser: nx2step.wasm in a worker
    {
      if (!nxWorker) card("Loading the NX converter for", "About 6 MB, downloaded once. Your part stays on this device.");
      nxWorkerUrl ||= fetch("vendor/nx/nx-worker.js").then((x) => { if (!x.ok) throw new Error(`nx-worker.js: HTTP ${x.status}`); return x.text(); })
        .then((t) => URL.createObjectURL(new Blob([t], { type: "text/javascript" })))
        .catch((err) => { nxWorkerUrl = null; throw err; });
      nxWorker ||= new Worker(await nxWorkerUrl);
      const w = nxWorker;
      if (w.ready) converting();
      try {
        r = await new Promise((resolve, reject) => {
          cancelled.catch(reject);
          w.onmessage = (e) => { if (e.data.stage === "converting") converting(); else resolve(e.data); };
          w.onerror = (e) => { e.preventDefault(); reject(new Error("The NX converter stopped. The part may be too large for this device.")); };
          w.postMessage({ wasm: new URL("vendor/nx/nx2step.wasm", BASE).href, buf }, [buf]); // absolute: the worker runs from a blob: URL
        });
        w.ready = true;
      } catch (err) {
        w.terminate(); if (nxWorker === w) nxWorker = null; // a cancelled or crashed conversion: start fresh next time
        throw err;
      } finally { nxJob = null; }
      if (r.error && !r.notNx) { w.terminate(); if (nxWorker === w) nxWorker = null; } // memory of a failed run goes with it
      if (r.step) r.step = nameStepPart(r.step, file.name);
    }
    if (r.error) throw new Error(r.notNx || /Creo/.test(r.error)
      ? `${r.error.replace(/\.?$/, ".")} Only Siemens NX parts can be opened; export other parts as STEP and open that.`
      : `The NX part couldn't be converted (${r.error.replace(/\.$/, "")}). Export it from NX as STEP and open that.`);
    return { step: r.step, incomplete: !!r.incomplete };
  }
  // Save as STEP (stepBtn): the converted file of the open NX part, made on this device. A download
  // link in the browser; the desktop app shows its usual Save dialog for it.
  $("stepBtn").addEventListener("click", () => {
    if (!active || !active.step) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([active.step], { type: "application/step" }));
    a.download = active.name.replace(/\.prt$/i, "") + ".step";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  });
  // cadmpeg names the part "cadmpeg_model"; use the file name (a STEP string: ASCII, ' doubled)
  function nameStepPart(buf, fileName) {
    const label = fileName.replace(/\.prt$/i, "").replace(/[^\x20-\x7e]/g, "_").replace(/'/g, "''").slice(0, 200);
    const u8 = new Uint8Array(buf);
    let text = ""; for (let i = 0; i < u8.length; i += 65536) text += String.fromCharCode.apply(null, u8.subarray(i, i + 65536));
    text = text.replaceAll("'cadmpeg_model'", `'${label}'`);
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 255;
    return out.buffer;
  }

  // ---------- DXF drawings ----------
  // A .dxf opens as a 2D drawing in its own tab, drawn by dxf-viewer (vendor/dxf/, built by
  // tools/dxf-bundle), which is only loaded once the first DXF is opened. Like the CAD engine it
  // reads the file in a worker started from a blob: URL, so the worker follows this page's CSP.
  // Each drawing has its own canvas over the 3D one. The drawer lists its layers, FIT fits the
  // drawing, and two taps measure the straight distance between them.
  // $INSUNITS codes -> [name, mm per unit]. Not set (0) or unusual: sizes stay in drawing units.
  const DXF_UNITS = { 1: ["in", 25.4], 2: ["ft", 304.8], 4: ["mm", 1], 5: ["cm", 10], 6: ["m", 1000], 8: ["µin", 25.4e-6], 9: ["mil", 0.0254], 10: ["yd", 914.4], 13: ["µm", 0.001], 14: ["dm", 100] };
  let dxfLib = null, dxfWorkerUrl = null, dxfJob = null;
  const loadScript = (src) => new Promise((resolve, reject) => {
    const s = document.createElement("script"); s.src = src;
    s.onload = resolve; s.onerror = () => { s.remove(); reject(new Error(`${src} didn't load.`)); };
    document.head.append(s);
  });
  function dxfReady() {
    dxfLib ||= loadScript("vendor/dxf/dxf-viewer.js").then(() => window.DxfLib).catch((err) => { dxfLib = null; throw err; });
    dxfWorkerUrl ||= fetch("vendor/dxf/dxf-worker.js").then((r) => { if (!r.ok) throw new Error(`dxf-worker.js: HTTP ${r.status}`); return r.text(); })
      .then((src) => URL.createObjectURL(new Blob([src], { type: "text/javascript" })))
      .catch((err) => { dxfWorkerUrl = null; throw err; });
    return Promise.all([dxfLib, dxfWorkerUrl]);
  }
  const viewportColor = () => getComputedStyle(document.documentElement).getPropertyValue("--viewport").trim() || "#dde3e9";

  async function openDxf(file) {
    // The header sits at the top of the file; its $INSUNITS says what one drawing unit is.
    const head = await file.slice(0, 256 * 1024).text();
    if (head.startsWith("AutoCAD Binary DXF")) throw new Error("This is a binary DXF, which can't be read here. Save it as an ASCII DXF and open that.");
    const um = /\$INSUNITS\s*\r?\n\s*70\s*\r?\n\s*(\d+)/.exec(head);
    const wire = await readWire(file); // has height: 3D wireframe instead of a flat drawing
    if (wire) return wireDoc(wire, file);
    const [{ DxfViewer, Color }, workerUrl] = await dxfReady();
    // Shown (under the loading card) while it loads, so the drawing is fitted to the real view size.
    // dxf-viewer restyles the element it is given (position: relative), so it gets an inner one
    const el = document.createElement("div"); el.className = "dxfview";
    const host = document.createElement("div"); host.className = "dxfhost"; el.append(host);
    renderer.domElement.after(el);
    const viewer = new DxfViewer(host, { autoResize: true, clearColor: new Color(viewportColor()), colorCorrection: true });
    const doc = { dxf: true, name: file.name, size: file.size, el, viewer, units: (um && DXF_UNITS[+um[1]]) || null,
      tree: document.createElement("div"), layers: [], picks: [], notes: [],
      mem: file.size * 4 }; // rough: the drawing's geometry kept by the page and on the graphics chip
    viewer.Subscribe("message", (e) => { if (e.detail && e.detail.level !== "info") doc.notes.push(e.detail.message); });
    const url = URL.createObjectURL(file);
    try {
      const cancelled = new Promise((_, reject) => { dxfJob = { reject }; });
      await Promise.race([cancelled, viewer.Load({
        url, fonts: [new URL("vendor/dxf/DejaVuSans.ttf", BASE).href], // absolute: the worker runs from a blob: URL
        workerFactory: () => new Worker(workerUrl),
      })]);
      if (!viewer.GetBounds()) throw Object.assign(new Error("The file opened but has no drawing in it."), { friendly: true });
    } catch (err) {
      disposeDxf(doc);
      if (err && (err.cancelled || err.friendly)) throw err;
      throw new Error(`The drawing couldn't be read (${String((err && err.message) || err).replace(/^Error:\s*/, "")}).`);
    } finally { dxfJob = null; URL.revokeObjectURL(url); }
    el.hidden = true;
    buildLayers(doc);
    doc.marks = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    doc.marks.setAttribute("class", "dxfmarks"); doc.marks.setAttribute("aria-hidden", "true");
    el.append(doc.marks);
    viewer.Subscribe("viewChanged", () => drawDxfMarks(doc));
    viewer.Subscribe("resized", () => drawDxfMarks(doc));
    // a short tap (not a drag or pinch) places a measuring point
    const cv = viewer.GetCanvas(); let down = null;
    cv.addEventListener("pointerdown", (e) => { down = down ? { multi: true } : { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId }; });
    cv.addEventListener("pointerup", (e) => {
      const d = down; down = null;
      if (!d || d.multi || d.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8 && performance.now() - d.t < 400) {
        const r = cv.getBoundingClientRect(), p = viewer.CanvasToSceneCoord(e.clientX - r.left, e.clientY - r.top);
        setDxfPicks(doc, doc.picks.length >= 2 ? [p] : [...doc.picks, p]);
      }
    });
    cv.addEventListener("pointercancel", () => { down = null; });
    return doc;
  }
  function disposeDxf(doc) {
    if (doc.wire) { doc.meshes.forEach((m) => { m.geometry.dispose(); m.material.dispose(); }); return; }
    const r = doc.viewer.HasRenderer() ? doc.viewer.GetRenderer() : null;
    try { doc.viewer.Destroy(); } catch (err) { console.warn(err); }
    if (r) r.forceContextLoss(); // give the WebGL context back now; browsers allow only a few
    doc.el.remove();
  }
  // Which controls show (index.html): body.dxf for 2D drawings, body.wire for 3D wireframes.
  // On <body> because the drawer sits outside .app.
  function setDocMode(doc) {
    const layers = !!doc && (doc.dxf || doc.wire);
    document.body.classList.toggle("dxf", !!doc && !!doc.dxf);
    document.body.classList.toggle("wire", !!doc && !!doc.wire);
    $("drawerTitle").textContent = $("partsLbl").textContent = layers ? "Layers" : "Parts";
    $("partsBtn").setAttribute("aria-label", layers ? "Show layers list" : "Show parts list");
    $("stepBtn").hidden = !(doc && doc.step); // only tabs converted from an NX .prt
  }
  // ---------- 3D DXF wireframes ----------
  // A DXF whose geometry has height (a 3D wireframe, 3D faces, circles tilted out of the XY
  // plane) would look wrong flat, e.g. a pyramid becomes a square with a cross. The wire worker
  // (vendor/dxf/dxf-wire-worker.js, tools/dxf-bundle/wire.js) checks for height and, when there is
  // some, turns the drawing into line segments in mm. Those open in the 3D view instead: one
  // LineSegments per layer and colour, listed by layer in the drawer. Views, FIT and DIM work as
  // for models; taps measure point to point, snapping to line ends. Text and hatches are not drawn.
  let dxfWireUrl = null;
  async function readWire(file) { // null: the drawing is flat (or the 3D reader failed), show it in 2D
    let url;
    try {
      url = await (dxfWireUrl ||= fetch("vendor/dxf/dxf-wire-worker.js").then((r) => { if (!r.ok) throw new Error(`dxf-wire-worker.js: HTTP ${r.status}`); return r.text(); })
        .then((src) => URL.createObjectURL(new Blob([src], { type: "text/javascript" })))
        .catch((err) => { dxfWireUrl = null; throw err; }));
    } catch (err) { console.warn("3D DXF reader unavailable, showing the drawing flat.", err); return null; }
    const buf = await file.arrayBuffer(), w = new Worker(url);
    try {
      const res = await new Promise((resolve, reject) => {
        dxfJob = { reject };
        w.onmessage = (e) => (e.data.error ? reject(new Error(e.data.error)) : resolve(e.data));
        w.onerror = (e) => { e.preventDefault(); reject(new Error("The 3D DXF reader stopped.")); };
        w.postMessage({ buf }, [buf]);
      });
      return res.flat ? null : res;
    } catch (err) {
      if (err.cancelled) throw err;
      console.warn("Couldn't read the DXF as 3D, showing it flat.", err);
      return null;
    } finally { dxfJob = null; w.terminate(); }
  }
  // Colour 7 (white/black in CAD) follows the theme's text colour; colours too close to the
  // background are mixed halfway towards it so they stay visible.
  const isInk = (rgb) => rgb == null || rgb === 0xffffff || rgb === 0;
  function wireColor(rgb) {
    const fg = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue("--fg").trim() || "#16202a");
    if (isInk(rgb)) return fg;
    const c = new THREE.Color(rgb), bg = new THREE.Color(viewportColor());
    const lum = (k) => 0.2126 * k.r + 0.7152 * k.g + 0.0722 * k.b;
    const a = lum(c) + 0.05, b = lum(bg) + 0.05;
    return Math.max(a, b) / Math.min(a, b) < 1.6 ? c.lerp(fg, 0.5) : c;
  }
  function wireDoc(res, file) {
    const doc = { wire: true, name: file.name, size: file.size, group: new THREE.Group(), meshes: [],
      tree: document.createElement("div"), treeBuilt: true, view: null,
      units: res.units, skipped: res.skipped, segments: res.segments, layerCount: res.layers.length, mem: 0 };
    const shown = new Map(res.layers.map((l) => [l.name, l.visible])); // layers switched off in the file start hidden
    res.parts.forEach((p, i) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(p.positions, 3));
      g.computeBoundingBox(); g.computeBoundingSphere();
      const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: wireColor(p.color) }));
      m.userData = { index: i, name: p.layer, rgb: p.color };
      m.visible = shown.get(p.layer) !== false;
      doc.group.add(m); doc.meshes.push(m);
      doc.mem += 2 * p.positions.byteLength; // kept by the page, and again on the graphics chip
    });
    if (!doc.meshes.length) throw Object.assign(new Error("The file opened but has no lines in it."), { friendly: true });
    res.layers.forEach((l) => { // one row per layer: show / hide / Isolate, like a part
      const ids = doc.meshes.filter((m) => m.userData.name === l.name).map((m) => m.userData.index);
      const row = makeRow(l.name, ids, 0, false), sw = document.createElement("span"), rgb = doc.meshes[ids[0]].userData.rgb;
      sw.className = "sw"; sw.style.background = isInk(rgb) ? "var(--fg)" : "#" + rgb.toString(16).padStart(6, "0");
      row.querySelector("input").after(sw);
      doc.tree.appendChild(row);
    });
    return doc;
  }
  // A tap measures: it snaps to the nearest line end within reach, otherwise to the nearest point
  // on a line under the finger. Two taps give the distance (distReadout).
  function wireTap(x, y) {
    const r = renderer.domElement.getBoundingClientRect(), v = new THREE.Vector3();
    let best = null, bestD = 22;
    meshes.forEach((m) => {
      if (!m.visible) return;
      const P = m.geometry.attributes.position.array;
      for (let i = 0; i < P.length; i += 3) {
        v.set(P[i], P[i + 1], P[i + 2]).project(camera);
        if (v.z > 1) continue; // behind the camera
        const d = Math.hypot(((v.x + 1) / 2) * r.width + r.left - x, ((1 - v.y) / 2) * r.height + r.top - y);
        if (d < bestD) { bestD = d; best = new THREE.Vector3(P[i], P[i + 1], P[i + 2]); }
      }
    });
    if (!best) {
      raycaster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
      const perPx = (2 * camera.position.distanceTo(controls.target) * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / r.height;
      raycaster.params.Line.threshold = 10 * perPx; // about 10 px either side of a line
      const hit = raycaster.intersectObjects(meshes.filter((m) => m.visible), false)[0];
      raycaster.params.Line.threshold = 1;
      if (hit) {
        const P = hit.object.geometry.attributes.position.array, i = hit.index; // segment i .. i+1
        best = new THREE.Vector3();
        raycaster.ray.distanceSqToSegment(new THREE.Vector3().fromArray(P, 3 * i), new THREE.Vector3().fromArray(P, 3 * i + 3), null, best);
      }
    }
    if (!best) return;
    if (picks.length >= 2) clearMarks();
    picks.push({ point: best, face: null });
    addDot(best);
    if (picks.length === 2) { addLine(picks[0].point, picks[1].point); labelPos = picks[0].point.clone().add(picks[1].point).multiplyScalar(0.5); label3d.hidden = false; }
    distReadout(); requestRender();
  }
  function wireReadout(doc) {
    const box = visibleBox(meshes), s = box.isEmpty() ? null : box.getSize(new THREE.Vector3());
    const skipped = Object.entries(doc.skipped).map(([t, n]) => `${n} × ${t}`).join(", ");
    setReadout(`${head("3D drawing", doc.name)}
      <div class="big">${s ? `${sizeStr(s)} <small>${unit}</small>` : "No layers shown"}</div>
      <div class="hint">Tap two points to measure; they snap to line ends. Drag to turn, pinch to zoom.</div>
      <dl class="kv"><dt>Line segments</dt><dd>${doc.segments.toLocaleString()}</dd><dt>Layers</dt><dd>${doc.layerCount}</dd>
      <dt>Drawing units</dt><dd>${doc.units || "not set in the file, read as mm"}</dd>
      ${skipped ? `<dt>Not drawn</dt><dd>${esc(skipped)}</dd>` : ""}</dl>`);
  }

  function dxfFit(doc) {
    const b = doc.viewer.GetBounds(), o = doc.viewer.GetOrigin(); if (!b) return;
    doc.viewer.FitView(b.minX - o.x, b.maxX - o.x, b.minY - o.y, b.maxY - o.y);
    drawDxfMarks(doc); // FitView doesn't send viewChanged
  }

  // layers, in the drawer
  function buildLayers(doc) {
    doc.layers = doc.viewer.GetLayers(true).sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { numeric: true }));
    doc.tree.innerHTML = !doc.layers.length ? `<div class="hint" style="padding: 12px 14px">This drawing has no layers.</div>`
      : doc.layers.map((l) => `<div class="row" style="padding-left: 8px" data-layer="${esc(l.name)}"><span class="caret"></span><input type="checkbox"${l.visible ? " checked" : ""} aria-label="Show layer ${esc(l.displayName)}"><span class="sw" style="background: #${l.color.toString(16).padStart(6, "0")}"></span><span class="nm">${esc(l.displayName)}</span><button type="button" data-only>Only</button></div>`).join("");
  }
  function showLayers(doc, test) {
    doc.tree.querySelectorAll("[data-layer]").forEach((row) => {
      const on = test(row.dataset.layer);
      row.querySelector("input").checked = on; doc.viewer.ShowLayer(row.dataset.layer, on);
    });
  }
  function layerClick(e) {
    const row = e.target.closest("[data-layer]"); if (!row) return;
    const name = row.dataset.layer, cb = row.querySelector("input");
    if (e.target.closest("[data-only]")) { showLayers(active, (n) => n === name); closeDrawer(); return; }
    if (e.target !== cb) cb.checked = !cb.checked; // tapping the row toggles it too
    active.viewer.ShowLayer(name, cb.checked);
  }

  // measuring: points are kept in scene coordinates; GetOrigin() turns them into drawing coordinates
  function setDxfPicks(doc, picks) { doc.picks = picks; drawDxfMarks(doc); dxfReadout(doc); }
  function drawDxfMarks(doc) {
    if (!doc.marks) return;
    const q = doc.picks.map((p) => doc.viewer.SceneToCanvasCoord(p.x, p.y)), f = (v) => v.toFixed(1);
    doc.marks.innerHTML = (q.length === 2 ? `<line x1="${f(q[0].x)}" y1="${f(q[0].y)}" x2="${f(q[1].x)}" y2="${f(q[1].y)}"/>` : "")
      + q.map((p) => `<circle cx="${f(p.x)}" cy="${f(p.y)}" r="5"/>`).join("");
  }
  // lengths: in mm/in (the unit button) when the file says its units, otherwise as drawing units
  const dxfNum = (doc, v) => (doc.units ? num(v * doc.units[1]) : v.toFixed(3));
  const dxfUnit = (doc) => (doc.units ? unit : "units");
  const dxfLen = (doc, v) => `${dxfNum(doc, v)} <small>${dxfUnit(doc)}</small>`;
  function dxfReadout(doc) {
    const o = doc.viewer.GetOrigin(), at = (p) => `${dxfNum(doc, p.x + o.x)}, ${dxfNum(doc, p.y + o.y)}`;
    const units = `<dt>Drawing units</dt><dd>${doc.units ? doc.units[0] : "not set in the file"}</dd>`;
    if (doc.picks.length === 2) {
      const [a, b] = doc.picks, dx = b.x - a.x, dy = b.y - a.y;
      setReadout(`${head("Distance", doc.name)}
        <div class="big">${dxfLen(doc, Math.hypot(dx, dy))}</div>
        <dl class="kv"><dt>ΔX</dt><dd>${dxfNum(doc, Math.abs(dx))}</dd><dt>ΔY</dt><dd>${dxfNum(doc, Math.abs(dy))}</dd>
        <dt>Angle</dt><dd>${((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(2)}°</dd>
        <dt>From</dt><dd>${at(a)}</dd><dt>To</dt><dd>${at(b)}</dd>${units}</dl>`);
    } else if (doc.picks.length === 1) {
      setReadout(`${head("Distance", doc.name)}<div class="hint">Tap a second point. Points don't snap, so zoom in for accuracy.</div>
        <dl class="kv"><dt>Point</dt><dd>${at(doc.picks[0])}</dd>${units}</dl>`);
    } else {
      const b = doc.viewer.GetBounds(), w = b.maxX - b.minX, h = b.maxY - b.minY;
      setReadout(`${head("Drawing", doc.name)}
        <div class="big">${dxfNum(doc, w)} × ${dxfNum(doc, h)} <small>${dxfUnit(doc)}</small></div>
        <div class="hint">Tap two points to measure between them. Drag to pan, pinch or scroll to zoom.</div>
        <dl class="kv"><dt>Extents</dt><dd>${dxfNum(doc, b.minX)}, ${dxfNum(doc, b.minY)} to ${dxfNum(doc, b.maxX)}, ${dxfNum(doc, b.maxY)}</dd>
        <dt>Layers</dt><dd>${doc.layers.length}</dd>${units}
        ${doc.notes.map((n) => `<dt>Note</dt><dd>${esc(n)}</dd>`).join("")}</dl>`);
    }
  }

  // Files are read one after another; each one that opens becomes a tab. Cancel stops the
  // rest of the batch and keeps the files already opened.
  // Siemens NX .prt files are converted to STEP first (convertPrt, NX parts section), then open like any other.
  const EXTS = ["stp", "step", "igs", "iges", "brep", "brp", ...MeshFiles.EXTS, "dxf", "prt"];   // meshes: mesh.js, drawings: openDxf()
  const PARAMS = { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.0008, angularDeflection: 0.35 };
  let loadSeq = 0, batch = null;
  async function loadFiles(files) {
    if (!files.length) return;
    if (batch) batch.cancelled = true;
    cancelLoad(); // new files replace a batch still being read
    const my = ++loadSeq, b = (batch = { cancelled: false });
    const opened = [], failed = [], partial = [], n = files.length;
    for (let k = 0; k < n && !b.cancelled; k++) {
      const f = files[k], ext = f.name.toLowerCase().split(".").pop();
      const already = docs.find((d) => d.name === f.name && d.size === f.size);
      if (already) { opened.push(already); continue; }
      if (!EXTS.includes(ext)) {
        failed.push({ name: f.name, title: `${esc(f.name)} isn't a file this viewer opens.`, detail: "Pick a STEP file (.stp, .step). IGES and BREP work too, meshes (STL, OBJ, 3MF, glTF / GLB) and DXF drawings.", short: "not a model or drawing file" });
        continue;
      }
      busy(`<div class="spin"></div><div>Reading ${n > 1 ? `${k + 1} of ${n}: ` : ""}<b>${esc(f.name)}</b>…</div><div class="hint">${(f.size / 1048576).toFixed(1)} MB. Large assemblies can take a minute on a phone.</div><button class="btn" type="button" data-cancel>Cancel</button>`);
      await nextPaint();
      try {
        if (ext === "dxf") {
          const doc = await openDxf(f);
          if (my !== loadSeq) { disposeDxf(doc); return; }
          docs.push(doc); opened.push(doc);
          continue;
        }
        let buf = await f.arrayBuffer(), pext = ext, incomplete = false, stepCopy = null;
        if (b.cancelled) break;
        if (ext === "prt") {
          const r = await convertPrt(buf, f, n > 1 ? `${k + 1} of ${n}: ` : "");
          if (my !== loadSeq) return;
          if (b.cancelled) break;
          buf = r.step; pext = "step"; incomplete = r.incomplete;
          stepCopy = buf.slice(0); // the reader takes buf; this copy is what Save as STEP writes
          busy(`<div class="spin"></div><div>Reading ${n > 1 ? `${k + 1} of ${n}: ` : ""}<b>${esc(f.name)}</b>…</div><button class="btn" type="button" data-cancel>Cancel</button>`);
        }
        let res;
        try { res = await parse(pext, buf, PARAMS); } catch (err) { if (!err.cancelled) freshEngine(); throw err; }
        if (my !== loadSeq) return;
        freshEngine();
        if (!res || !res.success || !res.meshes.length) throw new Error(MeshFiles.EXTS.includes(ext) ? "The file opened but has no triangles in it." : "The file opened but has no solid geometry in it.");
        const doc = buildDoc(res, f);
        if (stepCopy) doc.step = stepCopy; // an NX part: its STEP can be saved (stepBtn)
        if (cut.on) cutDoc(doc, true);
        docs.push(doc); opened.push(doc);
        if (incomplete) partial.push(f.name);
      } catch (err) {
        if (my !== loadSeq) return;
        if (err && err.cancelled) break;
        console.error(err);
        const msg = esc((err && err.message) || err);
        failed.push({ name: f.name, title: `Couldn't open ${esc(f.name)}.`, detail: msg, short: msg });
      }
    }
    if (my !== loadSeq) return;
    batch = null;
    if (opened.length) activate(opened[0]);
    if (opened.length) checkMemory(true);
    renderTabs();
    if (failed.length === 1) busy(`<div class="err">${failed[0].title}</div><div class="hint">${failed[0].detail}</div><button class="btn" data-dismiss>OK</button>`);
    else if (failed.length) busy(`<div class="err">Couldn't open ${failed.length} files.</div><div class="hint">${failed.map((x) => `<b>${esc(x.name)}</b>: ${x.short}`).join("<br>")}</div><button class="btn" data-dismiss>OK</button>`);
    else if (partial.length) busy(`<div class="err">${partial.map(esc).join(", ")} opened, but may be missing faces.</div><div class="hint">The NX converter couldn't rebuild every part of ${partial.length > 1 ? "these models" : "this model"}. Check against a STEP export from NX before relying on measurements.</div><button class="btn" data-dismiss>OK</button>`);
    else if (docs.length) done();
    else showStart();
  }
  overlay.addEventListener("click", (e) => {
    if (e.target.closest("[data-open]")) $("fileInput").click();
    if (e.target.closest("[data-cancel]")) { if (batch) batch.cancelled = true; cancelLoad(); }
    if (e.target.closest("[data-dismiss]")) { if (docs.length) done(); else showStart(); }
  });

  // first screen: nothing loaded yet. The tutorial is a Claude Doc; the link only opens it in a new tab.
  const TUTORIAL_URL = "https://claude.ai/artifact/VXJe4XB7MGGuBwqECgXLDq";
  function showStart() {
    setReadout("");
    busy(`<img class="start-icon" src="icons/logo-160.png" alt="" width="80" height="80">
      <h2 class="start-title">Open a model or drawing</h2>
      <div class="hint">Choose one or more files. Each opens in its own tab.</div>
      <dl class="formats">
        <dt>CAD models</dt><dd>STEP, IGES, BREP, Siemens NX PRT</dd>
        <dt>Meshes</dt><dd>STL, OBJ, 3MF, glTF / GLB</dd>
        <dt>Drawings</dt><dd>DXF (2D and 3D)</dd>
      </dl>
      <button class="btn primary start-btn" type="button" data-open>Choose files</button>
      <a class="start-help" href="${TUTORIAL_URL}" target="_blank" rel="noopener noreferrer">How to use the viewer</a>`);
  }

  // ?open=/path/part.step (repeatable): open files from this same site, so a link can open a model
  // straight in the viewer.
  // Only same-origin addresses are fetched; the page's CSP (connect-src 'self') enforces that too.
  async function openFromLink() {
    const urls = new URLSearchParams(location.search).getAll("open")
      .map((u) => { try { return new URL(u, location.href); } catch { return null; } })
      .filter((u) => u && u.origin === location.origin);
    if (!urls.length) return;
    busy(`<div class="spin"></div><div>Fetching ${urls.length > 1 ? `${urls.length} files` : "the file"}…</div>`);
    const files = [], failed = [];
    for (const u of urls) {
      const name = decodeURIComponent(u.pathname.split("/").pop()) || "part.step";
      try {
        const r = await fetch(u, { credentials: "same-origin" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        files.push(new File([await r.blob()], name));
      } catch (err) { failed.push(`<b>${esc(name)}</b>: ${esc(err.message || err)}`); }
    }
    if (files.length) await loadFiles(files);
    if (failed.length) busy(`<div class="err">Couldn't fetch ${failed.length > 1 ? `${failed.length} files` : "the file"}.</div><div class="hint">${failed.join("<br>")}</div><button class="btn" data-dismiss>OK</button>`);
  }

  $("openBtn").addEventListener("click", () => $("fileInput").click());
  $("fileInput").addEventListener("change", (e) => {
    const files = [...e.target.files];
    e.target.value = ""; // so picking the same file again still fires "change"
    loadFiles(files);
  });
  // desktop app (desktop/main.js): files double-clicked in Windows or chosen with File > Open
  if (window.desktop) window.desktop.onOpenFiles((list) => loadFiles(list.map((f) => new File([f.data], f.name))));
  stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("drop"); });
  stage.addEventListener("dragleave", () => stage.classList.remove("drop"));
  stage.addEventListener("drop", (e) => {
    e.preventDefault(); stage.classList.remove("drop");
    loadFiles([...e.dataTransfer.files]);
  });

  // ---------- render loop ----------
  function tick() {
    requestAnimationFrame(tick);
    if (controls.update()) dirty = true;
    if (!dirty) return;
    dirty = false;
    if (active && active.dxf) return; // drawings draw themselves (dxf-viewer)
    const s = camera.position.distanceTo(controls.target) * 0.006;
    markGroup.children.forEach((m) => { if (m.userData.dot) m.scale.setScalar(m.userData.cand ? 0.75 * s : s); });
    if (cmp) renderCompare();
    else {
      const W = stage.clientWidth, H = stage.clientHeight;
      renderer.setViewport(0, 0, W, H);
      dimLabelsB.forEach((l) => (l.hidden = true));
      drawDims(meshes, camera, { x: 0, y: 0, w: W, h: H }, dimLabels);
      if (cut.on) updateCut();
      if (stock.on) updateStock();
      renderer.render(scene, camera);
    }
    if (labelPos && !label3d.hidden) {
      const p = labelPos.clone().project(camera);
      label3d.style.left = ((p.x + 1) / 2 * stage.clientWidth) + "px";
      label3d.style.top = ((1 - p.y) / 2 * stage.clientHeight) + "px";
    }
  }

  applyTheme();
  resize();
  tick();
  showStart();
  openFromLink();
  // warm up the CAD engine in the background so the first file opens faster
  engine().catch((err) => console.warn(err));
})();
