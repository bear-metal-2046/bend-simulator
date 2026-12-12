/* Tool library: the punches and dies on hand, with the lengths of every piece (0.25" steps), editable on the Setup tab.
 * New tools come in from a STEP file of the tool (an extruded solid, any orientation): the end-face outline gives the profile.
 * The library can be downloaded as tools.json; a tools.json placed next to index.html on the team website becomes everyone's library. */
const IN = 25.4;
const LENGTHS = []; for (let q = 1; q <= 96; q++) LENGTHS.push(q * 0.25);   // 0.25" .. 24"
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtL = x => (+x).toFixed(2).replace(/\.?0+$/, '');

export const PUNCH_ROLES = [
  ['standard', 'Standard punch (used first)'],
  ['goose', 'Used when the standard punch cannot clear'],
  ['picked', 'Only when picked in the Punch list'],
  ['heavy', 'For 0.125" inside-radius parts (field elements)'],
  ['heavyAlt', 'Fallback for 0.125" radius parts, else only when picked'],
];
export function roleOf(p) { return p.heavy ? 'heavy' : p.heavyAlt ? 'heavyAlt' : p.primary ? 'standard' : p.auto === false ? 'picked' : 'goose'; }
export function setRole(p, r) {
  delete p.heavy; delete p.heavyAlt; p.primary = false; p.auto = true;
  if (r === 'standard') { p.primary = true; p.penalty = 0; }
  else if (r === 'goose') p.penalty = p.throat ? 6 : 4;
  else if (r === 'picked') { p.auto = false; p.penalty = 8; }
  else if (r === 'heavy') { p.heavy = true; p.penalty = 0; }
  else if (r === 'heavyAlt') { p.heavyAlt = true; p.auto = false; p.penalty = 8; }
}

