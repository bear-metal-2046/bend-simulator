import * as THREE from 'three';
import { OrbitControls } from './OrbitControls.js';
import { EffectComposer } from './addons/postprocessing/EffectComposer.js';
import { RenderPass } from './addons/postprocessing/RenderPass.js';
import { GTAOPass } from './addons/postprocessing/GTAOPass.js';
import { OutputPass } from './addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from './addons/environments/RoomEnvironment.js';
import { initDrawingTab } from './drawtab.js';
import { renderInventory, applyLibrary } from './inventory.js';
import { buildGuidedStages, guideEntryIndex, guidedToolChanges, guidedToolLayoutChanges } from './guided.mjs';
import { brakeFrame, makePartMotion, stagingPosition, toolExchange, moveToolExchange, describeToolLayout, matchToolLayout, moveToolLayout, interpolateGauge, punchRetractProgress } from './guided-motion.mjs';
import { createToolLabel, createToolCallouts, toolSetupDetails } from './tool-labels.mjs';

const SM = window.SM, $ = id => document.getElementById(id);
const IN = 25.4, R2D = 180 / Math.PI;
const inch = (mm, d = 3) => (mm / IN).toFixed(d) + '"';
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = x => x * x * (3 - 2 * x);

// the machine as set up for one bend (the punch clamp handles may be off for it)
const cfgFor = ev => ev && ev.handlesOff ? Object.assign({}, S.cfg, { machine: Object.assign({}, S.cfg.machine, { handlesOff: true }) }) : S.cfg;
/* ---------------- config (saved per browser) ---------------- */
function mergeCfg(base, saved) {
  if (!saved) return base;
  for (const k of ['materials', 'dies', 'punches', 'segments', 'plannedSegments']) if (Array.isArray(saved[k]) && saved[k].length && (saved.libUpdated || (!(k === 'punches' && saved.punchV !== 3) && !(k === 'dies' && saved.dieV !== 3)))) base[k] = saved[k];
  if (saved.libUpdated) { base.libUpdated = saved.libUpdated; base.libSource = saved.libSource; }
  // every tool shows its pieces: tools saved before the library existed get the starting set (or the old shared list)
  { const d = SM.defaultConfig(); [['punches', d.punches], ['dies', d.dies]].forEach(([k, def]) => base[k].forEach(t => { if (!t.segments || !t.segments.length) { const o = def.find(x => x.id === t.id); t.segments = ((o && o.segments) || base.segments || []).slice(); } })); }   // punches saved before the measured profile are dropped
  for (const k of ['uts']) if (saved[k] !== undefined) base[k] = saved[k];
  if (saved.usePlanned !== undefined && saved.plannedV3) base.usePlanned = saved.usePlanned;   // planned 1.25/1.5/1.75 in sizes are on back order: off until switched on again   // older saves predate the planned-sizes default
  if (saved.shortV === 3) { ['stackGapMax', 'stackShortMax'].forEach(k => { if (saved[k] != null) base[k] = saved[k]; }); base.shortV = 3; }   // older saves predate the 0.380 in gap / 0.190 in per end limits (Dec 2026)
  if (saved.punchV === 3) base.punchV = 3;
  // Dec 2026: the shop has two 1" pieces of the 30 deg narrow acute punch (one was listed before); add the second to saved setups once
  if (!saved.acute1x2) { const p = base.punches.find(x => x.id === 'acute30'); if (p && Array.isArray(p.segments) && p.segments.filter(x => Math.abs(x - 1) < 1e-6).length === 1) p.segments = p.segments.concat([1]).sort((a, b) => a - b); }
  base.acute1x2 = true;
  if (saved.gooseRelief === 'front' || saved.gooseRelief === 'back') base.gooseRelief = saved.gooseRelief;
  if (saved.dieV === 3) base.dieV = 3;
  if (saved.machine) { const keep = {}; if (saved.machV !== 2) ['tableHalf', 'bedHalf', 'baseH', 'slotHalf', 'slotDepth'].forEach(k => keep[k] = base.machine[k]); Object.assign(base.machine, saved.machine, keep); }
  if (saved.machV === 2) base.machV = 2;
  // Dec 2026: the back gauge X travel is 16.375 in from the die centre line (was set to 4.8 in): older saves get the new travel once
  if (saved.machine && saved.rMaxV !== 1) base.machine.rMax = SM.defaultConfig().machine.rMax;
  return base;
}
function loadCfg() { let s = null; try { s = JSON.parse(localStorage.getItem('titanBendCfg') || 'null'); } catch (e) {} const c = mergeCfg(SM.defaultConfig(), s), d = SM.defaultConfig().machine; if (c.machine.fingerWidth < 30 || c.machine.fingerHeight > 11) { c.machine.fingerWidth = d.fingerWidth; c.machine.fingerHeight = d.fingerHeight; } return c; }
function saveCfg() { try { localStorage.setItem('titanBendCfg', JSON.stringify(S.cfg)); } catch (e) {} }

let drawingTab = null;
const S = { cfg: loadCfg(), occt: null, model: null, plan: null, steps: [], view: 'brake', unfold: false, tt: 0, p: 0, stepIdx: 0, playing: false, cam: '3d', name: '', geo: null, mesh: null, planWorker: null, planResolve: null, planRequest: 0, planProgress: 0 };
const Guide = { enabled: false, stages: [], index: 0, progress: 0, started: 0, motion: null, cameraBend: null };
let toolLabelsVisible = true;

/* ---------------- three.js stage ---------------- */
const vp = $('vp');
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch (e) { $('loading').hidden = false; $('loadingText').textContent = 'The 3D view needs WebGL. Turn on hardware acceleration in your browser settings, then reload.'; throw e; }
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
vp.insertBefore(renderer.domElement, vp.firstChild);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, 1, 8000); camera.up.set(0, 0, 1);
const toolCallouts = createToolCallouts($('toolCallouts'));
const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.dampingFactor = 0.12;
scene.add(new THREE.HemisphereLight(0xffffff, 0x556677, 1.1));
const k1 = new THREE.DirectionalLight(0xffffff, 1.6); k1.position.set(300, -400, 600); scene.add(k1);
const k2 = new THREE.DirectionalLight(0xffffff, 0.7); k2.position.set(-400, 300, 200); scene.add(k2);
const hemi = scene.children.find(o => o.isHemisphereLight);
/* Realistic look: a brushed-aluminium part and steel tooling lit by a soft shop-like environment, with shadows.
   The view renders only when something moves, so the extra cost is paid while orbiting or playing. */
const Look = { real: false, env: null };
function shopEnvironment() {   // soft studio lighting for reflections (three.js RoomEnvironment)
  const pm = new THREE.PMREMGenerator(renderer), rt = pm.fromScene(new RoomEnvironment(), 0.04); pm.dispose(); return rt.texture;
}
/* ambient occlusion: darkens creases, the inside of bends and where parts sit on the tools */
function makeComposer() {
  const w = vp.clientWidth || 800, h = Math.max(vp.clientHeight, 200), pr = renderer.getPixelRatio();
  const rt = new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, samples: 4 });
  const c = new EffectComposer(renderer, rt); c.setPixelRatio(pr); c.setSize(w, h);
  c.addPass(new RenderPass(scene, camera));
  const ao = new GTAOPass(scene, camera, w, h); ao.blendIntensity = 0.85;
  ao.updateGtaoMaterial({ radius: 18, distanceExponent: 1.5, thickness: 6, scale: 1, samples: 16 });
  ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
  c.addPass(ao); c.addPass(new OutputPass()); c.ao = ao; return c;
}
const catcher = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), new THREE.ShadowMaterial({ opacity: 0.22 })); catcher.position.z = -0.3; catcher.receiveShadow = true; catcher.visible = false; scene.add(catcher);
function applyLook() {
  const on = Look.real;
  if (on && !Look.composer) { try { Look.composer = makeComposer(); } catch (e) { Look.composer = null; } }
  if (on && !Look.env) Look.env = shopEnvironment();
  renderer.toneMapping = on ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping; renderer.toneMappingExposure = on ? 0.95 : 1;
  renderer.shadowMap.enabled = on; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  scene.environment = on ? Look.env : null; scene.environmentIntensity = 0.5;
  if (hemi) hemi.intensity = on ? 0.35 : 1.1; k1.intensity = on ? 2.4 : 1.6; k1.position.set(on ? -250 : 300, on ? -300 : -400, on ? 900 : 600); k2.intensity = on ? 0.35 : 0.7;
  k1.castShadow = on; const sc = k1.shadow.camera; sc.left = -800; sc.right = 800; sc.top = 800; sc.bottom = -800; sc.near = 10; sc.far = 3000; sc.updateProjectionMatrix();
  k1.shadow.mapSize.set(2048, 2048); k1.shadow.bias = -0.0004; k1.shadow.normalBias = 0.6; k1.shadow.radius = 3;
  if (k1.shadow.map) { k1.shadow.map.dispose(); k1.shadow.map = null; }
  scene.traverse(o => { if (o.isMesh) styleMesh(o); });
  const b = $('realBtn'); if (b) b.setAttribute('aria-pressed', on ? 'true' : 'false');
  S.dirty = true;
}
function styleMesh(o) {
  const mt = o.material; if (!mt || !mt.userData || !mt.userData.kind) return;
  const on = Look.real, k = mt.userData.kind;
  if (mt.userData.lum === undefined) { const c0 = mt.color; mt.userData.lum = 0.2126 * c0.r + 0.7152 * c0.g + 0.0722 * c0.b; }
  const painted = k === 'steel' && mt.userData.lum < 0.06;   // the black machine body and handles are powder coat, not bare steel
  const v = k === 'part' ? (on ? [0.8, 0.34] : [0.12, 0.55]) : painted ? (on ? [0.0, 0.62] : [0.45, 0.4]) : (on ? [0.85, 0.28] : [0.45, 0.4]);
  mt.metalness = v[0]; mt.roughness = v[1]; mt.needsUpdate = true;
  mt.color.multiplyScalar(1 / (mt.userData.gain || 1)); mt.userData.gain = on ? (k === 'part' ? 1.25 : painted ? 1 : 1.15) : 1; mt.color.multiplyScalar(mt.userData.gain);   // metal reads darker than flat shading, so lift it   // aluminium is brighter than the flat-shaded part colours
  o.castShadow = on && !mt.transparent; o.receiveShadow = on; o.userData.looked = on;
}
const grid = new THREE.GridHelper(1200, 48, 0x8a98a2, 0xb7c1c8); grid.rotation.x = Math.PI / 2; grid.material.transparent = true; grid.material.opacity = 0.45; scene.add(grid);
const toolsGroup = new THREE.Group(); scene.add(toolsGroup);

const cssv = n => getComputedStyle(document.body).getPropertyValue(n).trim();
const col = (hex) => new THREE.Color(hex);
let C = {};
function readTheme() {
  C = { steel: col(cssv('--steel') || '#6c7580'), accent: col(cssv('--accent') || '#ffcc00'), vp: col(cssv('--vp') || '#dfe6ea') };
  C.base = C.steel.clone().multiplyScalar(0.62); C.flat = C.steel.clone().lerp(col('#ffffff'), 0.2); C.bendDone = C.steel.clone().multiplyScalar(1.08); C.aSide = col('#2f7fd6'); C.hit = col('#e5484d');
  renderer.setClearColor(C.vp, 1);
  const dark = matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.dataset.theme !== 'light' || document.documentElement.dataset.theme === 'dark';
  grid.material.color.set(dark ? 0x3a4852 : 0xb7c1c8);
  $('legend').innerHTML = `<span><i style="background:#${C.base.getHexString()}"></i>Base (fixed)</span><span><i style="background:#${C.flat.getHexString()}"></i>Flange</span><span><i style="background:#${C.accent.getHexString()}"></i>Active bend</span><span><i style="background:#${C.aSide.getHexString()}"></i>A side</span>`;
}
function resize() {
  const w = Math.max(vp.clientWidth, 1), h = Math.max(vp.clientHeight, 1);
  renderer.setSize(w, h, false); renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%';
  camera.aspect = w / h; camera.updateProjectionMatrix();
  if (typeof Look !== 'undefined' && Look.composer) { Look.composer.setSize(w, h); } if (typeof S !== 'undefined') S.dirty = true;
}
new ResizeObserver(resize).observe(vp);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readTheme(); S.dirty = true; });
new MutationObserver(() => { readTheme(); S.dirty = true; }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

/* ---------------- STEP loading ---------------- */
async function initKernel() {
  S.occt = await window.occtimportjs({ locateFile: n => './' + n });
  $('loading').hidden = true;
}
function parseStep(buf) {
  const r = S.occt.ReadStepFile(buf, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0005, angularDeflection: 0.2 });
  if (!r.success || !r.meshes.length) throw new Error('This file could not be read as a STEP solid.');
  const pos = [], nor = [], idx = [], faces = [];
  for (const m of r.meshes) {
    const vo = pos.length / 3, to = idx.length / 3;
    for (const x of m.attributes.position.array) pos.push(x);
    for (const x of (m.attributes.normal ? m.attributes.normal.array : [])) nor.push(x);
    for (const i of m.index.array) idx.push(i + vo);
    for (const bf of m.brep_faces) faces.push({ first: bf.first + to, last: bf.last + to });
  }
  if (nor.length !== pos.length) throw new Error('The STEP file has no surface normals; export it as a solid body.');
  return { pos: Float32Array.from(pos), nor: Float32Array.from(nor), idx: Uint32Array.from(idx), faces };
}
async function openBuffer(u8, name, remember) {
  try {
    setStatus('Reading ' + name + ' and planning the bends with the fewest tool setups\u2026 (can take up to half a minute for big parts)');
    await new Promise(r => setTimeout(r, 30));
    const ok = await loadMesh(parseStep(u8), name);
    if (ok && remember) Recent.add(name, u8);
  } catch (e) { showError(e.message || String(e)); }
}

/* The twenty most recent uploaded STEP files are kept in this browser (IndexedDB) so they can be reopened without uploading again; falls back to memory for this visit if the browser blocks storage */
const Recent = (() => {
  const MAX = 20; let list = [], db = null;      // list: [{name, t, size, data: Uint8Array}] newest first
  const open = () => new Promise(res => { try { const rq = indexedDB.open('bendTrainerRecent', 1); rq.onupgradeneeded = () => rq.result.createObjectStore('files', { keyPath: 'name' }); rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); rq.onblocked = () => res(null); } catch (e) { res(null); } });
  const all = () => new Promise(res => { if (!db) return res(null); try { const rq = db.transaction('files').objectStore('files').getAll(); rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); } catch (e) { res(null); } });
  const put = rec => new Promise(res => { if (!db) return res(); try { const tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put(rec); tx.oncomplete = () => res(); tx.onerror = () => res(); } catch (e) { res(); } });
  const del = name => new Promise(res => { if (!db) return res(); try { const tx = db.transaction('files', 'readwrite'); tx.objectStore('files').delete(name); tx.oncomplete = () => res(); tx.onerror = () => res(); } catch (e) { res(); } });
  const render = () => {
    const s = $('recentSel'); if (!s) return; s.hidden = !list.length;
    s.innerHTML = '<option value="">Recent files (' + list.length + ')</option>' + list.map((r, i) => `<option value="${i}">${r.name.replace(/[<&>"]/g, '')}</option>`).join('');
  };
  return {
    async init() { db = await open(); const rows = await all(); if (rows) list = rows.sort((x, y) => y.t - x.t).slice(0, MAX); render(); },
    async add(name, u8) {
      const rec = { name, t: Date.now(), size: u8.length, data: u8.slice() };
      list = [rec].concat(list.filter(r => r.name !== name)).slice(0, MAX);
      await put(rec);
      if (db) { const rows = await all(); if (rows) for (const r of rows) if (!list.some(x => x.name === r.name)) await del(r.name); }
      render();
    },
    get(i) { return list[i]; },
    render
  };
})();
function setStatus(t) {
  S.playing = false;
  clearGuideMotion();
  $('bGuide').disabled = true;
  if (Guide.enabled) {
    $('bPlay').disabled = $('slider').disabled = $('guideStepSel').disabled = true;
    $('guide').querySelectorAll('button').forEach(button => { button.disabled = true; });
  }
  $('loading').hidden = false;
  $('loadingText').textContent = t;
  $('planProgress').hidden = true;
  $('planProgressText').hidden = true;
}
function setPlanProgress(fraction, details) {
  if (details && details.pass !== S.planPass) { S.planPass = details.pass; S.planProgress = 0; }
  const value = Math.max(S.planProgress, Math.min(99, Math.round(fraction * 100)));
  S.planProgress = value;
  $('planProgress').value = value;
  $('planProgress').hidden = false;
  $('planProgressText').hidden = false;
  const label = details && details.phase === 'prepare'
    ? `Preparing bend ${details.done} of ${details.total}`
    : details && details.phase === 'beam'
    ? `Beam search: step ${details.depth} of ${details.total}`
    : details && details.scope === 'planned-tool-check'
      ? 'Checking planned tool lengths'
      : details && (details.phase === 'finish' || details.phase === 'complete')
        ? 'Finishing this search'
        : 'Searching bend orders';
  const count = details && (details.phase === 'dp' || details.phase === 'beam') && Number.isFinite(details.explored)
    ? ` \u00b7 ${details.explored.toLocaleString()} ${details.phase === 'beam' ? 'candidates' : 'states'} explored`
    : '';
  const pass = details && details.pass ? ` \u00b7 search ${details.pass}` : '';
  $('planProgressText').textContent = `Approx. ${value}% of this search${pass} \u00b7 ${label}${count}`;
}
function showError(msg) {
  closeGuidedPage();
  $('bGuide').disabled = true;
  $('loading').hidden = true;
  $('paneSteps').innerHTML = `<p class="note bad">${msg}</p><p class="hint">Use a STEP file of the folded part as a solid body (AP203/AP214/AP242). Flat patterns and surface models will not work.</p>`;
  selectTab('Steps');
}

