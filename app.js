import * as THREE from 'three';
import { OrbitControls } from './OrbitControls.js';
import { EffectComposer } from './addons/postprocessing/EffectComposer.js';
import { RenderPass } from './addons/postprocessing/RenderPass.js';
import { GTAOPass } from './addons/postprocessing/GTAOPass.js';
import { OutputPass } from './addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from './addons/environments/RoomEnvironment.js';
import { initDrawingTab } from './drawtab.js?v=19';
import { initBendcutTab } from './bendcuttab.js?v=19';
import { initHomeView, renderIsoThumb } from './hometab.js?v=19';
import { renderInventory, applyLibrary } from './inventory.js?v=19';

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
  { const d = SM.defaultConfig(); [['punches', d.punches], ['dies', d.dies]].forEach(([k, def]) => base[k].forEach(t => { if (!t.segments || !t.segments.length) { const o = def.find(x => x.id === t.id); t.segments = ((o && o.segments) || base.segments || []).slice(); } })); }
  for (const k of ['uts']) if (saved[k] !== undefined) base[k] = saved[k];
  if (saved.usePlanned !== undefined && saved.plannedV3) base.usePlanned = saved.usePlanned;
  if (saved.shortV === 2) { ['stackGapMax', 'stackShortMax'].forEach(k => { if (saved[k] != null) base[k] = saved[k]; }); base.shortV = 2; }
  if (saved.punchV === 3) base.punchV = 3;
  if (saved.gooseRelief === 'front' || saved.gooseRelief === 'back') base.gooseRelief = saved.gooseRelief;
  if (saved.dieV === 3) base.dieV = 3;
  if (saved.machine) { const keep = {}; if (saved.machV !== 2) ['tableHalf', 'bedHalf', 'baseH', 'slotHalf', 'slotDepth'].forEach(k => keep[k] = base.machine[k]); Object.assign(base.machine, saved.machine, keep); }
  if (saved.machV === 2) base.machV = 2;
  return base;
}
function loadCfg() { let s = null; try { s = JSON.parse(localStorage.getItem('titanBendCfg') || 'null'); } catch (e) {} const c = mergeCfg(SM.defaultConfig(), s), d = SM.defaultConfig().machine; if (c.machine.fingerWidth < 30 || c.machine.fingerHeight > 11) { c.machine.fingerWidth = d.fingerWidth; c.machine.fingerHeight = d.fingerHeight; } return c; }
function saveCfg() { try { localStorage.setItem('titanBendCfg', JSON.stringify(S.cfg)); } catch (e) {} }

let drawingTab = null;
let bendcutTab = null;
let homeView = null;
const S = {
  cfg: loadCfg(), occt: null, occtMain: null, model: null, plan: null, steps: [],
  view: 'brake', unfold: false, gaugeMode: 'retract', tt: 0, p: 0, u: 0, speed: 1,
  phase: 'bend', transU: 1, transStage: null, stepIdx: 0, playing: false, cam: '3d',
  name: '', geo: null, mesh: null, edgeDist: {}, batch: [], activeBatchId: null,
};

/* ---------------- three.js stage ---------------- */
const vp = $('vp');
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch (e) { $('loading').hidden = false; $('loading').textContent = 'The 3D view needs WebGL. Turn on hardware acceleration in your browser settings, then reload.'; throw e; }
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
vp.insertBefore(renderer.domElement, vp.firstChild);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, 1, 8000); camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.dampingFactor = 0.12;
scene.add(new THREE.HemisphereLight(0xffffff, 0x556677, 1.1));
const k1 = new THREE.DirectionalLight(0xffffff, 1.6); k1.position.set(300, -400, 600); scene.add(k1);
const k2 = new THREE.DirectionalLight(0xffffff, 0.7); k2.position.set(-400, 300, 200); scene.add(k2);
const hemi = scene.children.find(o => o.isHemisphereLight);

const Look = { real: false, env: null };
function shopEnvironment() {
  const pm = new THREE.PMREMGenerator(renderer), rt = pm.fromScene(new RoomEnvironment(), 0.04); pm.dispose(); return rt.texture;
}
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
  const painted = k === 'steel' && mt.userData.lum < 0.06;
  const v = k === 'part' ? (on ? [0.8, 0.34] : [0.12, 0.55]) : painted ? (on ? [0.0, 0.62] : [0.45, 0.4]) : (on ? [0.85, 0.28] : [0.45, 0.4]);
  mt.metalness = v[0]; mt.roughness = v[1]; mt.needsUpdate = true;
  mt.color.multiplyScalar(1 / (mt.userData.gain || 1)); mt.userData.gain = on ? (k === 'part' ? 1.25 : painted ? 1 : 1.15) : 1; mt.color.multiplyScalar(mt.userData.gain);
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
function initThemeBtn() {
  try {
    const saved = localStorage.getItem('bmTheme');
    if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved;
  } catch (e) {}
  const btn = $('themeBtn');
  if (!btn) return;
  const sync = () => {
    const cur = document.documentElement.dataset.theme || 'auto';
    btn.textContent = cur === 'dark' ? 'Dark' : cur === 'light' ? 'Light' : 'Auto';
    btn.setAttribute('aria-label', 'Theme: ' + btn.textContent + ' (click to switch)');
  };
  sync();
  btn.addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme || 'auto';
    const next = cur === 'auto' ? 'dark' : cur === 'dark' ? 'light' : 'auto';
    if (next === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = next;
    try { localStorage.setItem('bmTheme', next); } catch (e) {}
    sync();
  });
}
function resize() {
  const w = vp.clientWidth, h = Math.max(vp.clientHeight, 200);
  renderer.setSize(w, h, false); renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%';
  camera.aspect = w / h; camera.updateProjectionMatrix();
  if (typeof Look !== 'undefined' && Look.composer) { Look.composer.setSize(w, h); } if (typeof S !== 'undefined') S.dirty = true;
}
new ResizeObserver(resize).observe(vp);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readTheme(); S.dirty = true; });
new MutationObserver(() => { readTheme(); S.dirty = true; }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

/* ---------------- STEP loading & background planner worker ---------------- */
const EvalPool = (() => {
  let pool = null, seq = 0, failed = false;
  const maxW = () => Math.min(8, Math.max(2, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2));
  function ensure() {
    if (failed || typeof Worker === 'undefined') return null;
    if (pool) return pool;
    try {
      const nW = maxW();
      pool = Array.from({ length: nW }, () => {
        const w = new Worker('./eval-worker.js?v=20');
        const pending = new Map();
        w.onmessage = (ev) => {
          const msg = ev.data || {}, j = pending.get(msg.id);
          if (!j) return;
          pending.delete(msg.id);
          if (msg.type === 'error') j.reject(new Error(msg.error || 'EvalWorker error'));
          else j.resolve(msg);
        };
        w.onerror = (err) => {
          const e = new Error(err && err.message ? err.message : 'EvalWorker error');
          for (const [, j] of pending) j.reject(e);
          pending.clear();
          failed = true;
        };
        return { w, pending };
      });
      return pool;
    } catch (e) {
      failed = true;
      pool = null;
      return null;
    }
  }
  function rpc(slot, payload) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      slot.pending.set(id, { resolve, reject });
      slot.w.postMessage(Object.assign({ id }, payload));
    });
  }
  async function setModelAll(mesh, name, partKey, cfg) {
    const p = ensure(); if (!p) throw new Error('EvalPool unavailable');
    await Promise.all(p.map(slot => rpc(slot, { type: 'setModel', mesh, name, partKey, cfg })));
    return p;
  }
  async function runParallelBeam(mesh, name, partKey, cfg, fixedOrder, onProgress, nGroups) {
    const p = await setModelAll(mesh, name, partKey, cfg);
    const W = p.length;
    const n = Number.isInteger(nGroups) && nGroups > 0 ? nGroups : (() => { const mTmp = SM.analyze(mesh, cfg); SM.buildKinematics(mTmp, SM.matchMaterial(cfg, mTmp.t, mTmp).k); return mTmp.groups.length; })();
    const giBuckets = Array.from({ length: W }, () => []);
    for (let gi = 0; gi < n; gi++) giBuckets[gi % W].push(gi);
    const initRes = await Promise.all(giBuckets.map((giList, wi) => giList.length ? rpc(p[wi], { type: 'beamInit', giList, cfg, name, partKey }) : { stacks: [] }));
    const stackSeen = new Set(), stacks = [];
    for (const r of initRes) for (const st of (r.stacks || [])) {
      const k = st.parts.join('+');
      if (!stackSeen.has(k)) { stackSeen.add(k); stacks.push(st); }
    }
    stacks.sort((a, b) => a.length - b.length);
    const keyStacks = new Map();
    let beam = [{ S: 0, last: -1, key: null, cost: 0, order: [], evs: [] }];
    for (let step = 0; step < n; step++) {
      const slices = Array.from({ length: W }, () => []);
      if (beam.length === 1 && n >= W) {
        for (let wi = 0; wi < W; wi++) if (giBuckets[wi].length) slices[wi].push({ S: beam[0].S, last: beam[0].last, key: beam[0].key, cost: beam[0].cost, bIdx: 0, giList: giBuckets[wi] });
      } else {
        beam.forEach((b, bIdx) => { slices[bIdx % W].push({ S: b.S, last: b.last, key: b.key, cost: b.cost, bIdx }); });
      }
      const activeKeys = [...new Set(beam.map(b => b.key).filter(Boolean))];
      const keyArr = activeKeys.filter(k => keyStacks.has(k)).map(k => [k, keyStacks.get(k)]);
      const stepRes = await Promise.all(slices.map((sl, wi) => sl.length ? rpc(p[wi], { type: 'beamStep', beamSlice: sl, stacks, keyStacksArr: keyArr, fixedOrder, cfg, name, partKey }) : { cands: [], keyStacks: [] }));
      for (const r of stepRes) for (const [k, v] of (r.keyStacks || [])) keyStacks.set(k, v);
      const nxt = new Map();
      for (const r of stepRes) for (const c of (r.cands || [])) {
        const prev = beam[c.bIdx], k = c.S * 64 + c.last + '|' + c.key;
        if (!nxt.has(k) || nxt.get(k).cost > c.cost) {
          nxt.set(k, { S: c.S, last: c.last, key: c.key, cost: c.cost, order: prev.order.concat(c.gi), evs: prev.evs.concat([c.ev]) });
        }
      }
      beam = [...nxt.values()].sort((a, b) => a.cost - b.cost).slice(0, 8);
      if (onProgress) onProgress(Math.round(45 + ((step + 1) / n) * 50), `Planning bend sequence (${Math.round(((step + 1) / n) * 100)}%)…`);
    }
    const win = beam[0];
    const fin = await rpc(p[0], { type: 'finishBeam', order: win.order, evs: win.evs, cost: win.cost, cfg, name, partKey });
    return fin.plan;
  }
  async function runExtrasParallel(plan, extras, mesh, name, partKey, cfg) {
    if (!extras || (!extras.gooseTry.length && !extras.needPlanned)) return plan;
    const p = await setModelAll(mesh, name, partKey, cfg);
    const jobs = [];
    let wi = 0;
    if (extras.gooseTry && extras.gooseTry.length) {
      for (const id of extras.gooseTry) {
        const slot = p[wi++ % p.length];
        const c2 = Object.assign({}, cfg, { forcePunch: id });
        jobs.push(rpc(slot, { type: 'planSeq0', cfg: c2, unifiedPunch: id, fixedOrder: extras.fixedOrder, name, partKey }));
      }
    }
    if (extras.needPlanned) {
      const slot = p[wi++ % p.length];
      const c2 = Object.assign({}, cfg, { usePlanned: true });
      jobs.push(rpc(slot, { type: 'planSeq0', cfg: c2, fixedOrder: extras.fixedOrder, name, partKey }));
    }
    const res = await Promise.all(jobs);
    let outPlan = plan;
    for (const r of res) {
      const rp = r.plan;
      if (rp.unifiedPunch) {
        if (rp.feasible && (rp.toolChanges || 0) < (outPlan.toolChanges || 0)) { outPlan = rp; }
      } else if (rp.usePlanned) {
        outPlan.plannedFix = !!rp.feasible;
        if (rp.feasible) {
          const own = new Set(cfg.dies.concat(cfg.punches).flatMap(t => (t.segments || cfg.segments)).map(x => (+x).toFixed(2)));
          outPlan.plannedLens = [...new Set(
            (rp.steps || []).flatMap(st => [].concat((st.eval.stack && st.eval.stack.parts) || [], (st.eval.dieStack && st.eval.dieStack.parts) || []))
              .map(x => (+x).toFixed(2)).filter(x => !own.has(x))
          )].map(Number).sort((a, b) => a - b);
        }
      }
    }
    return outPlan;
  }
  async function runParallelDP(mesh, name, partKey, cfg, n, onProgress) {
    const p = await setModelAll(mesh, name, partKey, cfg);
    const W = p.length;
    const giBuckets = Array.from({ length: W }, () => []);
    for (let gi = 0; gi < n; gi++) giBuckets[gi % W].push(gi);
    const initRes = await Promise.all(giBuckets.map((giList, wi) => giList.length ? rpc(p[wi], { type: 'beamInit', giList, cfg, name, partKey }) : { stacks: [] }));
    const stackSeen = new Set(), stacks = [];
    for (const r of initRes) for (const st of (r.stacks || [])) {
      const k = st.parts.join('+');
      if (!stackSeen.has(k)) { stackSeen.add(k); stacks.push(st); }
    }
    stacks.sort((a, b) => a.length - b.length);
    const keyStacks = new Map();
    const lexLess = (a, b) => {
      const len = Math.min(a.length, b.length);
      for (let i = 0; i < len; i++) { if (a[i] !== b[i]) return a[i] < b[i]; }
      return a.length < b.length;
    };
    let frontier = [{ S: 0, last: -1, key: null, cost: 0, order: [], evs: [] }];
    for (let step = 0; step < n; step++) {
      const slices = Array.from({ length: W }, () => []);
      if (frontier.length === 1 && n >= 2) {
        for (let wi = 0; wi < W; wi++) if (giBuckets[wi].length) slices[wi].push({ S: frontier[0].S, last: frontier[0].last, key: frontier[0].key, cost: frontier[0].cost, bIdx: 0, giList: giBuckets[wi], order: frontier[0].order });
      } else {
        frontier.forEach((b, bIdx) => { slices[bIdx % W].push({ S: b.S, last: b.last, key: b.key, cost: b.cost, bIdx, order: b.order }); });
      }
      const activeKeys = [...new Set(frontier.map(b => b.key).filter(Boolean))];
      const keyArr = activeKeys.filter(k => keyStacks.has(k)).map(k => [k, keyStacks.get(k)]);
      const stepRes = await Promise.all(slices.map((sl, wi) => sl.length ? rpc(p[wi], { type: 'dpStep', slice: sl, stacks, keyStacksArr: keyArr, fixedOrder: null, cfg, name, partKey }) : { cands: [], keyStacks: [] }));
      for (const r of stepRes) for (const [k, v] of (r.keyStacks || [])) keyStacks.set(k, v);
      const nxt = new Map();
      for (const r of stepRes) for (const c of (r.cands || [])) {
        const prev = frontier[c.bIdx], k = c.S * 64 + c.last + '|' + c.key;
        const candOrder = prev.order.concat(c.gi);
        const cur = nxt.get(k);
        if (!cur || c.cost < cur.cost - 1e-9 || (Math.abs(c.cost - cur.cost) <= 1e-9 && lexLess(candOrder, cur.order))) {
          nxt.set(k, { S: c.S, last: c.last, key: c.key, cost: c.cost, order: candOrder, evs: prev.evs.concat([c.ev]) });
        }
      }
      frontier = [...nxt.values()];
      if (onProgress) onProgress(Math.round(45 + ((step + 1) / n) * 50), `Planning bend sequence (${Math.round(((step + 1) / n) * 100)}%)…`);
    }
    let win = null;
    for (const f of frontier) {
      if (!win || f.cost < win.cost - 1e-9 || (Math.abs(f.cost - win.cost) <= 1e-9 && lexLess(f.order, win.order))) win = f;
    }
    const fin = await rpc(p[0], { type: 'finishBeam', order: win.order, evs: win.evs, cost: win.cost, approximate: false, cfg, name, partKey });
    return fin.plan;
  }
  async function planSinglePart(mesh, name, partKey, cfg, fixedOrder, heavy) {
    const p = ensure(); if (!p) throw new Error('EvalPool unavailable');
    let slot = p[0];
    for (const s of p) if (s.pending.size < slot.pending.size) slot = s;
    await rpc(slot, { type: 'setModel', mesh, name, partKey, cfg });
    const r = await rpc(slot, { type: 'planSeq0', cfg, fixedOrder: fixedOrder || null, name, partKey });
    let plan = r.plan;
    const used = [...new Set((plan.steps || []).map(st => st.eval && st.eval.best && st.eval.best.punch && st.eval.best.punch.id))].filter(Boolean);
    const gooseTry = (!cfg.forcePunch && plan.feasible && heavy && used.length >= 2)
      ? used.filter(pid => { const q = cfg.punches.find(x => x.id === pid); return q && q.throat; })
      : [];
    const needPlanned = !plan.feasible && !cfg.usePlanned && cfg.plannedSegments && cfg.plannedSegments.length > 0;
    if (gooseTry.length || needPlanned) {
      plan = await runExtrasParallel(plan, { gooseTry, needPlanned, fixedOrder }, mesh, name, partKey, cfg);
    }
    return plan;
  }
  return {
    canUse() { return !failed && typeof Worker !== 'undefined'; },
    workerCount() { return pool ? pool.length : maxW(); },
    runParallelBeam,
    runParallelDP,
    runExtrasParallel,
    planSinglePart,
  };
})();