/* ---------- STEP tool -> 2D outline ---------- */
function capOutline(mesh) {
  const P = mesh.pos, I = mesh.idx, n = P.length / 3, mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (let v = 0; v < n; v++) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], P[3 * v + k]); mx[k] = Math.max(mx[k], P[3 * v + k]); }
  let best = null;
  for (let ax = 0; ax < 3; ax++) {   // the extrusion axis: its end face covers the full extent of the other two axes
    const a = (ax + 1) % 3, b = (ax + 2) % 3, on = v => Math.abs(P[3 * v + ax] - mn[ax]) < 0.02;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, cnt = 0;
    for (let v = 0; v < n; v++) if (on(v)) { cnt++; x0 = Math.min(x0, P[3 * v + a]); x1 = Math.max(x1, P[3 * v + a]); y0 = Math.min(y0, P[3 * v + b]); y1 = Math.max(y1, P[3 * v + b]); }
    if (cnt < 3) continue;
    const cov = (x1 - x0) * (y1 - y0) / ((mx[a] - mn[a]) * (mx[b] - mn[b]) || 1);
    if (!best || cov > best.cov + 1e-6) best = { ax, a, b, cov, on };
  }
  if (!best || best.cov < 0.9) throw new Error('this does not look like a straight (extruded) tool: no end face covers the whole profile');
  const { a, b, on } = best, key = v => Math.round(P[3 * v + a] * 1000) + ',' + Math.round(P[3 * v + b] * 1000), cnt = new Map();
  for (let t = 0; t < I.length; t += 3) { const tri = [I[t], I[t + 1], I[t + 2]]; if (!tri.every(on)) continue;
    for (let j = 0; j < 3; j++) { const p = key(tri[j]), q = key(tri[(j + 1) % 3]), k = p < q ? p + '_' + q : q + '_' + p; cnt.set(k, (cnt.get(k) || 0) + 1); } }
  const adj = new Map(); for (const [k, c] of cnt) { if (c !== 1) continue; const [p, q] = k.split('_'); (adj.get(p) || adj.set(p, []).get(p)).push(q); (adj.get(q) || adj.set(q, []).get(q)).push(p); }
  const seen = new Set(); let loop = [];
  for (const s of adj.keys()) { if (seen.has(s)) continue; const L = [s]; seen.add(s); let prev = null, cur = s;
    for (;;) { const nx = (adj.get(cur) || []).find(x => x !== prev && !seen.has(x)); if (!nx) break; L.push(nx); seen.add(nx); prev = cur; cur = nx; }
    if (L.length > loop.length) loop = L; }
  if (loop.length < 4) throw new Error('could not trace the end face of the tool');
  return { pts: loop.map(s => s.split(',').map(x => +x / 1000)), length: mx[best.ax] - mn[best.ax] };
}
const simplify = (pts, eps) => {
  const dp = q => { if (q.length < 3) return q; const a = q[0], b = q[q.length - 1], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1e-9; let i = 0, dm = 0;
    for (let k = 1; k < q.length - 1; k++) { const d = Math.abs(dx * (q[k][1] - a[1]) - dy * (q[k][0] - a[0])) / L; if (d > dm) { dm = d; i = k; } }
    return dm > eps ? dp(q.slice(0, i + 1)).slice(0, -1).concat(dp(q.slice(i))) : [a, b]; };
  let j = 0; pts.forEach((p, i) => { if (Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) > Math.hypot(pts[j][0] - pts[0][0], pts[j][1] - pts[0][1])) j = i; });
  return dp(pts.slice(0, j + 1)).slice(0, -1).concat(dp(pts.slice(j).concat([pts[0]])).slice(0, -1)).map(p => [+p[0].toFixed(3), +p[1].toFixed(3)]);
};
// width of the outline at height z: [[x0,x1], ...] intervals
function slice(pts, z) {
  const xs = []; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; if ((p[1] - z) * (q[1] - z) < 0) xs.push(p[0] + (q[0] - p[0]) * (z - p[1]) / (q[1] - p[1])); }
  xs.sort((u, v) => u - v); const r = []; for (let i = 0; i + 1 < xs.length; i += 2) r.push([xs[i], xs[i + 1]]); return r;
}
const span = iv => iv.length ? iv[iv.length - 1][1] - iv[0][0] : 0;
// the outline in each of the 4 ways it could stand (which model axis is up, which end is up)
function orientations(pts) {
  const out = [];
  for (const swap of [false, true]) for (const flip of [1, -1]) {
    const q = pts.map(p => swap ? [p[1], p[0] * flip] : [p[0], p[1] * flip]);
    let z0 = 1e9, z1 = -1e9; q.forEach(p => { z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); });
    out.push({ q, z0, z1 });
  }
  return out;
}