/* ---------------- model ---------------- */
async function loadMesh(mesh, name) {
  const model = SM.analyze(mesh, S.cfg);
  if (!model.ok) { showError(model.error); return false; }
  S.name = name; S.model = model; S.mesh0 = mesh;
  { const nm = String(name || '').replace(/\.(stp|step)$/i, ''); $('ptagName').textContent = nm; $('ptag').title = String(name || ''); $('ptag').hidden = !nm; }
  // FIRST field elements (GE-xxxxx files): 0.125" sheet with a 0.125" radius, made with the heavy duty punch and the 88 deg gooseneck
  model.fieldPart = /^GE[-_ ]?\d{4,6}/i.test(String(name || '').trim());
  buildGeometry();
  return await recompute(true);
}
/* Bend order chosen by the shop. PROVEN_ORDERS ships with the site (orders the team has run on the brake);
 * an order set with the arrows on the Steps tab is saved per part name in this browser and wins over both. */
const PROVEN_ORDERS = { smp_side: { n: 5, order: [1, 2, 3, 4, 0] } };
const partKey = nm => String(nm || '').replace(/\.(stp|step)$/i, '').trim().toLowerCase().replace(/\s+/g, '_');
function readOrders() { try { return JSON.parse(localStorage.getItem('bmBendOrders') || '{}') || {}; } catch (e) { return {}; } }
function writeOrder(rec) { const all = readOrders(); if (rec) all[partKey(S.name)] = rec; else delete all[partKey(S.name)]; try { localStorage.setItem('bmBendOrders', JSON.stringify(all)); } catch (e) {} }
function savedOrder(n) {
  const own = readOrders()[partKey(S.name)];
  if (own && own.n === n) return own.off ? { order: null, src: null } : { order: own.order, src: 'yours' };
  const pr = PROVEN_ORDERS[partKey(S.name)]; if (pr && pr.n === n) return { order: pr.order, src: 'proven' };
  return { order: null, src: null };
}
/* Punch, die and back gauge edge picked for single bends on the Steps tab, saved per part name in this browser:
 * { part: { n: number of bends, tools: { bend group id: { punch, die, finger: 'riser' (upper) | 'toe' (lower) } } } } */