const SimWorker = (() => {
  let w = null, seq = 0, activeId = 0;
  const pending = new Map();
  function ensure() {
    if (w) return w;
    w = new Worker('./worker.js?v=21');
    w.onmessage = (ev) => {
      const msg = ev.data || {};
      const job = pending.get(msg.id);
      if (!job) return;
      if (msg.type === 'progress') {
        if (msg.id === activeId && job.onProgress) job.onProgress(msg.pct, msg.text);
        return;
      }
      pending.delete(msg.id);
      if (msg.type === 'error') job.reject(new Error(msg.error || 'Worker error'));
      else job.resolve(msg);
    };
    w.onerror = (err) => {
      const e = new Error(err && err.message ? err.message : 'Background worker error');
      for (const [, job] of pending) job.reject(e);
      pending.clear();
      try { w.terminate(); } catch (_) {}
      w = null;
    };
    return w;
  }
  function call(payload, transfer, onProgress) {
    const worker = ensure();
    const id = ++seq;
    activeId = id;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, onProgress });
      worker.postMessage(Object.assign({ id }, payload), transfer || []);
    });
  }
  return {
    available: typeof Worker !== 'undefined',
    init() { return call({ type: 'init' }); },
    parseOnly(payload, transfer, onProgress) { return call(Object.assign({ type: 'parseOnly' }, payload), transfer, onProgress); },
    async openStep(payload, transfer, onProgress) {
      const usePar = EvalPool.canUse();
      const res = await call(Object.assign({ type: 'openStep', allowParallel: usePar }, payload), transfer, onProgress);
      if (res.type === 'needParallelBeam') {
        const isDp = res.mode === 'dp';
        if (onProgress) onProgress(45, isDp ? 'Planning bend order across parallel workers…' : 'Planning bends across parallel workers…');
        let plan = isDp
          ? await EvalPool.runParallelDP(res.mesh, payload.name, payload.partKey, payload.cfg, res.nGroups, onProgress)
          : await EvalPool.runParallelBeam(res.mesh, payload.name, payload.partKey, payload.cfg, res.fixedOrder, onProgress, res.nGroups);
        const used = [...new Set((plan.steps || []).map(st => st.eval && st.eval.best && st.eval.best.punch && st.eval.best.punch.id))].filter(Boolean);
        const heavy = res.heavy != null ? !!res.heavy : (() => { const mInfo = SM.analyze(res.mesh, payload.cfg); return (mInfo.groups || []).some(g => (g.r || 0) >= 2.5) || SM.isFieldRadius(mInfo); })();
        const gooseTry = (!payload.cfg.forcePunch && plan.feasible && heavy && used.length >= 2)
          ? used.filter(pid => { const p = payload.cfg.punches.find(q => q.id === pid); return p && p.throat; })
          : [];
        const needPlanned = !plan.feasible && !payload.cfg.usePlanned && payload.cfg.plannedSegments && payload.cfg.plannedSegments.length > 0;
        plan = await EvalPool.runExtrasParallel(plan, { gooseTry, needPlanned, fixedOrder: res.fixedOrder }, res.mesh, payload.name, payload.partKey, payload.cfg);
        plan.orderSrc = res.orderSrc || null;
        return { mesh: res.mesh, plan };
      }
      if (res.parallelExtras && usePar) {
        res.plan = await EvalPool.runExtrasParallel(res.plan, res.parallelExtras, res.mesh, payload.name, payload.partKey, payload.cfg);
      }
      return res;
    },
    replan(payload, onProgress) { return call(Object.assign({ type: 'replan' }, payload), null, onProgress); },
    async replanParallel(mesh, name, partKey, cfg, orderRec, nGroups, onProgress) {
      const so = (orderRec && orderRec.own && orderRec.own.n === nGroups)
        ? (orderRec.own.off ? { order: null, src: null } : { order: orderRec.own.order, src: 'yours' })
        : (orderRec && orderRec.proven && orderRec.proven.n === nGroups ? { order: orderRec.proven.order, src: 'proven' } : { order: null, src: null });
      let plan = nGroups > 7
        ? await EvalPool.runParallelBeam(mesh, name, partKey, cfg, so.order, onProgress, nGroups)
        : await EvalPool.runParallelDP(mesh, name, partKey, cfg, nGroups, onProgress);
      const needPlanned = !plan.feasible && !cfg.usePlanned && cfg.plannedSegments && cfg.plannedSegments.length > 0;
      if (needPlanned) plan = await EvalPool.runExtrasParallel(plan, { gooseTry: [], needPlanned: true, fixedOrder: so.order }, mesh, name, partKey, cfg);
      plan.orderSrc = so.src || null;
      return { plan };
    },
    isCurrent(id) { return id === activeId; },
    currentSeq() { return seq; },
  };
})();

let openSeq = 0;