export function punchFromMesh(mesh, fileName) {
  const { pts } = capOutline(mesh);
  // upright: the tip is a point at the bottom, the tang a flat-topped block at the top; height > width
  let best = null;
  for (const o of orientations(pts)) {
    const h = o.z1 - o.z0; let x0 = 1e9, x1 = -1e9; o.q.forEach(p => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); });
    const wBot = span(slice(o.q, o.z0 + 0.4)), wTop = span(slice(o.q, o.z1 - 0.4)), score = (h > x1 - x0 ? 2 : 0) + (wBot < wTop ? 1 : 0) + (wTop > 6 && wTop < 30 ? 0.5 : 0);
    if (!best || score > best.score) best = { o, score };
  }
  let q = best.o.q.map(p => [p[0], p[1] - best.o.z0]);
  const tipPts = q.filter(p => p[1] < 0.05); const tx = tipPts.reduce((s, p) => s + p[0], 0) / (tipPts.length || 1); q = q.map(p => [p[0] - tx, p[1]]);
  // the tang (top block) is centred on the holder; put its centre at y = 0 ... the tip stays at 0 only if they line up, so centre on the tip (holder centres the tang)
  let top = 0; q.forEach(p => { top = Math.max(top, p[1]); });
  const tang = slice(q, top - 1); const tangC = tang.length ? (tang[0][0] + tang[tang.length - 1][1]) / 2 : 0, tangW = span(tang);
  // body off to one side = gooseneck: store with the relief toward the operator (body toward +y, the back gauge)
  let mid = 0, cn = 0; for (let z = top * 0.3; z <= top * 0.6; z += top * 0.05) slice(q, z).forEach(iv => { mid += (iv[0] + iv[1]) / 2 * (iv[1] - iv[0]); cn += iv[1] - iv[0]; });
  mid = cn ? mid / cn : 0; const goose = Math.abs(mid) > 5;
  if (goose && mid < 0) q = q.map(p => [-p[0], p[1]]);
  const outline = simplify(q, 0.04);
  // shoulder the holder clamps on: the highest point outside the tang
  let sh = 0; outline.forEach(p => { if (Math.abs(p[0] - (goose && mid < 0 ? -tangC : tangC)) > tangW / 2 + 0.3 && p[1] > sh && p[1] < top - 0.5) sh = p[1]; });
  if (!sh) sh = top;
  // tip radius: circle through the points within 0.5 mm of the tip
  const near = q.filter(p => p[1] < 0.6); let r = 0.5;
  if (near.length >= 3) { let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0; const N = near.length;
    near.forEach(([x, y]) => { const zz = x * x + y * y; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * zz; syz += y * zz; sz += zz; });
    const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, N]], B = [sxz, syz, sz], det = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det(A); if (Math.abs(D) > 1e-12) { const col = (k) => A.map((row, i) => row.map((v, j) => j === k ? B[i] : v)); const a = det(col(0)) / D, b = det(col(1)) / D, c = det(col(2)) / D, cx = a / 2, cy = b / 2, rr = Math.sqrt(Math.max(0, c + cx * cx + cy * cy)); if (rr > 0.05 && rr < 10) r = rr; } }
  // included tip angle from the two flanks a little above the tip
  const za = Math.max(r * 2, 1.5), zb = za + 4, A1 = slice(q, za), B1 = slice(q, zb);
  let ang = 30; if (A1.length && B1.length) { const dl = (A1[0][0] - B1[0][0]), dr = (B1[B1.length - 1][1] - A1[A1.length - 1][1]); ang = (Math.atan2(dl, zb - za) + Math.atan2(dr, zb - za)) * 180 / Math.PI; }
  const named = /(\d{2,3})\s*(?:deg|°|_|\s)/i.exec(fileName || ''); if (named && +named[1] >= 20 && +named[1] <= 120) ang = +named[1];
  let hw = 0; outline.forEach(p => { if (p[1] < sh) hw = Math.max(hw, Math.abs(p[0])); });
  const name = String(fileName || 'Punch').replace(/\.(stp|step)$/i, '').replace(/[_]+/g, ' ').trim();
  return { id: 'p' + Date.now().toString(36), name, angle: Math.round(ang), tipRadius: +r.toFixed(3), height: +sh.toFixed(3), maxHalfWidth: +hw.toFixed(2), throat: goose ? 1 : 0, primary: false, auto: true, penalty: goose ? 6 : 4, segments: [], points: outline, custom: true };
}