function readTools() { try { return JSON.parse(localStorage.getItem('bmBendTools') || '{}') || {}; } catch (e) { return {}; } }
function bendTools(n) { const r = readTools()[partKey(S.name)]; return r && r.n === n && r.tools ? r.tools : {}; }
function setBendTool(gid, key, val) {
  const all = readTools(), k = partKey(S.name), n = S.model.groups.length, rec = all[k] && all[k].n === n ? all[k] : { n, tools: {} };
  const t = Object.assign({}, rec.tools[gid]); if (val) t[key] = val; else delete t[key];
  if (Object.keys(t).length) rec.tools[gid] = t; else delete rec.tools[gid];
  // a choice on one bend keeps the bend order as it is on screen, so the cards do not jump around (an order set with the arrows still wins)
  if (!rec.order && S.plan && Array.isArray(S.plan.order) && S.plan.order.length === n) rec.order = S.plan.order.slice();
  if (Object.keys(rec.tools).length) all[k] = rec; else delete all[k];
  try { localStorage.setItem('bmBendTools', JSON.stringify(all)); } catch (e) {}
}
/* The machine is programmed with the included angle between the two legs: flat sheet = 180 degrees, a right-angle flange = 90, a 45 degree bend = 135 */
const mang = d => 180 - d;
function orderOptions() {
  const saved = readTools()[partKey(S.name)], out = {};
  for (let n = 1; n <= 32; n++) {
    const choice = savedOrder(n);
    let order = choice.order;
    if (!order && saved && saved.n === n && Array.isArray(saved.order) && saved.order.length === n) order = saved.order;
    out[n] = { order, src: choice.src, bendTools: bendTools(n) };
  }
  return out;
}
function cloneForWorker(value, seen = new WeakMap(), transfers = []) {
  if (typeof value === 'function') return undefined;
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof ArrayBuffer) {
    const copy = value.slice(0);
    seen.set(value, copy); transfers.push(copy);
    return copy;
  }
  if (ArrayBuffer.isView(value)) {
    const buffer = cloneForWorker(value.buffer, seen, transfers);
    const copy = value instanceof DataView
      ? new DataView(buffer, value.byteOffset, value.byteLength)
      : new value.constructor(buffer, value.byteOffset, value.length);
    seen.set(value, copy);
    return copy;
  }
  if (value instanceof Map) {
    const copy = new Map(); seen.set(value, copy);
    value.forEach((v, k) => copy.set(cloneForWorker(k, seen, transfers), cloneForWorker(v, seen, transfers)));
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set(); seen.set(value, copy);
    value.forEach(v => copy.add(cloneForWorker(v, seen, transfers)));
    return copy;
  }
  if (Array.isArray(value)) {
    const copy = []; seen.set(value, copy);
    value.forEach((v, i) => { copy[i] = cloneForWorker(v, seen, transfers); });
    return copy;
  }
  const copy = Object.create(Object.getPrototypeOf(value)); seen.set(value, copy);
  Object.keys(value).forEach(k => { if (typeof value[k] !== 'function') copy[k] = cloneForWorker(value[k], seen, transfers); });
  return copy;
}
function runPlanner(request) {
  if (S.planWorker) {
    S.planWorker.terminate();
    if (S.planResolve) S.planResolve(null);
    S.planWorker = S.planResolve = null;
  }
  const id = ++S.planRequest;
  S.planProgress = 0;
  S.planPass = 0;
  setStatus('Searching bend orders\u2026');
  $('planProgress').value = 0;
  $('planProgress').hidden = false;
  $('planProgressText').hidden = false;
  $('planProgressText').textContent = 'Starting planner';

  const runSynchronously = () => {
    try {
      const plan = SM.planWithSplits(request.model, request.config, null, request.fixed, n => request.orderOptions[n] || {});
      let plannedPlan = null, plannedError = null;
      if (request.plannedConfig && !plan.feasible) {
        try { plannedPlan = SM.planSequence(request.model, request.plannedConfig, null, request.fixed); }
        catch (error) { plannedError = error && error.message ? error.message : String(error); }
      }
      return { model: request.model, plan, plannedPlan, plannedError };
    } catch (error) {
      setStatus('Could not plan bends: ' + (error.message || String(error)));
      return null;
    }
  };
  return new Promise(resolve => {
    let worker;
    try { worker = new Worker(new URL('./planner-worker.js', import.meta.url)); }
    catch (error) {
      setStatus('Using the main thread because the planner worker could not start.');
      resolve(runSynchronously());
      return;
    }
    S.planWorker = worker;
    S.planResolve = resolve;
    const finish = result => {
      if (S.planResolve === resolve) S.planResolve = null;
      resolve(result);
    };
    const fail = message => {
      worker.terminate();
      if (S.planWorker === worker) S.planWorker = null;
      if (id === S.planRequest) setStatus('Could not plan bends: ' + message);
      finish(null);
    };
    worker.onmessage = ({ data }) => {
      if (data.id !== id || id !== S.planRequest) return;
      if (data.type === 'progress') { setPlanProgress(data.fraction, data.details); return; }
      if (data.type === 'error') { fail(data.message); return; }
      worker.terminate();
      if (S.planWorker === worker) S.planWorker = null;
      finish(data);
    };
    worker.onerror = event => fail(event.message || 'The worker stopped unexpectedly.');
    setTimeout(() => {
      if (id !== S.planRequest) { finish(null); return; }
      try {
        const transfers = [], model = cloneForWorker(request.model, new WeakMap(), transfers);
        worker.postMessage(Object.assign({ id }, request, { model }), transfers);
      } catch (error) { fail(error.message || String(error)); }
    }, 0);
  });
}
async function recompute(fresh) {
  try { return await recomputeImpl(fresh); }
  catch (error) { setStatus('Could not plan bends: ' + (error.message || String(error))); return false; }
}
async function recomputeImpl(fresh) {
  S.playing = false;
  clearGuideMotion();
  Guide.cameraBend = null;
  S.cfg.punches.forEach(p => { p.reliefBack = S.cfg.gooseRelief === 'back'; });   // goosenecks fixed one way round in Setup (auto: the planner picks per bend)
  const m = S.model, mat = SM.matchMaterial(S.cfg, m.t, m);
  SM.buildKinematics(m, mat.k);
  const so = savedOrder(m.groups.length); S.orderSrc = so.src;
  if (!so.order) { const r = readTools()[partKey(S.name)]; if (r && r.n === m.groups.length && Array.isArray(r.order) && r.order.length === r.n) so.order = r.order; }
  S.cfg.forcePunch = S.cfg.forceDie = null;
  const cfgP = Object.assign({}, S.cfg, { bendTools: bendTools(m.groups.length) });
  // a line of bends that an earlier bend has moved off one line (e.g. a side flange cut by a kink) is bent one piece at a time when
  // that is the only way to make the part: the pieces then count as separate bends, and orders and tools saved for that count apply
  const needsPlannedCheck = !S.cfg.usePlanned && S.cfg.plannedSegments && S.cfg.plannedSegments.length;
  const result = await runPlanner({
    model: m, config: cfgP, fixed: so.order, orderOptions: orderOptions(),
    plannedConfig: needsPlannedCheck ? Object.assign({}, cfgP, { usePlanned: true }) : null
  });
  if (!result) return false;
  S.model = result.model;
  S.plan = result.plan;
  if (S.plan.splitGroups) S.orderSrc = S.plan.orderSrc;
  // blocked with today's tooling: would the back-ordered sizes fix it? (tells designers whether it is the part or the tools)
  S.plannedFix = false;
  S.plannedLens = [];
  const pp = result.plannedPlan;
  if (pp) { S.plannedFix = pp.feasible;
    if (pp.feasible) { const own = new Set(S.cfg.dies.concat(S.cfg.punches).flatMap(t => (t.segments || S.cfg.segments)).map(x => (+x).toFixed(2))); S.plannedLens = [...new Set(pp.steps.flatMap(st => [].concat((st.eval.stack && st.eval.stack.parts) || [], (st.eval.dieStack && st.eval.dieStack.parts) || [])).map(x => (+x).toFixed(2)).filter(x => !own.has(x)))].map(Number).sort((a, b) => a - b); } }
  if (result.plannedError) console.error('Could not check planned tool lengths:', result.plannedError);
  S.flat = SM.flatInfo(S.model);
  S.steps = S.plan.steps.map((st, i) => {
    const g = S.model.groups[st.group], ev = st.eval, b = ev.best, prev = i ? S.model.groups[S.plan.steps[i - 1].group] : null;
    return { i, gid: st.group, g, gauge: st.gauge || null, angle: g.theta * R2D, ev, b, formedBefore: st.formedBefore, toolChange: !!st.toolChange, changePunch: !!st.changePunch, changeDie: !!st.changeDie, changeWhy: st.changeWhy || null, reuseStack: !!ev.forcedStack, flipPart: !!prev && prev.dir !== g.dir, rotate: !!prev && Math.abs(SM.math.dot(prev.axis, g.axis)) < 0.999 };
  });
  edgeDists();
  if (fresh) { S.tt = 0; setHead(0); S.stepIdx = 0; S.playing = false; setupDisplay(); }
  S.stepIdx = clamp(S.stepIdx, 0, S.steps.length - 1);
  Guide.stages = buildGuidedStages(S.steps);
  Guide.index = Math.max(0, Guide.stages.findIndex(stage => stage.i === S.stepIdx));
  $('bGuide').disabled = !S.steps.length;
  if (Guide.enabled) { S.playing = false; setHead(0); }
  renderSteps(); renderSetup(); applyAll(); updateBar();
  if (drawingTab) drawingTab.invalidate();
  $('loading').hidden = true;
  if (Guide.enabled) showGuideStage(); else syncGuidedPage();
  return true;
}
function buildGeometry() {
  const m = S.model, nV = m.nV;
  if (S.mesh) { scene.remove(S.mesh); S.geo.dispose(); }
  const geo = new THREE.BufferGeometry();
  S.pos = new Float32Array(nV * 3); S.nor = new Float32Array(nV * 3); S.colr = new Float32Array(nV * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(S.pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(S.nor, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color', new THREE.BufferAttribute(S.colr, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setIndex(new THREE.BufferAttribute(S.mesh0.idx, 1));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.12, roughness: 0.55, side: THREE.DoubleSide }); mat.userData.kind = 'part';
  S.mesh = new THREE.Mesh(geo, mat); S.mesh.frustumCulled = false; S.geo = geo; scene.add(S.mesh);
}
function setupDisplay() {
  const m = S.model, up = new THREE.Vector3(...m.up).normalize();
  S.q = new THREE.Quaternion().setFromUnitVectors(up, new THREE.Vector3(0, 0, 1));
  const flat = S.flat.pose.pos, box = new THREE.Box3(), v = new THREE.Vector3();
  for (const arr of [S.mesh0.pos, flat]) for (let i = 0; i < arr.length; i += 3) { v.set(arr[i], arr[i + 1], arr[i + 2]).applyQuaternion(S.q); box.expandByPoint(v); }
  S.off = new THREE.Vector3(-(box.min.x + box.max.x) / 2, -(box.min.y + box.max.y) / 2, -box.min.z);
  S.size = box.getSize(new THREE.Vector3());
  setupSides();
  setView(S.view, true);
}

/* ---------------- posing ---------------- */
function colorize(activeG, sgArr) {
  const m = S.model, nV = m.nV, c = S.colr;
  for (let v = 0; v < nV; v++) {
    let k;
    if (m.zT[v] === 1 && m.edgeOfPiece.has(m.zI[v])) { const e = m.edgeOfPiece.get(m.zI[v]); k = e.group === activeG ? C.accent : (sgArr[e.group] > 0.999 ? C.bendDone : C.flat); }
    else { const pid = m.zT[v] === 0 ? m.zI[v] : m.root; k = pid === m.root ? C.base : C.flat; }
    if (S.faceSide && S.faceSide[v] === S.aSign && k !== C.accent) k = TMPC.copy(k).lerp(C.aSide, 0.55);
    if (S.hitV && S.hitV[v] && S.view === 'brake') k = C.hit;
    c[3 * v] = k.r; c[3 * v + 1] = k.g; c[3 * v + 2] = k.b;
  }
}
const TMPC = new THREE.Color();
// A side / B side: which face of the sheet each vertex is on (+1 = the side `up` points to, -1 = the other side, 0 = edges)
function setupSides() {
  const m = S.model, nV = m.nV, N = S.flat.pose.nor, up = m.up; S.faceSide = new Int8Array(nV);
  for (let v = 0; v < nV; v++) { const d = N[3 * v] * up[0] + N[3 * v + 1] * up[1] + N[3 * v + 2] * up[2]; S.faceSide[v] = d > 0.7 ? 1 : d < -0.7 ? -1 : 0; }
  S.aSign = (drawingTab ? drawingTab.flip() : (() => { try { return JSON.parse(localStorage.getItem('bearDrawingFields') || '{}').flip; } catch (e) { return true; } })()) === false ? 1 : -1;   // the drawing's front view looks at the A side
  // "A SIDE" / "B SIDE" printed on the two faces of the base panel, at the roomiest spot (clear of holes and edges)
  (S.sideTags || []).forEach(t => { t.parent && t.parent.remove(t); t.geometry.dispose(); t.material.map.dispose(); t.material.dispose(); }); S.sideTags = [];
  const P0 = S.mesh0.pos, idx = S.mesh0.idx, R = m.root, V = i => new THREE.Vector3(P0[3 * i], P0[3 * i + 1], P0[3 * i + 2]);
  const rootV = []; for (let v = 0; v < nV; v++) if (m.zT[v] === 0 && m.zI[v] === R) rootV.push(v);
  if (rootV.length < 3) return;
  // rigid frame of the base panel (3 well-spread vertices), so the labels can ride along with it
  const r0 = rootV[0]; let r1 = r0, d1 = -1; rootV.forEach(v => { const d = V(v).distanceToSquared(V(r0)); if (d > d1) { d1 = d; r1 = v; } });
  const ax0 = V(r1).sub(V(r0)).normalize(); let r2 = r0, d2 = -1; rootV.forEach(v => { const w = V(v).sub(V(r0)); const d = w.clone().sub(ax0.clone().multiplyScalar(w.dot(ax0))).lengthSq(); if (d > d2) { d2 = d; r2 = v; } });
  S.rootRef = [r0, r1, r2];
  const frame = (p0, p1, p2) => { const x = p1.clone().sub(p0).normalize(), z = new THREE.Vector3().crossVectors(x, p2.clone().sub(p0)).normalize(), y = new THREE.Vector3().crossVectors(z, x); return new THREE.Matrix4().makeBasis(x, y, z).setPosition(p0); };
  S.rootF0inv = frame(V(r0), V(r1), V(r2)).invert();
  const n = new THREE.Vector3(...m.panels[R].n).normalize(), e1 = ax0.clone(), e2 = new THREE.Vector3().crossVectors(n, e1).normalize();
  const sideN = sg => n.clone().multiplyScalar(n.dot(new THREE.Vector3(...m.up)) * sg >= 0 ? 1 : -1);
  for (const [sg, txt] of [[S.aSign, 'A'], [-S.aSign, 'B']]) {
    const tris = []; for (let t = 0; t < idx.length; t += 3) { const a = idx[t], b = idx[t + 1], c = idx[t + 2]; if ([a, b, c].every(v => m.zT[v] === 0 && m.zI[v] === R && S.faceSide[v] === sg)) tris.push([a, b, c]); }
    if (!tris.length) continue;
    const o = V(tris[0][0]), to2 = v => { const w = V(v).sub(o); return [w.dot(e1), w.dot(e2)]; };
    const T2 = tris.map(t => t.map(to2)); const ec = new Map(); const key = (a, b) => { const A = to2(a), B = to2(b); const ka = A.map(x => Math.round(x * 20)).join(','), kb = B.map(x => Math.round(x * 20)).join(','); return ka < kb ? ka + '|' + kb : kb + '|' + ka; };
    const segs = new Map(); tris.forEach(t => { for (let k = 0; k < 3; k++) { const a = t[k], b = t[(k + 1) % 3], kk = key(a, b); ec.set(kk, (ec.get(kk) || 0) + 1); segs.set(kk, [to2(a), to2(b)]); } });
    const bnd = []; for (const [kk, c] of ec) if (c === 1) bnd.push(segs.get(kk));
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; T2.forEach(t => t.forEach(([x, y]) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }));
    const inTri = (p, t) => { const s = (a, b, c) => (a[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (a[1] - c[1]); const d1 = s(p, t[0], t[1]), d2 = s(p, t[1], t[2]), d3 = s(p, t[2], t[0]); return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0)); };
    const segD = (p, s) => { const dx = s[1][0] - s[0][0], dy = s[1][1] - s[0][1], tt = Math.max(0, Math.min(1, ((p[0] - s[0][0]) * dx + (p[1] - s[0][1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(s[0][0] + dx * tt - p[0], s[0][1] + dy * tt - p[1]); };
    let best = null; const G = 36;
    for (let i2 = 1; i2 < G; i2++) for (let j2 = 1; j2 < G; j2++) { const p = [x0 + (x1 - x0) * i2 / G, y0 + (y1 - y0) * j2 / G]; if (!T2.some(t => inTri(p, t))) continue; let cl = 1e9; for (const s of bnd) { cl = Math.min(cl, segD(p, s)); if (best && cl <= best.cl) break; } if (!best || cl > best.cl) best = { cl, p }; }
    if (!best) continue;
    const Wd = Math.min(best.cl / 0.71 * 0.9, Math.max(x1 - x0, y1 - y0) * 0.18), Ht = Wd;
    const cv = document.createElement('canvas'); cv.width = cv.height = 256; const g = cv.getContext('2d');
    const draw = () => { g.clearRect(0, 0, 256, 256); g.font = '210px Xolonium, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#000000'; g.fillText(txt, 128, 140); };
    draw();
    const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4;
    if (document.fonts && document.fonts.load) document.fonts.load('210px Xolonium').then(() => { draw(); tex.needsUpdate = true; S.dirty = true; }).catch(() => {});
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(Wd, Ht), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, side: THREE.FrontSide }));
    const nf = sideN(sg), xd = sg === S.aSign ? e1.clone() : e1.clone().negate(); if (nf.dot(n) < 0) xd.negate();
    const yd = new THREE.Vector3().crossVectors(nf, xd).normalize();
    const fv = V(tris[0][0]); const c3 = o.clone().addScaledVector(e1, best.p[0]).addScaledVector(e2, best.p[1]); c3.addScaledVector(n, fv.clone().sub(c3).dot(n)).addScaledVector(nf, 0.05);
    mesh.userData.M0 = new THREE.Matrix4().makeBasis(xd, yd, nf).setPosition(c3); mesh.matrixAutoUpdate = false; mesh.renderOrder = 2;
    S.mesh.add(mesh); S.sideTags.push(mesh);
  }
}
function placeSideTags() {
  if (!S.sideTags || !S.sideTags.length || !S.rootRef) return;
  const p = i => new THREE.Vector3(S.pos[3 * i], S.pos[3 * i + 1], S.pos[3 * i + 2]), [a, b, c] = S.rootRef.map(p);
  const x = b.clone().sub(a).normalize(), z = new THREE.Vector3().crossVectors(x, c.clone().sub(a)).normalize(), y = new THREE.Vector3().crossVectors(z, x);
  const F1 = new THREE.Matrix4().makeBasis(x, y, z).setPosition(a).multiply(S.rootF0inv);
  S.sideTags.forEach(t => { t.matrix.copy(F1).multiply(t.userData.M0); t.matrixWorldNeedsUpdate = true; });
}
function groupFractions(tt) {
  const m = S.model, sg = new Array(m.groups.length).fill(0); let active = -1;
  S.plan.order.forEach((g, i) => { sg[g] = clamp(tt - i, 0, 1); if (sg[g] > 0.001 && sg[g] < 0.999) active = g; });
  return { sg, active };
}
function applyPart() {
  const m = S.model, { sg, active } = groupFractions(S.tt);
  const s = m.edges.map(e => sg[e.group]);
  SM.poseMesh(m, s, S.pos, S.nor);
  const act = active >= 0 ? active : (S.stepIdx >= 0 && S.steps[S.stepIdx] && Math.abs(S.tt - (S.stepIdx + 1)) < 0.001 ? S.steps[S.stepIdx].gid : -1);
  colorize(act, sg);
  S.mesh.quaternion.copy(S.q); S.mesh.position.copy(S.off);
  grid.visible = true; grid.position.set(0, 0, 0); grid.quaternion.identity(); grid.rotation.x = Math.PI / 2; toolsGroup.visible = false;
}
// brake play head: the first part of the motion brings the punch down to the sheet, then the bend forms
const APPROACH = 0.22;
function setHead(h) { S.h = clamp(h, 0, 1); S.ap = Math.min(1, S.h / APPROACH); S.p = Math.max(0, (S.h - APPROACH) / (1 - APPROACH)); }
function leadIn() { const ap = S.ap == null ? 1 : S.ap; return 26 * (1 - ease(ap)); }
function applyBrake() {
  const m = S.model, st = S.steps[S.stepIdx], b = st.b, die = st.ev.die;
  const bp = SM.brakePose(m, st.g, st.formedBefore, S.p, b.flip, die, []);
  const P = bp.pose.pos, N = bp.pose.nor, nV = m.nV;
  for (let v = 0; v < nV; v++) {
    const q = bp.toBrake([P[3 * v], P[3 * v + 1], P[3 * v + 2]]), n = bp.toBrakeDir([N[3 * v], N[3 * v + 1], N[3 * v + 2]]);
    S.pos[3 * v] = q[0] - b.xc; S.pos[3 * v + 1] = q[1]; S.pos[3 * v + 2] = q[2]; S.nor[3 * v] = n[0]; S.nor[3 * v + 1] = n[1]; S.nor[3 * v + 2] = n[2];
  }
  const sg = new Array(m.groups.length).fill(0); st.formedBefore.forEach(g => sg[g] = 1); sg[st.gid] = S.p;
  // a bend with no clean setup: show where the part runs into the machine, in red, and name what it hits
  S.hitV = null; const ca = $('cAlert');
  if (!st.ev.ok) {
    S.hitV = new Uint8Array(nV); const names = new Set(), act = st.gid;
    for (let v = 0; v < nV; v++) {
      if (m.zT[v] === 1 && m.edgeOfPiece.has(m.zI[v]) && m.edgeOfPiece.get(m.zI[v]).group === act) continue;   // the bend itself touches the tools
      const h = SM.obstacleHit(cfgFor(st.ev), st.ev, b, bp.innerApexZ, S.pos[3 * v] + b.xc, S.pos[3 * v + 1], S.pos[3 * v + 2]); if (h) { S.hitV[v] = 1; names.add(h); }
    }
    const fix = S.model && S.model.fieldPart ? 'No tooling on hand clears it (see the steps list).' : S.plannedFix ? 'It needs a tool length you do not have yet, or a design change (see the steps list).' : 'Design change needed (see the steps list).';
    if (ca) { ca.textContent = names.size ? '\u2716 Collision: the part hits ' + [...names].join(', ') + '. ' + fix : '\u2716 This bend has no clean setup. ' + fix; ca.hidden = false; }
  } else if (ca) ca.hidden = true;
  colorize(st.gid, sg);
  S.mesh.quaternion.identity(); S.mesh.position.set(0, 0, 0);
  grid.visible = false; toolsGroup.visible = true;
  (S.punchMeshes || []).forEach(pm => { pm.position.z = bp.innerApexZ + leadIn(); });
  S.tipNow = bp.innerApexZ;
  updateGauge();
}
/* Back gauge: where the X axis (front-back, from the die centre) is right now (retract recommendation applied or not) and whether the part is in the fingers */
// Back gauge move during the stroke (BendCut retract): distance and speed, per step. The move starts when the punch pinches the sheet
// (start of the bend) and runs at the set speed. Default: what the plan needs when a flange formed earlier swings into the fingers, else 0.
const bendSec = () => S.cfg.machine.bendSec > 0 ? S.cfg.machine.bendSec : 2;   // punch touching the sheet to full bend, seconds
function autoSpeed(g) {   // in/min: fast enough to stay ahead of the part at every point of the stroke, with 25% to spare
  if (!g || !g.needAt) return 0; let v = 0; const N = g.needAt.length;
  g.needAt.forEach((d, k) => { const pk = k / (N - 1); if (d > 0 && pk > 0) v = Math.max(v, d / IN / (pk * bendSec())); });
  return v ? Math.max(5, Math.ceil(v * 60 * 1.25 / 5) * 5) : 0;   // in/s -> in/min, rounded up to 5 in/min
}
function gaugeMove(st) {
  const g = st.gauge, u = (bendTools(S.model.groups.length)[st.gid] || {}).move;
  const auto = { d: g ? Math.ceil(g.delta / IN * 100) / 100 : 0, v: g ? (g.pFirst <= 0 ? 0 : autoSpeed(g)) : 0 };
  const uv = u ? (u.vm != null ? u.vm : u.v != null ? u.v * 60 : null) : null;   // older saves kept in/s
  if (u && (u.d != null || uv != null)) return { d: u.d != null ? u.d : auto.d, v: uv != null ? uv : auto.v, user: true, auto };
  return Object.assign({ user: false, auto }, auto);
}
// Back gauge X and R for a step (mm, as BendCut reads them). X always comes from the edge-to-bend-line distance and the finger
// edge in use (G54/G55), so it is not typed on the step card; R is the simulator's setting or the operator's own typed value.
function gaugeXR(st) {
  const b = st.b, ax = gaugeRead(b) + (S.cfg.machine.rOffset || 0), ar = gaugeHeight(b), u = bendTools(S.model.groups.length)[st.gid] || {};
  const x = ax, r = u.gr != null ? u.gr * IN : ar;
  return { x, r, ax, ar, dx: 0, dr: r - ar, user: u.gr != null };
}
// before the stroke when the formed flange already sits in the fingers' path; otherwise from the pinch point at the set speed
const moveBefore = st => !!(st.gauge && st.gauge.pFirst <= 0);
function gaugeDY(st, p) {
  const mv = gaugeMove(st); if (!(mv.d > 0)) return 0;
  if (moveBefore(st)) return mv.d * IN;
  if (!(mv.v > 0)) return 0;
  return Math.min(mv.d, mv.v / 60 * Math.max(0, p) * bendSec()) * IN;
}
// the part runs into the fingers at this point of the stroke with the step's gauge move
function gaugeHitAt(st, p) {
  const g = st.gauge; if (!g || !g.hitAt) return false; const N = g.hitAt.length, k = clamp(Math.round(p * (N - 1)), 0, N - 1);
  if (!g.hitAt[k]) return false; const need = g.needAt ? g.needAt[k] : g.delta; return gaugeDY(st, k / (N - 1)) + gaugeXR(st).dx + 0.05 < need;
}
function gaugeStillHits(st) { const g = st.gauge; if (!g || !g.hitAt) return -1; for (let k = 0; k < g.hitAt.length; k++) if (gaugeHitAt(st, k / (g.hitAt.length - 1))) return k / (g.hitAt.length - 1); return -1; }
function updateGauge() {
  const st = S.steps[S.stepIdx], al = $('gAlert'), R = st.b.R, xr = gaugeXR(st), dy = gaugeDY(st, S.p) + xr.dx, mv = gaugeMove(st);
  if (gaugeGroup) { gaugeGroup.position.y = dy; gaugeGroup.position.z = xr.dr; }
  if (S.dimLine) S.dimLine.scale.y = Math.max(0.001, R + dy);
  const hit = gaugeHitAt(st, S.p);
  (S.fingerMats || []).forEach(mt => mt.color.set(hit ? 0xe5484d : 0xc7ccd1));
  if (!(mv.d > 0) && !hit) { al.hidden = true; return; }
  al.hidden = false;
  const x0 = xr.x;
  if (hit) { al.className = 'galert bad'; al.textContent = 'The part is hitting the back gauge fingers here. Set a longer or faster gauge move for this step.'; }
  else { al.className = 'galert good'; al.textContent = `Gauge moves back X ${inch(x0)} → ${inch(x0 + mv.d * IN)} ${moveBefore(st) ? 'before the stroke' : 'at ' + mv.v + ' in/min from the start of the bend'}.`; }
}
// how many punch and die segments the operator handles over the whole part (first setup plus every change)
// a gap as a shop fraction (nearest 1/16 in)
function fracIn(inch) { const e = Math.max(1, Math.round(inch * 16)), g = (x, y) => (y ? g(y, x % y) : x), d = g(e, 16); return (e / d) + '/' + (16 / d) + '"'; }
function toolPieces() {
  const cnt = k => !k ? 0 : k.split ? [].concat(...k.split).length : k.parts.length;
  let n = 0; S.steps.forEach((st, i) => { const p = cnt(st.ev.stack), d = st.ev.dieStack ? cnt(st.ev.dieStack) : p; if (i === 0) n += p + d; else { if (st.changePunch) n += p; if (st.changeDie) n += d; } });
  return n;
}
const gapTxt = k => k.gap ? ' (' + fracIn(k.gap) + ' gaps)' : '';
const shortStack = k => k.split ? k.split.map(x => x.join('+') + '"').join(' | ') : k.parts.map(x => x + '"').join(' + ') + gapTxt(k);
const stackText0 = k => { if (!k) return 'none fits'; if (k.split) return k.split.map(x => x.map(y => y + '"').join(' + ')).join('  |  ') + ' (separate blocks)'; return k.parts.map(x => x + '"').join(' + ') + (k.gap ? ', spaced ' + fracIn(k.gap) + ' apart' : '') + (k.parts.length > 1 ? ' = ' + (k.length / IN).toFixed(2) + '"' : ''); };
const stackText = st => st.ev.dieStack ? 'Punch ' + stackText0(st.ev.stack) + ' \u00b7 Die ' + stackText0(st.ev.dieStack) : stackText0(st.ev.stack);
const FOOT = () => S.cfg.machine.fingerFoot || 25.4;
// R axis (BendCut): finger height, 0 = top of the lower finger level with the top of the die. Lower edge: sheet centred on the lower finger, or the finger resting on the die top when X is over the die
const gaugeHeight = b => b.fingerZ != null ? b.fingerZ : (b.fingerPos === 'toe' ? S.model.t : 0);
const gaugeRead = b => b.R - (b.fingerPos === 'toe' ? 0 : FOOT());   // BendControl references the lower (extended) edge; the upper edge sits 1.000 in behind it
const fingerLabel = b => b.fingerPos === 'toe' ? 'Bottom position: the sheet touches the lower (extended) edge' : 'Top position: the sheet touches the upper edge, 1.000" behind the lower edge';
// reminder for the operator: where the part sits along the tooling for this bend
// a rough size for people at the brake: nearest 1/8 in, as a fraction
function approxIn(mm) {
  const e = Math.max(1, Math.round(mm / 25.4 * 8)), w = Math.floor(e / 8), r = e % 8, g = (x, y) => (y ? g(y, x % y) : x), d = r ? g(r, 8) : 1;
  return (w ? w + (r ? ' ' : '') : '') + (r ? (r / d) + '/' + (8 / d) : '') + '"';
}
function updateShiftNote() {
  const el = $('sAlert'); if (!el) return;
  const st = S.view === 'brake' && S.steps && S.steps[S.stepIdx]; let t = '';
  if (st && st.b) {
    const b = st.b, side = s => s === 'left' ? 'LEFT' : 'RIGHT';
    const other = s => s === 'left' ? 'right' : 'left';
    if (b.shift) t = (b.layout && b.layout.pref) ? `\u2194 Slide the part to the ${side(b.shift)} end of the tooling so the flange already bent hangs past the end and clears the die (by eye).` : `\u2194 Slide the part to the ${side(b.shift)} end of the tooling so it clears the tools (by eye).`;
    else if (b.split && b.layout && b.layout.blockShifts && b.layout.blockShifts.some(Boolean)) t = '\u2194 Line the flanges up with the tool blocks (' + b.layout.blockShifts.map((s, i) => `flange ${i + 1} ${s ? side(s) + ' end' : 'centred'}`).join(', ') + ') so the bent walls clear the tools (by eye).';
    else if (st.reuseStack && b.slack > 25) t = '\u2194 Tooling is longer than this bend: centre the part by eye.';
  }
  el.textContent = t; el.hidden = !t;
}
function applyAll() {
  if (!S.model) return;
  if (Guide.enabled && Guide.motion) applyGuideMotion();
  else if (S.view === 'part') { S.hitV = null; applyPart(); $('gAlert').hidden = true; if ($('cAlert')) $('cAlert').hidden = true; } else { buildTools(); applyBrake(); }
  updateShiftNote();
  const g = S.geo.attributes; g.position.needsUpdate = g.normal.needsUpdate = g.color.needsUpdate = true;
  placeSideTags(); updateReadout(); markSteps(); S.dirty = true;
}

/* ---------------- brake tooling scene ---------------- */
function extrudeYZ(poly, L) {
  const shape = new THREE.Shape(poly.map(p => new THREE.Vector2(p[0], p[1])));
  const g = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false });
  g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1)); g.translate(-L / 2, 0, 0); return g;
}
const mkSteel = (hex, op) => { const m = new THREE.MeshStandardMaterial({ color: hex, metalness: 0.45, roughness: 0.4, transparent: op < 1, opacity: op }); m.userData.kind = 'steel'; return m; };
let toolsKey = '', gaugeGroup = null;
function disposeSceneObjects(root) {
  const geometries = new Set(), materials = new Set();
  root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    if (object.material) (Array.isArray(object.material) ? object.material : [object.material]).forEach(material => materials.add(material));
  });
  geometries.forEach(geometry => geometry.dispose());
  materials.forEach(material => material.dispose());
  root.clear();
}
function buildTools(st = S.steps[S.stepIdx]) {
  const b = st.b, die = st.ev.die, L = st.ev.stack ? st.ev.stack.length : 50;
  const key = [st.i, !!S.cfg.machine.handlesDown, !!st.ev.handlesOff, JSON.stringify([st.ev.stack, st.ev.dieStack]), b.fingerPos || 'low', (b.fingerZ || 0).toFixed(2), (b.toolOff || 0).toFixed(1), JSON.stringify(b.toolBlocks || ''), JSON.stringify(b.dieBlocks || ''), S.cfg.dies.map(d => d.width + ':' + d.height + ':' + d.v + ':' + d.angle).join(), b.punch.id + (b.punch.reliefBack ? '~back' : ''), b.R.toFixed(2), L.toFixed(1), JSON.stringify([S.cfg.machine.fingerWidth, S.cfg.machine.fingerHeight, S.cfg.machine.fingerBody, S.cfg.machine.fingerFoot, S.cfg.machine.fingerBelow, S.cfg.machine.slotW, S.cfg.machine.slotD]), S.cfg.punches.map(p => p.height + ':' + p.throat + ':' + p.tipRadius).join()].join('|');
  if (key === toolsKey && toolsGroup.children.length) return;
  toolsKey = key;
  disposeSceneObjects(toolsGroup);
  const addMesh = (geo, color, edge) => { const mm = new THREE.Mesh(geo, mkSteel(color, 1)); toolsGroup.add(mm); if (edge) { const ls = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), new THREE.LineBasicMaterial({ color: 0x1b2227, transparent: true, opacity: 0.55 })); mm.add(ls); } return mm; };
  const blocks = b.toolBlocks && b.toolBlocks.length ? b.toolBlocks : [{ c: b.toolOff || 0, len: L }];
  S.punchMeshes = []; S.frameMeshes = []; S.punchToolMeshes = []; S.dieMeshes = []; S.clampMeshes = []; S.fingerGroups = [];
  // each block is drawn as the separate segments it is made of (e.g. a 2 in and a 1.5 in punch), with a thin seam between them
  const segsOf = (len, st) => {
    const groups = !st ? [] : st.split ? st.split : [st.parts];
    const gp = st && st.gap ? st.gap * IN : 0;
    let best = null; groups.forEach(g => { const sum = g.reduce((x, y) => x + y, 0) * IN + gp * (g.length - 1); if (!best || Math.abs(sum - len) < Math.abs(best.sum - len)) best = { g, sum }; });
    return best && Math.abs(best.sum - len) < 1 ? { segs: best.g.map(x => x * IN), gap: gp } : { segs: [len], gap: 0 };
  };
  const eachSeg = (c, len, st, fn) => { const r = segsOf(len, st); let x = c - len / 2; r.segs.forEach(l => { fn(x + l / 2, Math.max(1, l - 0.6)); x += l + r.gap; }); };
  const addDie = (c, len) => eachSeg(c, len, st.ev.dieStack || st.ev.stack, (cc, l) => {   // die body + its 0.5 x 0.5 in tang in the slot
    const body = addMesh(extrudeYZ(SM.dieProfile(die), l), 0x7d8a94, true);
    const tang = addMesh(new THREE.BoxGeometry(l, 12.7, 12.7).translate(0, 0, -die.height - 6.35), 0x6f7c86, true);
    body.position.x = tang.position.x = cc; S.dieMeshes.push(body, tang); });
  (b.dieBlocks || []).forEach(dbk => addDie(dbk.c, dbk.len));
  blocks.forEach(bl => {   // the tooling may be slid along the bend line or split into separate blocks
    if (!b.dieBlocks) addDie(bl.c, bl.len);
    eachSeg(bl.c, bl.len, st.ev.stack, (cc, l) => { const pm = addMesh(extrudeYZ(SM.punchProfile(b.punch, 0), l), 0x9aa7b1, true); pm.position.x = cc; S.punchMeshes.push(pm); S.punchToolMeshes.push(pm); });
  });
  const punchDetails = toolSetupDetails(st.ev.stack, blocks);
  const dieDetails = toolSetupDetails(st.ev.dieStack || st.ev.stack, b.dieBlocks || blocks);
  const labelTool = (mesh, role, name, details, z) => {
    if (!mesh) return;
    const label = createToolLabel(role, name, details);
    label.position.set(0, 0, z);
    label.visible = toolLabelsVisible;
    mesh.add(label);
  };
  labelTool(S.punchToolMeshes[0], 'PUNCH', b.punch.name, punchDetails, (b.punch.height || 100) * 0.6);
  labelTool(S.dieMeshes[0], 'DIE', die.name, dieDetails, -die.height * 0.55);
  $('toolNames').textContent = `Punch: ${b.punch.name}. ${punchDetails.join('. ')}. Die: ${die.name}. ${dieDetails.join('. ')}.`;
  // back gauge: bar + two flat-faced fingers, front faces at y = R
  
  { // the T-slot base the dies sit on (measured from the team's CAD: 2.362 in wide, 1.19 in tall, 0.5 in slot for the die tang); below it the machine is drawn as a plain block
    const M0 = S.cfg.machine, th = M0.tableHalf || 30, bh = M0.bedHalf || 420.29, bt = M0.baseH || 30.23, sh = M0.slotHalf || 6.92, sdp = M0.slotDepth || 13.34, tc = (b.dieBlocks || blocks).reduce((a, q) => a + q.c, 0) / (b.dieBlocks || blocks).length;
    const H = die.height, sec = [[-th, -H - bt], [th, -H - bt], [th, -H], [sh, -H], [sh, -H - sdp], [-sh, -H - sdp], [-sh, -H], [-th, -H]];
    addMesh(extrudeYZ(sec, 2 * bh), 0x6b767e, true).position.x = tc;
    // 1/4-20 hex head bolts in the tapped holes, tightened from the front of the base (they clamp the die tangs): 3, 9 and 15 in each side of centre
    const bz = -H - bt + 21.97, stand = 7.9;   // bolt axis height (from the team's CAD); the head stands about 5/16 in off the face
    const hexG = new THREE.CylinderGeometry(6.41, 6.41, 4.0, 6), shankG = new THREE.CylinderGeometry(3.17, 3.17, stand - 4.0, 16);
    [-381, -228.6, -76.2, 76.2, 228.6, 381].forEach(xb => [-1].forEach(sd => {   // front side only
      const h = addMesh(hexG.clone().rotateY(Math.PI / 6), 0x3a4148, true); h.position.set(tc + xb, sd * (th + stand - 2.0), bz);
      const sk = addMesh(shankG.clone(), 0x8a949c, false); sk.position.set(tc + xb, sd * (th + (stand - 4.0) / 2), bz);
    }));
    // punch holder from the team's CAD (mount bar, clamp plates and clamp handles); it rides with the punch
    const PH = window.PUNCH_HOLDER;
    if (PH) {
      const mk = (d, color, edge) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(d.pos, 3)); g.setIndex(d.idx); g.computeVertexNormals();
        const mm = new THREE.Mesh(g, mkSteel(color, 1)); mm.material.side = THREE.DoubleSide; if (edge) mm.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({ color: 0x1b2227, transparent: true, opacity: 0.45 }))); return mm; };
      const holder = new THREE.Group(), inner = new THREE.Group(); holder.add(inner); inner.position.z = (b.punch.height || 119.9) - 119.9;
      inner.add(mk(PH.mount, 0x55606a, true)); PH.plates.forEach(p => inner.add(mk(p, 0x7a858f, true)));
      const down = !!S.cfg.machine.handlesDown, axisZ = 145.0;
      if (st.ev.handlesOff) PH.handleX.forEach(hx => {   // button head cap screws in place of the handles for this bend
        const hd = new THREE.Mesh(new THREE.CylinderGeometry(5.55, 5.55, 3.4, 20), mkSteel(0x2a2e33, 1)); hd.position.set(hx, -14.6 - 1.7, axisZ); inner.add(hd); S.clampMeshes.push(hd); });
      else PH.handleX.forEach(hx => { const piv = new THREE.Group(); piv.position.set(hx, 0, axisZ); if (down) piv.rotation.y = Math.PI;
        PH.handle.forEach((p, k) => { const mm = mk(p, k === 1 ? 0x22272c : 0xa9b3bb, false); mm.position.set(0, 0, -axisZ); piv.add(mm); }); inner.add(piv); S.clampMeshes.push(piv); });
      holder.position.x = tc; toolsGroup.add(holder); S.punchMeshes.push(holder);
    }
    // bed plate under the base and the two side frames behind the die (team's CAD, T-SlotBase.stp)
    const F = SM.FRAME;
    addMesh(new THREE.BoxGeometry(2 * bh, 2 * F.plateHalf, F.plateDepth).translate(0, 0, -H - bt - F.plateDepth / 2), 0x59636b, true).position.x = tc;
    const fpoly = F.poly.map(q => [q[0], q[1] - H]);
    [-1, 1].forEach(sd => { const fm = addMesh(extrudeYZ(fpoly, F.xOut - F.xIn), 0xa3acb3, true); fm.material.transparent = true; fm.material.opacity = 0.5; fm.material.depthWrite = false; fm.position.x = tc + sd * (F.xIn + F.xOut) / 2; S.frameMeshes = (S.frameMeshes || []); S.frameMeshes.push(fm); });
  }
  gaugeGroup = new THREE.Group(); toolsGroup.add(gaugeGroup); S.fingerMats = [];
  const M = S.cfg.machine, half = (M.fingerWidth || 50.8) / 2, fh = M.fingerHeight, below = M.fingerBelow != null ? M.fingerBelow : 9.525, body = M.fingerBody || 76.2, foot = M.fingerFoot || 25.4, sw = (M.slotW || 31.78) / 2, sd = M.slotD || 29.2, rr = (fh + below) / 2, cz = (fh - below) / 2, R = b.R;
  const put = (mm, grp) => { toolsGroup.remove(mm); mm.material.side = THREE.DoubleSide; grp.add(mm); return mm; };
  // gauge bar and carriage behind the fingers
  put(addMesh(new THREE.BoxGeometry(260, 26, 50).translate(0, R + body + 13, 5), 0x66737d, true), gaugeGroup);
  const yc = R + body - rr, arc = []; for (let i = 0; i <= 12; i++) { const a = -Math.PI / 2 + Math.PI * i / 12; arc.push([yc + rr * Math.cos(a), cz + rr * Math.sin(a)]); }
  const blockPoly = [[R - foot, -below], [R + body - sd, -below], [R + body - sd, fh], [R, fh], [R, 0], [R - foot, 0]];
  const tangPoly = [[R + body - sd, -below], [yc, -below]].concat(arc, [[yc, fh], [R + body - sd, fh]]);
  (b.fingers.length ? b.fingers : [0]).forEach(fx => {
    const fg = new THREE.Group(); fg.position.x = fx; gaugeGroup.add(fg); S.fingerGroups.push(fg);
    if (b.fingerPos === 'toe') { fg.position.y = foot; fg.position.z = gaugeHeight(b); }   // bottom position: the sheet touches the lower edge, the upper edge stands 1 in behind it
    const mk = (poly, w, x0) => { const mm = put(addMesh(extrudeYZ(poly, w).translate(x0, 0, 0), 0xc7ccd1, true), fg); S.fingerMats.push(mm.material); return mm; };
    mk(blockPoly, 2 * half, 0); const tw = half - sw; mk(tangPoly, tw, sw + tw / 2); mk(tangPoly, tw, -(sw + tw / 2));
    put(addMesh(new THREE.CylinderGeometry(3.97, 3.97, 2 * half + 6, 20).rotateZ(Math.PI / 2).translate(0, yc, cz), 0x2b3238, false), fg);   // 5/16 dowel pin
    [-12.7, 12.7].forEach(hx => put(addMesh(new THREE.CylinderGeometry(3.2, 3.2, 0.6, 16).rotateX(Math.PI / 2).translate(hx, R - 12.7, 0.2), 0x20262b, false), fg));   // 1/4-20 tapped holes
  });
  // R dimension line on top of the fingers
  const pts = [new THREE.Vector3(0, 0, fh + 9), new THREE.Vector3(0, R, fh + 9)];
  const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, fh + 12), new THREE.Vector3(0, 1, fh + 12)]), new THREE.LineBasicMaterial({ color: C.accent })); toolsGroup.add(ln); S.dimLine = ln; S.dimR = R;
  const tick = (y, grp) => { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-8, y, fh + 12), new THREE.Vector3(8, y, fh + 12)]), new THREE.LineBasicMaterial({ color: C.accent })); (grp || toolsGroup).add(l); };
  tick(0); tick(R, gaugeGroup);
  // die centre line marker on the bed
  const cl = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-L / 2 - 20, 0, 0.2), new THREE.Vector3(L / 2 + 20, 0, 0.2)]), new THREE.LineDashedMaterial({ color: C.accent, dashSize: 6, gapSize: 4 })); cl.computeLineDistances(); toolsGroup.add(cl);
}