async function initKernel() {
  if (SimWorker.available) {
    try {
      await SimWorker.init();
      S.occt = { worker: true };
      $('loading').hidden = true;
      return;
    } catch (e) { /* fall back to main-thread OCCT */ }
  }
  S.occtMain = await window.occtimportjs({ locateFile: n => './' + n });
  S.occt = S.occtMain;
  $('loading').hidden = true;
}
async function ensureMainOcct() {
  if (!S.occtMain) S.occtMain = await window.occtimportjs({ locateFile: n => './' + n });
  return S.occtMain;
}
async function parseStep(buf) {
  const occt = await ensureMainOcct();
  const r = occt.ReadStepFile(buf, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0005, angularDeflection: 0.2 });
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
function savedOrderRec(name) {
  const pk = partKey(name);
  return { own: readOrders()[pk] || null, proven: PROVEN_ORDERS[pk] || null };
}
/* Persistent IndexedDB plan cache keyed by STEP content hash + active config + version */
const PlanCache = (() => {
  const MAX = 40;
  let dbP = null;
  function open() {
    if (dbP) return dbP;
    dbP = new Promise(res => {
      try {
        const rq = indexedDB.open('bendTrainerPlanCache', 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore('plans', { keyPath: 'key' });
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => res(null);
        rq.onblocked = () => res(null);
      } catch (e) { res(null); }
    });
    return dbP;
  }
  async function hashBytes(u8) {
    try {
      if (typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest) {
        const digest = await crypto.subtle.digest('SHA-256', u8);
        return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (e) {}
    let h = 0x811c9dc5;
    for (let i = 0; i < u8.length; i++) { h ^= u8[i]; h = Math.imul(h, 0x01000193) >>> 0; }
    return 'fnv_' + u8.length + '_' + h.toString(16).padStart(8, '0');
  }
  function cfgSig(cfg, orderRec, pk) {
    try {
      return JSON.stringify({
        pk, orderRec,
        m: cfg.materials, mach: cfg.machine, uts: cfg.uts,
        d: cfg.dies, p: cfg.punches, seg: cfg.segments,
        pseg: cfg.plannedSegments, up: !!cfg.usePlanned,
        fp: cfg.forcePunch || null, fd: cfg.forceDie || null,
        sg: cfg.stackGapMax, ss: cfg.stackShortMax, gr: cfg.gooseRelief || null,
        ov: cfg.stepOverrides || null,
      });
    } catch (e) { return String(Math.random()); }
  }
  async function makeKey(u8, cfg, orderRec, pk) {
    return (await hashBytes(u8)) + '|' + cfgSig(cfg, orderRec, pk) + '|v20';
  }
  async function get(key) {
    const db = await open(); if (!db) return null;
    return new Promise(res => {
      try {
        const rq = db.transaction('plans').objectStore('plans').get(key);
        rq.onsuccess = () => res(rq.result || null);
        rq.onerror = () => res(null);
      } catch (e) { res(null); }
    });
  }
  async function put(key, mesh, plan) {
    const db = await open(); if (!db) return;
    try {
      const tx = db.transaction('plans', 'readwrite');
      const st = tx.objectStore('plans');
      st.put({ key, mesh, plan, t: Date.now() });
      const rq = st.getAll();
      rq.onsuccess = () => {
        const rows = (rq.result || []).sort((a, b) => (b.t || 0) - (a.t || 0));
        for (let i = MAX; i < rows.length; i++) st.delete(rows[i].key);
      };
    } catch (e) {}
  }
  return { makeKey, get, put };
})();

async function openBuffer(u8, name, remember, opts = {}) {
  const mySeq = ++openSeq;
  try {
    S.cfg.punches.forEach(p => { p.reliefBack = S.cfg.gooseRelief === 'back'; });
    const pk = partKey(name);
    const ordRec = savedOrderRec(name);
    const cfgSend = Object.assign({}, S.cfg, { stepOverrides: readPartOverrides(name) });
    const cacheKey = await PlanCache.makeKey(u8, cfgSend, ordRec, pk);
    if (mySeq !== openSeq) return;
    const hit = await PlanCache.get(cacheKey);
    if (mySeq !== openSeq) return;
    let mesh, plan;
    if (hit && hit.mesh && hit.plan) {
      mesh = hit.mesh; plan = clonePlan(hit.plan);
    } else if (S.occt && S.occt.worker) {
      setStatus('Loading ' + name + '\u2026', 5);
      const bufCopy = u8.slice().buffer;
      const res = await SimWorker.openStep(
        { buffer: bufCopy, name, partKey: pk, cfg: cfgSend, savedOrderRec: ordRec },
        [bufCopy],
        (pct, text) => { if (mySeq === openSeq) setStatus(text || ('Planning ' + name + '\u2026'), pct); }
      );
      if (mySeq !== openSeq) return;
      mesh = res.mesh; plan = res.plan;
      PlanCache.put(cacheKey, mesh, plan);
    } else {
      setStatus('Reading ' + name + ' and planning bends\u2026', null);
      await new Promise(r => setTimeout(r, 30));
      if (mySeq !== openSeq) return;
      mesh = await parseStep(u8);
      plan = null;
    }
    const ok = loadMesh(mesh, name, plan, opts);
    if (ok) {
      if (remember) Recent.add(name, u8);
      upsertSingleActiveBatch(u8, name);
    }
  } catch (e) {
    if (mySeq === openSeq) showError(e.message || String(e));
  }
}

/* The twenty most recent uploaded STEP files are kept in this browser (IndexedDB) */
const Recent = (() => {
  const MAX = 20; let list = [], db = null;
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
function setStatus(t, pct) {
  $('loading').hidden = false;
  const lt = $('loadingText');
  if (lt) lt.textContent = t;
  else $('loading').textContent = t;
  const lp = $('loadingProg');
  if (lp) {
    if (pct == null) lp.hidden = true;
    else { lp.hidden = false; lp.value = clamp(pct, 0, 100); }
  }
}
function showError(msg) {
  $('loading').hidden = true;
  $('paneSteps').innerHTML = `<p class="note bad">${msg}</p><p class="hint">Use a STEP file of the folded part as a solid body (AP203/AP214/AP242). Flat patterns and surface models will not work.</p>`;
  selectTab('Steps');
}

/* ---------------- model ---------------- */
function loadMesh(mesh, name, precomputedPlan, opts = {}) {
  const model = SM.analyze(mesh, S.cfg);
  if (!model.ok) { if (!opts.silent) showError(model.error); return false; }
  S.name = name; S.model = model; S.mesh0 = mesh;
  if (opts.activeBatchId !== undefined) S.activeBatchId = opts.activeBatchId;
  else {
    const existing = S.batch.find(p => p.name === name);
    S.activeBatchId = existing ? existing.id : null;
  }
  {
    const nm = String(name || '').replace(/\.(stp|step)$/i, '');
    $('ptagName').textContent = nm;
    $('ptag').title = String(name || '');
    $('ptag').hidden = !nm || (homeView && homeView.isOpen());
  }
  model.fieldPart = /^GE[-_ ]?\d{4,6}/i.test(String(name || '').trim());
  buildGeometry();
  if (precomputedPlan) {
    S.cfg.punches.forEach(p => { p.reliefBack = S.cfg.gooseRelief === 'back'; });
    const mat = SM.matchMaterial(S.cfg, model.t, model);
    SM.buildKinematics(model, mat.k);
    applyPlanResult(precomputedPlan, true);
    $('loading').hidden = true;
  } else {
    recompute(true);
    $('loading').hidden = true;
  }
  return true;
}

const PROVEN_ORDERS = { smp_side: { n: 5, order: [1, 2, 3, 4, 0] } };
const partKey = nm => String(nm || '').replace(/\.(stp|step)$/i, '').trim().toLowerCase().replace(/\s+/g, '_');
function readAllOverrides() { try { return JSON.parse(localStorage.getItem('titanStepOverrides') || '{}') || {}; } catch (e) { return {}; } }
function readPartOverrides(nm) { const all = readAllOverrides(); return all[partKey(nm != null ? nm : S.name)] || {}; }
function writeStepOverride(gid, patch) {
  const all = readAllOverrides(), pk = partKey(S.name), cur = Object.assign({}, all[pk] || {});
  const prev = Object.assign({}, cur[gid] || {}, patch || {});
  if (prev.stack === null) delete prev.stack;
  if (prev.punchId === null || prev.punchId === '') delete prev.punchId;
  if (prev.fingerPos === null || prev.fingerPos === 'auto') delete prev.fingerPos;
  if (prev.flip === null || prev.flip === 'auto') delete prev.flip;
  if (!prev.fingerOffset) delete prev.fingerOffset;
  if (Object.keys(prev).length) cur[gid] = prev; else delete cur[gid];
  if (Object.keys(cur).length) all[pk] = cur; else delete all[pk];
  try { localStorage.setItem('titanStepOverrides', JSON.stringify(all)); } catch (e) {}
}
function clearPartOverrides() {
  const all = readAllOverrides(); delete all[partKey(S.name)];
  try { localStorage.setItem('titanStepOverrides', JSON.stringify(all)); } catch (e) {}
}
function cfgWithOverrides(cfg) { return Object.assign({}, cfg || S.cfg, { stepOverrides: readPartOverrides() }); }
function readOrders() { try { return JSON.parse(localStorage.getItem('bmBendOrders') || '{}') || {}; } catch (e) { return {}; } }
function writeOrder(rec) { const all = readOrders(); if (rec) all[partKey(S.name)] = rec; else delete all[partKey(S.name)]; try { localStorage.setItem('bmBendOrders', JSON.stringify(all)); } catch (e) {} }
function savedOrder(n) {
  const own = readOrders()[partKey(S.name)];
  if (own && own.n === n) return own.off ? { order: null, src: null } : { order: own.order, src: 'yours' };
  const pr = PROVEN_ORDERS[partKey(S.name)]; if (pr && pr.n === n) return { order: pr.order, src: 'proven' };
  return { order: null, src: null };
}
const mang = d => 180 - d;
let replanSeq = 0;

/* Bend line to the edge the back gauge touches (flat part, mm) */
function edgeDists() {
  S.edgeDist = {}; const m = S.model;
  if (!m) return;
  try {
    const gaugeR = {};
    S.steps.forEach(st => {
      const R = st.ev && st.ev.ok && st.ev.best && st.ev.best.R;
      if (R > 0) m.edges.forEach(e => { if (e.group === st.gid) gaugeR[e.i] = R; });
    });
    const data = window.Drawing.flatData(SM, m, { gaugeR });
    data.bends.forEach(b => {
      const e = m.edges[b.i], gid = e && e.group;
      if (gid == null || S.edgeDist[gid] != null) return;
      const d = b.gaugeFar != null ? b.gaugeFar : b.edgeDist;
      if (d > 0) S.edgeDist[gid] = d;
    });
  } catch (e) {}
}

function applyPlanResult(planData, fresh) {
  const m = S.model;
  for (const st of (planData.steps || [])) {
    if (st.formedBefore && !(st.formedBefore instanceof Set)) st.formedBefore = new Set(st.formedBefore);
  }
  S.plan = planData;
  S.orderSrc = planData.orderSrc !== undefined ? planData.orderSrc : savedOrder(m.groups.length).src;
  S.plannedFix = !!planData.plannedFix;
  S.plannedLens = planData.plannedLens || [];
  S.flat = SM.flatInfo(m);
  S.steps = S.plan.steps.map((st, i) => {
    const g = m.groups[st.group], ev = st.eval, b = ev.best, prev = i ? m.groups[S.plan.steps[i - 1].group] : null;
    return { i, gid: st.group, g, gauge: st.gauge || null, angle: g.theta * R2D, ev, b, formedBefore: st.formedBefore, toolChange: !!st.toolChange, changePunch: !!st.changePunch, changeDie: !!st.changeDie, changeWhy: st.changeWhy || null, reuseStack: !!ev.forcedStack, flipPart: !!prev && prev.dir !== g.dir, rotate: !!prev && Math.abs(SM.math.dot(prev.axis, g.axis)) < 0.999 };
  });
  edgeDists();
  if (fresh) { S.u = 0; S.tt = 0; setHead(0); S.stepIdx = 0; S.playing = false; setupDisplay(); }
  S.stepIdx = clamp(S.stepIdx, 0, S.steps.length - 1);
  if (!fresh) S.u = clamp(S.u || 0, 0, S.steps.length);
  S._transCache = new Map();
  S._brakePoseKey = '';
  renderSteps(); renderTimeline(); renderBends(); renderSetup(); applyAll(); updateBar();
  if (S.activeBatchId) {
    const it = S.batch.find(p => p.id === S.activeBatchId);
    if (it && it.name === S.name) syncBatchItem(it, it.u8, S.mesh0, S.model, S.plan, it.thumbUrl);
    if (homeView) homeView.render();
  }
  if (drawingTab) drawingTab.invalidate();
  if (bendcutTab) bendcutTab.invalidate();
}
function recomputeSync(fresh) {
  S.cfg.punches.forEach(p => { p.reliefBack = S.cfg.gooseRelief === 'back'; });
  const m = S.model, mat = SM.matchMaterial(S.cfg, m.t, m), cfgRun = cfgWithOverrides(S.cfg);
  SM.buildKinematics(m, mat.k);
  const so = savedOrder(m.groups.length);
  const plan = SM.planSequence(m, cfgRun, null, so.order);
  let plannedFix = false, plannedLens = [];
  if (!plan.feasible && !S.cfg.usePlanned && S.cfg.plannedSegments && S.cfg.plannedSegments.length) {
    try {
      const pp = SM.planSequence(m, Object.assign({}, cfgRun, { usePlanned: true }), null, so.order);
      plannedFix = pp.feasible;
      if (pp.feasible) {
        const own = new Set(S.cfg.dies.concat(S.cfg.punches).flatMap(t => (t.segments || S.cfg.segments)).map(x => (+x).toFixed(2)));
        plannedLens = [...new Set(pp.steps.flatMap(st => [].concat((st.eval.stack && st.eval.stack.parts) || [], (st.eval.dieStack && st.eval.dieStack.parts) || [])).map(x => (+x).toFixed(2)).filter(x => !own.has(x)))].map(Number).sort((a, b) => a - b);
      }
    } catch (e) {}
  }
  applyPlanResult(Object.assign({}, plan, { orderSrc: so.src, plannedFix, plannedLens }), fresh);
}
function recomputeGaugeOnly(gid) {
  if (!S.model || !S.plan || !S.plan.steps) return false;
  const st = S.plan.steps.find(q => q.group === gid);
  if (!st || !st.eval || !st.eval.ok) return false;
  if (st.formedBefore && !(st.formedBefore instanceof Set)) st.formedBefore = new Set(st.formedBefore);
  const cfgRun = cfgWithOverrides(S.cfg);
  const r = SM.gaugeSelect(S.model, cfgRun, st);
  st.eval = r.eval;
  st.gauge = r.gauge;
  applyPlanResult(S.plan, false);
  return true;
}
async function recompute(fresh) {
  if (!S.model) return;
  if (fresh || !(S.occt && S.occt.worker)) {
    recomputeSync(fresh);
    return;
  }
  const mySeq = ++replanSeq;
  S.cfg.punches.forEach(p => { p.reliefBack = S.cfg.gooseRelief === 'back'; });
  const m = S.model, mat = SM.matchMaterial(S.cfg, m.t, m), cfgSend = cfgWithOverrides(S.cfg);
  SM.buildKinematics(m, mat.k);
  const showTimer = setTimeout(() => { if (mySeq === replanSeq) setStatus('Updating bend plan\u2026', null); }, 120);
  try {
    const so = savedOrder(m.groups.length);
    const res = (m.groups.length >= 6 && !so.order && EvalPool.canUse())
      ? await SimWorker.replanParallel(S.mesh0, S.name, partKey(S.name), cfgSend, savedOrderRec(S.name), m.groups.length, (pct, text) => {
          if (mySeq === replanSeq) { clearTimeout(showTimer); setStatus(text || 'Re-planning bends\u2026', pct); }
        })
      : await SimWorker.replan(
          { name: S.name, partKey: partKey(S.name), mesh: S.mesh0, cfg: cfgSend, savedOrderRec: savedOrderRec(S.name) },
          (pct, text) => {
            if (mySeq === replanSeq) { clearTimeout(showTimer); setStatus(text || 'Re-planning bends\u2026', pct); }
          }
        );
    clearTimeout(showTimer);
    if (mySeq !== replanSeq) return;
    $('loading').hidden = true;
    applyPlanResult(res.plan, false);
  } catch (e) {
    clearTimeout(showTimer);
    $('loading').hidden = true;
    if (mySeq === replanSeq) recomputeSync(fresh);
  }
}

/* ---------------- batch Parts Workspace queue ---------------- */
let batchSeq = 0;
let batchRunning = false;

function clonePlan(plan) {
  if (!plan) return null;
  const copy = JSON.parse(JSON.stringify(plan, (k, v) => (v instanceof Set ? [...v] : v)));
  for (const st of (copy.steps || [])) {
    if (st.formedBefore && !(st.formedBefore instanceof Set)) st.formedBefore = new Set(st.formedBefore);
  }
  return copy;
}
function updateHomeBtn() {
  const b = $('homeBtn');
  if (!b) return;
  b.textContent = S.batch.length ? `Parts (${S.batch.length})` : 'Parts';
}
function computeFoldedDims(model, mesh) {
  if (!mesh || !mesh.pos || !mesh.pos.length) return null;
  const q = new THREE.Quaternion();
  if (model && model.up) {
    const up = new THREE.Vector3(...model.up).normalize();
    q.setFromUnitVectors(up, new THREE.Vector3(0, 0, 1));
  }
  const v = new THREE.Vector3();
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < mesh.pos.length; i += 3) {
    v.set(mesh.pos[i], mesh.pos[i + 1], mesh.pos[i + 2]).applyQuaternion(q);
    if (v.x < x0) x0 = v.x; if (v.x > x1) x1 = v.x;
    if (v.y < y0) y0 = v.y; if (v.y > y1) y1 = v.y;
    if (v.z < z0) z0 = v.z; if (v.z > z1) z1 = v.z;
  }
  return [x1 - x0, y1 - y0, z1 - z0];
}
function computeFlatSize(model, plan) {
  try {
    if (window.Drawing && window.Drawing.flatData) {
      const fd = window.Drawing.flatData(SM, model, { flipView: drawingTab ? drawingTab.flip() : true });
      if (fd && fd.W && fd.H) return [fd.W, fd.H];
    }
  } catch (e) {}
  try {
    const fi = SM.flatInfo(model);
    if (fi) return [fi.width, fi.height];
  } catch (e) {}
  return null;
}
function syncBatchItem(item, u8, mesh, model, plan, thumbUrl) {
  if (!item) return;
  if (u8) item.u8 = u8.slice();
  item.mesh = mesh;
  item.model = model;
  item.plan = clonePlan(plan);
  item.stepOverrides = readPartOverrides(item.name);
  item.dims = computeFoldedDims(model, mesh);
  item.flatSize = computeFlatSize(model, plan);
  item.thicknessMm = model ? model.t : null;
  item.thumbUrl = thumbUrl || item.thumbUrl || renderIsoThumb(THREE, mesh, model) || '';
  item.bendsCount = model && model.groups ? model.groups.length : 0;
  const steps = (plan && plan.steps) || [];
  item.punchesUsed = [...new Set(steps.map(st => st.eval && st.eval.best && st.eval.best.punch && st.eval.best.punch.name).filter(Boolean))];
  item.diesUsed = [...new Set(steps.map(st => st.eval && ((st.eval.die && st.eval.die.name) || (st.eval.best && st.eval.best.die && st.eval.best.die.name))).filter(Boolean))];
  item.toolChanges = steps.filter(st => st.toolChange).length;
  item.hasGaugeRetract = steps.some(st => !!st.gauge || (st.eval && st.eval.best && st.eval.best.retract));
  item.needsFallbackPunch = !!(plan && plan.plannedFix);
  const blocked = steps.filter(st => !(st.eval && st.eval.ok)).length;
  item.blockedCount = plan && !plan.feasible ? Math.max(1, blocked) : 0;
  item.stale = false;
  item.progress = 100;
  item.progressText = 'Done';
  item.status = 'done';
  item.error = null;
}
function upsertSingleActiveBatch(u8, name) {
  if (!S.model || !S.mesh0 || !S.plan) return;
  let item = S.batch.find(it => it.name === name);
  if (!item) {
    const id = 'p_' + (++batchSeq);
    item = { id, name, addedAt: Date.now(), qty: 1, status: 'done', progress: 100, progressText: 'Done', thumbUrl: '' };
    S.batch.push(item);
  }
  S.activeBatchId = item.id;
  syncBatchItem(item, u8, S.mesh0, S.model, S.plan);
  updateHomeBtn();
  if (homeView) homeView.render();
}
function markOtherBatchStale() {
  let changed = false;
  for (const it of S.batch) {
    if (it.id !== S.activeBatchId && it.status === 'done') { it.stale = true; changed = true; }
  }
  if (changed && homeView) homeView.render();
}
function finishBatchItem(it, mesh, plan, cfgSend) {
  const model = SM.analyze(mesh, cfgSend);
  if (!model.ok) throw new Error(model.error || 'Could not unfold STEP');
  model.fieldPart = /^GE[-_ ]?\d{4,6}/i.test(String(it.name || '').trim());
  SM.buildKinematics(model, SM.matchMaterial(cfgSend, model.t, model).k);
  const thumbUrl = renderIsoThumb(THREE, mesh, model) || '';
  syncBatchItem(it, it.u8, mesh, model, plan, thumbUrl);
  if (S.batch.includes(it) && S.activeBatchId === it.id && !(homeView && homeView.isOpen())) {
    loadMesh(mesh, it.name, clonePlan(plan), { activeBatchId: it.id });
  }
}
async function processOneBatchItem(it) {
  it.status = 'processing';
  it.progress = 5;
  it.progressText = 'Parsing STEP\u2026';
  if (homeView) homeView.updateProgress(it);
  try {
    S.cfg.punches.forEach(p => { p.reliefBack = S.cfg.gooseRelief === 'back'; });
    const pk = partKey(it.name), ordRec = savedOrderRec(it.name);
    const cfgSend = Object.assign({}, S.cfg, { stepOverrides: readPartOverrides(it.name) });
    const cacheKey = await PlanCache.makeKey(it.u8, cfgSend, ordRec, pk);
    const hit = await PlanCache.get(cacheKey);
    let mesh, plan;
    if (hit && hit.mesh && hit.plan) {
      mesh = hit.mesh; plan = clonePlan(hit.plan);
    } else if (S.occt && S.occt.worker) {
      const bufCopy = it.u8.slice().buffer;
      const res = await SimWorker.openStep(
        { buffer: bufCopy, name: it.name, partKey: pk, cfg: cfgSend, savedOrderRec: ordRec },
        [bufCopy],
        (pct, text) => { it.progress = pct || 10; it.progressText = text || 'Planning\u2026'; if (homeView) homeView.updateProgress(it); }
      );
      mesh = res.mesh; plan = res.plan;
      PlanCache.put(cacheKey, mesh, plan);
    } else {
      mesh = await parseStep(it.u8);
      const m = SM.analyze(mesh, cfgSend);
      if (!m.ok) throw new Error(m.error || 'Could not unfold STEP');
      m.fieldPart = /^GE[-_ ]?\d{4,6}/i.test(String(it.name || '').trim());
      SM.buildKinematics(m, SM.matchMaterial(cfgSend, m.t, m).k);
      const so = savedOrder(m.groups.length);
      plan = SM.planSequence(m, cfgSend, null, so.order);
      plan.orderSrc = so.src;
    }
    finishBatchItem(it, mesh, plan, cfgSend);
  } catch (err) {
    it.status = 'error';
    it.error = err && err.message ? err.message : String(err);
  }
}
async function processBatchQueue() {
  if (batchRunning) return;
  batchRunning = true;
  try {
    if (S.occt && S.occt.worker && EvalPool.canUse()) {
      const maxPar = Math.max(2, EvalPool.workerCount());
      const inFlight = new Set();
      while (true) {
        const it = S.batch.find(p => p.status === 'queued');
        if (!it) break;
        S.cfg.punches.forEach(p => { p.reliefBack = S.cfg.gooseRelief === 'back'; });
        const pk = partKey(it.name), ordRec = savedOrderRec(it.name);
        const cfgSend = Object.assign({}, S.cfg, { stepOverrides: readPartOverrides(it.name) });
        it.status = 'processing';
        it.progress = 5;
        it.progressText = 'Parsing STEP\u2026';
        if (homeView) homeView.updateProgress(it);
        const cacheKey = await PlanCache.makeKey(it.u8, cfgSend, ordRec, pk);
        const hit = await PlanCache.get(cacheKey);
        if (hit && hit.mesh && hit.plan) {
          try { finishBatchItem(it, hit.mesh, clonePlan(hit.plan), cfgSend); }
          catch (err) { it.status = 'error'; it.error = err && err.message ? err.message : String(err); }
          if (homeView) homeView.render();
          continue;
        }
        let parsed;
        try {
          const bufCopy = it.u8.slice().buffer;
          parsed = await SimWorker.parseOnly(
            { buffer: bufCopy, name: it.name, partKey: pk, cfg: cfgSend, savedOrderRec: ordRec },
            [bufCopy],
            (pct, text) => { it.progress = pct || 10; it.progressText = text || 'Parsing\u2026'; if (homeView) homeView.updateProgress(it); }
          );
        } catch (err) {
          it.status = 'error';
          it.error = err && err.message ? err.message : String(err);
          if (homeView) homeView.render();
          continue;
        }
        if (parsed.nGroups >= 6 && !parsed.fixedOrder) {
          if (inFlight.size) await Promise.all([...inFlight]);
          it.progress = 45;
          it.progressText = 'Planning across parallel workers\u2026';
          if (homeView) homeView.updateProgress(it);
          try {
            let plan = parsed.nGroups > 7
              ? await EvalPool.runParallelBeam(parsed.mesh, it.name, pk, cfgSend, parsed.fixedOrder, (pct, text) => { it.progress = pct; it.progressText = text; if (homeView) homeView.updateProgress(it); }, parsed.nGroups)
              : await EvalPool.runParallelDP(parsed.mesh, it.name, pk, cfgSend, parsed.nGroups, (pct, text) => { it.progress = pct; it.progressText = text; if (homeView) homeView.updateProgress(it); });
            const used = [...new Set((plan.steps || []).map(st => st.eval && st.eval.best && st.eval.best.punch && st.eval.best.punch.id))].filter(Boolean);
            const gooseTry = (!cfgSend.forcePunch && plan.feasible && parsed.heavy && used.length >= 2)
              ? used.filter(pid => { const q = cfgSend.punches.find(x => x.id === pid); return q && q.throat; })
              : [];
            const needPlanned = !plan.feasible && !cfgSend.usePlanned && cfgSend.plannedSegments && cfgSend.plannedSegments.length > 0;
            if (gooseTry.length || needPlanned) plan = await EvalPool.runExtrasParallel(plan, { gooseTry, needPlanned, fixedOrder: parsed.fixedOrder }, parsed.mesh, it.name, pk, cfgSend);
            plan.orderSrc = parsed.orderSrc || null;
            PlanCache.put(cacheKey, parsed.mesh, plan);
            finishBatchItem(it, parsed.mesh, plan, cfgSend);
          } catch (err) {
            it.status = 'error';
            it.error = err && err.message ? err.message : String(err);
          }
          if (homeView) homeView.render();
          continue;
        }
        it.progress = 45;
        it.progressText = 'Planning bends\u2026';
        if (homeView) homeView.updateProgress(it);
        const task = (async () => {
          try {
            const plan = await EvalPool.planSinglePart(parsed.mesh, it.name, pk, cfgSend, parsed.fixedOrder, parsed.heavy);
            plan.orderSrc = parsed.orderSrc || null;
            PlanCache.put(cacheKey, parsed.mesh, plan);
            finishBatchItem(it, parsed.mesh, plan, cfgSend);
          } catch (err) {
            it.status = 'error';
            it.error = err && err.message ? err.message : String(err);
          }
          if (homeView) homeView.render();
        })();
        inFlight.add(task);
        task.finally(() => inFlight.delete(task));
        if (inFlight.size >= maxPar) await Promise.race([...inFlight]);
      }
      if (inFlight.size) await Promise.all([...inFlight]);
      return;
    }
    while (true) {
      const it = S.batch.find(p => p.status === 'queued');
      if (!it) break;
      await processOneBatchItem(it);
      if (homeView) homeView.render();
    }
  } finally {
    batchRunning = false;
  }
}
async function queueStepFiles(files, opts = {}) {
  const stepFiles = Array.from(files || []).filter(f => /\.(step|stp)$/i.test(f.name));
  if (!stepFiles.length) return;
  for (const f of stepFiles) {
    const u8 = new Uint8Array(await f.arrayBuffer());
    if (opts.remember !== false) Recent.add(f.name, u8);
    const id = 'p_' + (++batchSeq);
    S.batch.push({
      id, name: f.name, u8, addedAt: Date.now(), qty: 1,
      status: 'queued', progress: 0, progressText: 'Queued',
      thumbUrl: '', error: null,
    });
  }
  updateHomeBtn();
  if (homeView) homeView.render();
  processBatchQueue();
}
async function loadSampleBatch() {
  for (const s of SAMPLES) {
    try {
      const fn = s.file.split('/').pop();
      if (S.batch.some(p => p.name === fn)) continue;
      const r = await fetch(s.file);
      if (!r.ok) continue;
      const u8 = new Uint8Array(await r.arrayBuffer());
      const id = 'p_' + (++batchSeq);
      S.batch.push({
        id, name: fn, u8, addedAt: Date.now(), qty: 1,
        status: 'queued', progress: 0, progressText: 'Queued',
        thumbUrl: '', error: null,
      });
    } catch (e) {}
  }
  updateHomeBtn();
  if (homeView) homeView.render();
  processBatchQueue();
}
function openBatchPart(id, targetTab) {
  const it = S.batch.find(p => p.id === id);
  if (!it || !it.mesh || !it.plan) return;
  loadMesh(it.mesh, it.name, it.stale ? null : clonePlan(it.plan), { activeBatchId: it.id });
  if (bendcutTab && bendcutTab.setQuantity) bendcutTab.setQuantity(it.qty || 1);
  if (homeView) homeView.setOpen(false);
  resize();
  if (targetTab) selectTab(targetTab);
  S.dirty = true;
}
function clearActivePart() {
  S.activeBatchId = null; S.name = ''; S.model = null; S.mesh0 = null; S.plan = null; S.steps = [];
  S.playing = false; S.u = 0; S.tt = 0; setHead(0);
  if (S.mesh) { scene.remove(S.mesh); S.geo.dispose(); S.mesh = null; S.geo = null; }
  while (toolsGroup.children.length) { const o = toolsGroup.children.pop(); o.geometry && o.geometry.dispose(); }
  toolsKey = ''; gaugeGroup = null;
  S.punchMeshes = []; S.frameMeshes = []; S.fingerMats = []; S.fingerGroups = []; S.gaugeBarMesh = null;
  $('ptagName').textContent = '';
  $('ptag').hidden = true;
  $('paneSteps').innerHTML = '<p class="hint">Open a STEP file (or switch to Parts) to simulate bends.</p>';
  if ($('paneBends')) $('paneBends').innerHTML = '';
  if ($('tlSegs')) $('tlSegs').innerHTML = '';
  if ($('tlHead')) $('tlHead').style.left = '0%';
  if ($('readout')) $('readout').innerHTML = '';
  if ($('barLab')) $('barLab').textContent = '';
  if ($('gAlert')) $('gAlert').hidden = true;
  if ($('sAlert')) $('sAlert').hidden = true;
  if ($('cAlert')) $('cAlert').hidden = true;
  if ($('gSeg')) $('gSeg').hidden = true;
  if (drawingTab) drawingTab.invalidate();
  if (bendcutTab) bendcutTab.invalidate();
  S.dirty = true;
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
function setupSides() {
  const m = S.model, nV = m.nV, N = S.flat.pose.nor, up = m.up; S.faceSide = new Int8Array(nV);
  for (let v = 0; v < nV; v++) { const d = N[3 * v] * up[0] + N[3 * v + 1] * up[1] + N[3 * v + 2] * up[2]; S.faceSide[v] = d > 0.7 ? 1 : d < -0.7 ? -1 : 0; }
  S.aSign = (drawingTab ? drawingTab.flip() : (() => { try { return JSON.parse(localStorage.getItem('bearDrawingFields') || '{}').flip; } catch (e) { return true; } })()) === false ? 1 : -1;
  (S.sideTags || []).forEach(t => { t.parent && t.parent.remove(t); t.geometry.dispose(); t.material.map.dispose(); t.material.dispose(); }); S.sideTags = [];
  const P0 = S.mesh0.pos, idx = S.mesh0.idx, R = m.root, V = i => new THREE.Vector3(P0[3 * i], P0[3 * i + 1], P0[3 * i + 2]);
  const rootV = []; for (let v = 0; v < nV; v++) if (m.zT[v] === 0 && m.zI[v] === R) rootV.push(v);
  if (rootV.length < 3) return;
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
  S._brakePoseKey = ''; S._geoDirty = true;
  const act = active >= 0 ? active : (S.stepIdx >= 0 && S.steps[S.stepIdx] && Math.abs(S.tt - (S.stepIdx + 1)) < 0.001 ? S.steps[S.stepIdx].gid : -1);
  colorize(act, sg);
  S.mesh.quaternion.copy(S.q); S.mesh.position.copy(S.off);
  grid.visible = true; grid.position.set(0, 0, 0); grid.quaternion.identity(); grid.rotation.x = Math.PI / 2; toolsGroup.visible = false;
}

// brake play head: pull part back -> flip/rotate in clear air -> slide in -> punch down -> bend -> punch lift
const TRANS_END = 0.44, APP_END_TRANS = 0.54, APP_END_FIRST = 0.18, BEND_END = 0.90;
const smooth5 = t => { t = clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };
const tcOf = st => {
  if (!st || !st.b) return 0;
  const b = st.b, L = st.ev && st.ev.stack ? st.ev.stack.length : 50;
  const blks = b.dieBlocks && b.dieBlocks.length ? b.dieBlocks : (b.toolBlocks && b.toolBlocks.length ? b.toolBlocks : [{ c: b.toolOff || 0, len: L }]);
  return blks.reduce((a, q) => a + q.c, 0) / blks.length;
};
function setHead(h) {
  S.h = clamp(h, 0, 1);
  S.phase = S.h < 0.22 ? 'approach' : 'bend';
  S.transU = 1; S.transStage = null;
  S.ap = smooth5(Math.min(1, S.h / 0.22));
  S.p = Math.max(0, (S.h - 0.22) / 0.78);
}
function setBrakePhase(f, hasTrans) {
  const canTrans = hasTrans && S.rootRef && S.rootRef.length >= 3;
  const appStart = canTrans ? TRANS_END : 0;
  const appEnd = canTrans ? APP_END_TRANS : APP_END_FIRST;
  if (canTrans && f < appStart) {
    S.phase = 'trans';
    S.transU = clamp(f / appStart, 0, 1);
    S.transStage = S.transU < 0.30 ? 'pull' : S.transU < 0.74 ? 'turn' : 'in';
    S.ap = 0; S.p = S.unfold ? 1 : 0;
  } else if (f < appEnd) {
    S.phase = 'approach'; S.transU = 1; S.transStage = null;
    S.ap = smooth5((f - appStart) / Math.max(1e-4, appEnd - appStart));
    S.p = S.unfold ? 1 : 0;
  } else if (f <= BEND_END) {
    const sf = (f - appEnd) / (BEND_END - appEnd);
    S.phase = 'bend'; S.transU = 1; S.transStage = null; S.ap = 1;
    S.p = S.unfold ? clamp(1 - sf, 0, 1) : clamp(sf, 0, 1);
  } else {
    S.phase = 'lift'; S.transU = 1; S.transStage = null;
    S.ap = 1 - smooth5((f - BEND_END) / (1 - BEND_END));
    S.p = S.unfold ? 0 : 1;
  }
}
function leadIn() { const ap = S.ap == null ? 1 : S.ap; return 65 * (1 - ap); }
const _ONE_SCALE = new THREE.Vector3(1, 1, 1);
const _TMP_POS = new THREE.Vector3();
const _TMP_QUAT = new THREE.Quaternion();
const _TMP_MAT = new THREE.Matrix4();
const _TMP_SCALE = new THREE.Vector3();
function brakeFrameFromPts(pts, xc) {
  const p0 = new THREE.Vector3(pts[0][0] - xc, pts[0][1], pts[0][2]);
  const p1 = new THREE.Vector3(pts[1][0] - xc, pts[1][1], pts[1][2]);
  const p2 = new THREE.Vector3(pts[2][0] - xc, pts[2][1], pts[2][2]);
  const x = p1.clone().sub(p0).normalize();
  const z = new THREE.Vector3().crossVectors(x, p2.clone().sub(p0)).normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(p0);
}
function getBrakeTransition(prevSt, st, unfold) {
  if (!prevSt || !st || !S.rootRef || S.rootRef.length < 3) return null;
  S._transCache = S._transCache || new Map();
  const key = prevSt.i + '>' + st.i + '|' + (unfold ? 1 : 0) + '|' + prevSt.b.flip + '|' + st.b.flip + '|' + S.gaugeMode;
  let tr = S._transCache.get(key);
  if (!tr) {
    const m = S.model, step = Math.max(1, Math.floor(m.nV / 250)), sampleVl = [];
    for (let v = 0; v < m.nV; v += step) sampleVl.push(v);
    const vl = S.rootRef.concat(sampleVl);
    const tc0 = tcOf(prevSt), tc1 = tcOf(st);
    const bp0 = SM.brakePose(m, prevSt.g, prevSt.formedBefore, unfold ? 0 : 1, prevSt.b.flip, prevSt.ev.die, vl, null, true);
    const F0r = brakeFrameFromPts(bp0.pts, prevSt.b.xc + tc0);
    const bp1 = SM.brakePose(m, st.g, st.formedBefore, unfold ? 1 : 0, st.b.flip, st.ev.die, vl, null, true);
    const F1r = brakeFrameFromPts(bp1.pts, st.b.xc + tc1);

    const bounds = (pts, xOff) => {
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (let i = 3; i < pts.length; i++) {
        const px = pts[i][0] - xOff, py = pts[i][1], pz = pts[i][2];
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
      }
      return { ctr: new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), maxR: Math.hypot((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2), maxY: y1 };
    };
    const b0 = bounds(bp0.pts, prevSt.b.xc + tc0), b1 = bounds(bp1.pts, st.b.xc + tc1);
    const q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), tmpP = new THREE.Vector3(), tmpS = new THREE.Vector3();
    F0r.decompose(tmpP, q0, tmpS); F1r.decompose(tmpP, q1, tmpS);
    if (q0.dot(q1) < 0) q1.set(-q1.x, -q1.y, -q1.z, -q1.w);
    let qMid = null;
    if (Math.abs(q0.dot(q1)) < 0.08) qMid = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2).multiply(q0);

    const c0 = b0.ctr, c1 = c0.clone().applyMatrix4(F0r.clone().invert()).applyMatrix4(F1r);
    const F1inv = new THREE.Matrix4().compose(c1, q1, _ONE_SCALE).invert();
    const ang = 2 * Math.acos(clamp(Math.abs(q0.dot(q1)), 0, 1));
    const clearY = Math.min(540, Math.max(210, Math.max(b0.maxR, b1.maxR) + 115, Math.max(b0.maxY, b1.maxY) + 100));
    const stageY = Math.min(c0.y - 150, c1.y - 150, -clearY);
    const liftGap = 8, flipArc = ang > 0.25 ? 28 : 0;

    const foot = S.cfg.machine.fingerFoot || 25.4;
    const prevDY = gaugeDY(prevSt, unfold ? 0 : 1);
    const prevEndContactY = prevSt.b.R + prevDY;
    const prevEndY = prevEndContactY + (prevSt.b.fingerPos === 'toe' ? foot : 0);
    const prevEndZ = gaugeHeight(prevSt.b);
    const prevFingers = (prevSt.b.fingers && prevSt.b.fingers.length ? prevSt.b.fingers : [0]).slice().sort((a, b) => a - b).map(fx => fx - tc0);
    const prevBarX = (prevFingers[0] + prevFingers[prevFingers.length - 1]) / 2;

    tr = { c0, c1, q0, q1, qMid, F1inv, stageY, liftGap, flipArc, prevEndY, prevEndContactY, prevEndZ, prevFingers, prevBarX, tc0, tc1, prevTip: bp0.innerApexZ };
    S._transCache.set(key, tr);
  }
  return tr;
}

function applyBrake() {
  const m = S.model, st = S.steps[S.stepIdx], b = st.b, die = st.ev.die;
  const poseKey = [S.stepIdx, S.p.toFixed(4), b.flip, die ? die.id : '', S.unfold ? 1 : 0].join('|');
  const needPose = S._brakePoseKey !== poseKey;
  const tcNow = tcOf(st);
  if (needPose) {
    const bp = SM.brakePose(m, st.g, st.formedBefore, S.p, b.flip, die, []);
    const P = bp.pose.pos, N = bp.pose.nor, nV = m.nV;
    for (let v = 0; v < nV; v++) {
      const q = bp.toBrake([P[3 * v], P[3 * v + 1], P[3 * v + 2]]), n = bp.toBrakeDir([N[3 * v], N[3 * v + 1], N[3 * v + 2]]);
      S.pos[3 * v] = q[0] - b.xc - tcNow; S.pos[3 * v + 1] = q[1]; S.pos[3 * v + 2] = q[2];
      S.nor[3 * v] = n[0]; S.nor[3 * v + 1] = n[1]; S.nor[3 * v + 2] = n[2];
    }
    const sg = new Array(m.groups.length).fill(0); st.formedBefore.forEach(g => sg[g] = 1); sg[st.gid] = S.p;
    S.hitV = null;
    if (!st.ev.ok) {
      S.hitV = new Uint8Array(nV); const names = new Set(), act = st.gid;
      for (let v = 0; v < nV; v++) {
        if (m.zT[v] === 1 && m.edgeOfPiece.has(m.zI[v]) && m.edgeOfPiece.get(m.zI[v]).group === act) continue;
        const h = SM.obstacleHit(cfgFor(st.ev), st.ev, b, bp.innerApexZ, S.pos[3 * v] + b.xc + tcNow, S.pos[3 * v + 1], S.pos[3 * v + 2]);
        if (h) { S.hitV[v] = 1; names.add(h); }
      }
      const fix = S.model && S.model.fieldPart ? 'No tooling on hand clears it (see the steps list).' : S.plannedFix ? 'It needs a tool length you do not have yet, or a design change (see the steps list).' : 'Design change needed (see the steps list).';
      S._lastAlert = names.size ? '\u2716 Collision: the part hits ' + [...names].join(', ') + '. ' + fix : '\u2716 This bend has no clean setup. ' + fix;
    } else {
      S._lastAlert = null;
    }
    colorize(st.gid, sg);
    S._tipBase = bp.innerApexZ; S._brakePoseKey = poseKey; S._geoDirty = true;
  } else {
    S._geoDirty = false;
  }
  const ca = $('cAlert');
  if (ca) {
    if (S.phase === 'trans' || !S._lastAlert) ca.hidden = true;
    else { ca.textContent = S._lastAlert; ca.hidden = false; }
  }
  let activeTr = null;
  if (S.phase === 'trans' && S.transU < 1) {
    const order = S.unfold ? S.steps.slice().reverse() : S.steps;
    const boxIdx = S.unfold ? (S.steps.length - 1 - S.stepIdx) : S.stepIdx;
    const prevSt = boxIdx > 0 ? order[boxIdx - 1] : null;
    const tr = getBrakeTransition(prevSt, st, S.unfold);
    activeTr = tr;
    if (tr) {
      const f = S.transU;
      const uPull = smooth5(f / 0.36), uTurn = smooth5((f - 0.20) / 0.60), uIn = smooth5((f - 0.64) / 0.36);
      if (tr.qMid) {
        if (uTurn < 0.5) _TMP_QUAT.slerpQuaternions(tr.q0, tr.qMid, uTurn * 2);
        else _TMP_QUAT.slerpQuaternions(tr.qMid, tr.q1, (uTurn - 0.5) * 2);
      } else {
        _TMP_QUAT.slerpQuaternions(tr.q0, tr.q1, uTurn);
      }
      const x = tr.c0.x + (tr.c1.x - tr.c0.x) * uTurn;
      const y = f < 0.5 ? (tr.c0.y + (tr.stageY - tr.c0.y) * uPull) : (tr.stageY + (tr.c1.y - tr.stageY) * uIn);
      const zBase = tr.c0.z + (tr.c1.z - tr.c0.z) * uTurn;
      const zClear = tr.liftGap * (uPull - uIn) + tr.flipArc * Math.sin(Math.PI * uTurn);
      _TMP_POS.set(x, y, zBase + zClear);
      _TMP_MAT.compose(_TMP_POS, _TMP_QUAT, _ONE_SCALE).multiply(tr.F1inv);
      _TMP_MAT.decompose(S.mesh.position, S.mesh.quaternion, _TMP_SCALE);
    } else {
      S.mesh.quaternion.identity(); S.mesh.position.set(0, 0, 0);
    }
  } else {
    S.mesh.quaternion.identity(); S.mesh.position.set(0, 0, 0);
  }
  const tipBase = S._tipBase != null ? S._tipBase : 0;
  const tip = (activeTr && activeTr.prevTip != null) ? (activeTr.prevTip + (tipBase - activeTr.prevTip) * smooth5(S.transU)) : tipBase;
  grid.visible = false; toolsGroup.visible = true;
  (S.punchMeshes || []).forEach(pm => { pm.position.z = tip + leadIn(); });
  S.tipNow = tip;
  updateGauge(activeTr);
}

/* ---------------- back gauge & rigid carriage animation ---------------- */
function gaugeDY(st, p) {
  const g = st.gauge; if (!g || S.gaugeMode !== 'retract') return 0;
  if (g.pFirst <= 0) return g.delta;
  const span = Math.max(0.05, g.pFirst - g.pStart), u = clamp((p - g.pStart) / span, 0, 1);
  return g.delta * ease(u);
}
function updateGauge(activeTr) {
  const st = S.steps[S.stepIdx], g = st.gauge, al = $('gAlert'), seg = $('gSeg'), R = st.b.R, dy = gaugeDY(st, S.p);
  const foot = S.cfg.machine.fingerFoot || 25.4, fh = S.cfg.machine.fingerHeight;
  const riserY = R + (st.b.fingerPos === 'toe' ? foot : 0) + dy;
  const contactY = R + dy;
  const zNow = gaugeHeight(st.b);
  if (seg) seg.hidden = !g;
  if ($('gFixed')) $('gFixed').setAttribute('aria-pressed', S.gaugeMode === 'fixed');
  if ($('gRetract')) $('gRetract').setAttribute('aria-pressed', S.gaugeMode === 'retract');

  let curContactY = contactY;
  if (gaugeGroup) {
    if (activeTr && S.phase === 'trans' && S.transU < 1) {
      const w = 1 - smooth5((S.transU - 0.08) / 0.72);
      gaugeGroup.position.set(0, riserY + (activeTr.prevEndY - riserY) * w, zNow + (activeTr.prevEndZ - zNow) * w);
      curContactY = contactY + (activeTr.prevEndContactY - contactY) * w;
      if (S.gaugeBarMesh) {
        const bx = S.gaugeBarMesh.userData.targetX || 0;
        S.gaugeBarMesh.position.x = bx + (activeTr.prevBarX - bx) * w;
      }
      if (S.fingerGroups && activeTr.prevFingers && activeTr.prevFingers.length) {
        S.fingerGroups.forEach((fg, idx) => {
          const tx = fg.userData.targetX || 0;
          const px = activeTr.prevFingers[Math.min(idx, activeTr.prevFingers.length - 1)];
          fg.position.x = tx + (px - tx) * w;
        });
      }
    } else {
      gaugeGroup.position.set(0, riserY, zNow);
      if (S.gaugeBarMesh) S.gaugeBarMesh.position.x = S.gaugeBarMesh.userData.targetX || 0;
      if (S.fingerGroups) S.fingerGroups.forEach(fg => { fg.position.x = fg.userData.targetX || 0; });
    }
  }
  const dimZ = (gaugeGroup ? gaugeGroup.position.z : zNow) + fh + 12;
  if (S.dimLine) { S.dimLine.scale.y = Math.max(0.001, curContactY); S.dimLine.position.z = dimZ; }
  if (S.dimZeroTick) S.dimZeroTick.position.z = dimZ;
  if (S.dimEndTick) { S.dimEndTick.position.y = curContactY; S.dimEndTick.position.z = dimZ; }

  const hit = !!g && S.gaugeMode === 'fixed' && g.hitAt[clamp(Math.round(S.p * (g.hitAt.length - 1)), 0, g.hitAt.length - 1)];
  (S.fingerMats || []).forEach(mt => mt.color.set(hit ? 0xe5484d : 0xc7ccd1));
  if (!g) { if (al) al.hidden = true; return; }
  if (!al) return;
  al.hidden = false;
  if (S.gaugeMode === 'retract') { al.className = 'galert good'; al.textContent = gaugeAdvice(st, true); }
  else if (hit) { al.className = 'galert bad'; al.textContent = 'The part is hitting the back gauge fingers here. Retract the gauge (try "Gauge retracts").'; }
  else { al.className = 'galert warn'; al.textContent = g.pFirst <= 0 ? 'The formed flange is already in the fingers\u2019 path. Keep the gauge retracted for this bend.' : `The part will hit the fingers at about ${Math.round(g.pFirst * 100)}% of the bend. Retract the gauge before then.`; }
}

function fracIn(inchVal) { const e = Math.max(1, Math.round(inchVal * 16)), g = (x, y) => (y ? g(y, x % y) : x), d = g(e, 16); return (e / d) + '/' + (16 / d) + '"'; }
function toolPieces() {
  const cnt = k => !k ? 0 : k.split ? [].concat(...k.split).length : k.parts.length;
  let n = 0; S.steps.forEach((st, i) => { const p = cnt(st.ev.stack), d = st.ev.dieStack ? cnt(st.ev.dieStack) : p; if (i === 0) n += p + d; else { if (st.changePunch) n += p; if (st.changeDie) n += d; } });
  return n;
}
const gapTxt = k => k.gap ? ' (' + fracIn(k.gap) + ' gaps)' : '';
const shortStack = k => k.split ? k.split.map(x => x.join('+') + '"').join(' | ') : k.parts.map(x => x + '"').join(' + ') + gapTxt(k);
const stackText0 = k => { if (!k) return 'none fits'; if (k.split) return k.split.map(x => x.map(y => y + '"').join(' + ')).join('  |  ') + ' (separate blocks)'; return k.parts.map(x => x + '"').join(' + ') + (k.gap ? ', spaced ' + fracIn(k.gap) + ' apart' : '') + (k.parts.length > 1 ? ' = ' + (k.length / IN).toFixed(2) + '"' : ''); };
const FOOT = () => S.cfg.machine.fingerFoot || 25.4;
const gaugeHeight = b => b.fingerZ != null ? b.fingerZ : (b.fingerPos === 'toe' ? S.model.t : 0);
const gaugeRead = b => b.R - (b.fingerPos === 'toe' ? 0 : FOOT());
function gaugeAdvice(st, short) {
  const g = st.gauge, off = S.cfg.machine.rOffset || 0; if (!g) return '';
  const rb = st.b.fingerPos === 'toe' ? 0 : FOOT(), r0 = inch(g.R0 - rb + off), r1 = inch(g.R1 - rb + off), d = inch(g.delta);
  const when = g.pFirst <= 0 ? 'Before the stroke starts' : `At ${Math.round(g.pStart * 100)}% of the bend (${mang(g.angleStart).toFixed(0)}\u00b0)`;
  const warn = g.exceeds ? ` That is past your X travel of ${inch(S.cfg.machine.rMax)}, so this bend needs a different order or a shorter flange.` : '';
  const alt = g.alt && !g.alt.clear ? ` The other finger position needs +${inch(g.alt.delta)}.` : '';
  if (short) return `${when}, the gauge moves X ${r0} \u2192 ${r1} (+${d}), clear of the formed flange.${warn}`;
  return `${when}, program the back gauge to retract: X ${r0} \u2192 ${r1} (+${d}). A flange formed earlier swings into the fingers otherwise (up to ${inch(g.depth)} deep).${alt}${warn}`;
}
function updateShiftNote() {
  const el = $('sAlert'); if (!el) return;
  const st = S.view === 'brake' && S.steps && S.steps[S.stepIdx]; let t = '';
  if (st && st.b) {
    const b = st.b, side = s => s === 'left' ? 'LEFT' : 'RIGHT';
    if (b.shift) t = (b.layout && b.layout.pref) ? `\u2194 Slide the part to the ${side(b.shift)} end of the tooling so the flange already bent hangs past the end and clears the die (by eye).` : `\u2194 Slide the part to the ${side(b.shift)} end of the tooling so it clears the tools (by eye).`;
    else if (b.split && b.layout && b.layout.blockShifts && b.layout.blockShifts.some(Boolean)) t = '\u2194 Line the flanges up with the tool blocks (' + b.layout.blockShifts.map((s, i) => `flange ${i + 1} ${s ? side(s) + ' end' : 'centred'}`).join(', ') + ') so the bent walls clear the tools (by eye).';
    else if (st.reuseStack && b.slack > 25) t = '\u2194 Tooling is longer than this bend: centre the part by eye.';
  }
  el.textContent = t; el.hidden = !t;
}
function applyAll() {
  if (!S.model) return;
  if (S.view === 'part') { S.hitV = null; applyPart(); if ($('gSeg')) $('gSeg').hidden = true; if ($('gAlert')) $('gAlert').hidden = true; if ($('cAlert')) $('cAlert').hidden = true; } else { buildTools(); applyBrake(); }
  updateShiftNote();
  if (S._geoDirty !== false) {
    const g = S.geo.attributes; g.position.needsUpdate = g.normal.needsUpdate = g.color.needsUpdate = true;
    placeSideTags();
  }
  updateReadout(); markSteps(); S.dirty = true;
}

/* ---------------- brake tooling scene ---------------- */
function extrudeYZ(poly, L) {
  const shape = new THREE.Shape(poly.map(p => new THREE.Vector2(p[0], p[1])));
  const g = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false });
  g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1)); g.translate(-L / 2, 0, 0); return g;
}
const mkSteel = (hex, op) => { const m = new THREE.MeshStandardMaterial({ color: hex, metalness: 0.45, roughness: 0.4, transparent: op < 1, opacity: op }); m.userData.kind = 'steel'; return m; };
let toolsKey = '', gaugeGroup = null;
function buildTools() {
  const st = S.steps[S.stepIdx], b = st.b, die = st.ev.die, L = st.ev.stack ? st.ev.stack.length : 50;
  const key = [S.stepIdx, !!S.cfg.machine.handlesDown, !!st.ev.handlesOff, JSON.stringify([st.ev.stack, st.ev.dieStack]), b.fingerPos || 'low', (b.fingerZ || 0).toFixed(2), (b.toolOff || 0).toFixed(1), JSON.stringify(b.toolBlocks || ''), JSON.stringify(b.dieBlocks || ''), JSON.stringify(b.fingers || []), S.cfg.dies.map(d => d.width + ':' + d.height + ':' + d.v + ':' + d.angle).join(), b.punch.id + (b.punch.reliefBack ? '~back' : ''), b.R.toFixed(2), L.toFixed(1), JSON.stringify([S.cfg.machine.fingerWidth, S.cfg.machine.fingerHeight, S.cfg.machine.fingerBody, S.cfg.machine.fingerFoot, S.cfg.machine.fingerBelow, S.cfg.machine.slotW, S.cfg.machine.slotD]), S.cfg.punches.map(p => p.height + ':' + p.throat + ':' + p.tipRadius).join()].join('|');
  if (key === toolsKey && toolsGroup.children.length) return;
  toolsKey = key;
  while (toolsGroup.children.length) { const o = toolsGroup.children.pop(); o.geometry && o.geometry.dispose(); }
  const addMesh = (geo, color, edge) => { const mm = new THREE.Mesh(geo, mkSteel(color, 1)); toolsGroup.add(mm); if (edge) { const ls = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), new THREE.LineBasicMaterial({ color: 0x1b2227, transparent: true, opacity: 0.55 })); mm.add(ls); } return mm; };
  const blocks = b.toolBlocks && b.toolBlocks.length ? b.toolBlocks : [{ c: b.toolOff || 0, len: L }];
  const tc = (b.dieBlocks || blocks).reduce((a, q) => a + q.c, 0) / (b.dieBlocks || blocks).length;
  S.punchMeshes = []; S.frameMeshes = [];
  const segsOf = (len, st0) => {
    const groups = !st0 ? [] : st0.split ? st0.split : [st0.parts];
    const gp = st0 && st0.gap ? st0.gap * IN : 0;
    let best = null; groups.forEach(g => { const sum = g.reduce((x, y) => x + y, 0) * IN + gp * (g.length - 1); if (!best || Math.abs(sum - len) < Math.abs(best.sum - len)) best = { g, sum }; });
    return best && Math.abs(best.sum - len) < 1 ? { segs: best.g.map(x => x * IN), gap: gp } : { segs: [len], gap: 0 };
  };
  const eachSeg = (c, len, st0, fn) => { const r = segsOf(len, st0); let x = c - len / 2; r.segs.forEach(l => { fn(x + l / 2, Math.max(1, l - 0.6)); x += l + r.gap; }); };
  const addDie = (c, len) => eachSeg(c, len, st.ev.dieStack || st.ev.stack, (cc, l) => {
    addMesh(extrudeYZ(SM.dieProfile(die), l), 0x7d8a94, true).position.x = cc; addMesh(new THREE.BoxGeometry(l, 12.7, 12.7).translate(0, 0, -die.height - 6.35), 0x6f7c86, true).position.x = cc; });
  (b.dieBlocks || []).forEach(dbk => addDie(dbk.c - tc, dbk.len));
  blocks.forEach(bl => {
    if (!b.dieBlocks) addDie(bl.c - tc, bl.len);
    eachSeg(bl.c - tc, bl.len, st.ev.stack, (cc, l) => { const pm = addMesh(extrudeYZ(SM.punchProfile(b.punch, 0), l), 0x9aa7b1, true); pm.position.x = cc; S.punchMeshes.push(pm); });
  });
  {
    const M0 = S.cfg.machine, th = M0.tableHalf || 30, bh = M0.bedHalf || 420.29, bt = M0.baseH || 30.23, sh = M0.slotHalf || 6.92, sdp = M0.slotDepth || 13.34;
    const H = die.height, sec = [[-th, -H - bt], [th, -H - bt], [th, -H], [sh, -H], [sh, -H - sdp], [-sh, -H - sdp], [-sh, -H], [-th, -H]];
    addMesh(extrudeYZ(sec, 2 * bh), 0x6b767e, true).position.x = 0;
    const bz = -H - bt + 21.97, stand = 7.9;
    const hexG = new THREE.CylinderGeometry(6.41, 6.41, 4.0, 6), shankG = new THREE.CylinderGeometry(3.17, 3.17, stand - 4.0, 16);
    [-381, -228.6, -76.2, 76.2, 228.6, 381].forEach(xb => [-1].forEach(sd => {
      const h = addMesh(hexG.clone().rotateY(Math.PI / 6), 0x3a4148, true); h.position.set(xb, sd * (th + stand - 2.0), bz);
      const sk = addMesh(shankG.clone(), 0x8a949c, false); sk.position.set(xb, sd * (th + (stand - 4.0) / 2), bz);
    }));
    const PH = window.PUNCH_HOLDER;
    if (PH) {
      const mk = (d, color, edge) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(d.pos, 3)); g.setIndex(d.idx); g.computeVertexNormals();
        const mm = new THREE.Mesh(g, mkSteel(color, 1)); mm.material.side = THREE.DoubleSide; if (edge) mm.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({ color: 0x1b2227, transparent: true, opacity: 0.45 }))); return mm; };
      const holder = new THREE.Group(), inner = new THREE.Group(); holder.add(inner); inner.position.z = (b.punch.height || 119.9) - 119.9;
      inner.add(mk(PH.mount, 0x55606a, true)); PH.plates.forEach(p => inner.add(mk(p, 0x7a858f, true)));
      const down = !!S.cfg.machine.handlesDown, axisZ = 145.0;
      if (st.ev.handlesOff) PH.handleX.forEach(hx => {
        const hd = new THREE.Mesh(new THREE.CylinderGeometry(5.55, 5.55, 3.4, 20), mkSteel(0x2a2e33, 1)); hd.position.set(hx, -14.6 - 1.7, axisZ); inner.add(hd); });
      else PH.handleX.forEach(hx => { const piv = new THREE.Group(); piv.position.set(hx, 0, axisZ); if (down) piv.rotation.y = Math.PI;
        PH.handle.forEach((p, k) => { const mm = mk(p, k === 1 ? 0x22272c : 0xa9b3bb, false); mm.position.set(0, 0, -axisZ); piv.add(mm); }); inner.add(piv); });
      holder.position.x = 0; toolsGroup.add(holder); S.punchMeshes.push(holder);
    }
    const F = SM.FRAME;
    addMesh(new THREE.BoxGeometry(2 * bh, 2 * F.plateHalf, F.plateDepth).translate(0, 0, -H - bt - F.plateDepth / 2), 0x59636b, true).position.x = 0;
    const fpoly = F.poly.map(q => [q[0], q[1] - H]);
    [-1, 1].forEach(sd => { const fm = addMesh(extrudeYZ(fpoly, F.xOut - F.xIn), 0xa3acb3, true); fm.material.transparent = true; fm.material.opacity = 0.5; fm.material.depthWrite = false; fm.position.x = sd * (F.xIn + F.xOut) / 2; S.frameMeshes.push(fm); });
  }

  /* Rigid backgauge carriage in the riser-datum frame */
  gaugeGroup = new THREE.Group(); toolsGroup.add(gaugeGroup);
  S.fingerMats = []; S.fingerGroups = []; S.gaugeBarMesh = null;
  const M = S.cfg.machine, half = (M.fingerWidth || 50.8) / 2, fh = M.fingerHeight, below = M.fingerBelow != null ? M.fingerBelow : 9.525, body = M.fingerBody || 76.2, foot = M.fingerFoot || 25.4, sw = (M.slotW || 31.78) / 2, sd = M.slotD || 29.2, rr = (fh + below) / 2, cz = (fh - below) / 2;
  const put = (mm, grp) => { toolsGroup.remove(mm); mm.material.side = THREE.DoubleSide; grp.add(mm); return mm; };
  const fSorted = (b.fingers && b.fingers.length ? b.fingers : [0]).slice().sort((a, c) => a - c);
  const fSpan = fSorted[fSorted.length - 1] - fSorted[0];
  const barW = Math.max(260, fSpan + 2 * half + 20);
  const barX = (fSorted[0] + fSorted[fSorted.length - 1]) / 2 - tc;
  const barMesh = put(addMesh(new THREE.BoxGeometry(barW, 26, 50).translate(0, body + 13, 5), 0x66737d, true), gaugeGroup);
  barMesh.position.x = barX; barMesh.userData.targetX = barX; S.gaugeBarMesh = barMesh;

  const yc = body - rr, arc = [];
  for (let i = 0; i <= 12; i++) { const a = -Math.PI / 2 + Math.PI * i / 12; arc.push([yc + rr * Math.cos(a), cz + rr * Math.sin(a)]); }
  const blockPoly = [[-foot, -below], [body - sd, -below], [body - sd, fh], [0, fh], [0, 0], [-foot, 0]];
  const tangPoly = [[body - sd, -below], [yc, -below]].concat(arc, [[yc, fh], [body - sd, fh]]);
  fSorted.forEach(fx => {
    const fg = new THREE.Group(); fg.position.x = fx - tc; fg.userData.targetX = fx - tc;
    gaugeGroup.add(fg); S.fingerGroups.push(fg);
    const mk = (poly, w, x0) => { const mm = put(addMesh(extrudeYZ(poly, w).translate(x0, 0, 0), 0xc7ccd1, true), fg); S.fingerMats.push(mm.material); return mm; };
    mk(blockPoly, 2 * half, 0); const tw = half - sw; mk(tangPoly, tw, sw + tw / 2); mk(tangPoly, tw, -(sw + tw / 2));
    put(addMesh(new THREE.CylinderGeometry(3.97, 3.97, 2 * half + 6, 20).rotateZ(Math.PI / 2).translate(0, yc, cz), 0x2b3238, false), fg);
    [-12.7, 12.7].forEach(hx => put(addMesh(new THREE.CylinderGeometry(3.2, 3.2, 0.6, 16).rotateX(Math.PI / 2).translate(hx, -12.7, 0.2), 0x20262b, false), fg));
  });

  const dimMat = new THREE.LineBasicMaterial({ color: C.accent });
  const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0)]), dimMat);
  toolsGroup.add(ln); S.dimLine = ln;
  const tickLine = () => new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-8, 0, 0), new THREE.Vector3(8, 0, 0)]), dimMat);
  S.dimZeroTick = tickLine(); toolsGroup.add(S.dimZeroTick);
  S.dimEndTick = tickLine(); toolsGroup.add(S.dimEndTick);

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
  if ($('vPart')) $('vPart').setAttribute('aria-pressed', v === 'part');
  if ($('vBrake')) $('vBrake').setAttribute('aria-pressed', v === 'brake');
  if ($('camSeg')) $('camSeg').hidden = v !== 'brake';
  if ($('legend')) $('legend').style.display = '';
  if (v === 'part') { applyTimelineU(timelineU()); if (S.size) fitPart(); }
  else { applyTimelineU(force ? 0 : timelineU()); if ($('cSide')) $('cSide').setAttribute('aria-pressed', S.cam === 'side'); if ($('c3d')) $('c3d').setAttribute('aria-pressed', S.cam === '3d'); if (S.steps.length) fitBrake(S.cam); }
  applyAll(); updateBar();
}
function setCam(k) { S.cam = k; if ($('cSide')) $('cSide').setAttribute('aria-pressed', k === 'side'); if ($('c3d')) $('c3d').setAttribute('aria-pressed', k === '3d'); fitBrake(k); S.dirty = true; }