export function dieFromMesh(mesh, fileName) {
  const { pts } = capOutline(mesh);
  // upright: the V notch is at the top (two separate shoulders just below the top)
  let best = null;
  for (const o of orientations(pts)) { const iv = slice(o.q, o.z1 - 0.5), sc = (iv.length >= 2 ? 2 : 0) + (span(slice(o.q, o.z0 + 0.5)) < span(slice(o.q, (o.z0 + o.z1) / 2)) ? 1 : 0); if (!best || sc > best.sc) best = { o, sc }; }
  if (!best || best.sc < 2) throw new Error('could not find the V opening at the top of this die');
  let q = best.o.q; const top = best.o.z1;
  const gapAt = z => { const iv = slice(q, z); if (iv.length < 2) return null; let g = null, c = 0; for (let i = 0; i + 1 < iv.length; i++) { const w = iv[i + 1][0] - iv[i][1]; if (g == null || w > g) { g = w; c = (iv[i + 1][0] + iv[i][1]) / 2; } } return { g, c }; };
  const g0 = gapAt(top - 0.3); q = q.map(p => [p[0] - g0.c, p[1] - top]);   // V centre at y 0, shoulders at z 0
  // the T-slot tang at the bottom is drawn separately: cut the profile where the body starts
  let z0 = 1e9; q.forEach(p => { z0 = Math.min(z0, p[1]); }); const bodyW = span(slice(q, z0 / 2)); let zc = z0;
  for (let z = z0 + 0.2; z < z0 / 3; z += 0.2) { if (span(slice(q, z)) > bodyW * 0.9) { zc = z - 0.2; break; } if (span(slice(q, z)) < bodyW * 0.6) zc = z; }
  const clip = []; for (let i = 0; i < q.length; i++) { const p = q[i], r = q[(i + 1) % q.length], pin = p[1] >= zc, rin = r[1] >= zc; if (pin) clip.push(p); if (pin !== rin) clip.push([p[0] + (r[0] - p[0]) * (zc - p[1]) / (r[1] - p[1]), zc]); }
  const outline = simplify(clip, 0.04);
  const a1 = slice(q, -1.5), a2 = slice(q, -4);
  const gap = (iv) => { if (iv.length < 2) return null; let g = 0; for (let i = 0; i + 1 < iv.length; i++) g = Math.max(g, iv[i + 1][0] - iv[i][1]); return g; };
  const v = +(gap(slice(q, -0.3)) || 16).toFixed(2), g1 = gap(a1), g2 = gap(a2), ang = g1 && g2 ? Math.round(2 * Math.atan2((g1 - g2) / 2, 2.5) * 180 / Math.PI) : 30;
  const name = String(fileName || 'Die').replace(/\.(stp|step)$/i, '').replace(/[_]+/g, ' ').trim();
  return { id: 'd' + Date.now().toString(36), name, v, angle: ang, height: +(-zc).toFixed(2), width: +bodyW.toFixed(2), segments: [], points: outline, custom: true };
}