/* ---------------- views ---------------- */
function fitPart() {
  camera.fov = 32; camera.updateProjectionMatrix();
  const s = S.size, r = Math.max(s.x, s.y, s.z) * 0.9 + 30, tgt = new THREE.Vector3(0, 0, Math.min(s.z, 60) / 2);
  controls.target.copy(tgt); camera.position.set(tgt.x + r * 0.9, tgt.y - r * 1.5, tgt.z + r * 1.1); controls.update();
}
function fitBrake(kind) {
  const st = S.steps[S.stepIdx], R = st.b.R, ext = Math.max(280, (st.b.frontLeg + R) * 1.35 + 120, kind === 'side' ? 0 : (st.ev.span || 0) * 1.5 + 120);
  controls.target.set(0, R * 0.2, 30);
  if (kind === 'side') { camera.fov = 13; camera.updateProjectionMatrix(); camera.position.set(Math.max(1000, ext / (2 * Math.tan(6.5 * Math.PI / 180))), R * 0.2, 70); }
  else { camera.fov = 30; camera.updateProjectionMatrix(); camera.position.set(260 + ext * 0.6, -(260 + ext * 0.7), 200 + ext * 0.3); }
  controls.update();
}
function setView(v, force) {
  if (!force && S.view === v) return;
  S.view = v; S.playing = false; toolsKey = '';
  $('legend').style.display = '';
  if (v === 'part') { if (S.size) fitPart(); } else { setHead(0); if (S.steps.length) fitBrake(S.cam); }
  applyAll(); updateBar();
}
function setCam(k) { S.cam = k; fitBrake(k); S.dirty = true; }

