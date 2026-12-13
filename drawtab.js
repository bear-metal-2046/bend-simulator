/* Drawing tab: flat-pattern bend drawing, shown in the page and downloadable as PDF / SVG. */
import * as THREE from 'three';
const IN = 25.4, fmt3 = mm => { let s = (Math.round(mm / IN * 1e4) / 1e4).toFixed(3); if (s.endsWith('0')) s = s.slice(0, -1); return s; };

function folded(SM, D, m, data) {
  const nV = m.nV, pos = new Float32Array(nV * 3), nor = new Float32Array(nV * 3);
  SM.poseMesh(m, m.edges.map(() => 1), pos, nor);
  const up = new THREE.Vector3(...m.up).normalize(), q = new THREE.Quaternion().setFromUnitVectors(up, new THREE.Vector3(0, 0, 1));
  const tp = new Float32Array(nV * 3), tn = new Float32Array(nV * 3), v = new THREE.Vector3();
  for (let i = 0; i < nV; i++) { v.set(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]).applyQuaternion(q); tp.set([v.x, v.y, v.z], 3 * i); v.set(nor[3 * i], nor[3 * i + 1], nor[3 * i + 2]).applyQuaternion(q); tn.set([v.x, v.y, v.z], 3 * i); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(tp, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(tn, 3)); geo.setIndex(new THREE.BufferAttribute(m.mesh.idx, 1));
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0xffffff);
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0xdedede, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x000000 });
  scene.add(mesh); scene.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 28), edgeMat));
  scene.add(new THREE.AmbientLight(0xffffff, 1.5)); const dl = new THREE.DirectionalLight(0xffffff, 1.6); dl.position.set(-1, -2, 3); scene.add(dl);
  const cv = document.createElement('canvas'), rd = new THREE.WebGLRenderer({ canvas: cv, antialias: true, preserveDrawingBuffer: true }); rd.setPixelRatio(1);
  const box = new THREE.Box3().setFromBufferAttribute(geo.getAttribute('position')), ctr = box.getCenter(new THREE.Vector3());
  const segs = D.legSegs(m, data, pos);
  // axis of every bend in the folded part, in the same (Z up) frame
  const T1 = SM.panelTransforms(m, m.edges.map(() => 1)), axis = {};
  m.edges.forEach(e => { const t = T1[e.parent], a = e.ax; const w = new THREE.Vector3(t[0] * a[0] + t[1] * a[1] + t[2] * a[2], t[4] * a[0] + t[5] * a[1] + t[6] * a[2], t[8] * a[0] + t[9] * a[1] + t[10] * a[2]).applyQuaternion(q).normalize(); axis[e.i] = w; });
  const idx = m.mesh.idx;
  // cut the folded part with a plane square to `nd`: returns 3D segments of the cross-section
  function cut(nd, c, keep) {
    const out = [], P = i => [tp[3 * i], tp[3 * i + 1], tp[3 * i + 2]];
    for (let t = 0; t < idx.length; t += 3) {
      if (keep && !keep(idx[t])) continue;
      const ids = [idx[t], idx[t + 1], idx[t + 2]], s = ids.map(i => tp[3 * i] * nd.x + tp[3 * i + 1] * nd.y + tp[3 * i + 2] * nd.z - c);
      if ((s[0] > 0 && s[1] > 0 && s[2] > 0) || (s[0] < 0 && s[1] < 0 && s[2] < 0)) continue;
      const pts = [];
      for (let k = 0; k < 3; k++) { const a = k, b = (k + 1) % 3; if ((s[a] < 0) !== (s[b] < 0)) { const f = s[a] / (s[a] - s[b]), A = P(ids[a]), B = P(ids[b]); pts.push([A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f, A[2] + (B[2] - A[2]) * f]); } }
      if (pts.length === 2) { const A = P(ids[0]), B = P(ids[1]), C = P(ids[2]), ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], wx = C[0] - A[0], wy = C[1] - A[1], wz = C[2] - A[2], cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx, cl = Math.hypot(cx, cy, cz) || 1; pts.flat = Math.abs((cx * nd.x + cy * nd.y + cz * nd.z) / cl) > 0.9; out.push(pts); }
    }
    return out;
  }
  // Flange lengths for a side view, measured in the view itself (2D, along the bend axis):
  // from the back face of the panel the flange is bent from, to the end of the flange, parallel to the flange.
  // Extension lines start at the real geometry; the dimension line sits outside the part.
  const panelPts = {};
  for (let i = 0; i < nV; i++) if (m.zT[i] === 0) (panelPts[m.zI[i]] || (panelPts[m.zI[i]] = [])).push(i);
  function sideDims(g, r, u, prof) {
    const P2 = i => { v.set(tp[3 * i] - ctr.x, tp[3 * i + 1] - ctr.y, tp[3 * i + 2] - ctr.z); return [v.dot(r), v.dot(u)]; };
    const D2 = (a, b) => a[0] * b[0] + a[1] * b[1];
    const pts = pi => (panelPts[pi] || []).map(P2);
    const cen = ps => { let x = 0, y = 0; ps.forEach(p => { x += p[0]; y += p[1]; }); return [x / ps.length, y / ps.length]; };
    const major = ps => { const c = cen(ps); let xx = 0, xy = 0, yy = 0; ps.forEach(p => { const dx = p[0] - c[0], dy = p[1] - c[1]; xx += dx * dx; xy += dx * dy; yy += dy * dy; }); const th = 0.5 * Math.atan2(2 * xy, xx - yy); return [Math.cos(th), Math.sin(th)]; };
    const allP = []; prof.forEach(p => p.forEach(q => allP.push(q)));
    const ext = o => Math.max(...allP.map(p => D2(p, o)));
    const out = [], seen = new Set();
    const fmt3 = mm => { let x = mm / IN; const s5 = Math.round(x * 200) / 200; if (Math.abs(x - s5) < 0.0015) x = s5; let t = x.toFixed(3); if (t.endsWith('0')) t = t.slice(0, -1); return t; };
    const panelOf = (b, k) => k === 'plus' ? b.e.child : b.e.parent;
    for (const b of data.bends) {
      if (!g.ids.has(b.i)) continue;
      for (const k of ['plus', 'minus']) {
        const sd = b[k], ok = k === 'plus' ? 'minus' : 'plus';
        if (sd.next) {
          // between two bends of this view: outside to outside of the two flanges
          const ob = sd.next.b; if (!g.ids.has(ob.i)) continue;
          const id = [b.i, ob.i].sort().join('-'); if (seen.has(id)) continue; seen.add(id);
          const sh = panelOf(b, k), f1 = panelOf(b, ok), f2p = [ob.e.parent, ob.e.child].find(p => p !== sh);
          const A = pts(f1), B = pts(f2p), Sp = pts(sh); if (A.length < 3 || B.length < 3 || Sp.length < 3) continue;
          const mA = major(A), mB = major(B); if (Math.abs(D2(mA, mB)) < 0.99 || Math.abs(D2(major(Sp), mA)) > 0.02) continue;
          const d = major(Sp), ca = cen(A), cb = cen(B), dd = D2(cb, d) > D2(ca, d) ? d : [-d[0], -d[1]];
          const a0 = Math.min(...A.map(p => D2(p, dd))), b1 = Math.max(...B.map(p => D2(p, dd)));
          const fl = [D2(ca, [-dd[1], dd[0]]) + D2(cb, [-dd[1], dd[0]]) - 2 * D2(cen(Sp), [-dd[1], dd[0]])];
          let o = [-dd[1], dd[0]]; if (fl[0] > 0) o = [-o[0], -o[1]];       // dimension on the side away from the flanges
          const lv = ext(o), e1i = A.filter(p => D2(p, dd) < a0 + 0.05).sort((p, q) => D2(q, o) - D2(p, o))[0], e2i = B.filter(p => D2(p, dd) > b1 - 0.05).sort((p, q) => D2(q, o) - D2(p, o))[0];
          const at = s => [dd[0] * s + o[0] * lv, dd[1] * s + o[1] * lv];
          out.push({ a: at(a0), b: at(b1), e1: e1i, e2: e2i, o, text: fmt3(b1 - a0) });
          continue;
        }
        if (k !== b.edgeSide) continue;
        const fp = panelOf(b, k), bp = panelOf(b, ok), F = pts(fp), Bs = pts(bp); if (F.length < 3 || Bs.length < 3) continue;
        const cf = cen(F), cbs = cen(Bs);
        let f = major(F); const rel = [cf[0] - cbs[0], cf[1] - cbs[1]];
        // flange direction: from the bend toward the tip (the far end from the base panel)
        const bend0 = Bs.reduce((best, p) => { const dd = Math.min(...F.map(q => Math.hypot(q[0] - p[0], q[1] - p[1]))); return dd < best.d ? { d: dd, p } : best; }, { d: 1e9, p: cbs }).p;
        if (D2([cf[0] - bend0[0], cf[1] - bend0[1]], f) < 0) f = [-f[0], -f[1]];
        let nb = major(Bs); nb = [-nb[1], nb[0]];
        const fn = D2(f, nb); if (Math.abs(fn) < 0.99) continue;             // bends that are not square: the flat view carries those lengths
        const sb = fn > 0 ? 1 : -1, bv = Bs.map(p => D2(p, nb)), cBack = sb > 0 ? Math.min(...bv) : Math.max(...bv);
        const tipS = Math.max(...F.map(p => D2(p, f)));
        let o = [rel[0] - f[0] * D2(rel, f), rel[1] - f[1] * D2(rel, f)]; const ol = Math.hypot(o[0], o[1]);
        if (ol < 1e-6) o = [-f[1], f[0]]; else o = [o[0] / ol, o[1] / ol];
        const tipPts = F.filter(p => D2(p, f) > tipS - 0.05), T = tipPts.sort((p, q) => D2(q, o) - D2(p, o))[0];
        const len = Math.abs(fn) < 0.99 ? sb * (D2(T, nb) - cBack) : (D2(T, nb) - cBack) / fn;                                   // tip back to the back face, along the flange
        const lv = ext(o), Tb = [T[0] - f[0] * len, T[1] - f[1] * len];
        // where the back face really ends (start of the bend) for the extension line; the mould point when the bend is not square
        let e2 = Tb; { const back = Bs.filter(p => Math.abs(D2(p, nb) - cBack) < 0.05); if (back.length) e2 = back.sort((p, q) => D2(q, o) - D2(p, o))[0]; }
        const at = p => { const s = lv - D2(p, o); return [p[0] + o[0] * s, p[1] + o[1] * s]; };
        out.push({ a: at(T), b: at(Tb), e1: T, e2, o, text: fmt3(len) });
      }
    }
    return out;
  }
  function view(dir, upv, title, pick, tagPts, section, grp) {
    const f = dir.clone().negate().normalize(), r = new THREE.Vector3().crossVectors(f, upv).normalize(), u = new THREE.Vector3().crossVectors(r, f).normalize();
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, prof = null;
    if (section) {
      // section views: the profile cut through the part, drawn as lines (the cut avoids holes where it can)
      const nd = dir.clone().normalize(); let lo = 1e9, hi = -1e9; for (let i = 0; i < nV; i++) { const s = tp[3 * i] * nd.x + tp[3 * i + 1] * nd.y + tp[3 * i + 2] * nd.z; if (s < lo) lo = s; if (s > hi) hi = s; }
      let best = null;
      // cut where the dimensioned flange tips are, so the profile shows the full flange length
      const tipS = pick ? segs.filter(s => pick(s) && !s.between).map(s => { v.set(s.a[0], s.a[1], s.a[2]).applyQuaternion(q); return v.dot(nd); }).sort((a, b) => a - b) : [];
      const cands = [0, 0.06, -0.06, 0.12, -0.12, 0.2, -0.2, 0.3, -0.3].map(k => ({ c: (lo + hi) / 2 + k * (hi - lo), w: 1 - 0.4 * Math.abs(k) }));
      if (tipS.length) { const md = tipS[tipS.length >> 1]; [0, 1.5, -1.5, 4, -4].forEach(o => cands.push({ c: Math.min(hi - 0.5, Math.max(lo + 0.5, md + o)), w: 1.6 })); }
      // never cut inside a panel that lies parallel to the cut (that would draw its outline instead of a profile)
      const bad = []; m.panels.forEach((pn, pi) => { if (!pn || !pn.n) return; const nn = new THREE.Vector3(...pn.n).applyQuaternion(q); if (Math.abs(nn.dot(nd)) < 0.98) return; let a0 = 1e9, a1 = -1e9; for (let i = 0; i < nV; i++) if (m.zT[i] === 0 && m.zI[i] === pi) { const s = tp[3 * i] * nd.x + tp[3 * i + 1] * nd.y + tp[3 * i + 2] * nd.z; if (s < a0) a0 = s; if (s > a1) a1 = s; } if (a1 > a0 - 1) bad.push([a0 - 0.8, a1 + 0.8]); });
      // a side view: the union of profiles cut all along the axis, so holes in one cut are filled by the others
      const pick2 = []; for (let k = 1; k < 24; k++) pick2.push({ c: lo + (hi - lo) * k / 24, w: 1 });
      const all = cands.concat(pick2), segsU = new Map();
      // count the closed loops of a cut: a cut through a hole splits the profile into more pieces
      const loops = sg => { const par = new Map(), fd = x => { while (par.get(x) !== x) { par.set(x, par.get(par.get(x))); x = par.get(x); } return x; }, key = q => Math.round(q[0] * 50) + ',' + Math.round(q[1] * 50) + ',' + Math.round(q[2] * 50);
        sg.forEach(p => { const a = key(p[0]), b = key(p[1]); if (!par.has(a)) par.set(a, a); if (!par.has(b)) par.set(b, b); par.set(fd(a), fd(b)); }); const rs = new Set(); par.forEach((_, k2) => rs.add(fd(k2))); return rs.size; };
      const cuts = [];
      // only the bends of this view and the panels they join: a flange bent along another (non-parallel) line would show as a
      // fan of shifted outlines, one per cut, which nobody can measure
      let keep = null;
      if (grp) { const pan = new Set(), bnd = new Set();
        m.edges.forEach(e => { if (grp.ids.has(e.i)) { pan.add(e.parent); pan.add(e.child); bnd.add(e); } });
        keep = v => m.zT[v] === 0 ? pan.has(m.zI[v]) : m.zT[v] === 1 ? bnd.has(m.edgeOfPiece.get(m.zI[v])) : false; }
      for (const cd of all) { if (bad.some(b => cd.c > b[0] && cd.c < b[1])) continue; const sg = cut(nd, cd.c, keep); let L = 0, Lf = 0; sg.forEach(p => { const l = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]); if (p.flat) Lf += l; else L += l; }); if (Lf > 0.02 * L || !sg.length) continue; cuts.push({ sg, n: loops(sg) }); }
      const nMin = Math.min(...cuts.map(c => c.n));
      for (const cc of cuts) { if (cc.n > nMin) continue; const sg = cc.sg;
        sg.forEach(p => { const a2 = p.map(q => { v.set(q[0] - ctr.x, q[1] - ctr.y, q[2] - ctr.z); return [v.dot(r), v.dot(u)]; }); const key = a2.map(z => Math.round(z[0] * 20) + ',' + Math.round(z[1] * 20)).sort().join('|'); if (!segsU.has(key)) segsU.set(key, a2); }); }
      prof = [...segsU.values()];
      prof.forEach(p => p.forEach(([a, b]) => { if (a < x0) x0 = a; if (a > x1) x1 = a; if (b < y0) y0 = b; if (b > y1) y1 = b; }));
      if (!prof.length) section = false;
    }
    if (!section) for (let i = 0; i < nV; i += 2) { v.set(tp[3 * i] - ctr.x, tp[3 * i + 1] - ctr.y, tp[3 * i + 2] - ctr.z); const a = v.dot(r), b = v.dot(u); if (a < x0) x0 = a; if (a > x1) x1 = a; if (b < y0) y0 = b; if (b > y1) y1 = b; }
    const pad = 0.09 * Math.max(x1 - x0, y1 - y0, 1); x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
    const asp = (x1 - x0) / (y1 - y0), W = asp >= 1 ? 1100 : Math.round(1100 * asp), H = asp >= 1 ? Math.round(1100 / asp) : 1100;
    let url = null;
    if (!section) {
      const cam = new THREE.OrthographicCamera(x0, x1, y1, y0, -5000, 5000); cam.position.copy(ctr).addScaledVector(dir.clone().normalize(), 1000); cam.up.copy(u); cam.lookAt(ctr); cam.updateMatrixWorld();
      dl.position.copy(dir).normalize().multiplyScalar(3).add(new THREE.Vector3(-0.6, 0.4, 0).applyQuaternion(cam.quaternion)); rd.setSize(W, H, false); rd.render(scene, cam);
      const c2 = document.createElement('canvas'); c2.width = W; c2.height = H; const g = c2.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(cv, 0, 0);   // white background in the jpeg
      url = c2.toDataURL('image/jpeg', 0.92);
    }
    const nx = a => (a - x0) / (x1 - x0), ny = b => 1 - (b - y0) / (y1 - y0);
    const proj = p => { v.set(p[0], p[1], p[2]).applyQuaternion(q); v.sub(ctr); return [nx(v.dot(r)), ny(v.dot(u))]; };
    let dims = pick ? segs.filter(s => pick(s)).map(s => ({ a: proj(s.a), b: proj(s.b), text: fmt3(s.len * 1) })) : [];
    if (section && grp && prof) dims = sideDims(grp, r, u, prof).map(dd => ({ a: [nx(dd.a[0]), ny(dd.a[1])], b: [nx(dd.b[0]), ny(dd.b[1])], e1: [nx(dd.e1[0]), ny(dd.e1[1])], e2: [nx(dd.e2[0]), ny(dd.e2[1])], o: [dd.o[0], -dd.o[1]], text: dd.text }));
    const projZ = p => { v.set(p[0], p[1], p[2]).sub(ctr); return [nx(v.dot(r)), ny(v.dot(u))]; };
    const tags = tagPts ? tagPts.map(t => ({ p: projZ(t.p), text: t.text })) : [];
    const vec = prof ? prof.map(p => [nx(p[0][0]), ny(p[0][1]), nx(p[1][0]), ny(p[1][1])]) : null;
    return { url, vec, w: W, h: H, dims, title, tags };
  }
  // A side = the face toward the viewer of the flat front view. The isometric view looks at that face.
  const aZ = data.flipView ? -1 : 1;
  // the arrow lands on the A face itself: the open spot of the base panel's A face farthest from its edges and holes,
  // and one the isometric view can actually see (not hidden behind a flange)
  let aPt = null; {
    const isRoot = i => m.zT[i] === 0 && m.zI[i] === m.root; let ext = -1e9;
    for (let i = 0; i < nV; i++) if (isRoot(i)) ext = Math.max(ext, tp[3 * i + 2] * aZ);
    const onFace = i => isRoot(i) && tp[3 * i + 2] * aZ > ext - 0.05, tris = [], cnt = new Map();
    for (let t = 0; t < idx.length; t += 3) { const a = idx[t], b = idx[t + 1], c = idx[t + 2]; if (!(onFace(a) && onFace(b) && onFace(c))) continue; tris.push([a, b, c]);
      [[a, b], [b, c], [c, a]].forEach(([p0, p1]) => { const k = Math.min(p0, p1) + '_' + Math.max(p0, p1); cnt.set(k, (cnt.get(k) || 0) + 1); }); }
    const bnd = []; cnt.forEach((c, k) => { if (c === 1) { const [p0, p1] = k.split('_').map(Number); bnd.push([tp[3 * p0], tp[3 * p0 + 1], tp[3 * p1], tp[3 * p1 + 1]]); } });
    const clear = (x, y) => { let d = 1e18; for (const e of bnd) { const dx = e[2] - e[0], dy = e[3] - e[1], L2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - e[0]) * dx + (y - e[1]) * dy) / L2)); d = Math.min(d, Math.hypot(e[0] + dx * t - x, e[1] + dy * t - y)); } return d; };
    const zF = ext * aZ, viewDir = aZ > 0 ? new THREE.Vector3(1, -1.15, 0.95).normalize() : new THREE.Vector3(1, 1.15, -0.95).normalize();
    const seen = (x, y) => {   // ray from the face point toward the viewer: blocked by any other triangle?
      const o = new THREE.Vector3(x, y, zF).addScaledVector(viewDir, 0.3), d = viewDir, e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), h = new THREE.Vector3(), s3 = new THREE.Vector3(), q3 = new THREE.Vector3(), A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
      for (let t = 0; t < idx.length; t += 3) {
        A.fromArray(tp, 3 * idx[t]); B.fromArray(tp, 3 * idx[t + 1]); C.fromArray(tp, 3 * idx[t + 2]);
        e1.subVectors(B, A); e2.subVectors(C, A); h.crossVectors(d, e2); const a = e1.dot(h); if (Math.abs(a) < 1e-9) continue;
        const f = 1 / a; s3.subVectors(o, A); const u = f * s3.dot(h); if (u < 0 || u > 1) continue; q3.crossVectors(s3, e1); const w = f * d.dot(q3); if (w < 0 || u + w > 1) continue;
        if (f * e2.dot(q3) > 0.01) return false;
      }
      return true;
    };
    const cands = [];
    for (const [a, b, c] of tris) for (const [wa, wb] of [[1 / 3, 1 / 3], [0.6, 0.2], [0.2, 0.6], [0.2, 0.2]]) {
      const x = tp[3 * a] * wa + tp[3 * b] * wb + tp[3 * c] * (1 - wa - wb), y = tp[3 * a + 1] * wa + tp[3 * b + 1] * wb + tp[3 * c + 1] * (1 - wa - wb);
      cands.push({ x, y, d: clear(x, y) });
    }
    cands.sort((p, q) => q.d - p.d);
    for (const c of cands.slice(0, 40)) if (seen(c.x, c.y)) { aPt = [c.x, c.y, zF]; break; }
    if (!aPt && cands.length) aPt = [cands[0].x, cands[0].y, zF];
  }
  const iso = aZ > 0 ? view(new THREE.Vector3(1, -1.15, 0.95), new THREE.Vector3(0, 0, 1), 'ISOMETRIC VIEW - FOLDED', null, aPt ? [{ p: aPt, text: 'A SIDE' }] : null)
                     : view(new THREE.Vector3(1, 1.15, -0.95), new THREE.Vector3(0, 0, -1), 'ISOMETRIC VIEW - FOLDED', null, aPt ? [{ p: aPt, text: 'A SIDE' }] : null);
  // side views: along the bend axes, the one carrying the most bend length first
  const groups = [];
  data.bends.forEach(b => { const a = axis[b.i]; let g = groups.find(x => Math.abs(x.a.dot(a)) > 0.97); if (!g) groups.push(g = { a: a.clone(), len: 0, ids: new Set() }); g.len += b.width; g.ids.add(b.i); });
  groups.sort((x, y) => y.len - x.len);
  const names = ['SIDE VIEW - FOLDED', 'SIDE VIEW 2 - FOLDED', 'SIDE VIEW 3 - FOLDED'];
  const sides = groups.slice(0, 3).map((g, i) => {
    const d = g.a.clone(); const vert = Math.abs(d.z) > 0.9;
    // a bend axis standing straight up out of the base only shows the flange edge-on from above: nothing there to check with a caliper
    if (vert) return null;
    return view(d, new THREE.Vector3(0, 0, aZ), names[i], s => g.ids.has(s.bend), null, true, g);
  }).filter(v => v && v.dims && v.dims.length)   // keep only views that carry a flange length the operator can measure
    .filter((v, i, all) => { const k = x => x.dims.map(d => d.text).sort().join('|'); return !all.slice(0, i).some(w => k(w) === k(v)); });   // and drop a view that only repeats the same lengths
  sides.forEach((v, i) => { v.title = i ? names[i] : names[0]; });
  const inFirst = new Set(); sides.forEach(() => {});
  rd.dispose(); geo.dispose();
  return { iso, sides };
}