/* ---------- the Setup section ---------- */
export function renderInventory(box, ctx) {
  const { S, SM, $, parseStep, changed, download } = ctx, c = S.cfg;
  const piecesHTML = (t, kind, i) => {
    const counts = new Map(); (t.segments || []).forEach(x => { const k = fmtL(x); counts.set(k, (counts.get(k) || 0) + 1); });
    const rows = [...counts.entries()].sort((a, b) => +b[0] - +a[0]);
    return `<div class="inv-pcs">${rows.map(([L, n]) => `<span class="inv-pc"><b>${L}"</b> &times; <input type="number" min="0" max="20" step="1" value="${n}" data-k="${kind}" data-i="${i}" data-len="${L}" class="inv-qty" aria-label="${L} inch pieces"></span>`).join('') || '<span class="hint">No pieces yet: add the lengths you have.</span>'}
      <span class="inv-add"><select data-k="${kind}" data-i="${i}" class="inv-len" aria-label="Length to add">${LENGTHS.map(L => `<option value="${L}"${L === 2 ? ' selected' : ''}>${fmtL(L)}"</option>`).join('')}</select><button class="btn inv-addb" data-k="${kind}" data-i="${i}">Add a piece</button></span></div>`;
  };
  const card = (t, kind, i) => `<div class="inv-card">
    <div class="inv-head"><input class="inv-name" data-k="${kind}" data-i="${i}" value="${esc(t.name)}" aria-label="Tool name">
      ${kind === 'p' ? `<select class="inv-role" data-i="${i}" aria-label="When this punch is used">${PUNCH_ROLES.map(([v, l]) => `<option value="${v}"${roleOf(t) === v ? ' selected' : ''}>${l}</option>`).join('')}</select>` : ''}
      <button class="btn inv-del" data-k="${kind}" data-i="${i}" title="Remove this tool from the library">Remove</button></div>
    <div class="inv-body"><div class="inv-fig">${kind === 'p' ? ctx.punchSVG(t) : ctx.dieSVG(t)}</div><div>
      <div class="inv-nums">${kind === 'p'
        ? `<label>Tip angle °<input type="number" step="1" class="inv-num" data-k="p" data-i="${i}" data-f="angle" value="${t.angle}"></label><label>Tip radius in<input type="number" step="0.001" class="inv-num" data-k="p" data-i="${i}" data-f="tipRadius" data-in="1" value="${(t.tipRadius / IN).toFixed(3)}"></label><label>Tip to shoulder in<input type="number" step="0.001" class="inv-num" data-k="p" data-i="${i}" data-f="height" data-in="1" value="${(t.height / IN).toFixed(3)}"></label>${t.throat ? '<span class="hint">Gooseneck</span>' : ''}`
        : `<label>V opening mm<input type="number" step="0.1" class="inv-num" data-k="d" data-i="${i}" data-f="v" value="${t.v}"></label><label>V angle °<input type="number" step="1" class="inv-num" data-k="d" data-i="${i}" data-f="angle" value="${t.angle}"></label><span class="hint">${(t.width / IN).toFixed(2)}" wide, ${(t.height / IN).toFixed(2)}" tall</span>`}</div>
      <div class="hint" style="margin:6px 0 2px">Pieces on hand (any length in 0.25" steps):</div>${piecesHTML(t, kind, i)}</div></div></div>`;
  box.innerHTML = `<h3>Tool library: punches and dies on hand</h3>
    <p class="hint">Changes here take effect right away and are saved in this browser. ${c.libSource === 'site' ? 'Loaded from the tools.json file on your website.' : ''}</p>
    <h4 class="inv-h">Punches</h4>${c.punches.map((p, i) => card(p, 'p', i)).join('')}
    <h4 class="inv-h">Dies</h4>${c.dies.map((d, i) => card(d, 'd', i)).join('')}
    <div class="inv-acts"><label class="btn">Add a punch from a STEP file<input type="file" id="invAddP" accept=".stp,.step" hidden></label><label class="btn">Add a die from a STEP file<input type="file" id="invAddD" accept=".stp,.step" hidden></label><button class="btn" id="invDl">Download tools.json</button></div>
    <p class="hint" id="invMsg" role="status"></p>
    <p class="hint">New tools: export a STEP of one tool piece from your CAD (any length; the simulator only reads its end profile). Punches are found tip down with the tang up; a gooseneck is turned so its relief faces the operator. Check the tip angle and radius it reads, then set the pieces you have and, for punches, when to use it. Dies get their V and tang from the profile; pick which die each sheet thickness uses in the material table above.</p>
    <p class="hint"><b>Share with everyone:</b> download tools.json and upload it next to index.html on your website (same place as the other files). Every browser then loads that library, unless someone has made newer changes in their own browser.</p>`;
  const list = k => k === 'p' ? c.punches : c.dies;
  const msg = t => { const e = $('invMsg'); if (e) e.textContent = t; };
  const edit = full => { c.libUpdated = new Date().toISOString(); c.libSource = 'local'; changed(full); };
  box.querySelectorAll('.inv-qty').forEach(el => el.addEventListener('change', () => {
    const t = list(el.dataset.k)[+el.dataset.i], L = +el.dataset.len, n = Math.max(0, Math.min(20, Math.round(+el.value || 0)));
    t.segments = (t.segments || []).filter(x => Math.abs(x - L) > 0.001).concat(Array(n).fill(L)).sort((a, b) => a - b); edit(); if (!n) renderInventory(box, ctx); }));
  box.querySelectorAll('.inv-addb').forEach(el => el.addEventListener('click', () => {
    const t = list(el.dataset.k)[+el.dataset.i], L = +box.querySelector(`.inv-len[data-k="${el.dataset.k}"][data-i="${el.dataset.i}"]`).value;
    t.segments = (t.segments || []).concat([L]).sort((a, b) => a - b); edit(); renderInventory(box, ctx); }));
  box.querySelectorAll('.inv-name').forEach(el => el.addEventListener('change', () => { const t = list(el.dataset.k)[+el.dataset.i]; t.name = el.value.trim() || t.name; edit(); }));
  box.querySelectorAll('.inv-role').forEach(el => el.addEventListener('change', () => { setRole(c.punches[+el.dataset.i], el.value); edit(); }));
  box.querySelectorAll('.inv-num').forEach(el => el.addEventListener('change', () => { const t = list(el.dataset.k)[+el.dataset.i], v = parseFloat(el.value); if (!(v > 0)) return; t[el.dataset.f] = el.dataset.in ? v * IN : v; edit(); }));
  box.querySelectorAll('.inv-del').forEach(el => el.addEventListener('click', () => {
    const L = list(el.dataset.k); if (L.length <= 1) { msg('Keep at least one ' + (el.dataset.k === 'p' ? 'punch' : 'die') + '.'); return; }
    const t = L[+el.dataset.i]; if (el.dataset.armed !== '1') { el.dataset.armed = '1'; el.textContent = 'Remove ' + t.name + '?'; return; }
    L.splice(+el.dataset.i, 1);
    if (el.dataset.k === 'd') c.materials.forEach(m => { if (m.die === t.id) m.die = c.dies[0].id; });
    if (c.forcePunch === t.id) c.forcePunch = null; if (c.forceDie === t.id) c.forceDie = null;
    edit(true); }));
  const addFrom = (inp, kind) => inp.addEventListener('change', async () => {
    const f = inp.files && inp.files[0]; if (!f) return; msg('Reading ' + f.name + '…');
    try {
      const mesh = await parseStep(new Uint8Array(await f.arrayBuffer()));
      const t = kind === 'p' ? punchFromMesh(mesh, f.name) : dieFromMesh(mesh, f.name);
      if (kind === 'p') { c.punches.push(t); if (!c.punches.some(p => p.primary)) setRole(t, 'standard'); } else c.dies.push(t);
      edit(true); const m2 = $('invMsg'); if (m2) m2.textContent = 'Added ' + t.name + '. Check its numbers and add the pieces you have.';
    } catch (e) { msg('Could not read ' + f.name + ': ' + e.message); }
    inp.value = '';
  });
  addFrom($('invAddP'), 'p'); addFrom($('invAddD'), 'd');
  $('invDl').onclick = () => download('tools.json', JSON.stringify(libraryOf(c), null, 1));
}
export function libraryOf(c) { return { format: 'bearmetal-bend-trainer-tools', updated: c.libUpdated || new Date().toISOString(), punches: c.punches, dies: c.dies, materialDies: Object.fromEntries(c.materials.map(m => [m.name, m.die])) }; }
export function applyLibrary(c, lib) {
  if (!lib || !Array.isArray(lib.punches) || !Array.isArray(lib.dies) || !lib.punches.length || !lib.dies.length) return false;
  c.punches = lib.punches; c.dies = lib.dies; c.libUpdated = lib.updated; c.libSource = 'site';
  if (lib.materialDies) c.materials.forEach(m => { const d = lib.materialDies[m.name]; if (d && c.dies.some(x => x.id === d)) m.die = d; });
  c.materials.forEach(m => { if (!c.dies.some(x => x.id === m.die)) m.die = c.dies[0].id; });
  return true;
}