/* ---------------- HUD / bar ---------------- */
function rd(label, val, hot) { return `<div class="rd${hot ? ' hot' : ''}"><b>${label}</b><span>${val}</span></div>`; }
function updateReadout() {
  const el = $('readout'); if (!S.model) { el.innerHTML = ''; return; }
  if (S.view === 'part') {
    const f = S.flat, m = S.model, mat = SM.matchMaterial(S.cfg, m.t, m), done = Math.floor(S.tt + 1e-6);
    el.innerHTML = rd('Flat blank', `${inch(f.width, 2)} \u00d7 ${inch(f.height, 2)}`) + rd('Sheet', `${mat.name} 5052`) + rd('Bends formed', `${done} / ${m.groups.length}`) + (S.model.warnings.length ? rd('Notes', S.model.warnings.length + ' \u2014 see Bends tab') : '');
  } else {
    const st = S.steps[S.stepIdx], b = st.b, off = S.cfg.machine.rOffset || 0;
    el.innerHTML = rd('Gauge X (lower edge)', inch(gaugeXR(st).x + gaugeDY(st, S.p)), true) + rd('Gauge R (height)', inch(gaugeXR(st).r)) + rd('Finger', b.fingerPos === 'toe' ? 'G54 - lower edge' : 'G55 - upper edge') + rd('Punch', b.punch.name.split(' ').slice(0, 3).join(' ')) + rd('Die', st.ev.die ? st.ev.die.name.replace(/^Acute Die /, 'Acute ') : '\u2014') + rd('Punch stack', st.ev.stack ? shortStack(st.ev.stack) : '\u2014') + rd('Die stack', st.ev.stack ? shortStack(st.ev.dieStack || st.ev.stack) : '\u2014') + rd('Bend angle', `${mang(st.angle).toFixed(0)}\u00b0 \u00b7 ${mang(S.p * st.angle).toFixed(0)}\u00b0 now`);
  }
}
function updateBar() {
  if (!S.model) return;
  const N = S.steps.length, lab = $('barLab'), sl = $('slider');
  $('bPlay').innerHTML = S.playing ? '&#10073;&#10073;' : '&#9654;';
  const stage = Guide.enabled && Guide.motion?.stage;
  $('bPlay').disabled = sl.disabled = !!stage && stage.kind === 'complete';
  $('bPlay').setAttribute('aria-label', S.playing ? 'Pause' : stage && Guide.progress >= 1 ? 'Replay action' : 'Play');
  sl.setAttribute('aria-label', stage ? stage.title + ' progress' : 'Progress');
  if (stage) {
    sl.max = 1000; sl.value = Math.round(Guide.progress * 1000);
    lab.textContent = `${stage.title} \u00b7 ${Math.round(Guide.progress * 100)}%`;
    return;
  }
  if (S.view === 'part') {
    sl.max = N * 1000; sl.value = (S.unfold ? N - S.tt : S.tt) * 1000 / 1;
    sl.value = Math.round((S.unfold ? (N - S.tt) : S.tt) * 1000);
    lab.textContent = S.unfold ? `unfolded ${(N - S.tt).toFixed(1)} of ${N}` : `formed ${S.tt.toFixed(1)} of ${N}`;
  } else {
    const h = S.h == null ? S.p : S.h; sl.max = 1000; sl.value = Math.round((S.unfold ? 1 - h : h) * 1000);
    lab.textContent = `step ${shownNum(S.stepIdx)} of ${N} \u00b7 ` + (S.p <= 0 && (S.ap == null ? 1 : S.ap) < 1 ? 'punch coming down' : `stroke ${Math.round(S.p * 100)}%`);
  }
}
const shownNum = i => S.unfold ? S.steps.length - i : i + 1;

/* ---------------- animation loop ---------------- */
let lastT = 0;
function tick(t) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, (t - lastT) / 1000 || 0); lastT = t;
  if (S.model && S.playing) {
    const N = S.steps.length;
    if (Guide.enabled && Guide.motion) {
      Guide.progress = clamp((t - Guide.started) / Guide.motion.duration, 0, 1);
      if (Guide.progress >= 1) S.playing = false;
    } else if (S.view === 'part') {
      const speed = 0.55, dir = S.unfold ? -1 : 1;
      S.tt = clamp(S.tt + dir * speed * dt, 0, N);
      S.stepIdx = clamp(Math.ceil(S.tt - 1e-6) - 1, 0, N - 1) || 0;
      if ((dir > 0 && S.tt >= N) || (dir < 0 && S.tt <= 0)) S.playing = false;
    } else {
      const dir = S.unfold ? -1 : 1, h0 = S.h == null ? S.p : S.h; setHead(h0 + dir * 0.34 * dt);
      if ((dir > 0 && S.h >= 1) || (dir < 0 && S.h <= 0)) S.playing = false;
    }
    applyAll(); updateBar();
  }
  if (controls.update() || S.dirty) { S.dirty = false;
    toolCallouts.update(scene, camera, vp.clientWidth, vp.clientHeight);
    // a side frame between the camera and the part (looking along the bed from outside it) is hidden so it does not block the view
    (S.frameMeshes || []).forEach(fm => { const dx = camera.position.x - fm.position.x, sd = Math.sign(fm.position.x - controls.target.x); fm.visible = !(sd * dx > 0 && Math.abs(dx) > 1.2 * Math.abs(camera.position.y - controls.target.y)); });
    catcher.visible = Look.real && grid.visible;
    if (Look.real) scene.traverse(o => { if (o.isMesh && o.userData.looked !== true && o.material && o.material.userData && o.material.userData.kind) styleMesh(o); });   // meshes built since the last frame
    if (Look.real && Look.composer) Look.composer.render(); else renderer.render(scene, camera); }
}