export function initDrawingTab({ SM, S, $, onFlip, saveCfgKey = 'bearDrawingFields' }) {
  const D = window.Drawing, pane = $('paneDrawing');
  const F = { team: 'FRC 2046', teamName: 'Bear Metal', season: '2027', flip: true };
  try { Object.assign(F, JSON.parse(localStorage.getItem(saveCfgKey) || '{}')); } catch (e) {}
  let dirty = true, cache = null, logo = null, busy = false;
  const save = () => { try { localStorage.setItem(saveCfgKey, JSON.stringify({ team: F.team, teamName: F.teamName, season: F.season, flip: F.flip, flips: F.flips || {} })); } catch (e) {} };
  // which face is the A side is a property of each part: remembered per part name (default: the global choice)
  const pkey = () => String(S.name || '').replace(/\.(stp|step)$/i, '').trim().toLowerCase();
  const curFlip = () => { const f = (F.flips || {})[pkey()]; return f == null ? F.flip !== false : !!f; };
  const setFlip = v => { F.flips = F.flips || {}; F.flips[pkey()] = !!v; save(); dirty = true; if (!pane.hidden) render(); if (onFlip) onFlip(); };

  function loadLogo() {
    return new Promise(res => {
      if (logo) return res(logo);
      const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0); logo = { url: c.toDataURL('image/jpeg', 0.95), w: c.width, h: c.height }; res(logo); };
      im.onerror = () => res(null); im.src = 'logo_bw.jpg';
    });
  }
  const baseName = () => (S.name || 'part').replace(/\.(stp|step)$/i, '');
  function build() {
    const m = S.model; if (!m) return null;
    const gaugeR = {}; (S.steps || []).forEach(st => { const R = st.ev && st.ev.ok && st.ev.best && st.ev.best.R; if (R > 0) m.edges.forEach(e => { if (e.group === st.gid) gaugeR[e.i] = R; }); });
    const data = D.flatData(SM, m, { flipView: curFlip(), gaugeR });
    const fold = folded(SM, D, m, data);
    const mat = SM.matchMaterial(S.cfg, m.t, m);
    const matName = (mat && (mat.name || mat.id)) ? String(mat.name || mat.id) : 'Aluminum 5052';
    const unfoldNote = 'Flat pattern unfolded with a ' + (mat.radius / IN).toFixed(3).replace(/0$/, '') + '" inside radius and K-factor ' + mat.k + (mat.field ? ' (FIRST field element: bend with the 35\u00b0 heavy duty punch).' : '.');
    return { data, fold, matName, unfoldNote };
  }
  let fontsP = null;
  const loadFonts = () => fontsP || (fontsP = Promise.all(['fonts/Xolonium-Regular.ttf', 'fonts/Xolonium-Bold.ttf'].map(u => fetch(u).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null))).then(([r, b]) => { try { D.setXolonium(r, b); } catch (e) { console.warn('font', e); } }));
  async function compose() {
    const b = cache; const lg = await loadLogo(); await loadFonts();
    const opts = { unfoldNote: b.unfoldNote, logo: lg, team: F.team, teamName: F.teamName, season: F.season, material: F.material != null ? F.material : 'Aluminum 5052', thicknessText: 'Thickness: ' + (() => { let s = (S.model.t / IN).toFixed(4); while (s.endsWith('0') && s.split('.')[1].length > 3) s = s.slice(0, -1); return s; })() + ' in', fileName: F.fileName != null ? F.fileName : baseName(), date: new Date().toISOString().slice(0, 10) };
    const sh = D.compose(b.data, b.fold, opts); sh.opts = opts; return sh;
  }
  async function saveFile(name, data) {
    try { const dl = window.claude && await window.claude.use('downloads'); if (dl) { await dl.save({ filename: name, data }); return; } } catch (e) { if (e && e.code === 'declined') return; if (e && e.code !== 'unavailable') { status('Could not save: ' + (e.message || e.code)); return; } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data])); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  const status = t => { const e = $('drwStatus'); if (e) e.textContent = t; };
  async function refresh() {
    if (!S.model || busy) return; busy = true;
    try {
      if (dirty || !cache) { status('Drawing\u2026'); await new Promise(r => setTimeout(r, 20)); cache = build(); dirty = false; }
      const sh = await compose(); cache.sheet = sh;
      const svg = D.toSVG(sh); $('drwSvg').innerHTML = svg.replace(/<svg [^>]*?width="[^"]*" height="[^"]*"/, m => m.replace(/width="[^"]*" height="[^"]*"/, 'width="100%" style="height:auto;display:block"'));
      status('');
    } catch (e) { console.error(e); status('Could not make the drawing: ' + e.message); }
    busy = false;
  }
  function html() {
    if (!S.model) return '<p class="hint">Open a STEP file to make its drawing.</p>';
    const v = (id, label, val) => `<label class="drwf"><span>${label}</span><input id="${id}" value="${String(val).replace(/"/g, '&quot;')}"></label>`;
    return `<div class="drwbar"><button class="btn" id="drwPdf">Download PDF</button><button class="btn" id="drwSvgBtn">Download SVG</button><button class="btn" id="drwDxf" title="Flat pattern at full size, in inches, for the laser / waterjet or CAD">Download DXF</button><button class="btn" id="drwStep" title="The unfolded part as a 3D solid, A side on top">Download flat STEP</button></div>

<p class="hint" id="drwStatus"></p>
<div class="drwprev" id="drwSvg"></div>
<details class="drwdet"><summary>Title block</summary><div class="drwfields">${v('drwTeam', 'Team', F.team)}${v('drwTeamName', 'Name', F.teamName)}${v('drwSeason', 'Season', F.season)}${v('drwMat', 'Material', F.material != null ? F.material : 'Aluminum 5052')}${v('drwFile', 'Drawing name', F.fileName != null ? F.fileName : baseName())}</div></details>`;
  }
  function render() {
    pane.innerHTML = html(); if (!S.model) return;
    const bind = (id, k) => $(id).addEventListener('input', e => { F[k] = e.target.value; save(); clearTimeout(bind.t); bind.t = setTimeout(refresh, 250); });
    bind('drwTeam', 'team'); bind('drwTeamName', 'teamName'); bind('drwSeason', 'season'); bind('drwMat', 'material'); bind('drwFile', 'fileName');
    $('drwPdf').onclick = async () => { await refresh(); await saveFile(($('drwFile') ? $('drwFile').value : baseName()).replace(/[^\w .-]/g, '') + ' flat pattern.pdf', D.toPDF(cache.sheet, { title: baseName() + ' flat pattern' })); };
    $('drwDxf').onclick = async () => { await refresh(); await saveFile(($('drwFile') ? $('drwFile').value : baseName()).replace(/[^\w .-]/g, '') + ' flat pattern.dxf', D.toDXF(cache.data)); };
    $('drwStep').onclick = async () => { await refresh(); const nm = ($('drwFile') ? $('drwFile').value : baseName()).replace(/[^\w .-]/g, ''); await saveFile(nm + ' flat pattern.step', D.toSTEP(cache.data, { t: S.model.t, name: nm + ' flat pattern' })); };
    $('drwSvgBtn').onclick = async () => { await refresh(); await saveFile(($('drwFile') ? $('drwFile').value : baseName()).replace(/[^\w .-]/g, '') + ' flat pattern.svg', D.toSVG(cache.sheet, true)); };
    $('drwSvg').onclick = () => {
      const ov = document.createElement('div'); ov.className = 'drwov'; ov.innerHTML = '<button class="btn drwx">Close</button><div class="drwbig"></div>'; ov.querySelector('.drwbig').innerHTML = D.toSVG(cache.sheet).replace(/width="[^"]*in" height="[^"]*in"/, 'width="100%"');
      ov.querySelector('button').onclick = () => ov.remove(); document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { ov.remove(); document.removeEventListener('keydown', k); } }); document.body.appendChild(ov);
    };
    refresh();
  }
  window.__DRW = () => cache;
  return { flip: curFlip, toggleFlip: () => setFlip(!curFlip()), invalidate() { dirty = true; cache = null; if (!pane.hidden) render(); else pane.innerHTML = ''; }, show() { render(); } };
}