/* ---------------- HUD / Fabworks timeline bar ---------------- */
function rd(label, val, hot) { return `<div class="rd${hot ? ' hot' : ''}"><b>${label}</b><span>${val}</span></div>`; }
function updateReadout() {
  const el = $('readout'); if (!el || !S.model || !S.steps.length) { if (el) el.innerHTML = ''; return; }
  if (S.view === 'part') {
    const f = S.flat, m = S.model, mat = SM.matchMaterial(S.cfg, m.t, m), done = Math.floor(S.tt + 1e-6);
    el.innerHTML = rd('Flat blank', `${inch(f.width, 2)} \u00d7 ${inch(f.height, 2)}`) + rd('Sheet', `${mat.name} 5052`) + rd('Bends', `${done} / ${m.groups.length}`) + (S.model.warnings.length ? rd('Notes', S.model.warnings.length + ' \u2014 see Bends tab') : '');
  } else {
    const st = S.steps[S.stepIdx], b = st.b, off = S.cfg.machine.rOffset || 0;
    const punStack = st.ev.stack ? shortStack(st.ev.stack) : '\u2014';
    const dieStack = st.ev.dieStack ? shortStack(st.ev.dieStack) : null;
    el.innerHTML = rd('Gauge X', inch(gaugeRead(b) + off + gaugeDY(st, S.p)), true)
      + rd('Gauge R', `${inch(gaugeHeight(b))} (${b.fingerPos === 'toe' ? 'Bottom' : 'Top'})`)
      + rd('Angle', `${mang(st.angle).toFixed(0)}\u00b0 \u00b7 ${mang(S.p * st.angle).toFixed(0)}\u00b0`)
      + rd('Punch', b.punch.name.split(' ').slice(0, 3).join(' '))
      + rd('Die', st.ev.die ? st.ev.die.name.replace(/^Acute Die /, 'Acute ') : '\u2014')
      + rd('Stack', dieStack && dieStack !== punStack ? `${punStack} / ${dieStack}` : punStack);
  }
}
function timelineU() {
  const N = S.steps.length; if (!N) return 0;
  if (S.u != null) return clamp(S.u, 0, N);
  if (S.view === 'part') return S.unfold ? N - S.tt : S.tt;
  const h = S.h == null ? S.p : S.h;
  const boxIdx = S.unfold ? (N - 1 - S.stepIdx) : S.stepIdx;
  const localF = S.unfold ? (1 - h) : h;
  return clamp(boxIdx + localF, 0, N);
}
function applyTimelineU(u) {
  const N = S.steps.length; if (!N) return;
  S.u = clamp(u, 0, N);
  const k = clamp(Math.floor(Math.min(S.u, N - 1e-6)), 0, N - 1);
  const f = S.u >= N ? 1 : (S.u <= 0 ? 0 : clamp(S.u - k, 0, 1));
  if (S.unfold) { S.tt = N - S.u; S.stepIdx = S.view === 'part' ? clamp(N - 1 - (S.u <= 1e-6 ? 0 : Math.ceil(S.u - 1e-6) - 1), 0, N - 1) : (N - 1 - k); }
  else { S.tt = S.u; S.stepIdx = S.view === 'part' ? clamp(S.u <= 1e-6 ? 0 : Math.ceil(S.u - 1e-6) - 1, 0, N - 1) : k; }
  if (S.view === 'brake') setBrakePhase(f, k > 0);
  else setHead(S.unfold ? 1 - f : f);
}
function renderTimeline() {
  const segs = $('tlSegs'), tl = $('timeline');
  if (!segs || !tl || !S.model) return;
  const order = S.unfold ? S.steps.slice().reverse() : S.steps;
  const N = order.length;
  tl.setAttribute('aria-valuemax', String(Math.max(1, N)));
  segs.innerHTML = order.map((st, boxIdx) => {
    const ev = st.ev, b = st.b;
    const state = !ev.ok ? 'bad' : (b.soft && b.soft.length) || st.gauge ? 'warn' : 'good';
    const tip = `${S.unfold ? 'Undo' : 'Bend'} ${st.gid + 1} \u00b7 ${mang(st.angle).toFixed(0)}\u00b0${b && b.punch ? ' \u00b7 ' + b.punch.name : ''}`;
    return `<div class="tl-seg" data-k="${boxIdx}" data-i="${st.i}" data-state="${state}" title="${tip}">${boxIdx + 1}</div>`;
  }).join('');
}
function updateBar() {
  if (!S.model || !S.steps.length) return;
  const N = S.steps.length, lab = $('barLab'), tl = $('timeline'), head = $('tlHead');
  const u = timelineU();
  $('bPlay').innerHTML = S.playing ? '&#10073;&#10073;' : '&#9654;';
  if (tl && head) {
    const pct = N ? (u / N) * 100 : 0;
    head.style.left = pct.toFixed(3) + '%';
    tl.setAttribute('aria-valuenow', u.toFixed(2));
    tl.setAttribute('aria-valuetext', `Step ${shownNum(S.stepIdx)} of ${N}`);
    const segs = $('tlSegs');
    if (segs) {
      segs.querySelectorAll('.tl-seg').forEach(el => {
        const k = +el.dataset.k, stepI = +el.dataset.i;
        el.setAttribute('data-done', u >= k + 1 - 1e-4 ? 'true' : 'false');
        el.setAttribute('data-active', stepI === S.stepIdx ? 'true' : 'false');
      });
    }
  }
  if (S.view === 'part') {
    lab.textContent = S.unfold ? `unfolded ${(N - S.tt).toFixed(1)}/${N}` : `formed ${S.tt.toFixed(1)}/${N}`;
  } else {
    const ph = S.phase === 'trans'
      ? (S.transStage === 'pull' ? 'pull back'
        : S.transStage === 'in' ? 'slide in'
        : (S.steps[S.stepIdx].flipPart ? 'flip' : S.steps[S.stepIdx].rotate ? 'rotate' : 'turn'))
      : S.phase === 'approach' ? 'punch down'
      : S.phase === 'lift' ? 'punch up'
      : `${Math.round(S.p * 100)}%`;
    lab.textContent = `step ${shownNum(S.stepIdx)}/${N} \u00b7 ${ph}`;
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
    const rate = (S.view === 'part' ? 0.65 : 0.24) * (S.speed || 1);
    const nextU = timelineU() + rate * dt;
    applyTimelineU(nextU);
    if (nextU >= N) S.playing = false;
    applyAll(); updateBar();
  }
  if (controls.update() || S.dirty) { S.dirty = false;
    (S.frameMeshes || []).forEach(fm => { const dx = camera.position.x - fm.position.x, sd = Math.sign(fm.position.x - controls.target.x); fm.visible = !(sd * dx > 0 && Math.abs(dx) > 1.2 * Math.abs(camera.position.y - controls.target.y)); });
    catcher.visible = Look.real && grid.visible;
    if (Look.real) scene.traverse(o => { if (o.isMesh && o.userData.looked !== true && o.material && o.material.userData && o.material.userData.kind) styleMesh(o); });
    if (Look.real && Look.composer) Look.composer.render(); else renderer.render(scene, camera); }
}