/* Bend line to the edge the back gauge touches, the same number the drawing dimensions (flat part, mm) */
function edgeDists() {
  S.edgeDist = {}; const m = S.model;
  try {
    const gaugeR = {}; S.steps.forEach(st => { const R = st.ev && st.ev.ok && st.ev.best && st.ev.best.R; if (R > 0) m.edges.forEach(e => { if (e.group === st.gid) gaugeR[e.i] = R; }); });
    const data = window.Drawing.flatData(SM, m, { gaugeR });
    data.bends.forEach(b => { const e = m.edges[b.i], gid = e && e.group; if (gid == null || S.edgeDist[gid] != null) return; const d = b.gaugeFar != null ? b.gaugeFar : b.edgeDist; if (d > 0) S.edgeDist[gid] = d; });
  } catch (e) { /* the card falls back to the gauge distance */ }
}
/* ---------------- steps panel ---------------- */
function stepHTML(st, label) {
  const b = st.b, off = S.cfg.machine.rOffset || 0, ev = st.ev, chips = [];
  if (st.flipPart) chips.push('<span class="chip flip">Flip part over</span>');
  if (st.ev.handlesOff) chips.push('<span class="chip warn">Clamp handles off for this bend: the part would hit them. Take the punch clamp handles off and clamp the punches with 1/4-20 button head cap screws, then put the handles back after this bend</span>');
  if (st.rotate) chips.push('<span class="chip flip">Rotate to next bend line</span>');
  if (st.ev.dieFallback) chips.push(`<span class="chip warn">Uses the ${st.ev.dieFallback.to.name} instead of the usual ${st.ev.dieFallback.from ? st.ev.dieFallback.from.name : 'die'}: nothing else clears. A different V changes the inside radius and the flange lengths, so make a test bend first</span>`);
  if (S.plan.unifiedPunch && b.punch.id === S.plan.unifiedPunch) {}
  else if (b.punch.fallback) chips.push(`<span class="chip warn">${b.punch.name}: none of the punches normally used can make this bend, so the simulator tried the rest of your library</span>`);
  else if (!b.punch.primary) { if (!ev.userPunch) chips.push(`<span class="chip warn">${b.punch.name} needed</span>`); }
  if (b.punch.throat) chips.push(`<span class="chip">Gooseneck relief faces ${b.punch.reliefBack ? 'the back gauge' : 'you (front)'}</span>`);
  if (b.foldedContact) chips.push('<span class="chip warn">The back gauge touches a flange bent earlier: check this flange length after the bend</span>');
  { const gr = S.model.groups[st.gid] ? S.model.groups[st.gid].r : 0; if (!b.punch.heavy && gr >= 2.5 && !ev.userPunch && !S.plan.unifiedPunch && !b.punch.fallback) chips.push(`<span class="chip warn">The heavy duty punch cannot make this bend and no gooseneck has a ${inch(gr)} tip: the ${b.punch.name} is used${b.punch.heavyAlt ? ' (closest fit)' : ' because the 88\u00b0 gooseneck cannot clear either'}, so the inside radius may come out slightly tighter than drawn</span>`); }
  b.soft.forEach(s => chips.push(`<span class="chip warn">${s}</span>`)); b.reasons.forEach(s => chips.push(`<span class="chip bad">${s}</span>`));
  { const own = new Set(SM.poolFor(Object.assign({}, S.cfg, { usePlanned: false }), st.ev.die).concat(SM.poolFor(Object.assign({}, S.cfg, { usePlanned: false }), b.punch)).map(x => +(+x).toFixed(2))), pl = [...new Set(((st.ev.stack && (st.ev.stack.split ? [].concat(...st.ev.stack.split) : st.ev.stack.parts)) || []).map(x => +(+x).toFixed(2)).filter(x => !own.has(x)))];
    if (pl.length) chips.push('<span class="chip flip">Needs the planned ' + pl.map(x => x + '"').join(', ') + ' tooling</span>'); }
  if (b.split) chips.push('<span class="chip flip">Split tooling: ' + b.toolBlocks.length + ' separate blocks</span>');
  if (st.toolChange) chips.push('<span class="chip warn">' + (st.changePunch && !st.changeDie ? 'Punch change only (die stays)' : !st.changePunch && st.changeDie ? 'Die change only (punch stays)' : 'Punch and die change') + ' before this bend' + (st.changeWhy ? ': the ' + st.changeWhy.stack.reduce((x, y) => x + y, 0).toFixed(2).replace(/\.?0+$/, '') + '&quot; stack from the last bend ' + (/beside this bend/.test(st.changeWhy.reason) ? 'would press on the part beside this bend' : 'does not fit here (' + st.changeWhy.reason.replace(/^a part of the sheet hits /, 'the part hits ') + ')') : '') + '</span>');
  if (b.handleDownWarn && !S.cfg.machine.handlesDown) chips.push('<span class="chip warn">Keep the punch clamp handles turned up: turned down they would hit the part</span>');
  if (b.angledContact) chips.push('<span class="chip warn">The gauge touches a sloped flange: the length can be off, so measure it after this bend</span>');
  if (b.fingerMiss) chips.push(`<span class="chip warn">The ${b.fingerMiss === 'toe' ? 'lower' : 'upper'} finger edge cannot be used for this bend (${b.fingerMiss === 'toe' ? 'the sheet does not reach it clear of the tools' : 'the flange is too short to reach it clear of the die'}), so the ${b.fingerPos === 'toe' ? 'lower' : 'upper'} edge is used</span>`);
  if (!ev.ok && (ev.userPunch || ev.userDie || b.userFinger)) chips.unshift('<span class="chip bad">Blocked with the tools you picked for this bend. Press \u21ba to go back to the simulator\u2019s choice</span>');
  const bt = bendTools(S.model.groups.length)[st.gid] || {};
  // each list shows the setting in use (the simulator's, or the operator's own); a ↺ beside an own choice goes back to the simulator's
  const sel = (key, opts, cur, label, user) => `<select class="bsel" data-g="${st.gid}" data-k="${key}" aria-label="${label} for bend ${st.gid + 1}">${opts.map(([v, t]) => `<option value="${v}"${(cur || '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select>${user ? ` <span class="mv bselr" role="button" tabindex="0" data-g="${st.gid}" data-k="${key}" title="Back to the simulator's choice" aria-label="Reset ${label.toLowerCase()} for bend ${st.gid + 1}">\u21ba</span>` : ''}`;
  const short = n => String(n).replace(/\s+(Punch|Die)\b/i, '');
  const pSel = sel('punch', S.cfg.punches.map(p => [p.id, short(p.name)]), bt.punch || b.punch.id, 'Punch', !!bt.punch);
  const dSel = sel('die', S.cfg.dies.map(d => [d.id, short(d.name)]), bt.die || ev.die.id, 'Die', !!bt.die);
  const fSel = sel('finger', [['toe', 'G54 - Finger lower edge'], ['riser', 'G55 - Finger upper edge']], bt.finger || (b.fingerPos === 'toe' ? 'toe' : 'riser'), 'Gauge finger', !!bt.finger);
  // punch and die stacks: the simulator's, or one the operator picks from the stacks the pieces on hand can make for this bend
  const stKey = k => k ? k.parts.join('+') + '|' + (+(k.gap || 0)).toFixed(4) : '';
  const stLbl = k => !k ? 'none fits' : k.split ? k.split.map(x => x.join('+') + '"').join(' | ') : k.parts.map(x => x + '"').join(' + ') + (k.parts.length > 1 ? ' = ' + (k.length / IN).toFixed(2) + '"' : '') + gapTxt(k);
  const stSel = (key, tool, cur, user, label) => {
    let L = []; try { L = ev.span ? SM.toolStacks(S.cfg, ev.span, SM.poolFor(S.cfg, tool)).slice(0, 10) : []; } catch (e) {}
    if (cur && !cur.split && !L.some(k => stKey(k) === stKey(cur))) L.unshift(cur);
    S.stackOpts = S.stackOpts || {}; S.stackOpts[st.gid + key] = L;
    if (cur && cur.split && !L.length) return stLbl(cur);   // separate blocks: shown, not picked
    if (cur && cur.split) return sel(key, [['split', stLbl(cur)]].concat(L.map((k, n) => [String(n), stLbl(k)])), 'split', label, user);
    const opts = L.map((k, n) => [String(n), stLbl(k)]);
    const curV = cur ? String(L.findIndex(k => stKey(k) === stKey(cur))) : '';
    return sel(key, opts, curV, label, user);
  };
  const psSel = stSel('pstack', b.punch, ev.stack, !!ev.userPStack, 'Punch stack');
  const dsSel = stSel('dstack', ev.die, ev.dieStack || ev.stack, !!ev.userDStack, 'Die stack');
  if (!ev.ok && (ev.userPStack || ev.userDStack) && !(ev.userPunch || ev.userDie || b.userFinger)) chips.unshift('<span class="chip bad">Blocked with the stack you picked for this bend. Press \u21ba to go back to the simulator\u2019s stack</span>');
  const mvs = gaugeMove(st), hitP = gaugeStillHits(st), xr = gaugeXR(st), x0 = xr.x;
  if (Math.abs(xr.dx) > 0.0127) chips.push(`<span class="chip warn">X is ${inch(Math.abs(xr.dx), 3)} ${xr.dx > 0 ? 'farther from' : 'closer to'} the die than the simulator's ${inch(xr.ax, 3)}: the bend line moves the same amount, so this flange comes out ${inch(Math.abs(xr.dx), 3)} ${xr.dx > 0 ? 'longer' : 'shorter'} than drawn</span>`);
  if (b.fingerPos !== 'toe' && xr.x - (S.cfg.machine.rOffset || 0) < ev.die.width / 2) chips.push(`<span class="chip bad">With the upper edge, X must be at least ${inch(ev.die.width / 2)} (half the width of the ${ev.die.name.replace(/\s+Die\b/, '')} die): at ${inch(xr.x)} the lower finger sits over the die and hits it. Use the lower edge for this bend</span>`);
  if (Math.abs(xr.dr) > 0.0127) chips.push(`<span class="chip warn">R differs from the simulator's ${inch(xr.ar, 3)}: check that the sheet edge sits square against the ${b.fingerPos === 'toe' ? 'lower' : 'upper'} finger edge and the finger clears the die</span>`);
  if (st.gauge && !mvs.user) chips.push(`<span class="chip warn">Gauge moves back ${moveBefore(st) ? 'before the stroke' : 'during the bend'}: a flange bent earlier swings into the fingers</span>`);
  if (hitP >= 0) chips.push(`<span class="chip bad">With this gauge move the part hits the fingers at about ${Math.round(hitP * 100)}% of the bend. Move farther or faster (simulator: ${mvs.auto.d.toFixed(2)}&quot; at ${mvs.auto.v} in/min)</span>`);
  if (mvs.d > 0 && x0 + mvs.d * IN > S.cfg.machine.rMax) chips.push(`<span class="chip bad">X ${inch(x0 + mvs.d * IN)} after the move is past the X travel of ${inch(S.cfg.machine.rMax)}</span>`);
  const ed = S.edgeDist && S.edgeDist[st.gid] != null ? S.edgeDist[st.gid] : (ev.ok ? b.R : null);
  return `<div class="step" role="button" tabindex="0" data-i="${st.i}" aria-current="false">
    <div class="sh"><span class="num">${label}</span><span class="st">${S.unfold ? 'Undo' : 'Bend'} ${st.gid + 1} \u00b7 ${mang(st.angle).toFixed(0)}\u00b0</span>${S.unfold ? '' : `<span class="mvs"><span class="mv" role="button" tabindex="0" data-mv="-1" data-i="${st.i}" title="Do this bend earlier" aria-label="Move earlier"${st.i === 0 ? ' aria-disabled="true"' : ''}>\u25b2</span><span class="mv" role="button" tabindex="0" data-mv="1" data-i="${st.i}" title="Do this bend later" aria-label="Move later"${st.i === S.steps.length - 1 ? ' aria-disabled="true"' : ''}>\u25bc</span></span>`}</div>
    <dl class="kv">
      ${ev.length ? `<dt>Bend width</dt><dd>${(Math.round(ev.length / IN * 1e4) / 1e4).toFixed(2)}"</dd>` : ''}
      <dt>Punch</dt><dd>${pSel}</dd>
      <dt>Punch stack</dt><dd>${psSel}</dd>
      <dt>Die</dt><dd>${dSel}</dd>
      <dt>Die stack</dt><dd>${dsSel}</dd>
      <dt>Gauge finger</dt><dd>${fSel}</dd>
      ${ed ? `<dt>Edge to bend line</dt><dd>${(Math.round(ed / IN * 1e4) / 1e4).toFixed(3)}"</dd>` : ''}
      <dt>X</dt><dd class="gmv">${(Math.round(xr.x / IN * 1000) / 1000).toFixed(3)}"${b.fingersLevel ? ' <b>Both fingers on the wide straight part of the edge</b>, not on the narrow tab that sticks out farther: it holds the part square. The tab passes beside the fingers.' : ''}${b.fingersMoved ? ' <b>Fingers moved off centre</b> so the part never swings into them: set them where the brake view shows, and before pressing check that the flange beside this bend is not resting on a finger (only the sheet edge should touch it).' : ''}</dd>
      <dt>R</dt><dd class="gmv"><input type="text" inputmode="decimal" class="gxr" data-g="${st.gid}" data-k="gr" value="${(Math.round(xr.r / IN * 1000) / 1000).toFixed(3)}" aria-label="Back gauge R, inches, bend ${st.gid + 1}">"${xr.user && Math.abs(xr.dr) > 1e-3 ? ` <span class="mv gxrr" role="button" tabindex="0" data-g="${st.gid}" data-k="gr" title="Back to the simulator's R ${(xr.ar / IN).toFixed(3)}&quot;" aria-label="Reset back gauge R">\u21ba</span>` : ''}</dd>
      <dt>Gauge move</dt><dd class="gmv"><label><input type="text" inputmode="decimal" class="gmi" data-g="${st.gid}" data-k="d" value="${mvs.d.toFixed(2)}" aria-label="Gauge move distance, inches, bend ${st.gid + 1}">"</label> at <label><input type="text" inputmode="decimal" class="gmi" data-g="${st.gid}" data-k="v" value="${mvs.v}" aria-label="Gauge move speed, inches per minute, bend ${st.gid + 1}"> in/min</label>${mvs.user ? ` <span class="mv gmr" role="button" tabindex="0" data-g="${st.gid}" title="Back to the simulator's setting (${mvs.auto.d.toFixed(2)}&quot; at ${mvs.auto.v} in/min)" aria-label="Reset gauge move">\u21ba</span>` : ''}</dd>
      ${b.shift ? `<dt>Part position</dt><dd><b>Slide the part to the ${b.shift} end of the tooling</b> (by eye) so the flange already bent clears the die.</dd>` : ''}
      ${b.split ? `<dt>Tool blocks</dt><dd><b>${b.toolBlocks.length} separate blocks, one under each flange.</b> Leave the gap between them empty so the walls formed earlier stand clear of the tooling.</dd>` : ''}
    </dl>${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}</div>`;
}
function renderSteps() {
  const el = $('paneSteps'), m = S.model; if (!m) return;
  const order = S.unfold ? S.steps.slice().reverse() : S.steps;
  const mat = SM.matchMaterial(S.cfg, m.t, m), warn = [];
  if (SM.materialDelta(S.cfg, m.t) > 0.05) warn.push(`This part is ${inch(m.t, 4)} thick, which is not one of your three gauges. Settings for ${mat.name} are being used.`);
  el.innerHTML = (warn.length ? `<p class="note">${warn.join(' ')}</p>` : '') +
    `<div class="sum"><div><b>File</b><span>${S.name}</span></div><div><b>Material</b><span>5052 Aluminum</span></div><div><b>Thickness</b><span>${inch(m.t, 4)}</span></div></div>` +
    (S.plan.feasible ? '' : S.steps.filter(x => !x.ev.ok).every(x => x.ev.userPunch || x.ev.userDie || x.ev.userPStack || x.ev.userDStack) ? `<p class="note bad">Step ${S.steps.filter(x => !x.ev.ok).map(x => x.i + 1).join(', ')} cannot be bent with the tooling you picked. Press \u21ba on that step to go back to the simulator's choice, or pick another punch, die or stack.</p>` : blockedNote()) +
    (S.steps.some(x => x.gauge) ? `<p class="note">Back gauge: ${S.steps.filter(x => x.gauge).length} of ${S.steps.length} bends need the gauge to move back during the bend because a flange formed earlier swings into the fingers (steps ${S.steps.filter(x => x.gauge).map(x => x.i + 1).join(', ')}). Each step has its gauge move set; change it there if needed.</p>` : '') +
    (S.unfold ? `<p class="hint">Unfolding order. Each step undoes the bend that was formed last.</p>`
      : S.orderSrc ? `<p class="note">${S.orderSrc === 'proven' ? 'Using the <b>shop-proven bend order</b> for this part (the order the team has run on the brake).' : 'Using <b>your bend order</b> for this part (saved in this browser).'} Tools and back gauge are planned for this order. <button class="linkbtn" id="ordReset">Use the simulator's suggested order</button></p>`
      : '') +
    order.map((st, k) => stepHTML(st, S.unfold ? k + 1 : st.i + 1)).join('');
  el.querySelectorAll('.step').forEach(b => { b.addEventListener('click', ev => { if (!ev.target.closest('select')) selectStep(+b.dataset.i); });
    b.addEventListener('keydown', ev => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === b) { ev.preventDefault(); selectStep(+b.dataset.i); } }); });
  // gauge move typed for one step: only the simulation and the warnings change, the plan stays
  el.querySelectorAll('.gmi').forEach(x => { x.addEventListener('click', ev => ev.stopPropagation()); x.addEventListener('keydown', ev => ev.stopPropagation());
    x.addEventListener('change', () => { const gid = +x.dataset.g, st = S.steps.find(q => q.gid === gid), cur = gaugeMove(st), v = Math.max(0, parseFloat(x.value) || 0);
      const mv = { d: cur.d, vm: cur.v }; mv[x.dataset.k === 'v' ? 'vm' : 'd'] = v; setBendTool(gid, 'move', mv); renderSteps(); applyAll(); S.dirty = true; }); });
  el.querySelectorAll('.gxr').forEach(x => { x.addEventListener('click', ev => ev.stopPropagation()); x.addEventListener('keydown', ev => ev.stopPropagation());
    x.addEventListener('change', () => { const v = parseFloat(x.value); setBendTool(+x.dataset.g, x.dataset.k, isFinite(v) ? Math.max(0, v) : null); renderSteps(); applyAll(); S.dirty = true; }); });
  el.querySelectorAll('.gxrr').forEach(x => { const go = ev => { ev.stopPropagation(); ev.preventDefault(); setBendTool(+x.dataset.g, x.dataset.k, null); renderSteps(); applyAll(); S.dirty = true; };
    x.addEventListener('click', go); x.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') go(ev); }); });
  el.querySelectorAll('.bselr').forEach(x => { const go = ev => { ev.stopPropagation(); ev.preventDefault(); const gid = +x.dataset.g; setBendTool(gid, x.dataset.k, null);
      toolsKey = ''; recompute(false).then(ok => { if (!ok) return; const k = S.steps.findIndex(q => q.gid === gid); if (k >= 0) selectStep(k); S.dirty = true; }); };
    x.addEventListener('click', go); x.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') go(ev); }); });
  el.querySelectorAll('.gmr').forEach(x => { const go = ev => { ev.stopPropagation(); ev.preventDefault(); setBendTool(+x.dataset.g, 'move', null); renderSteps(); applyAll(); S.dirty = true; };
    x.addEventListener('click', go); x.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') go(ev); }); });
  // punch, die or finger edge picked for one bend: plan again with it (the other bends keep their automatic choice)
  el.querySelectorAll('.bsel').forEach(x => { x.addEventListener('click', ev => ev.stopPropagation());
    x.addEventListener('change', () => { const gid = +x.dataset.g, i = S.steps.findIndex(q => q.gid === gid); const kk = x.dataset.k, L = S.stackOpts && S.stackOpts[gid + kk], val = /stack$/.test(kk) ? (x.value !== '' && L && L[+x.value] ? { parts: L[+x.value].parts, length: L[+x.value].length, gap: L[+x.value].gap || 0 } : null) : (x.value || null);
      setBendTool(gid, kk, val);
      toolsKey = ''; recompute(false).then(ok => { if (!ok) return; const k = S.steps.findIndex(q => q.gid === gid); if (k >= 0) selectStep(k); else if (i >= 0) selectStep(i); S.dirty = true; }); }); });
  const moveStep = (i, d) => { const j = i + d; if (j < 0 || j >= S.steps.length) return; const ord = S.plan.order.slice(); [ord[i], ord[j]] = [ord[j], ord[i]];
    writeOrder({ n: ord.length, order: ord }); toolsKey = ''; S.stepIdx = j; recompute(false).then(ok => { if (ok) selectStep(j); }); };
  el.querySelectorAll('.mv[data-mv]').forEach(b => { const go = ev => { ev.stopPropagation(); ev.preventDefault(); if (b.getAttribute('aria-disabled') !== 'true') moveStep(+b.dataset.i, +b.dataset.mv); };
    b.addEventListener('click', go); b.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') go(ev); }); });
  if ($('ordReset')) $('ordReset').onclick = () => { writeOrder(S.orderSrc === 'proven' ? { n: S.steps.length, off: true } : null); toolsKey = ''; recompute(false); };
  markSteps();
  renderGuide();
}
/* ---------------- guided walkthrough ---------------- */
function clearGuideMotion() {
  if (!Guide.motion) return;
  const ghost = Guide.motion.ghost;
  if (ghost) { scene.remove(ghost.root); disposeSceneObjects(ghost.root); }
  Guide.motion = null;
  toolsKey = '';
}
function guideGaugeState(st, fraction) {
  const xr = gaugeXR(st), toe = st.b.fingerPos === 'toe';
  return {
    y: st.b.R + gaugeDY(st, fraction), z: xr.dr,
    foot: toe ? FOOT() : 0, height: toe ? gaugeHeight(st.b) : 0,
    fingers: st.b.fingers.length ? st.b.fingers.slice() : [0]
  };
}
function prepareGuideMotion(stage) {
  const st = S.steps[stage.i], previous = S.steps[stage.i - 1];
  const after = ['withdraw', 'restore', 'complete'].includes(stage.kind);
  const bp = SM.brakePose(S.model, st.g, st.formedBefore, after ? 1 : 0, st.b.flip, st.ev.die, []);
  const frame = brakeFrame(bp, st.b.xc);
  const box = new THREE.Box3().setFromBufferAttribute(new THREE.BufferAttribute(bp.pose.pos, 3));
  const center = box.getCenter(new THREE.Vector3()), radius = Math.max(20, box.getSize(new THREE.Vector3()).length() / 2);
  const seated = center.clone().applyMatrix4(frame), staging = stagingPosition(seated, radius);
  const to = new THREE.Quaternion().setFromRotationMatrix(frame);
  let from = to.clone();
  if (previous && !after) {
    const old = SM.brakePose(S.model, previous.g, previous.formedBefore, 1, previous.b.flip, previous.ev.die, []);
    from.setFromRotationMatrix(brakeFrame(old, previous.b.xc));
  }
  const raised = SM.brakePose(S.model, st.g, st.formedBefore, 0, st.b.flip, st.ev.die, []).innerApexZ + 26;
  const withHandles = (step, off) => ({ ...step, ev: { ...step.ev, handlesOff: !!off } });
  const changes = guidedToolChanges(previous, st);
  const layout = guidedToolLayoutChanges(previous, st);
  const clamps = stage.kind === 'handles' || stage.kind === 'restore';
  const source = stage.kind === 'tools' ? previous : clamps ? withHandles(st, stage.kind === 'restore' || previous?.ev.handlesOff) : null;
  let ghost = null, sourcePunch = null, sourceDie = null;
  if (source && (clamps || changes.punch || changes.die || layout.punch || layout.die)) {
    toolsKey = ''; buildTools(source);
    S.punchMeshes.forEach(mesh => { mesh.position.z = raised; });
    scene.updateMatrixWorld(true);
    if (!clamps && layout.punch && !changes.punch) sourcePunch = describeToolLayout(S.punchToolMeshes);
    if (!clamps && layout.die && !changes.die) sourceDie = describeToolLayout(S.dieMeshes);
    if (clamps || changes.punch || changes.die) {
      ghost = { root: new THREE.Group(), punch: new THREE.Group(), die: new THREE.Group(), clamps: new THREE.Group() };
      ghost.root.add(ghost.punch, ghost.die, ghost.clamps); scene.add(ghost.root);
      if (clamps) S.clampMeshes.forEach(mesh => ghost.clamps.attach(mesh));
      else {
        if (changes.punch) S.punchToolMeshes.forEach(mesh => ghost.punch.attach(mesh));
        if (changes.die) S.dieMeshes.forEach(mesh => ghost.die.attach(mesh));
      }
    }
  }
  const handlesOff = stage.kind === 'tools' ? previous?.ev.handlesOff : ['restore', 'complete'].includes(stage.kind) ? false : st.ev.handlesOff;
  toolsKey = ''; buildTools(withHandles(st, handlesOff));
  S.punchMeshes.forEach(mesh => { mesh.position.z = raised; });
  const bases = new Map([...S.punchToolMeshes, ...S.dieMeshes, ...S.clampMeshes].map(mesh => [mesh, mesh.position.clone()]));
  const punchLayout = sourcePunch && matchToolLayout(sourcePunch, S.punchToolMeshes);
  const dieLayout = sourceDie && matchToolLayout(sourceDie, S.dieMeshes);
  const layoutUnavailable = [sourcePunch && !punchLayout && 'punch', sourceDie && !dieLayout && 'die'].filter(Boolean);
  const gaugeTo = guideGaugeState(st, after ? 1 : 0);
  const gaugeFrom = after ? gaugeTo : previous ? guideGaugeState(previous, 1) : {
    ...gaugeTo, y: gaugeTo.y + 100, z: gaugeTo.z + 40
  };
  const sg = new Array(S.model.groups.length).fill(0);
  st.formedBefore.forEach(gid => { sg[gid] = 1; }); if (after) sg[st.gid] = 1;
  Guide.motion = {
    stage, pose: bp.pose, center, raised, tip: bp.innerApexZ,
    sample: makePartMotion(from, to, staging, seated, {
      flip: st.flipPart, rotate: st.rotate, normal: new THREE.Vector3(...S.model.panels[S.model.root].n).normalize()
    }),
    ghost, bases, changes, clamps, punchLayout, dieLayout, layoutUnavailable, gaugeFrom, gaugeTo, sg,
    duration: stage.kind === 'bend' ? 3000 : stage.kind === 'tools' || stage.kind === 'withdraw' ? 2200 : 1800
  };
  if (Guide.cameraBend !== stage.i) {
    Guide.cameraBend = stage.i;
    const target = seated.clone().add(staging).multiplyScalar(0.5), extent = radius + seated.distanceTo(staging) / 2 + 40;
    camera.fov = 32; camera.updateProjectionMatrix();
    const distance = extent / Math.sin(16 * Math.PI / 180) / Math.min(1, Math.max(0.2, vp.clientWidth / vp.clientHeight));
    controls.target.copy(target); camera.position.copy(target).addScaledVector(new THREE.Vector3(1, -1.7, 1.1).normalize(), distance);
    controls.update();
  }
}
function applyGuideMotion() {
  const motion = Guide.motion, stage = motion.stage, st = S.steps[stage.i], progress = Guide.progress;
  if (stage.kind === 'bend') { setHead(progress); applyBrake(); return; }
  S.pos.set(motion.pose.pos); S.nor.set(motion.pose.nor); S.hitV = null;
  const { rotation, center } = motion.sample(stage.kind, progress);
  S.mesh.quaternion.copy(rotation);
  S.mesh.position.copy(center).sub(motion.center.clone().applyQuaternion(rotation));
  colorize(st.gid, motion.sg);
  grid.visible = false; toolsGroup.visible = true;
  const punchZ = stage.kind === 'withdraw'
    ? motion.tip + (motion.raised - motion.tip) * punchRetractProgress(progress) : motion.raised;
  S.punchMeshes.forEach(mesh => { mesh.position.z = punchZ; });
  motion.bases.forEach((base, mesh) => { mesh.position.copy(base); mesh.visible = true; });
  const exchange = toolExchange(progress), travel = Math.max(120, st.ev.stack?.length || 0);
  if (stage.kind === 'tools') {
    if (motion.ghost) {
      motion.ghost.root.visible = progress < 0.5;
    }
    if (motion.changes.punch) moveToolExchange(motion.ghost?.punch, S.punchToolMeshes, motion.bases, exchange, travel, progress);
    if (motion.changes.die) moveToolExchange(motion.ghost?.die, S.dieMeshes, motion.bases, exchange, travel, progress);
    if (motion.punchLayout) moveToolLayout(motion.punchLayout, motion.bases, progress);
    if (motion.dieLayout) moveToolLayout(motion.dieLayout, motion.bases, progress);
  } else if (motion.clamps) {
    if (motion.ghost) {
      motion.ghost.clamps.position.y = -80 * exchange.outgoing;
      motion.ghost.root.visible = progress < 0.5;
    }
    S.clampMeshes.forEach(mesh => { mesh.position.y -= 80 * (1 - exchange.incoming); mesh.visible = progress >= 0.5; });
  }
  // The tool segment bases include their raised Z, but withdrawal starts with the punch at the completed stroke.
  if (stage.kind === 'withdraw') S.punchMeshes.forEach(mesh => { mesh.position.z = punchZ; });
  const beforeSettings = ['tools', 'handles', 'flip', 'rotate'].includes(stage.kind);
  const gauge = interpolateGauge(motion.gaugeFrom, motion.gaugeTo, stage.kind === 'settings' ? progress : beforeSettings ? 0 : 1);
  gaugeGroup.position.set(0, gauge.y - st.b.R, gauge.z);
  S.fingerGroups.forEach((group, i) => { group.position.set(gauge.fingers[i], gauge.foot, gauge.height); });
  if (S.dimLine) S.dimLine.scale.y = Math.max(0.001, gauge.y);
  $('gAlert').hidden = true; $('cAlert').hidden = true;
}
function setGuided(enabled) {
  const wasEnabled = Guide.enabled;
  Guide.enabled = enabled;
  document.documentElement.classList.toggle('guide-open', enabled);
  $('bGuide').setAttribute('aria-pressed', String(enabled));
  S.playing = false;
  clearGuideMotion();
  if (!enabled) {
    $('app').hidden = false;
    $('main').prepend($('stage'));
    $('guidePage').hidden = true;
    selectTab('Steps');
    if (S.steps.length) { applyAll(); updateBar(); }
    if (wasEnabled) $('paneSteps').querySelector('.step[aria-current="true"]')?.focus();
    return;
  }
  const previousStage = Guide.stages[Guide.index];
  Guide.cameraBend = null;
  S.unfold = false;
  Guide.stages = buildGuidedStages(S.steps);
  Guide.index = guideEntryIndex(Guide.stages, S.stepIdx, previousStage);
  renderSteps();
  $('guidePage').hidden = false;
  $('guideStage').append($('stage'));
  $('app').hidden = true;
  setView('brake', true);
  showGuideStage();
}
function openGuidedPage() {
  if ($('bGuide').disabled) return;
  if (location.hash !== '#guided') history.pushState({ ...history.state, guidedPage: true }, '', '#guided');
  setGuided(true);
}
function closeGuidedPage() {
  setGuided(false);
  if (location.hash !== '#guided') return;
  if (history.state?.guidedPage) history.back();
  else history.replaceState(history.state, '', location.pathname + location.search);
}
function syncGuidedPage() {
  if (location.hash === '#guided') {
    if (!Guide.enabled && !$('bGuide').disabled) setGuided(true);
  } else if (Guide.enabled) setGuided(false);
}
function showGuideStage() {
  const stage = Guide.stages[Guide.index];
  if (!stage || $('bGuide').disabled) return;
  S.playing = false; clearGuideMotion(); S.stepIdx = stage.i;
  setHead(['withdraw', 'restore', 'complete'].includes(stage.kind) ? 1 : 0);
  prepareGuideMotion(stage);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  Guide.progress = stage.kind === 'complete' || (reduced && stage.kind !== 'bend') ? 1 : 0;
  Guide.started = performance.now();
  S.playing = !reduced && stage.kind !== 'bend' && stage.kind !== 'complete';
  applyAll(); updateBar();
  renderGuide();
  $('guideTitle').focus();
}
function guideBy(delta) {
  if ($('bGuide').disabled) return;
  const next = $('guideNext');
  if (delta > 0 && next && next.disabled) return;
  Guide.index = clamp(Guide.index + delta, 0, Guide.stages.length - 1);
  showGuideStage();
}
function renderGuide() {
  if (!Guide.enabled || !Guide.stages.length) return;
  const stage = Guide.stages[Guide.index], st = S.steps[stage.i], b = st.b;
  const el = $('guide'), xr = gaugeXR(st), mv = gaugeMove(st);
  const content = document.createElement('div'); content.className = 'guide-content';
  el.replaceChildren(content);
  $('guideFile').textContent = S.name;
  const picker = $('guideStepSel'); picker.replaceChildren(); picker.disabled = $('bGuide').disabled;
  let group;
  Guide.stages.forEach((entry, index) => {
    if (!group || group.dataset.i !== String(entry.i)) {
      group = document.createElement('optgroup'); group.dataset.i = entry.i;
      group.label = `Bend ${entry.i + 1} / Bend line ${S.steps[entry.i].gid + 1}`;
      picker.append(group);
    }
    const option = document.createElement('option');
    option.value = index; option.textContent = `${index + 1}. ${entry.title}`;
    group.append(option);
  });
  picker.value = Guide.index;
  const text = (tag, value, cls) => {
    const node = document.createElement(tag); node.textContent = value;
    if (cls) node.className = cls;
    content.append(node); return node;
  };
  text('p', `Bend ${stage.i + 1} of ${S.steps.length} / Bend line ${st.gid + 1} / Step ${Guide.index + 1} of ${Guide.stages.length}`, 'hint');
  const progress = document.createElement('progress');
  progress.max = Guide.stages.length; progress.value = Guide.index + 1;
  progress.setAttribute('aria-label', 'Walkthrough progress'); content.append(progress);
  const title = text('h2', stage.title); title.id = 'guideTitle'; title.tabIndex = -1;
  text('p', 'Simulation only. This walkthrough does not control the brake or verify a physical setup. Follow shop procedures and review all warnings.', 'hint');
  text('p', 'Setup motions are illustrative, not clearance-checked handling paths. Use Play to pause or replay, or drag the action slider.', 'hint');
  const rows = [];
  switch (stage.kind) {
    case 'tools':
      text('p', stage.i ? 'Compare this setup with the previous bend. Update the tools, stacks and layout where they differ.' : 'Review the starting tools and their layout in the 3D view.');
      if (Guide.motion?.layoutUnavailable.length) text('p', `The ${Guide.motion.layoutUnavailable.join(' and ')} repositioning cannot be animated for this layout. The view shows the final placement.`, 'note');
      rows.push(['Punch', b.punch.name], ['Punch stack', st.ev.stack ? shortStack(st.ev.stack) : 'No stack fits'],
        ['Die', st.ev.die.name], ['Die stack', st.ev.stack ? shortStack(st.ev.dieStack || st.ev.stack) : 'No stack fits']);
      if (b.punch.throat) rows.push(['Relief faces', b.punch.reliefBack ? 'Back gauge' : 'Operator (front)']);
      rows.push(['Layout', b.split ? `${b.toolBlocks.length} separate blocks; see the 3D view for spacing.` : `Tool offset: ${inch(b.toolOff || 0)}; see the 3D view.`]);
      break;
    case 'handles':
      text('p', st.ev.handlesOff ? 'The plan requires a different clamp setup for clearance. Review the clamp warning below and the shop-approved procedure before proceeding.' : 'The previous bend required clamp handles off. Restore the normal approved clamp setup before continuing.');
      break;
    case 'restore':
      text('p', 'The last bend required clamp handles off. After removing the part, restore the normal approved clamp setup following shop procedures.');
      break;
    case 'flip':
      text('p', 'Flip the part over relative to the previous bend. Match the highlighted bend line and the A-side colors in the 3D view.');
      break;
    case 'rotate':
      text('p', 'Rotate the part to align the next highlighted bend line with the tooling. Match the orientation in the 3D view.');
      break;
    case 'position':
      text('p', `Align bend line ${st.gid + 1} with the tooling and check the sheet edge against the indicated gauge fingers.`);
      if (b.shift) rows.push(['Position', `Slide toward the ${b.shift} end of the tooling as shown.`]);
      if (b.fingersMoved) rows.push(['Fingers', 'Off center; match the positions in the 3D view.']);
      if (b.fingersLevel) rows.push(['Contact', 'Both fingers on the wide straight edge, not the projecting tab.']);
      rows.push(['Gauge edge', b.fingerPos === 'toe' ? 'G54 - lower edge' : 'G55 - upper edge']);
      break;
    case 'settings':
      text('p', 'Review the settings for this bend, including any changes from the previous bend. Values are estimates, not a machine program.');
      rows.push(['Bend angle', `${mang(st.angle).toFixed(0)} degrees`], ['Gauge X', inch(xr.x)], ['Gauge R', inch(xr.r)],
        ['Gauge edge', b.fingerPos === 'toe' ? 'G54 - lower edge' : 'G55 - upper edge'],
        ['Gauge retract', mv.d > 0 ? `${mv.d.toFixed(2)}" at ${mv.v} in/min, ${moveBefore(st) ? 'before the stroke' : 'during the bend'}` : 'None']);
      break;
    case 'bend':
      text('p', 'Use Play below the 3D view to preview the stroke and inspect clearance. Continue manually to the next setup; playback never marks a physical bend as completed.');
      break;
    case 'withdraw':
      text('p', 'The punch retracts first; the formed part is then withdrawn without undoing the bend. Review the next setup before continuing.');
      break;
    case 'complete':
      text('p', 'End of the bend plan. Use Jump to step to revisit any setup. No physical operations have been verified.');
      break;
  }
  const dl = document.createElement('dl'); dl.className = 'kv';
  rows.forEach(([label, value]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label; dd.textContent = value; dl.append(dt, dd);
  });
  content.append(dl);
  // Use the editable card's warnings, including gauge overrides.
  const card = $('paneSteps').querySelector(`.step[data-i="${st.i}"]`);
  const warnings = card.querySelector('.chips');
  const blocked = !st.ev.ok || !!card.querySelector('.chip.bad');
  if (!S.plan.feasible) text('p', 'This plan contains blocked bends. Review the full plan before using any settings.', 'note bad');
  if (warnings) content.append(warnings.cloneNode(true));
  if (blocked) text('p', 'This bend is blocked. Correct the tooling or settings in the full plan before continuing past its preview.', 'note bad');
  const actions = document.createElement('div'); actions.className = 'guide-actions'; el.append(actions);
  const button = (label, action, primary = false) => {
    const node = document.createElement('button'); node.className = 'btn' + (primary ? ' primary' : '');
    node.textContent = label; node.onclick = action; actions.append(node); return node;
  };
  button('Previous', () => guideBy(-1)).disabled = Guide.index === 0;
  if (stage.kind === 'complete') button('Restart walkthrough', () => { Guide.index = 0; showGuideStage(); }, true);
  else {
    const lastBend = stage.kind === 'bend' && stage.i === S.steps.length - 1;
    const next = button(lastBend ? 'Finish review' : stage.kind === 'bend' ? 'Next setup' : 'Next', () => guideBy(1), true);
    next.id = 'guideNext'; next.disabled = stage.kind === 'bend' && blocked;
  }
}
/* Plain-language summary for bends that no order, flip, tool layout or punch can clear: this part needs a design change */
// everything the part runs into over the stroke, for a bend with no clean setup
function stepHitNames(s) {
  if (s._hits) return s._hits; const m = S.model, names = new Set(), b = s.b, act = s.gid;
  for (const p of [0.25, 0.5, 0.75, 1]) { const bp = SM.brakePose(m, s.g, s.formedBefore, p, b.flip, s.ev.die, []), P = bp.pose.pos;
    for (let v = 0; v < m.nV; v += 2) { if (m.zT[v] === 1 && m.edgeOfPiece.has(m.zI[v]) && m.edgeOfPiece.get(m.zI[v]).group === act) continue;
      const q = bp.toBrake([P[3 * v], P[3 * v + 1], P[3 * v + 2]]), h = SM.obstacleHit(cfgFor(s.ev), s.ev, b, bp.innerApexZ, q[0], q[1], q[2]); if (h) names.add(h); } }
  return (s._hits = [...names]);
}
function blockedNote() {
  const dh = (S.cfg.dies[0].height / IN).toFixed(2);
  const advice = r => /side frame/.test(r) ? `The part reaches out past the machine's side frames (they stand ${(SM.FRAME.xIn / IN * 2).toFixed(1)}" apart) and a flange there points back into the frame. The throat behind the die is only ${(SM.FRAME.throat / IN).toFixed(2)}" deep. Make the part narrower, shorten that flange, or let it point the other way by changing the bend order.`
    : /T-slot base/.test(r) ? `A flange hangs down into the T-slot base under the dies (the base starts ${dh}" below the die shoulders). Make that flange shorter, move it farther from the bend, or let it point upward by changing which side folds first.`
    : /ram|holder/.test(r) ? 'A flange is taller than the punch. Shorten it or use a taller punch.'
    : /beside this bend/.test(r) ? 'No punch stack you have fits this bend line without landing on the part beside it (for example flanges at the ends of the line). It needs a shorter stack, or more relief beside the bend.'
    : /punch/.test(r) ? 'A flange runs into the punch. Every punch in your library was tried. Make the flange shorter or add a relief cut so it clears the punch.'
    : /die/.test(r) ? 'A flange or earlier fold runs into the die. Add a relief cut, shorten that flange, or leave more room beside the bend line.'
    : /fingers|gauge/.test(r) ? 'The back gauge fingers cannot reach the sheet without hitting the tools. Add a flat edge to register against.'
    : 'Check this bend.';
  const rows = S.steps.filter(s => !s.ev.ok).map(s => { const hn = stepHitNames(s), rs = hn.length ? ['in the setup shown, the part hits ' + hn.join(', ')] : (s.ev.best && s.ev.best.reasons || []).slice(0, 2); return `<li><b>Step ${s.i + 1}:</b> ${rs.join('; ') || 'blocked'}. ${advice(rs.join(' '))}</li>`; }).join('');
  const field = !!(S.model && S.model.fieldPart), lens = (S.plannedLens || []).map(x => x + '"').join(', ');
  const plannedTxt = S.plannedFix ? `<p><b>It can be made with one more tool length:</b> this part bends cleanly with ${lens || S.cfg.plannedSegments.join('", ') + '"'} punch and die pieces. Machine a 2" piece down to that length (or wait for the back-ordered sizes), add it to the Tool library on the Setup tab, and the plan appears.${field ? '' : ' Otherwise it needs a design change.'}</p>` : '';
  if (field) return `<div class="note bad">${plannedTxt}<b>Cannot be bent with the tooling on hand.</b> This is a FIRST field element, so its design stays as drawn. No bend order, flip, tool layout, punch or die in your library avoids every collision for ${S.steps.filter(s => !s.ev.ok).length === 1 ? 'this bend' : 'these bends'}.<ul style="margin:6px 0 0;padding-left:18px">${S.steps.filter(s => !s.ev.ok).map(s => { const hn = stepHitNames(s), rs = hn.length ? ['in the setup shown, the part hits ' + hn.join(', ')] : (s.ev.best && s.ev.best.reasons || []).slice(0, 2); return `<li><b>Step ${s.i + 1}:</b> ${rs.join('; ') || 'blocked'}.</li>`; }).join('')}</ul><p style="margin:6px 0 0">Options: a shorter or narrower tool piece if the note above says so; a different punch or die you could add to the library (a STEP of it on the Setup tab shows whether it would work); forming this bend another way (by hand over a form, or at a shop with other tooling).</p></div>`;
  return `<div class="note bad">${plannedTxt}<b>${S.plannedFix ? 'With the tools on hand today, a design change is needed.' : 'Design change needed.'}</b> No bend order, flip, tool layout, punch or die in your library avoids every collision for ${S.steps.filter(s => !s.ev.ok).length === 1 ? 'this bend' : 'these bends'}. I checked the part against the die, punch, ram, back gauge fingers, the T-slot base, the bed plate and the side frames at every point of the stroke.<ul style="margin:6px 0 0;padding-left:18px">${rows}</ul></div>`;
}
function markSteps() { document.querySelectorAll('.step').forEach(b => b.setAttribute('aria-current', +b.dataset.i === S.stepIdx ? 'true' : 'false')); }
function selectStep(i) {
  if (Guide.enabled && Guide.stages[Guide.index]?.i !== i) {
    Guide.index = Math.max(0, Guide.stages.findIndex(stage => stage.i === i));
  }
  S.stepIdx = i; S.playing = false;
  if (S.view === 'part') S.tt = i + 1; else { setHead(S.unfold ? 1 : 0); toolsKey = ''; fitBrake(S.cam); }
  applyAll(); updateBar();
}

/* ---------------- setup panel ---------------- */
function numIn(id, v, step) { return `<input id="${id}" type="number" step="${step || 'any'}" value="${v}">`; }
function renderSetup() {
  const c = S.cfg, el = $('paneSetup');
  const dieOpts = id => c.dies.map(d => `<option value="${d.id}"${d.id === id ? ' selected' : ''}>${d.v} mm</option>`).join('');
  el.innerHTML = `<div class="form">
   <div><h3>Material tested at the brake</h3><div class="cols"><span>Gauge</span><span>Inside R (in)</span><span>K</span><span>Die</span><span>Springback \u00b0</span></div>
    ${c.materials.map((m, i) => `<div class="row"><label>${m.name} 5052</label>${numIn('mr' + i, +(m.radius / IN).toFixed(4), 0.001)}${numIn('mk' + i, m.k, 0.01)}<select id="md${i}">${dieOpts(m.die)}</select>${numIn('ms' + i, m.springback, 0.5)}</div>`).join('')}
    <div class="row"><label>Tensile strength (MPa)</label>${numIn('uts', c.uts, 1)}</div></div>
   <div><h3>Machine</h3>
    <div class="row"><label>Force limit (tons)</label>${numIn('tl', c.machine.tonLimit, 1)}</div>
    <div class="row"><label>X travel (in)</label>${numIn('rmax', +(c.machine.rMax / IN).toFixed(3), 0.001)}</div>
    <div class="row"><label>Gauge reading offset (in)</label>${numIn('roff', +((c.machine.rOffset || 0) / IN).toFixed(3), 0.001)}</div>
    <div class="row"><label>Punch clamp handles point</label><select id="hdl"><option value="up" ${c.machine.handlesDown ? '' : 'selected'}>Up (as in the CAD)</option><option value="down" ${c.machine.handlesDown ? 'selected' : ''}>Down</option></select></div>
    <div class="row"><label>Lower finger gap above the die top, when over the die (in)</label>${numIn('flift', +((c.machine.fingerLift != null ? c.machine.fingerLift : 0.254) / IN).toFixed(3), 0.005)}</div>
    <div class="row"><label>Finger to die clearance (in)</label>${numIn('fdg', +((c.machine.fingerDieGap != null ? c.machine.fingerDieGap : 0) / IN).toFixed(3), 0.005)}</div>
    <div class="row"><label>Bend time, punch touching the sheet to full bend (s)</label>${numIn('bsec', bendSec(), 0.1)}</div>
    <div class="row"><label>Gauge retract safety margin (in)</label>${numIn('gmar', +((c.machine.gaugeMargin != null ? c.machine.gaugeMargin : 6.35) / IN).toFixed(3), 0.01)}</div>
    <div class="row"><label>Brake table half-width, front/back (in)</label>${numIn('thalf', +((c.machine.tableHalf != null ? c.machine.tableHalf : 30) / IN).toFixed(3), 0.05)}</div>
    <div class="row"><label>Finger width (in)</label>${numIn('fwid', +(c.machine.fingerWidth / IN).toFixed(3), 0.01)}</div>
    <p class="hint">Gauge offset: the displayed R is the distance from the die centerline to the finger face plus this offset. Set it so the readout matches your BendControl datum.</p></div>
   <div><h3>Tool stacks</h3>
    <div class="row"><label>Largest gap between punch or die pieces (in)</label><input id="sgap" type="number" step="0.005" min="0" value="${c.stackGapMax != null ? c.stackGapMax : 0.38}"></div>
    <div class="row"><label>Bend may stick out past the tools, each end (in)</label><input id="sshort" type="number" step="0.005" min="0" value="${+((c.stackShortMax != null ? c.stackShortMax : 0.38) / 2).toFixed(4)}"></div>
    <div class="row"><label>What if we also had ${c.plannedSegments.join(', ')}" pieces of every tool?</label><input id="planned" type="checkbox" ${c.usePlanned ? 'checked' : ''} style="width:auto;justify-self:start"></div>
    <div class="row"><label>Gooseneck relief faces</label><select id="grel"><option value="auto"${c.gooseRelief !== 'front' && c.gooseRelief !== 'back' ? ' selected' : ''}>either way: whichever keeps folded flanges off the back gauge</option><option value="front"${c.gooseRelief === 'front' ? ' selected' : ''}>always the operator (front)</option><option value="back"${c.gooseRelief === 'back' ? ' selected' : ''}>always the back gauge</option></select></div>
    <p class="hint">Each bend uses the fewest pieces that cover it, from the pieces both the punch and the die have on hand (tool library below). Until the 1.25, 1.5 and 1.75" pieces arrive: gap 0.380", stick out 0.190" each end. After that: 0.250" and 0.125".</p></div>
   <div id="invBox"></div>
   <div class="acts"><button class="btn primary" id="apply">Apply</button><button class="btn" id="reset">Reset to defaults</button><button class="btn" id="exp">Show settings text</button><button class="btn" id="imp">Load settings text</button></div>
   <textarea id="expTxt" hidden rows="8" style="width:100%;font:12px var(--f-mono);background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:6px"></textarea>
   <p class="foot">Estimates only. Force uses the air-bend formula 1.42 \u00d7 strength \u00d7 t\u00b2 \u00d7 length \u00f7 V. Punch depth is geometric and ignores springback. Settings are saved in this browser only.</p></div>`;
  renderInventory($('invBox'), { S, SM, $, parseStep, punchSVG, dieSVG, download: downloadText,
    changed: full => { saveCfg(); toolsKey = ''; if (S.model) recompute(false); S.dirty = true; if (full) renderSetup(); } });
  const g = id => parseFloat($(id).value);
  $('apply').onclick = () => {
    c.materials.forEach((m, i) => { m.radius = g('mr' + i) * IN; m.k = g('mk' + i); m.die = $('md' + i).value; m.springback = g('ms' + i) || 0; });
    c.uts = g('uts'); c.machine.bendSec = g('bsec') > 0 ? g('bsec') : 2; c.machine.tonLimit = g('tl'); c.machine.rMax = g('rmax') * IN; c.machine.rOffset = (g('roff') || 0) * IN; c.machine.fingerWidth = g('fwid') * IN; c.machine.fingerDieGap = Math.max(0, g('fdg') || 0) * IN; c.machine.fingerLift = Math.max(0, g('flift') || 0) * IN; c.machine.handlesDown = $('hdl').value === 'down'; c.machine.gaugeMargin = Math.max(0, g('gmar')) * IN; c.machine.tableHalf = Math.max(0.2, g('thalf')) * IN;
    c.usePlanned = $('planned').checked; c.plannedV3 = true; c.stackGapMax = Math.max(0, parseFloat($('sgap').value) || 0); c.stackShortMax = 2 * Math.max(0, parseFloat($('sshort').value) || 0); c.shortV = 3; c.punchV = 3; c.machV = 2; c.dieV = 3;
    c.gooseRelief = $('grel').value;
    saveCfg(); toolsKey = ''; if (S.model) recompute(false); S.dirty = true;
  };
  $('reset').onclick = () => { S.cfg = SM.defaultConfig(); saveCfg(); toolsKey = ''; if (S.model) recompute(false); else renderSetup(); };
  $('exp').onclick = () => { const t = $('expTxt'); t.hidden = false; t.value = JSON.stringify(S.cfg, null, 1); t.select(); };
  $('imp').onclick = () => { const t = $('expTxt'); if (t.hidden) { t.hidden = false; t.value = ''; t.placeholder = 'Paste settings text here, then press Load settings text again.'; return; } try { S.cfg = mergeCfg(SM.defaultConfig(), JSON.parse(t.value)); saveCfg(); toolsKey = ''; if (S.model) recompute(false); else renderSetup(); } catch (e) { t.value = 'Could not read that text: ' + e.message; } };
}


/* small outline drawing of a punch (tip at the bottom) so the profile can be compared with the real tool */
function dieSVG(d) {
  const pts = SM.dieProfile(d); let x0 = 1e9, x1 = -1e9, z0 = 1e9;
  pts.forEach(q => { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[1]); });
  const pad = 4, w = x1 - x0 + 2 * pad, h = -z0 + 2 * pad, sc = Math.min(150 / h, 150 / w);
  const poly = pts.map(q => ((q[0] - x0 + pad) * sc).toFixed(1) + ',' + ((pad - q[1]) * sc).toFixed(1)).join(' ');
  return `<svg viewBox="0 0 ${(w * sc).toFixed(0)} ${(h * sc).toFixed(0)}" width="${(w * sc).toFixed(0)}" height="${(h * sc).toFixed(0)}" role="img" aria-label="${d.name} outline"><polygon points="${poly}" fill="var(--accent)" fill-opacity=".35" stroke="currentColor" stroke-width="1.2"/></svg>`;
}
function punchSVG(p) {
  const pts = SM.punchPoints(p); let x0 = 1e9, x1 = -1e9, z1 = -1e9;
  pts.forEach(q => { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z1 = Math.max(z1, q[1]); });
  const pad = 6, w = Math.max(40, x1 - x0) + 2 * pad, h = z1 + 2 * pad, sc = Math.min(150 / h, 120 / w);
  const X = y => ((y - x0) + pad) * sc, Z = z => (z1 + pad - z) * sc;   // tip at the bottom
  const poly = pts.map(q => X(q[0]).toFixed(1) + ',' + Z(q[1]).toFixed(1)).join(' ');
  let ticks = ''; for (let z = 0; z <= z1; z += 25.4) ticks += `<line x1="0" x2="6" y1="${Z(z).toFixed(1)}" y2="${Z(z).toFixed(1)}" stroke="currentColor" opacity=".5"/><text x="8" y="${(Z(z) + 3).toFixed(1)}" font-size="8" fill="currentColor" opacity=".6">${(z / 25.4).toFixed(0)}"</text>`;
  return `<svg viewBox="0 0 ${(w * sc).toFixed(0)} ${(h * sc).toFixed(0)}" width="${(w * sc).toFixed(0)}" height="${(h * sc).toFixed(0)}" role="img" aria-label="${p.name} outline"><polygon points="${poly}" fill="var(--accent)" fill-opacity=".35" stroke="currentColor" stroke-width="1.2"/>${ticks}<line x1="${X(0).toFixed(1)}" x2="${X(0).toFixed(1)}" y1="${Z(0).toFixed(1)}" y2="${(Z(0) - 8).toFixed(1)}" stroke="currentColor" stroke-dasharray="2 2" opacity=".6"/></svg>`;
}
const ptsText = p => SM.punchPoints(p).map(q => (q[0] / IN).toFixed(3) + ', ' + (q[1] / IN).toFixed(3)).join('\n');

/* ---------------- tabs & controls ---------------- */
drawingTab = initDrawingTab({ SM, S, $, onFlip: () => { if (S.model) { setupSides(); applyAll(); } } });
$('aFlip').onclick = () => { if (drawingTab && S.model) drawingTab.toggleFlip(); };
function selectTab(n) {
  for (const t of ['Steps', 'Drawing', 'Setup']) { $('tab' + t).setAttribute('aria-selected', t === n); $('pane' + t).hidden = t !== n; }
  if (n === 'Drawing') drawingTab.show();
}
$('bGuide').onclick = openGuidedPage;
$('toolLabels').onclick = () => {
  toolLabelsVisible = !toolLabelsVisible;
  $('toolLabels').setAttribute('aria-pressed', String(toolLabelsVisible));
  scene.traverse(object => { if (object.userData.toolLabel) object.visible = toolLabelsVisible; });
  S.dirty = true;
};
$('bGuideExit').onclick = closeGuidedPage;
$('guideStepSel').onchange = () => { Guide.index = +$('guideStepSel').value; showGuideStage(); };
addEventListener('hashchange', syncGuidedPage);
addEventListener('keydown', event => { if (event.key === 'Escape' && Guide.enabled) { event.preventDefault(); closeGuidedPage(); } });
['Steps', 'Drawing', 'Setup'].forEach(n => $('tab' + n).addEventListener('click', () => selectTab(n)));
function setUnfold(u) { S.unfold = u; S.playing = false; if (S.model) { renderSteps(); if (S.view === 'brake') setHead(u ? 1 : 0); applyAll(); updateBar(); } }
$('bPlay').onclick = () => {
  if (!S.model || (Guide.enabled && $('bGuide').disabled)) return; const N = S.steps.length;
  if (S.playing) { S.playing = false; updateBar(); return; }
  if (Guide.enabled && Guide.motion) {
    if (Guide.motion.stage.kind === 'complete') return;
    if (Guide.progress >= 1) Guide.progress = 0;
    Guide.started = performance.now() - Guide.progress * Guide.motion.duration;
    S.playing = true; applyAll(); updateBar(); return;
  }
  if (S.view === 'part') { if (!S.unfold && S.tt >= N - 1e-6) S.tt = 0; if (S.unfold && S.tt <= 1e-6) S.tt = N; }
  else { const h = S.h == null ? S.p : S.h; if (!S.unfold && h >= 1) setHead(0); if (S.unfold && h <= 0) setHead(1); }
  S.playing = true; updateBar();
};
function stepBy(d) {
  if (Guide.enabled) { guideBy(d); return; }
  if (!S.model) return; const N = S.steps.length;
  const i = S.view === 'part' ? clamp(Math.round(S.tt) + (S.unfold ? -d : d), 0, N) : null;
  if (S.view === 'part') { S.tt = i; S.stepIdx = clamp(i - 1, 0, N - 1); S.playing = false; applyAll(); updateBar(); }
  else { const k = clamp(S.stepIdx + (S.unfold ? -d : d), 0, N - 1); selectStep(k); }
}
$('bPrev').onclick = () => stepBy(-1); $('bNext').onclick = () => stepBy(1);
$('slider').addEventListener('input', e => {
  if (!S.model || (Guide.enabled && $('bGuide').disabled)) return; S.playing = false; const N = S.steps.length, v = +e.target.value / 1000;
  if (Guide.enabled && Guide.motion) Guide.progress = v;
  else if (S.view === 'part') { S.tt = S.unfold ? N - v : v; S.stepIdx = clamp(Math.ceil(S.tt - 1e-6) - 1, 0, N - 1); } else { setHead(S.unfold ? 1 - v : v); }
  applyAll(); updateBar();
});
addEventListener('keydown', e => { if (e.target.closest('button, input, select, textarea, [role="button"]')) return; if (e.key === ' ') { e.preventDefault(); $('bPlay').click(); } if (e.key === 'ArrowRight') stepBy(1); if (e.key === 'ArrowLeft') stepBy(-1); });

/* file input, default part, drag and drop */
// sample parts in samples/ for anyone without their own STEP files; the first one opens when the simulator starts
const SAMPLES = [
  { file: 'samples/AB_Pivot_FrontBackPlate.stp', label: 'AB Pivot front/back plate' },
  { file: 'samples/SMP_Side.stp', label: 'SMP side (5 bends)' },
  { file: 'samples/AB_Pivot_SidePlate.stp', label: 'AB Pivot side plate' },
  { file: 'samples/ElevatorSupport_InnerBracket.stp', label: 'Elevator support inner bracket' },
  { file: 'samples/GE-26507__Tower_Brace.stp', label: 'GE-26507 Tower Brace (FIRST field part)' }];
const DEFAULT_PART = { file: SAMPLES[0].file, name: SAMPLES[0].file.split('/').pop() };
{ const sel = $('sampleSel'); if (sel) { sel.innerHTML = '<option value="">Sample parts</option>' + SAMPLES.map((x, i) => `<option value="${i}">${x.label}</option>`).join('');
  sel.addEventListener('change', () => { const x = SAMPLES[+sel.value]; sel.value = ''; if (!x || !S.occt) return;
    setStatus('Loading sample ' + x.label + '\u2026');
    fetch(x.file).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }).then(buf => openBuffer(new Uint8Array(buf), x.file.split('/').pop())).catch(e => showError('Could not load the sample part (' + e.message + ').')); }); } }
$('fileIn').addEventListener('change', async e => { const f = e.target.files[0]; if (f && S.occt) { openBuffer(new Uint8Array(await f.arrayBuffer()), f.name, true); } e.target.value = ''; });
$('recentSel').addEventListener('change', () => { const r = Recent.get(+$('recentSel').value); $('recentSel').value = ''; if (r && S.occt) openBuffer(r.data.slice(), r.name, true); });
/* drag and drop anywhere on the page */
let dragN = 0;
const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
const dropOff = () => { dragN = 0; $('drop').classList.remove('on'); };
addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragN++; $('drop').classList.add('on'); });
addEventListener('dragleave', e => { if (!hasFiles(e)) return; dragN = Math.max(0, dragN - 1); if (!dragN || e.relatedTarget === null) dropOff(); });
addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
addEventListener('dragend', dropOff);
addEventListener('drop', async e => {
  if (!hasFiles(e)) return; e.preventDefault(); dropOff();
  const fs = Array.from(e.dataTransfer.files), f = fs.find(x => /\.(step|stp)$/i.test(x.name));
  if (!f) { showError('That file is not a STEP file. Drop a .step or .stp export of the folded part.'); return; }
  if (S.occt) openBuffer(new Uint8Array(await f.arrayBuffer()), f.name, true);
});

async function downloadText(name, text) {
  try { const dl = window.claude && await window.claude.use('downloads'); if (dl) { await dl.save({ filename: name, data: new TextEncoder().encode(text) }); return; } } catch (e) { if (e && e.code === 'declined') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
// a tools.json next to index.html (the team's website copy) is everyone's tool library, unless this browser has newer edits
const libReady = fetch('tools.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(lib => {
  if (!lib || !lib.updated || (S.cfg.libUpdated && S.cfg.libUpdated >= lib.updated)) return;
  if (applyLibrary(S.cfg, lib)) { saveCfg(); toolsKey = ''; renderSetup(); if (S.model) recompute(false); }
}).catch(() => {});
/* ---------------- boot ---------------- */
readTheme(); resize(); renderSetup(); requestAnimationFrame(tick);
Recent.init();
initKernel().then(() => libReady).then(() => {
  fetch(DEFAULT_PART.file).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
    .then(buf => { if (!S.model) openBuffer(new Uint8Array(buf), DEFAULT_PART.name); })
    .catch(() => { setStatus('Open a STEP file (or drop one here) to start.'); });
}).catch(e => { setStatus('Could not start the CAD kernel: ' + e.message); });
window.__S = S;

// Readings over the 3D view can be hidden to see more of the brake; remembered per browser
(function () { const b = $('bInfo'), vp = $('vp'); if (!b) return; let on = true; try { on = localStorage.getItem('bmReadings') !== 'off'; } catch (e) {}
  const set = v => { on = v; vp.classList.toggle('noinfo', !on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.textContent = on ? 'Hide readings' : 'Show readings'; try { localStorage.setItem('bmReadings', on ? 'on' : 'off'); } catch (e) {} };
  set(on); b.onclick = () => set(!on); })();

// Realistic look toggle, remembered per browser (off by default on phones and small screens)
{ let on = !matchMedia('(max-width: 900px)').matches; try { const v = localStorage.getItem('bmRealistic'); if (v) on = v === 'on'; } catch (e) {}
  Look.real = on; applyLook();
  $('realBtn').onclick = () => { Look.real = !Look.real; try { localStorage.setItem('bmRealistic', Look.real ? 'on' : 'off'); } catch (e) {} applyLook(); }; }