/* ---------------- steps panel ---------------- */
function stepHTML(st, label) {
  const b = st.b, off = S.cfg.machine.rOffset || 0, ev = st.ev, chips = [];
  if (st.i === 0) chips.push('<span class="chip">Inside of bend faces up</span>');
  if (st.flipPart) chips.push('<span class="chip flip">Flip part over</span>');
  if (st.ev.handlesOff) chips.push('<span class="chip warn">Clamp handles off for this bend: the part would hit them. Take the punch clamp handles off and clamp the punches with 1/4-20 button head cap screws, then put the handles back after this bend</span>');
  if (st.rotate) chips.push('<span class="chip flip">Rotate to next bend line</span>');
  if (st.ev.dieFallback) chips.push(`<span class="chip warn">Uses the ${st.ev.dieFallback.to.name} instead of the usual ${st.ev.dieFallback.from ? st.ev.dieFallback.from.name : 'die'}: nothing else clears. A different V changes the inside radius and the flange lengths, so make a test bend first</span>`);
  if (S.plan.unifiedPunch && b.punch.id === S.plan.unifiedPunch) chips.push(`<span class="chip">${b.punch.name} for every bend: one punch for the whole part saves a punch change (the radius comes out a little tighter than drawn)</span>`);
  else if (b.punch.fallback) chips.push(`<span class="chip warn">${b.punch.name}: none of the punches normally used can make this bend, so the simulator tried the rest of your library</span>`);
  else if (!b.punch.primary) chips.push(S.cfg.forcePunch ? `<span class="chip">${b.punch.name} (your choice)</span>` : `<span class="chip warn">${b.punch.name} needed</span>`);
  if (b.punch.throat) chips.push(`<span class="chip">Gooseneck relief faces ${b.punch.reliefBack ? 'the back gauge' : 'you (front)'}</span>`);
  if (b.foldedContact) chips.push('<span class="chip warn">The back gauge touches a flange bent earlier: check this flange length after the bend</span>');
  { const gr = S.model.groups[st.gid] ? S.model.groups[st.gid].r : 0; if (!b.punch.heavy && gr >= 2.5 && !S.cfg.forcePunch && !S.plan.unifiedPunch && !b.punch.fallback) chips.push(`<span class="chip warn">The heavy duty punch cannot make this bend and no gooseneck has a ${inch(gr)} tip: the ${b.punch.name} is used${b.punch.heavyAlt ? ' (closest fit)' : ' because the 88\u00b0 gooseneck cannot clear either'}, so the inside radius may come out slightly tighter than drawn</span>`); }
  b.soft.forEach(s => chips.push(`<span class="chip warn">${s}</span>`)); b.reasons.forEach(s => chips.push(`<span class="chip bad">${s}</span>`));
  { const own = new Set(SM.poolFor(Object.assign({}, S.cfg, { usePlanned: false }), st.ev.die).concat(SM.poolFor(Object.assign({}, S.cfg, { usePlanned: false }), b.punch)).map(x => +(+x).toFixed(2))), pl = [...new Set(((st.ev.stack && (st.ev.stack.split ? [].concat(...st.ev.stack.split) : st.ev.stack.parts)) || []).map(x => +(+x).toFixed(2)).filter(x => !own.has(x)))];
    if (pl.length) chips.push('<span class="chip flip">Needs the planned ' + pl.map(x => x + '"').join(', ') + ' tooling</span>'); }
  if (b.split) chips.push('<span class="chip flip">Split tooling: ' + b.toolBlocks.length + ' separate blocks</span>');
  if (st.toolChange) chips.push('<span class="chip warn">' + (st.changePunch && !st.changeDie ? 'Punch change only (die stays)' : !st.changePunch && st.changeDie ? 'Die change only (punch stays)' : 'Punch and die change') + ' before this bend' + (st.changeWhy ? ': the ' + st.changeWhy.stack.reduce((x, y) => x + y, 0).toFixed(2).replace(/\.?0+$/, '') + '&quot; stack from the last bend ' + (/beside this bend/.test(st.changeWhy.reason) ? 'would press on the part beside this bend' : 'does not fit here (' + st.changeWhy.reason.replace(/^a part of the sheet hits /, 'the part hits ') + ')') : '') + '</span>');
  else if (st.i > 0 && !S.unfold) chips.push('<span class="chip good">Same tools as the last bend</span>');
  if (b.handleDownWarn && !S.cfg.machine.handlesDown) chips.push('<span class="chip warn">Keep the punch clamp handles turned up: turned down they would hit the part</span>');
  const dieOffMm = (b.dieBlocks && b.dieBlocks.length && b.toolBlocks && b.toolBlocks.length) ? (b.dieBlocks[0].c - b.toolBlocks[0].c) : 0;
  if (st.ev.dieStack) chips.push(st.ev.punchWide ? '<span class="chip flip">Wider punch stays in; shorter die under this bend</span>' : '<span class="chip flip">Wider die stays in; shorter punch for this bend</span>');
  else if (Math.abs(dieOffMm) > 0.5) chips.push(`<span class="chip flip">Offset punch &amp; die (${(Math.abs(dieOffMm) / IN).toFixed(2)}")</span>`);
  if (st.reuseStack) chips.push('<span class="chip flip">Uses the longer stack already in the brake</span>');
  if (b.shift) chips.push(`<span class="chip flip">Slide part to the ${b.shift} end of the tools${b.layout && b.layout.pref ? ' (bent flange clears the die)' : ''}</span>`);
  chips.push(b.fingerPos === 'toe' ? '<span class="chip flip">Short flange: use the gauge\u2019s lower edge</span>' : '<span class="chip">Flange reaches the gauge\u2019s upper edge: use it</span>');
  if (st.gauge) chips.push('<span class="chip warn">Retract back gauge</span>');
  if (b.angledContact) chips.push('<span class="chip warn">The gauge touches a sloped flange: the length can be off, so measure it after this bend</span>');
  if (b.curvedContact) chips.push('<span class="chip warn">The back gauge touches a curved or corner edge: square carefully or use Gauge side to flip</span>');
  if (ev.ok && !b.soft.length) chips.push('<span class="chip good">Clears tools</span>');
  const dep = b.depth ? `${inch(-b.depth)} below die shoulders` : '\u2014';
  const notes = [];
  if (st.gauge) notes.push(`<b>Gauge retract:</b> ${gaugeAdvice(st, false)}`);
  if (b.shift) notes.push(`<b>Part position:</b> Slide the part to the ${b.shift} end of the tooling so the formed flange clears the die.`);
  if (!st.ev.dieStack && Math.abs(dieOffMm) > 0.5) {
    const dDir = dieOffMm > 0 ? 'right' : 'left', pDir = dieOffMm > 0 ? 'left' : 'right';
    notes.push(`<b>Punch / die offset:</b> Shift the die ${(Math.abs(dieOffMm) / IN).toFixed(2)}" ${dDir} of the punch (punch overhangs ${pDir}; die overhangs ${dDir}).`);
  }
  if (b.split) notes.push(`<b>Tool blocks:</b> ${b.toolBlocks.length} separate blocks, one under each flange (leave gap open).`);
  if (b.fingersLevel) notes.push('<b>Fingers:</b> Both on the wide straight edge so the narrow tab passes beside them.');
  if (b.fingersMoved) notes.push('<b>Fingers moved off centre:</b> Set as shown in brake view; keep adjacent flanges off the finger.');
  const partOv = readPartOverrides()[st.gid] || {};
  const ovOff = Number(partOv.fingerOffset || b.fingerOffset || 0);
  const ovPos = partOv.fingerPos || 'auto';
  const ovFlip = (partOv.flip === 0 || partOv.flip === 1) ? partOv.flip : 'auto';
  const ovPunch = partOv.punchId || '';
  const fi = ev.flipInfo || {};
  const flipLbl = fl => { const r = fi[fl] && fi[fl].R; return r ? `${fl + 1} (${(r / IN).toFixed(2)}")` : `Side ${fl + 1}`; };
  const curStackParts = ev.stack && !ev.stack.split ? ev.stack.parts : null;
  const ovStackStr = partOv.stack ? partOv.stack.join('+') : '';
  const altList = (ev.altStacks || []).slice();
  if (ovStackStr && !altList.some(a => a.join('+') === ovStackStr)) altList.unshift(partOv.stack);
  const showOvr = !S.unfold && (ev.ok || ev.forcedOverrideStack || ev.forcedFlip != null || ev.forcedPunch != null);
  const ovrHtml = showOvr ? `<div class="step-ovr" data-gid="${st.gid}">
    <div class="step-ovr-row"><label>Punch</label><select class="ov-punch" data-gid="${st.gid}"><option value="">Auto${!ovPunch && b.punch ? ' (' + String(b.punch.name).replace(/&/g, '&amp;').replace(/</g, '&lt;') + ')' : ''}</option>${S.cfg.punches.map(p => `<option value="${p.id}"${ovPunch === p.id ? ' selected' : ''}>${String(p.name).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</option>`).join('')}</select></div>
    <div class="step-ovr-row"><label>Tool stack</label><select class="ov-stack" data-gid="${st.gid}"><option value="">Auto${curStackParts && !ovStackStr ? ' (' + curStackParts.map(x => x + '"').join('+') + ')' : ''}</option>${altList.map(ps => `<option value="${ps.join(',')}"${ovStackStr === ps.join('+') ? ' selected' : ''}>${ps.map(x => x + '"').join(' + ')} = ${ps.reduce((a, b) => a + b, 0).toFixed(2).replace(/\.?0+$/, '')}"</option>`).join('')}</select></div>
    <div class="step-ovr-row"><label>Gauge side</label><div class="mini-seg" role="group" aria-label="Gauge side override"><button type="button" class="ov-flip" data-gid="${st.gid}" data-flip="auto" aria-pressed="${ovFlip === 'auto'}">Auto</button><button type="button" class="ov-flip" data-gid="${st.gid}" data-flip="0" aria-pressed="${ovFlip === 0}">${flipLbl(0)}</button><button type="button" class="ov-flip" data-gid="${st.gid}" data-flip="1" aria-pressed="${ovFlip === 1}">${flipLbl(1)}</button></div></div>
    <div class="step-ovr-row"><label>Finger edge</label><div class="mini-seg" role="group" aria-label="Finger edge override"><button type="button" class="ov-pos" data-gid="${st.gid}" data-pos="auto" aria-pressed="${ovPos === 'auto'}">Auto</button><button type="button" class="ov-pos" data-gid="${st.gid}" data-pos="riser" aria-pressed="${ovPos === 'riser'}"${b.hasRiser === false ? ' disabled' : ''}>Top</button><button type="button" class="ov-pos" data-gid="${st.gid}" data-pos="toe" aria-pressed="${ovPos === 'toe'}"${b.hasToe === false ? ' disabled' : ''}>Bottom</button></div></div>
    <div class="step-ovr-row"><label>Finger slide</label><button type="button" class="mini-btn ov-slide" data-gid="${st.gid}" data-d="-6.35" title="Slide fingers -0.25 in">\u22120.25"</button><span class="step-ovr-val">${ovOff ? ((ovOff > 0 ? '+' : '') + (ovOff / IN).toFixed(2) + '"') : '0.00"'}</span><button type="button" class="mini-btn ov-slide" data-gid="${st.gid}" data-d="6.35" title="Slide fingers +0.25 in">+0.25"</button>${ovOff ? `<button type="button" class="mini-btn ov-slide" data-gid="${st.gid}" data-d="0">Reset</button>` : ''}</div>
  </div>` : '';
  const ed = S.edgeDist && S.edgeDist[st.gid] != null ? S.edgeDist[st.gid] : (ev.ok ? b.R : null);
  const matStep = SM.matchMaterial(S.cfg, S.model.t, S.model);
  const sb = matStep && matStep.springback > 0 ? matStep.springback : 0;
  const overbendTxt = (!S.unfold && sb > 0) ? ` <small class="sb-tag">overbend ~${(mang(st.angle) - sb).toFixed(0)}°</small>` : '';
  return `<div class="step" data-i="${st.i}" role="button" tabindex="0" aria-current="false">
    <div class="sh"><span class="num">${label}</span><span class="st">${S.unfold ? 'Undo' : 'Bend'} ${st.gid + 1} \u00b7 ${mang(st.angle).toFixed(0)}\u00b0${overbendTxt}</span><span class="sub">${ev.length ? inch(ev.length, 2) + ' long' : ''}</span>${S.unfold ? '' : `<span class="mvs"><span class="mv" role="button" tabindex="0" data-mv="-1" data-i="${st.i}" title="Do this bend earlier" aria-label="Move earlier"${st.i === 0 ? ' aria-disabled="true"' : ''}>\u25b2</span><span class="mv" role="button" tabindex="0" data-mv="1" data-i="${st.i}" title="Do this bend later" aria-label="Move later"${st.i === S.steps.length - 1 ? ' aria-disabled="true"' : ''}>\u25bc</span></span>`}</div>
    <div class="step-metrics">
      <div class="step-metric"><b>Edge to bend line</b><span>${ed ? inch(ed, 3) : '\u2014'}</span></div>
      <div class="step-metric"><b>Back gauge</b><span>X ${inch(gaugeRead(b) + off)} \u00b7 R ${inch(gaugeHeight(b))}</span></div>
      <div class="step-metric"><b>Finger &amp; legs</b><span>${b.fingerPos === 'toe' ? 'Bottom' : 'Top'} \u00b7 ${inch(b.backLeg, 2)} / ${inch(b.frontLeg, 2)}</span></div>
      <div class="step-metric"><b>Punch</b><span>${b.punch.name}</span></div>
      <div class="step-metric"><b>Die</b><span>${ev.die.name}</span></div>
      <div class="step-metric"><b>Punch stack</b><span>${stackText0(st.ev.stack)}</span></div>
      <div class="step-metric"><b>Die stack</b><span>${stackText0(st.ev.dieStack || st.ev.stack)}${st.ev.dieStack ? '' : ' (same)'}</span></div>
      <div class="step-metric"><b>Force &amp; depth</b><span>${ev.tons.toFixed(2)} T (${(ev.tons / S.cfg.machine.tonLimit * 100).toFixed(0)}%) \u00b7 ${dep}</span></div>
    </div>${notes.length ? `<p class="step-note">${notes.join('<br>')}</p>` : ''}<div class="chips">${chips.join('')}</div>${ovrHtml}</div>`;
}
function printSetupSheet() {
  const sheet = $('printSheet'), m = S.model;
  if (!sheet || !m || !S.steps || !S.steps.length) return;
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const mat = SM.matchMaterial(S.cfg, m.t, m);
  const rOff = S.cfg.machine.rOffset || 0;
  const peakT = S.steps.reduce((a, s) => Math.max(a, (s.ev && s.ev.tons) || 0), 0);
  const rows = S.steps.map((st, idx) => {
    const ev = st.ev || {}, b = ev.best || {};
    const fOff = Number(b.fingerOffset || 0);
    const ed = S.edgeDist && S.edgeDist[st.gid] != null ? S.edgeDist[st.gid] : (ev.ok ? b.R : null);
    const flags = [];
    if (!ev.ok) flags.push('BLOCKED: ' + ((b.reasons && b.reasons[0]) || 'collision'));
    if (st.flipPart) flags.push('Flip over');
    if (st.rotate) flags.push('Rotate');
    if (st.toolChange) flags.push(st.changePunch && !st.changeDie ? 'Punch change' : !st.changePunch && st.changeDie ? 'Die change' : 'Tool change');
    if (b.shift) flags.push(`Slide part ${b.shift}`);
    const dieOffMm = (b.dieBlocks && b.dieBlocks.length && b.toolBlocks && b.toolBlocks.length) ? (b.dieBlocks[0].c - b.toolBlocks[0].c) : 0;
    if (!ev.dieStack && Math.abs(dieOffMm) > 0.5) flags.push(`Die ${(Math.abs(dieOffMm) / IN).toFixed(2)}" ${dieOffMm > 0 ? 'R' : 'L'} of punch`);
    if (b.split) flags.push(`Split (${b.toolBlocks.length} blocks)`);
    if (st.gauge) flags.push('Retract gauge');
    if (fOff) flags.push(`Finger slide ${(fOff > 0 ? '+' : '') + (fOff / IN).toFixed(2)}"`);
    if (b.curvedContact) flags.push('Curved/corner gauge');
    if (b.angledContact) flags.push('Sloped gauge');
    if (b.handleDownWarn && !S.cfg.machine.handlesDown) flags.push('Clamp handles UP');
    return `<tr${ev.ok ? '' : ' class="ps-bad"'}>
      <td><b>${idx + 1}</b></td>
      <td>B${st.gid + 1} · ${mang(st.angle).toFixed(0)}°</td>
      <td>${ev.length ? esc(inch(ev.length, 2)) : '—'}</td>
      <td>${ed ? esc(inch(ed, 3)) : '—'}</td>
      <td>X ${esc(inch(gaugeRead(b) + rOff))}<br>R ${esc(inch(gaugeHeight(b)))} (${b.fingerPos === 'toe' ? 'Bottom' : 'Top'})</td>
      <td>${esc(b.punch ? b.punch.name : '—')}<br>${esc(stackText0(ev.stack))}</td>
      <td>${esc(ev.die ? ev.die.name : '—')}<br>${esc(stackText0(ev.dieStack || ev.stack))}${ev.dieStack ? '' : ' (same)'}</td>
      <td>${esc(flags.join(' · ') || 'Clears tools')}</td>
    </tr>`;
  }).join('');
  sheet.innerHTML = `
    <h1>${esc(S.name || 'Part')} — Press Brake Setup Sheet</h1>
    <div class="ps-meta">
      <span><b>Thickness:</b> ${esc(inch(m.t, 4))} (${esc(mat ? mat.name : '—')})</span>
      <span><b>Springback:</b> ${mat && mat.springback ? esc(mat.springback + '°') : '0°'}</span>
      <span><b>Bends:</b> ${S.steps.length}</span>
      <span><b>Peak force:</b> ${peakT.toFixed(2)} T</span>
      <span><b>Tool pieces:</b> ${toolPieces()}</span>
      <span><b>Tool changes:</b> ${S.plan.toolChanges || 0}</span>
      <span><b>Status:</b> ${S.plan.feasible ? 'Bendable' : 'Has blocked bend(s)'}</span>
      <span><b>Date:</b> ${esc(new Date().toLocaleDateString())}</span>
    </div>
    <table>
      <thead><tr><th>Step</th><th>Bend</th><th>Len</th><th>Edge → Bend</th><th>Back Gauge</th><th>Punch / Stack</th><th>Die / Stack</th><th>Setup &amp; Flags</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="ps-foot">2046 Bend Simulator · Titan 25T setup sheet. Confirm die/punch seating, finger height, and first-article angle before production run.</p>`;
  window.print();
}
function renderSteps() {
  const el = $('paneSteps'), m = S.model; if (!m) return;
  const order = S.unfold ? S.steps.slice().reverse() : S.steps;
  const mat = SM.matchMaterial(S.cfg, m.t, m), warn = [];
  if (SM.materialDelta(S.cfg, m.t) > 0.05) warn.push(`This part is ${inch(m.t, 4)} thick, which is not one of your three gauges. Settings for ${mat.name} are being used.`);
  const tot = S.steps.reduce((a, s) => Math.max(a, s.ev.tons), 0);
  const uniq = f => [...new Set(S.steps.map(f).filter(Boolean).map(n => n.replace(/\s+(Punch|Die)\b/i, '')))].join(' + ');
  const autoP = S.cfg.forcePunch ? '' : uniq(x => x.ev && x.ev.best && x.ev.best.punch && x.ev.best.punch.name);
  const autoD = S.cfg.forceDie ? '' : uniq(x => x.ev && x.ev.die && x.ev.die.name) || ((S.cfg.dies.find(d => d.id === mat.die) || {}).name || '');
  const toolSel = `<div class="toolsel"><label>Punch<select id="fpun"><option value="">Auto${autoP ? ' (' + autoP + ')' : ''}</option>${S.cfg.punches.map(p => `<option value="${p.id}"${S.cfg.forcePunch === p.id ? ' selected' : ''}>${p.name}</option>`).join('')}</select></label>` +
    `<label>Die<select id="fdie"><option value="">Auto${autoD ? ' (' + autoD + ')' : ''}</option>${S.cfg.dies.map(d => `<option value="${d.id}"${S.cfg.forceDie === d.id ? ' selected' : ''}>${d.name}</option>`).join('')}</select></label>` +
    `<button type="button" class="btn" id="btnPrintSheet" title="Print or save PDF shop setup sheet">Print setup sheet</button></div>`;
  el.innerHTML = toolSel + (warn.length ? `<p class="note">${warn.join(' ')}</p>` : '') +
    `<div class="sum"><div><b>File</b><span>${S.name}</span></div><div><b>Thickness</b><span>${inch(m.t, 4)}</span></div><div><b>Bends</b><span>${S.steps.length}</span></div><div><b>Peak force</b><span>${tot.toFixed(2)} t</span></div></div>` +
    (S.plan.feasible ? '' : blockedNote()) +
    `<p class="note">Tool pieces to put in: <b>${toolPieces()}</b> \u00b7 Tool changes: <b>${S.plan.toolChanges || 0}</b>${S.plan.toolChanges ? ' (' + [['punch', S.steps.filter(x => x.changePunch).length], ['die', S.steps.filter(x => x.changeDie).length]].filter(x => x[1]).map(x => x[1] + ' ' + x[0]).join(', ') + ')' : ''}. The order keeps tool changes to a minimum: a longer stack is reused when the part can sit on it, and a wider die can stay in while only the punch stack changes.</p>` +
    (S.steps.some(x => x.gauge) ? `<p class="note">Back gauge: ${S.steps.filter(x => x.gauge).length} of ${S.steps.length} bends need the gauge to retract during the stroke because a flange formed earlier swings into the fingers (steps ${S.steps.filter(x => x.gauge).map(x => x.i + 1).join(', ')}). The brake view shows where.</p>` : '') +
    (S.unfold ? `<p class="hint">Unfolding order. Each step undoes the bend that was formed last.</p>`
      : S.orderSrc ? `<p class="note">${S.orderSrc === 'proven' ? 'Using the <b>shop-proven bend order</b> for this part (the order the team has run on the brake).' : 'Using <b>your bend order</b> for this part (saved in this browser).'} Tools and back gauge are planned for this order. <button class="linkbtn" id="ordReset">Use the simulator's suggested order</button></p>`
      : `<p class="hint">Suggested forming order. Pick a step to see it in the brake view. Use \u25b2 \u25bc on a step to change the order; it is saved for this part.</p>`) +
    (Object.keys(readPartOverrides()).length ? `<p class="note">Custom per-step tool/gauge overrides are active for this part. <button class="linkbtn" id="ovrReset">Reset step overrides</button></p>` : '') +
    order.map((st, k) => stepHTML(st, S.unfold ? k + 1 : st.i + 1)).join('');
  const pickTool = () => { S.cfg.forcePunch = $('fpun').value || null; S.cfg.forceDie = $('fdie').value || null; saveCfg(); toolsKey = ''; recompute(false); S.dirty = true; };
  $('fpun').onchange = pickTool; $('fdie').onchange = pickTool;
  if ($('btnPrintSheet')) $('btnPrintSheet').onclick = printSetupSheet;
  el.querySelectorAll('.step').forEach(b => {
    b.addEventListener('click', ev => { if (ev.target.closest('.step-ovr') || ev.target.closest('.mv')) return; selectStep(+b.dataset.i); });
    b.addEventListener('keydown', ev => { if (ev.target === b && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); selectStep(+b.dataset.i); } });
  });
  el.querySelectorAll('.step-ovr').forEach(box => box.addEventListener('click', ev => ev.stopPropagation()));
  el.querySelectorAll('.ov-punch').forEach(sel => sel.addEventListener('change', async () => {
    const gid = +sel.dataset.gid, val = sel.value || null;
    writeStepOverride(gid, { punchId: val }); toolsKey = ''; await recompute(false);
  }));
  el.querySelectorAll('.ov-stack').forEach(sel => sel.addEventListener('change', async () => {
    const gid = +sel.dataset.gid, val = sel.value ? sel.value.split(',').map(Number) : null;
    writeStepOverride(gid, { stack: val }); toolsKey = ''; await recompute(false);
  }));
  el.querySelectorAll('.ov-flip').forEach(btn => btn.addEventListener('click', async () => {
    const gid = +btn.dataset.gid, fl = btn.dataset.flip;
    writeStepOverride(gid, { flip: fl === 'auto' ? null : Number(fl) }); toolsKey = ''; await recompute(false);
  }));
  el.querySelectorAll('.ov-pos').forEach(btn => btn.addEventListener('click', () => {
    const gid = +btn.dataset.gid, pos = btn.dataset.pos;
    writeStepOverride(gid, { fingerPos: pos === 'auto' ? null : pos }); toolsKey = '';
    if (!recomputeGaugeOnly(gid)) recompute(false);
  }));
  el.querySelectorAll('.ov-slide').forEach(btn => btn.addEventListener('click', () => {
    const gid = +btn.dataset.gid, d = +btn.dataset.d;
    const cur = +(readPartOverrides()[gid] && readPartOverrides()[gid].fingerOffset || 0);
    const nxt = d === 0 ? 0 : Math.round((cur + d) * 100) / 100;
    writeStepOverride(gid, { fingerOffset: nxt || null }); toolsKey = '';
    if (!recomputeGaugeOnly(gid)) recompute(false);
  }));
  if ($('ovrReset')) $('ovrReset').onclick = () => { clearPartOverrides(); toolsKey = ''; recompute(false); };
  const moveStep = async (i, d) => { const j = i + d; if (j < 0 || j >= S.steps.length) return; const ord = S.plan.order.slice(); [ord[i], ord[j]] = [ord[j], ord[i]];
    writeOrder({ n: ord.length, order: ord }); toolsKey = ''; S.stepIdx = j; await recompute(false); selectStep(j); };
  el.querySelectorAll('.mv').forEach(b => { const go = ev => { ev.stopPropagation(); ev.preventDefault(); if (b.getAttribute('aria-disabled') !== 'true') moveStep(+b.dataset.i, +b.dataset.mv); };
    b.addEventListener('click', go); b.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') go(ev); }); });
  if ($('ordReset')) $('ordReset').onclick = () => { writeOrder(S.orderSrc === 'proven' ? { n: S.steps.length, off: true } : null); toolsKey = ''; recompute(false); };
  markSteps();
}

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
  const N = S.steps.length; if (!N) return;
  S.stepIdx = clamp(i, 0, N - 1); S.playing = false;
  const boxIdx = S.unfold ? (N - 1 - S.stepIdx) : S.stepIdx;
  if (S.view === 'part') {
    S.u = boxIdx + 1;
    S.tt = S.unfold ? S.stepIdx : (S.stepIdx + 1);
  } else {
    const readyF = boxIdx > 0 && S.rootRef && S.rootRef.length >= 3 ? TRANS_END : 0;
    applyTimelineU(boxIdx + readyF);
    toolsKey = ''; fitBrake(S.cam);
  }
  applyAll(); updateBar();
}

/* ---------------- bends panel ---------------- */
function renderBends() {
  const m = S.model, el = $('paneBends'); if (!m || !el) return;
  const tab = SM.bendTable(m, S.cfg), mat = SM.matchMaterial(S.cfg, m.t, m), rows = [], warn = m.warnings.slice();
  const stepOf = {}; S.steps.forEach(s => stepOf[s.gid] = s.i + 1);
  tab.slice().sort((a, b) => stepOf[a.group] - stepOf[b.group]).forEach(b => {
    const dr = Math.abs(b.radius - mat.radius), ok = dr < 0.12;
    if (!ok) warn.push(`Bend ${b.group + 1}: the model has a ${inch(b.radius)} inside radius, your tested value for ${mat.name} is ${inch(mat.radius)}. The flat length will not match what the brake makes.`);
    rows.push(`<tr><td>${stepOf[b.group]}</td><td>${mang(b.angle).toFixed(1)}\u00b0</td><td>${inch(b.radius)} ${ok ? '\u2713' : '\u26a0'}</td><td>${inch(b.length, 2)}</td><td>${inch(b.bendAllowance, 4)}</td><td>${inch(b.bendDeduction, 4)}</td></tr>`);
  });
  if (mat.field) warn.unshift('FIRST field element (GE file, 0.125&quot; sheet, 0.125&quot; inside radius): unfolded with a 0.125&quot; inside radius and K 0.43, and bent with the 35\u00b0 heavy duty punch, which makes about that radius.');
  el.innerHTML = `<div class="sum"><div><b>Flat blank</b><span>${inch(S.flat.width, 3)} \u00d7 ${inch(S.flat.height, 3)}</span></div><div><b>K-factor</b><span>${mat.k}</span></div><div><b>${mat.field ? 'Inside R (field element)' : 'Tested inside R'}</b><span>${inch(mat.radius)}</span></div></div>` +
    warn.map(w => `<p class="note">${w}</p>`).join('') +
    `<div class="tw"><table><thead><tr><th>Step</th><th>Angle (machine)</th><th>Inside R</th><th>Length</th><th>BA</th><th>BD</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
    <p class="foot">Angles are the included angle between the two legs, the way you enter them on the brake: 180\u00b0 is flat, 90\u00b0 is a right-angle flange and 135\u00b0 is a 45\u00b0 bend. BA = (180\u00b0 \u2212 angle) \u00d7 (inside radius + K \u00d7 thickness). BD = 2 \u00d7 (inside radius + thickness) \u00d7 tan((180\u00b0 \u2212 angle) \u00f7 2) \u2212 BA. Blank size is the flat pattern this model unrolls to using your K-factor.</p>`;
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
    <div class="row"><label>X travel (in)</label>${numIn('rmax', +(c.machine.rMax / IN).toFixed(2), 0.1)}</div>
    <div class="row"><label>Gauge reading offset (in)</label>${numIn('roff', +((c.machine.rOffset || 0) / IN).toFixed(3), 0.001)}</div>
    <div class="row"><label>Punch clamp handles point</label><select id="hdl"><option value="up" ${c.machine.handlesDown ? '' : 'selected'}>Up (as in the CAD)</option><option value="down" ${c.machine.handlesDown ? 'selected' : ''}>Down</option></select></div>
    <div class="row"><label>Finger to die clearance (in)</label>${numIn('fdg', +((c.machine.fingerDieGap != null ? c.machine.fingerDieGap : 0) / IN).toFixed(3), 0.005)}</div>
    <div class="row"><label>Gauge retract safety margin (in)</label>${numIn('gmar', +((c.machine.gaugeMargin != null ? c.machine.gaugeMargin : 6.35) / IN).toFixed(3), 0.01)}</div>
    <div class="row"><label>Brake table half-width, front/back (in)</label>${numIn('thalf', +((c.machine.tableHalf != null ? c.machine.tableHalf : 30) / IN).toFixed(3), 0.05)}</div>
    <div class="row"><label>Finger width (in)</label>${numIn('fwid', +(c.machine.fingerWidth / IN).toFixed(3), 0.01)}</div>
    <p class="hint">Gauge offset: the displayed R is the distance from the die centerline to the finger face plus this offset. Set it so the readout matches your BendControl datum.</p></div>
   <div><h3>Tool stacks</h3>
    <div class="row"><label>Largest gap between pieces (in)</label><input id="sgap" type="number" step="0.0625" min="0" value="${c.stackGapMax != null ? c.stackGapMax : 0.25}"></div>
    <div class="row"><label>Stack may be short of the bend by (in, total)</label><input id="sshort" type="number" step="0.0625" min="0" value="${c.stackShortMax != null ? c.stackShortMax : 0.375}"></div>
    <div class="row"><label>What if we also had ${c.plannedSegments.join(', ')}" pieces of every tool?</label><input id="planned" type="checkbox" ${c.usePlanned ? 'checked' : ''} style="width:auto;justify-self:start"></div>
    <div class="row"><label>Gooseneck relief faces</label><select id="grel"><option value="auto"${c.gooseRelief !== 'front' && c.gooseRelief !== 'back' ? ' selected' : ''}>either way: whichever keeps folded flanges off the back gauge</option><option value="front"${c.gooseRelief === 'front' ? ' selected' : ''}>always the operator (front)</option><option value="back"${c.gooseRelief === 'back' ? ' selected' : ''}>always the back gauge</option></select></div>
    <p class="hint">Each bend uses the fewest pieces that cover it, from the pieces both the punch and the die have on hand (tool library below).</p></div>
   <div id="invBox"></div>
   <div class="acts"><button class="btn primary" id="apply">Apply</button><button class="btn" id="reset">Reset to defaults</button><button class="btn" id="exp">Show settings text</button><button class="btn" id="imp">Load settings text</button></div>
   <textarea id="expTxt" hidden rows="8" style="width:100%;font:12px var(--f-mono);background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:6px"></textarea>
   <p class="foot">Estimates only. Force uses the air-bend formula 1.42 \u00d7 strength \u00d7 t\u00b2 \u00d7 length \u00f7 V. Punch depth is geometric and ignores springback. Settings are saved in this browser only.</p></div>`;
  renderInventory($('invBox'), { S, SM, $, parseStep, punchSVG, dieSVG, download: downloadText,
    changed: full => { saveCfg(); toolsKey = ''; markOtherBatchStale(); if (S.model) recompute(false); S.dirty = true; if (full) renderSetup(); } });
  const g = id => parseFloat($(id).value);
  c.materials.forEach((m, i) => {
    const sbEl = $('ms' + i);
    if (sbEl) sbEl.addEventListener('change', () => {
      m.springback = Math.max(0, parseFloat(sbEl.value) || 0);
      saveCfg();
      if (S.model) { renderSteps(); if (bendcutTab) bendcutTab.invalidate(); }
    });
  });
  $('apply').onclick = () => {
    c.materials.forEach((m, i) => { m.radius = g('mr' + i) * IN; m.k = g('mk' + i); m.die = $('md' + i).value; m.springback = g('ms' + i) || 0; });
    c.uts = g('uts'); c.machine.tonLimit = g('tl'); c.machine.rMax = g('rmax') * IN; c.machine.rOffset = (g('roff') || 0) * IN; c.machine.fingerWidth = g('fwid') * IN; c.machine.fingerDieGap = Math.max(0, g('fdg') || 0) * IN; c.machine.handlesDown = $('hdl').value === 'down'; c.machine.gaugeMargin = Math.max(0, g('gmar')) * IN; c.machine.tableHalf = Math.max(0.2, g('thalf')) * IN;
    c.usePlanned = $('planned').checked; c.plannedV3 = true; c.stackGapMax = Math.max(0, parseFloat($('sgap').value) || 0); c.stackShortMax = Math.max(0, parseFloat($('sshort').value) || 0); c.shortV = 2; c.punchV = 3; c.machV = 2; c.dieV = 3;
    c.gooseRelief = $('grel').value;
    saveCfg(); toolsKey = ''; markOtherBatchStale(); if (S.model) recompute(false); S.dirty = true;
  };
  $('reset').onclick = () => { S.cfg = SM.defaultConfig(); saveCfg(); toolsKey = ''; markOtherBatchStale(); if (S.model) recompute(false); else renderSetup(); };
  $('exp').onclick = () => { const t = $('expTxt'); t.hidden = false; t.value = JSON.stringify(S.cfg, null, 1); t.select(); };
  $('imp').onclick = () => { const t = $('expTxt'); if (t.hidden) { t.hidden = false; t.value = ''; t.placeholder = 'Paste settings text here, then press Load settings text again.'; return; } try { S.cfg = mergeCfg(SM.defaultConfig(), JSON.parse(t.value)); saveCfg(); toolsKey = ''; markOtherBatchStale(); if (S.model) recompute(false); else renderSetup(); } catch (e) { t.value = 'Could not read that text: ' + e.message; } };
}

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
  const X = y => ((y - x0) + pad) * sc, Z = z => (z1 + pad - z) * sc;
  const poly = pts.map(q => X(q[0]).toFixed(1) + ',' + Z(q[1]).toFixed(1)).join(' ');
  let ticks = ''; for (let z = 0; z <= z1; z += 25.4) ticks += `<line x1="0" x2="6" y1="${Z(z).toFixed(1)}" y2="${Z(z).toFixed(1)}" stroke="currentColor" opacity=".5"/><text x="8" y="${(Z(z) + 3).toFixed(1)}" font-size="8" fill="currentColor" opacity=".6">${(z / 25.4).toFixed(0)}"</text>`;
  return `<svg viewBox="0 0 ${(w * sc).toFixed(0)} ${(h * sc).toFixed(0)}" width="${(w * sc).toFixed(0)}" height="${(h * sc).toFixed(0)}" role="img" aria-label="${p.name} outline"><polygon points="${poly}" fill="var(--accent)" fill-opacity=".35" stroke="currentColor" stroke-width="1.2"/>${ticks}<line x1="${X(0).toFixed(1)}" x2="${X(0).toFixed(1)}" y1="${Z(0).toFixed(1)}" y2="${(Z(0) - 8).toFixed(1)}" stroke="currentColor" stroke-dasharray="2 2" opacity=".6"/></svg>`;
}

/* ---------------- tabs & controls ---------------- */
function captureBendcutThumb() {
  try {
    if (Look.real && Look.composer) Look.composer.render();
    else renderer.render(scene, camera);
    const src = renderer.domElement;
    if (!src || !src.width || !src.height) return null;
    const maxW = 512, maxH = 384, scale = Math.min(maxW / src.width, maxH / src.height, 1);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(src.width * scale));
    cv.height = Math.max(1, Math.round(src.height * scale));
    cv.getContext('2d').drawImage(src, 0, 0, cv.width, cv.height);
    const b64 = (cv.toDataURL('image/png').split(',')[1] || '');
    return b64 && b64.length * 0.75 <= 256 * 1024 ? b64 : null;
  } catch (_) { return null; }
}
drawingTab = initDrawingTab({ SM, S, $, onFlip: () => { if (S.model) { setupSides(); applyAll(); if (bendcutTab) bendcutTab.invalidate(); } } });
bendcutTab = initBendcutTab({
  SM, S, $,
  getFlip: () => (drawingTab ? drawingTab.flip() : true),
  captureThumb: captureBendcutThumb,
  download: downloadText,
  onQtyChange: q => {
    if (S.activeBatchId) {
      const it = S.batch.find(p => p.id === S.activeBatchId);
      if (it) { it.qty = q; if (homeView) homeView.render(); }
    }
  },
});
homeView = initHomeView({
  SM,
  Drawing: window.Drawing,
  BendcutExport: window.BendcutExport,
  THREE, S, $,
  getFlip: () => (drawingTab ? drawingTab.flip() : true),
  downloadBlob,
  onOpenPart: (id, tab) => openBatchPart(id, tab),
  onQueueFiles: (files, opts) => queueStepFiles(files, opts),
  onLoadSamples: () => loadSampleBatch(),
  onQtyChange: (id, q) => {
    if (S.activeBatchId === id && bendcutTab && bendcutTab.setQuantity) bendcutTab.setQuantity(q);
  },
  onRemovePart: id => {
    const idx = S.batch.findIndex(p => p.id === id);
    if (idx < 0) return;
    S.batch.splice(idx, 1);
    if (S.activeBatchId === id) {
      const next = S.batch.find(p => p.status === 'done' && p.mesh && p.plan);
      if (next) loadMesh(next.mesh, next.name, clonePlan(next.plan), { activeBatchId: next.id });
      else clearActivePart();
    }
    updateHomeBtn();
    if (homeView) homeView.render();
  },
  onReplanAll: () => {
    for (const it of S.batch) {
      if (it.u8) { it.status = 'queued'; it.progress = 0; it.progressText = 'Queued'; it.stale = false; it.error = null; }
    }
    if (homeView) homeView.render();
    processBatchQueue();
  },
  onClearAll: () => {
    S.batch = [];
    clearActivePart();
    updateHomeBtn();
    if (homeView) homeView.render();
  },
  onBackToSim: () => { resize(); S.dirty = true; },
});
if ($('homeBtn')) {
  $('homeBtn').onclick = () => {
    if (!homeView) return;
    const nextOpen = !homeView.isOpen();
    homeView.setOpen(nextOpen);
    if (!nextOpen) { resize(); S.dirty = true; }
  };
}

$('aFlip').onclick = () => { if (drawingTab && S.model) drawingTab.toggleFlip(); };
function selectTab(n) { for (const t of ['Steps', 'Bends', 'Drawing', 'Bendcut', 'Setup']) { $('tab' + t).setAttribute('aria-selected', t === n); $('pane' + t).hidden = t !== n; } if (n === 'Drawing') drawingTab.show(); if (n === 'Bendcut' && bendcutTab) bendcutTab.show(); }
['Steps', 'Bends', 'Drawing', 'Bendcut', 'Setup'].forEach(n => $('tab' + n).addEventListener('click', () => selectTab(n)));
if ($('vPart')) $('vPart').onclick = () => setView('part');
if ($('vBrake')) $('vBrake').onclick = () => setView('brake');
if ($('gFixed')) $('gFixed').onclick = () => { S.gaugeMode = 'fixed'; applyAll(); };
if ($('gRetract')) $('gRetract').onclick = () => { S.gaugeMode = 'retract'; applyAll(); };
if ($('cSide')) $('cSide').onclick = () => setCam('side');
if ($('c3d')) $('c3d').onclick = () => setCam('3d');
function setUnfold(u) { S.unfold = u; if ($('mFold')) $('mFold').setAttribute('aria-pressed', !u); if ($('mUnfold')) $('mUnfold').setAttribute('aria-pressed', u); S.playing = false; if (S.model) { S.u = clamp(S.steps.length - timelineU(), 0, S.steps.length); renderSteps(); renderTimeline(); applyTimelineU(S.u); applyAll(); updateBar(); } }
if ($('mFold')) $('mFold').onclick = () => setUnfold(false);
if ($('mUnfold')) $('mUnfold').onclick = () => setUnfold(true);
$('bPlay').onclick = () => {
  if (!S.model || !S.steps.length) return; const N = S.steps.length;
  if (S.playing) { S.playing = false; updateBar(); return; }
  if (timelineU() >= N - 1e-4) applyTimelineU(0);
  S.playing = true; updateBar();
};
function stepBy(d) {
  if (!S.model || !S.steps.length) return; const N = S.steps.length;
  if (S.view === 'part') {
    const nextU = clamp(Math.round(timelineU()) + d, 0, N);
    S.playing = false; applyTimelineU(nextU); applyAll(); updateBar();
  } else {
    const k = clamp(S.stepIdx + (S.unfold ? -d : d), 0, N - 1); selectStep(k);
  }
}
$('bPrev').onclick = () => stepBy(-1); $('bNext').onclick = () => stepBy(1);
if ($('speedSel')) $('speedSel').addEventListener('change', e => { S.speed = parseFloat(e.target.value) || 1; });
{
  const tl = $('timeline');
  if (tl) {
    let dragging = false;
    const scrub = ev => {
      if (!S.model || !S.steps.length) return;
      const r = tl.getBoundingClientRect();
      if (r.width <= 0) return;
      const frac = clamp((ev.clientX - r.left) / r.width, 0, 1);
      S.playing = false;
      applyTimelineU(frac * S.steps.length);
      applyAll(); updateBar();
    };
    tl.addEventListener('pointerdown', ev => { dragging = true; if (tl.setPointerCapture) tl.setPointerCapture(ev.pointerId); scrub(ev); });
    tl.addEventListener('pointermove', ev => { if (dragging) scrub(ev); });
    const endDrag = () => { dragging = false; };
    tl.addEventListener('pointerup', endDrag); tl.addEventListener('pointercancel', endDrag);
    tl.addEventListener('keydown', ev => {
      if (!S.model || !S.steps.length) return;
      if (ev.key === 'Home') { ev.preventDefault(); S.playing = false; applyTimelineU(0); applyAll(); updateBar(); }
      else if (ev.key === 'End') { ev.preventDefault(); S.playing = false; applyTimelineU(S.steps.length); applyAll(); updateBar(); }
    });
  }
}
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ') { e.preventDefault(); $('bPlay').click(); }
  else if (e.key === 'ArrowRight') stepBy(1);
  else if (e.key === 'ArrowLeft') stepBy(-1);
  else if (e.key >= '1' && e.key <= '9') {
    const idx = Number(e.key) - 1;
    if (S.model && S.steps && idx < S.steps.length) selectStep(idx);
  } else if (e.key === 'r' || e.key === 'R') {
    if (!S.model) return;
    if (S.view === 'brake' && S.steps && S.steps.length) fitBrake(S.cam);
    else if (S.size) fitPart();
    S.dirty = true;
  } else if (e.key === 'v' || e.key === 'V') {
    if (!S.model) return;
    setView(S.view === 'brake' ? 'part' : 'brake');
  }
});

/* file input, samples, drag and drop */
const SAMPLES = [
  { file: 'samples/AB_Pivot_FrontBackPlate.stp', label: 'AB Pivot front/back plate' },
  { file: 'samples/AB_Pivot_SidePlate.stp', label: 'AB Pivot side plate' },
  { file: 'samples/SMP_Side.stp', label: 'SMP side (5 bends)' },
  { file: 'samples/ElevatorSupport_InnerBracket.stp', label: 'Elevator support inner bracket' },
  { file: 'samples/GE-26507__Tower_Brace.stp', label: 'GE-26507 Tower Brace (FIRST field part)' },
];
const DEFAULT_PART = { file: SAMPLES[0].file, name: SAMPLES[0].file.split('/').pop() };
{ const sel = $('sampleSel'); if (sel) { sel.innerHTML = '<option value="">Sample parts\u2026</option>' + SAMPLES.map((x, i) => `<option value="${i}">${x.label}</option>`).join('');
  sel.addEventListener('change', () => { const x = SAMPLES[+sel.value]; sel.value = ''; if (!x || !S.occt) return;
    if (homeView && homeView.isOpen()) { homeView.setOpen(false); resize(); }
    setStatus('Loading sample ' + x.label + '\u2026', 5);
    fetch(x.file).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }).then(buf => openBuffer(new Uint8Array(buf), x.file.split('/').pop())).catch(e => showError('Could not load the sample part (' + e.message + ').')); }); } }
$('fileIn').addEventListener('change', async e => {
  const fs = Array.from(e.target.files || []).filter(f => /\.(step|stp)$/i.test(f.name));
  e.target.value = '';
  if (!fs.length || !S.occt) return;
  if (fs.length === 1 && !(homeView && homeView.isOpen())) {
    openBuffer(new Uint8Array(await fs[0].arrayBuffer()), fs[0].name, true);
  } else {
    if (homeView) homeView.setOpen(true);
    queueStepFiles(fs, { stayHome: true });
  }
});
$('recentSel').addEventListener('change', () => { const r = Recent.get(+$('recentSel').value); $('recentSel').value = ''; if (r && S.occt) { if (homeView && homeView.isOpen()) { homeView.setOpen(false); resize(); } openBuffer(r.data.slice(), r.name, true); } });

let dragN = 0;
const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
const dropOff = () => { dragN = 0; $('drop').classList.remove('on'); };
addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragN++; $('drop').classList.add('on'); });
addEventListener('dragleave', e => { if (!hasFiles(e)) return; dragN = Math.max(0, dragN - 1); if (!dragN || e.relatedTarget === null) dropOff(); });
addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
addEventListener('dragend', dropOff);
addEventListener('drop', async e => {
  if (!hasFiles(e)) return; e.preventDefault(); dropOff();
  const fs = Array.from(e.dataTransfer.files || []).filter(x => /\.(step|stp)$/i.test(x.name));
  if (!fs.length) { showError('That file is not a STEP file. Drop a .step or .stp export of the folded part.'); return; }
  if (!S.occt) return;
  if (fs.length === 1 && !(homeView && homeView.isOpen())) {
    openBuffer(new Uint8Array(await fs[0].arrayBuffer()), fs[0].name, true);
  } else {
    if (homeView) homeView.setOpen(true);
    queueStepFiles(fs, { stayHome: true });
  }
});

async function downloadBlob(name, blob) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function downloadText(name, text, mime = 'application/json') {
  try {
    const dl = window.claude && await window.claude.use('downloads');
    if (dl) {
      const bytes = text instanceof Uint8Array ? text : new TextEncoder().encode(text);
      await dl.save({ filename: name, data: bytes });
      return;
    }
  } catch (e) { if (e && e.code === 'declined') return; }
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const libReady = fetch('tools.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(lib => {
  if (!lib || !lib.updated || (S.cfg.libUpdated && S.cfg.libUpdated >= lib.updated)) return;
  if (applyLibrary(S.cfg, lib)) { saveCfg(); toolsKey = ''; markOtherBatchStale(); renderSetup(); if (S.model) recompute(false); }
}).catch(() => {});

/* ---------------- boot ---------------- */
initThemeBtn(); readTheme(); resize(); renderSetup(); requestAnimationFrame(tick);
Recent.init();
initKernel().then(() => libReady).then(() => {
  fetch(DEFAULT_PART.file).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
    .then(buf => { if (!S.model && !S.batch.length) openBuffer(new Uint8Array(buf), DEFAULT_PART.name); })
    .catch(() => { setStatus('Open a STEP file (or drop one here) to start.'); });
}).catch(e => { setStatus('Could not start the CAD kernel: ' + e.message); });
window.__S = S;

(function () { const b = $('bInfo'), vpEl = $('vp'); if (!b) return; let on = true; try { on = localStorage.getItem('bmReadings') !== 'off'; } catch (e) {}
  const set = v => { on = v; vpEl.classList.toggle('noinfo', !on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.textContent = on ? 'Hide readings' : 'Show readings'; try { localStorage.setItem('bmReadings', on ? 'on' : 'off'); } catch (e) {} };
  set(on); b.onclick = () => set(!on); })();

{ let on = !matchMedia('(max-width: 900px)').matches; try { const v = localStorage.getItem('bmRealistic'); if (v) on = v === 'on'; } catch (e) {}
  Look.real = on; applyLook();
  $('realBtn').onclick = () => { Look.real = !Look.real; try { localStorage.setItem('bmRealistic', Look.real ? 'on' : 'off'); } catch (e) {} applyLook(); }; }
