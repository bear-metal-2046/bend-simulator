/* Bear Metal Bend Trainer: flat-pattern drawing sheet.
 * Drawing.flatData(SM, m)        -> flat outline/holes, bend lines (centre line, width, distance from the edge, leg lengths), all in mm
 * Drawing.compose(data, opts)    -> list of drawing operations on an 11 x 8.5 in sheet (inches, y down)
 * Drawing.toSVG(sheet), Drawing.toPDF(sheet) -> file contents
 */
(function (root) {
  'use strict';
  const IN = 25.4, R2D = 180 / Math.PI, D2R = Math.PI / 180;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const nrm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  /* ---------------- flat pattern geometry ---------------- */
  function rdp(pts, eps) {
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const st = [[0, pts.length - 1]];
    while (st.length) {
      const [a, b] = st.pop(); let md = 0, mi = -1;
      const ax = pts[a][0], ay = pts[a][1], bx = pts[b][0], by = pts[b][1], L = Math.hypot(bx - ax, by - ay) || 1e-9;
      for (let i = a + 1; i < b; i++) { const d = Math.abs((by - ay) * pts[i][0] - (bx - ax) * pts[i][1] + bx * ay - by * ax) / L; if (d > md) { md = d; mi = i; } }
      if (md > eps && mi > 0) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  function flatData(SM, m, opts) {
    opts = opts || {};
    const flipView = opts.flipView !== false;           // look at the flat from the side the "up" bends fold away from (matches the shop's drawings)
    const info = SM.flatInfo(m), pose = info.pose.pos, up = m.up;
    const e1 = nrm(cross(up, Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(up, e1);
    const nV = m.nV, P = new Array(nV), Z = new Float32Array(nV);
    for (let v = 0; v < nV; v++) { const p = [pose[3 * v], pose[3 * v + 1], pose[3 * v + 2]]; P[v] = [dot(p, e1), dot(p, e2)]; Z[v] = dot(p, up); }
    // minimum-area bounding rectangle -> axis aligned, long side horizontal
    let best = null;
    for (let a = 0; a < 90; a += 0.25) {
      const c = Math.cos(a * D2R), s = Math.sin(a * D2R); let x0 = 1e18, x1 = -1e18, y0 = 1e18, y1 = -1e18;
      for (let v = 0; v < nV; v += 3) { const x = P[v][0] * c + P[v][1] * s, y = -P[v][0] * s + P[v][1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const A = (x1 - x0) * (y1 - y0); if (!best || A < best.A - 1e-6) best = { A, w: x1 - x0, h: y1 - y0, a };
    }
    let ang = best.a; if (best.h > best.w) ang += 90;
    const ca = Math.cos(ang * D2R), sa = Math.sin(ang * D2R);
    const rot = p => [p[0] * ca + p[1] * sa, -p[0] * sa + p[1] * ca];
    let X0 = 1e18, X1 = -1e18, Y0 = 1e18, Y1 = -1e18;
    const Q = P.map(p => rot(p)); Q.forEach(q => { if (q[0] < X0) X0 = q[0]; if (q[0] > X1) X1 = q[0]; if (q[1] < Y0) Y0 = q[1]; if (q[1] > Y1) Y1 = q[1]; });
    const W = X1 - X0, H = Y1 - Y0;
    const tf = q => [flipView ? X1 - q[0] : q[0] - X0, q[1] - Y0];                 // final drawing coords (mm), y up
    const F = Q.map(tf);
    const tfDir = d => { const r = [d[0] * ca + d[1] * sa, -d[0] * sa + d[1] * ca]; return [flipView ? -r[0] : r[0], r[1]]; };

    // outline and holes: boundary of the top-face triangles
    const idx = m.mesh.idx, zTop = Math.max(...Array.from(Z.subarray(0, nV)).filter((_, i) => i % 7 === 0)) - 0.02;
    const vp = [], wg = new Map(), eCount = new Map(), WC = 0.1, WT = 0.04;      // weld vertices closer than 0.04 mm
    const vkey = v => {
      const q = F[v], cx = Math.floor(q[0] / WC), cy = Math.floor(q[1] / WC);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const l = wg.get((cx + i) + ',' + (cy + j)); if (l) for (const id of l) if (Math.abs(vp[id][0] - q[0]) < WT && Math.abs(vp[id][1] - q[1]) < WT) return id; }
      const id = vp.length; vp.push(q); const k = cx + ',' + cy; (wg.get(k) || wg.set(k, []).get(k)).push(id); return id;
    };
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      if (Z[a] < zTop || Z[b] < zTop || Z[c] < zTop) continue;
      const ids = [vkey(a), vkey(b), vkey(c)];
      for (let k = 0; k < 3; k++) { const u = ids[k], w = ids[(k + 1) % 3]; if (u === w) continue; const kk = u < w ? u + '|' + w : w + '|' + u; eCount.set(kk, (eCount.get(kk) || 0) + 1); }
    }
    // T-junctions (the tessellation of a bend zone does not line up with its neighbours): split every boundary edge at the boundary vertices lying on it, then cancel the pairs
    const bedges = []; for (const [kk, c] of eCount) if (c === 1) { const [u, w] = kk.split('|').map(Number); bedges.push([u, w]); }
    const cell = 2, grid = new Map(), bverts = new Set(); bedges.forEach(e => { bverts.add(e[0]); bverts.add(e[1]); });
    for (const v of bverts) { const k = Math.floor(vp[v][0] / cell) + ',' + Math.floor(vp[v][1] / cell); (grid.get(k) || grid.set(k, []).get(k)).push(v); }
    const cnt2 = new Map(), addE = (u, w) => { if (u === w) return; const kk = u < w ? u + '|' + w : w + '|' + u; cnt2.set(kk, (cnt2.get(kk) || 0) + 1); };
    for (const [u, w] of bedges) {
      const A = vp[u], B = vp[w], dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy, hits = [];
      const cx0 = Math.floor(Math.min(A[0], B[0]) / cell) - 1, cx1 = Math.floor(Math.max(A[0], B[0]) / cell) + 1, cy0 = Math.floor(Math.min(A[1], B[1]) / cell) - 1, cy1 = Math.floor(Math.max(A[1], B[1]) / cell) + 1;
      if (L2 > 1e-9 && (cx1 - cx0 + 1) * (cy1 - cy0 + 1) < 40000) for (let gx = cx0; gx <= cx1; gx++) for (let gy = cy0; gy <= cy1; gy++) { const lst = grid.get(gx + ',' + gy); if (!lst) continue; for (const v of lst) { if (v === u || v === w) continue; const t = ((vp[v][0] - A[0]) * dx + (vp[v][1] - A[1]) * dy) / L2; if (t <= 0.0005 || t >= 0.9995) continue; const px = A[0] + dx * t - vp[v][0], py = A[1] + dy * t - vp[v][1]; if (px * px + py * py < 0.012 * 0.012) hits.push([t, v]); } }
      hits.sort((a, b) => a[0] - b[0]); let prev = u; for (const h of hits) { addE(prev, h[1]); prev = h[1]; } addE(prev, w);
    }
    const adj = new Map();
    for (const [kk, c] of cnt2) { if (c % 2 !== 1) continue; const [u, w] = kk.split('|').map(Number); (adj.get(u) || adj.set(u, []).get(u)).push(w); (adj.get(w) || adj.set(w, []).get(w)).push(u); }
    const used = new Set(), loops = [];
    for (const s0 of adj.keys()) {
      if (used.has(s0)) continue;
      const lp = [s0]; used.add(s0); let prev = -1, cur = s0;
      for (;;) {
        const nb = adj.get(cur).filter(n => n !== prev && !(n === lp[0] && lp.length < 3));
        let nx = nb.find(n => !used.has(n)); if (nx === undefined) break;
        used.add(nx); lp.push(nx); prev = cur; cur = nx;
      }
      if (lp.length >= 3) loops.push(lp.map(i => vp[i]));
    }
    const area = l => { let a = 0; for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
    loops.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
    const simp = l => {                                   // simplify a closed loop: split at the point farthest from the start
      let fi = 0, fd = -1; l.forEach((p, i) => { const d = Math.hypot(p[0] - l[0][0], p[1] - l[0][1]); if (d > fd) { fd = d; fi = i; } });
      const a = rdp(l.slice(0, fi + 1), 0.03), b = rdp(l.slice(fi).concat([l[0]]), 0.03);
      return a.slice(0, -1).concat(b.slice(0, -1));
    };
    const outline = loops.length ? simp(loops[0]) : [];
    const holes = loops.slice(1).map(simp).filter(l => l.length >= 3);

    // bends
    const T0 = SM.panelTransforms(m, m.edges.map(() => 0));
    const mrotv = (T, v) => [T[0] * v[0] + T[1] * v[1] + T[2] * v[2], T[4] * v[0] + T[5] * v[1] + T[6] * v[2], T[8] * v[0] + T[9] * v[1] + T[10] * v[2]];
    const bends = [];
    const panelOf = v => m.zT[v] === 0 ? m.zI[v] : (m.pieces[m.zI[v]] ? m.pieces[m.zI[v]].panelA : m.root);
    const zoneVerts = new Map(); for (let v = 0; v < nV; v++) if (m.zT[v] === 1) { const e = m.edgeOfPiece.get(m.zI[v]); if (e) (zoneVerts.get(e.i) || zoneVerts.set(e.i, []).get(e.i)).push(v); }
    const childVerts = new Map(); for (let v = 0; v < nV; v++) if (m.zT[v] === 0) (childVerts.get(m.zI[v]) || childVerts.set(m.zI[v], []).get(m.zI[v])).push(v);
    for (const e of m.edges) {
      const zv = zoneVerts.get(e.i); if (!zv || !zv.length) continue;
      let cx = 0, cy = 0; zv.forEach(v => { cx += F[v][0]; cy += F[v][1]; }); cx /= zv.length; cy /= zv.length;
      const a3 = mrotv(T0[e.parent], e.ax), a2 = tfDir([dot(a3, e1), dot(a3, e2)]);
      let d = nrm([a2[0], a2[1], 0]); d = [d[0], d[1]];
      let t0 = 1e18, t1 = -1e18; zv.forEach(v => { const t = (F[v][0] - cx) * d[0] + (F[v][1] - cy) * d[1]; if (t < t0) t0 = t; if (t > t1) t1 = t; });
      let n = [-d[1], d[0]];
      const cv = childVerts.get(e.child) || []; let sm = 0; cv.forEach(v => { sm += (F[v][0] - cx) * n[0] + (F[v][1] - cy) * n[1]; });
      if (cv.length && sm < 0) n = [-n[0], -n[1]];
      // bend line = middle of the bend zone across its width (the brake puts the die centre there), not the average of the mesh
      // points in the zone, which leans toward whichever side has more of them
      { let s0 = 1e18, s1 = -1e18; zv.forEach(v => { const s = (F[v][0] - cx) * n[0] + (F[v][1] - cy) * n[1]; if (s < s0) s0 = s; if (s > s1) s1 = s; }); const mid = (s0 + s1) / 2; cx += n[0] * mid; cy += n[1] * mid; }
      bends.push({ e, i: e.i, group: e.group, dir: e.dir, theta: e.theta * R2D, r: e.piece.r, BA: e.BA, c: [cx, cy], d, n, t0, t1, width: t1 - t0 });
    }
    // distances from the bend centre line to the edge / next bend on each side, within the bend's own axial range
    const sideInfo = (b, sgn) => {
      let far = 0, fp = null;
      for (const q of dense) {
        const rx = q[0] - b.c[0], ry = q[1] - b.c[1], t = rx * b.d[0] + ry * b.d[1];
        if (t < b.t0 + 0.3 || t > b.t1 - 0.3) continue;
        const u = (rx * b.n[0] + ry * b.n[1]) * sgn; if (u > far) { far = u; fp = q; }
      }
      if (fp) { let sx = 0, sy = 0, c = 0; for (const q of dense) { const rx = q[0] - b.c[0], ry = q[1] - b.c[1], t = rx * b.d[0] + ry * b.d[1]; if (t < b.t0 + 0.3 || t > b.t1 - 0.3) continue; if ((rx * b.n[0] + ry * b.n[1]) * sgn > far - 0.05) { sx += q[0]; sy += q[1]; c++; } } const mx0 = sx / c, my0 = sy / c; let bd = 1e18; for (const q of dense) { const rx = q[0] - b.c[0], ry = q[1] - b.c[1], t = rx * b.d[0] + ry * b.d[1]; if (t < b.t0 + 0.3 || t > b.t1 - 0.3) continue; if ((rx * b.n[0] + ry * b.n[1]) * sgn > far - 0.05) { const dd = (q[0] - mx0) ** 2 + (q[1] - my0) ** 2; if (dd < bd) { bd = dd; fp = q; } } } }
      let next = null;
      for (const o of bends) {
        if (o === b || Math.abs(o.d[0] * b.d[0] + o.d[1] * b.d[1]) < 0.995) continue;
        const rx = o.c[0] - b.c[0], ry = o.c[1] - b.c[1], u = (rx * b.n[0] + ry * b.n[1]) * sgn, t = rx * b.d[0] + ry * b.d[1];
        const ov = Math.min(b.t1, t + o.t1) - Math.max(b.t0, t + o.t0);
        if (u > 1e-3 && ov > 1) if (!next || u < next.u) next = { u, b: o };
      }
      return { far, fp, next };
    };
    const dense = [];
    for (let i = 0; i < outline.length; i++) { const p = outline[i], q = outline[(i + 1) % outline.length], n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 0.5)); for (let k = 0; k < n; k++) dense.push([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]); }
    const tn = m.t;
    const setback = (b, outside) => outside ? (b.r + tn) * Math.tan(b.theta * D2R / 2) : b.r * Math.tan(b.theta * D2R / 2);
    bends.forEach(b => {
      b.plus = sideInfo(b, 1); b.minus = sideInfo(b, -1);
      // outside leg lengths (mould line to mould line), the way flanges are dimensioned in CAD
      [['plus', 1], ['minus', -1]].forEach(([k, sg]) => {
        const s = b[k], to = s.next ? s.next.u : s.far; let L = to - b.BA / 2 + setback(b, true);
        if (s.next) { const o = s.next.b; L -= o.BA / 2; L += setback(o, o.dir === b.dir); }
        s.leg = L; s.legToBend = !!s.next;
      });
      b.edgeSide = b.plus.far <= b.minus.far ? 'plus' : 'minus';
      b.edgeDist = b[b.edgeSide].far; b.edgePoint = b[b.edgeSide].fp;
      // the edge the back gauge fingers stop on in the bend plan: the bend line is dimensioned from that edge, because the operator
      // checks the gauge setting against it (found as an edge parallel to the bend line at the planned gauge distance)
      const gR = opts && opts.gaugeR && opts.gaugeR[b.i];
      if (gR != null) { const want = gR; let hit = null;   // flat data is in mm, like the plan
        for (const [side, sgn] of [['plus', 1], ['minus', -1]]) for (let i = 0; i < outline.length; i++) {
          const p0 = outline[i], p1 = outline[(i + 1) % outline.length], dx = p1[0] - p0[0], dy = p1[1] - p0[1], l = Math.hypot(dx, dy); if (l < 0.1) continue;
          if (Math.abs(dx * b.d[1] - dy * b.d[0]) / l > 0.02) continue;
          const v0 = ((p0[0] - b.c[0]) * b.n[0] + (p0[1] - b.c[1]) * b.n[1]) * sgn, v1 = ((p1[0] - b.c[0]) * b.n[0] + (p1[1] - b.c[1]) * b.n[1]) * sgn;
          const av = (v0 + v1) / 2; if (Math.abs(v0 - want) < 0.6 && Math.abs(v1 - want) < 0.6 && (!hit || Math.abs(av - want) < Math.abs(hit.far - want))) hit = { side, far: av, fp: [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2] };   // the closest such edge
        }
        // no straight edge there (rounded tabs): the farthest point of the outline on that side, when it sits at the gauge distance
        if (!hit) for (const side of ['plus', 'minus']) if (b[side].fp && Math.abs(b[side].far - want) < 0.6) { hit = { side, far: b[side].far, fp: b[side].fp }; break; }
        // the stop is the farthest edge on that side: use the very farthest point (a short flat on a rounded tab can sit a hair short of it).
        // A stop on a lower stretch (beside a nub) keeps the straight edge itself.
        if (hit && b[hit.side].fp && b[hit.side].far > hit.far && b[hit.side].far - hit.far < 0.6) { hit.far = b[hit.side].far; hit.fp = b[hit.side].fp; }
        if (hit) { b.gaugeSide = hit.side; b.gaugeFar = hit.far; b.gaugePoint = hit.fp; } }
    });
    return { W, H, t: tn, outline, holes, loops, bends, flipView, F, Z, zTop, view: { ang, X0, X1, Y0, Y1 } };
  }




  /* ---------------- folded views: where to put the flange length labels ---------------- */
  // foldPos = positions of every vertex in the fully folded part (model coordinates). Returns 3D segments (tip -> mould line corner)
  function legSegs(m, data, foldPos) {
    const F = data.F, nV = m.nV, top = [];
    for (let v = 0; v < nV; v++) if (data.Z[v] >= data.zTop) top.push(v);
    const near = (pt, only) => { let bi = -1, bd = 1e18; for (const v of (only || top)) { const d = (F[v][0] - pt[0]) ** 2 + (F[v][1] - pt[1]) ** 2; if (d < bd) { bd = d; bi = v; } } return bi; };
    const P3 = v => [foldPos[3 * v], foldPos[3 * v + 1], foldPos[3 * v + 2]];
    const zoneTop = new Map(); data.bends.forEach(b => zoneTop.set(b.i, top.filter(v => m.zT[v] === 1 && m.edgeOfPiece.get(m.zI[v]) && m.edgeOfPiece.get(m.zI[v]).i === b.i)));
    const segs = [], seen = new Set();
    const nrm3 = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    const panelN = v => { const p = m.zT[v] === 0 ? m.zI[v] : null; return p != null && m.panels[p] ? m.panels[p].n : null; };
    // direction along a flat panel, square to the bend axis, pointing from `from` toward `to`
    const along = (ax, n, from, to) => { let f = nrm3(cross(ax, n)); const dv = sub(to, from); if (dot(f, dv) < 0) f = [-f[0], -f[1], -f[2]]; return f; };
    for (const b of data.bends) {
      const bp = near(b.c, zoneTop.get(b.i).length ? zoneTop.get(b.i) : null), ax = nrm3(b.e.ax);
      for (const k of ['plus', 'minus']) {
        const sd = b[k], len = sd.leg;
        if (sd.next) {
          const id = [b.i, sd.next.b.i].sort().join('-'); if (seen.has(id)) continue; seen.add(id);
          const ob = sd.next.b, op = near(ob.c, zoneTop.get(ob.i).length ? zoneTop.get(ob.i) : null), A = P3(bp), B = P3(op);
          const sh = [b.e.parent, b.e.child].find(p => p === ob.e.parent || p === ob.e.child), n = sh != null && m.panels[sh] ? m.panels[sh].n : nrm3(cross(ax, sub(B, A)));
          const f = along(ax, n, A, B), M = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2];
          segs.push({ a: [M[0] - f[0] * len / 2, M[1] - f[1] * len / 2, M[2] - f[2] * len / 2], b: [M[0] + f[0] * len / 2, M[1] + f[1] * len / 2, M[2] + f[2] * len / 2], len, between: true, bend: b.i });
          continue;
        }
        if (k !== b.edgeSide || !sd.fp) continue;
        const tv = near(sd.fp), T = P3(tv), tp0 = k === 'plus' ? b.e.child : b.e.parent, n = m.panels[tp0] ? m.panels[tp0].n : panelN(tv); if (!n) continue;
        const f = along(ax, n, P3(bp), T);                          // bend -> tip, in the flange plane
        // dimension runs from the flange tip back to the mould line (the outside of the bend), parallel to the flange
        segs.push({ a: T, b: [T[0] - f[0] * len, T[1] - f[1] * len, T[2] - f[2] * len], len, bend: b.i });
      }
    }
    return segs;
  }

  /* ---------------- drawing sheet ---------------- */
  // snap to 0.0001 in first, so two equal lengths that differ only by mesh noise (0.37499 vs 0.37501) round the same way
  const snap = mm => Math.round(mm / IN * 1e4) / 1e4, f2 = mm => snap(mm).toFixed(2), f3 = mm => snap(mm).toFixed(3),
    fW = mm => snap(mm).toFixed(2);   // bend width: 2 places, the way the brake takes it (0.375 -> 0.38)
  const mang = d => 180 - d;
  const angTxt = d => { const a = mang(d), r = Math.round(a); return (Math.abs(a - r) < 0.05 ? r : a.toFixed(1)) + '\u00b0'; };
  const dirTxt = (b, flip) => ((b.dir * (flip ? -1 : 1)) > 0 ? 'UP' : 'DOWN');

  function compose(data, fold, opts) {
    opts = opts || {};
    const ops = [], boxes = [], W = 11, Hh = 8.5, ink = '#000';
    const L = (x1, y1, x2, y2, o) => ops.push(Object.assign({ k: 'line', x1, y1, x2, y2, w: 0.012 }, o));
    const Tx = (x, y, s, o) => ops.push(Object.assign({ k: 'text', x, y, s: String(s), size: 0.12, anchor: 'start', rot: 0, bold: false }, o));
    const Pg = (subs, o) => ops.push(Object.assign({ k: 'path', subs, fill: null, stroke: ink, w: 0.012, closed: true }, o));
    const arrow = (x, y, dx, dy) => { const l = 0.075, wd = 0.022, nx = -dy, ny = dx; Pg([[[x, y], [x + dx * l + nx * wd, y + dy * l + ny * wd], [x + dx * l - nx * wd, y + dy * l - ny * wd]]], { fill: ink, w: 0.002 }); };
    // dimension between two points (inches, y down), pushed out sideways by `off` (inches, along unit vector o)
    // dimension numbers: white backing, and slid along their line until they stop hitting other numbers
    const dtext = (x, y, text, o) => {
      const size = o.size || 0.115, w = twid(text, false) * size, h = size * 0.8, r = (o.rot || 0) * D2R, dx = Math.cos(r), dy = Math.sin(r), nx = Math.sin(r), ny = -Math.cos(r);
      const anc = o.anchor === 'middle' ? 0 : o.anchor === 'end' ? -w / 2 : w / 2;
      const sd = o.slide || [dx, dy];
      let best = null, near = null;   // clear of everything; else clear of other numbers and labels close by (a hole under the white backing is fine)
      const ov = (bb, L2) => L2.some(q => bb[0] < q[2] && bb[2] > q[0] && bb[1] < q[3] && bb[3] > q[1]);
      for (const sh of [0, 0.22, -0.22, 0.44, -0.44, 0.66, -0.66, 0.9, -0.9]) {
        if (near && Math.abs(sh) > 0.3) break;
        const bx = x + sd[0] * sh, by = y + sd[1] * sh, cx = bx + dx * anc + nx * h * 0.45, cy = by + dy * anc + ny * h * 0.45;
        const hx = Math.abs(dx) * w / 2 + Math.abs(nx) * h / 2 + 0.015, hy = Math.abs(dy) * w / 2 + Math.abs(ny) * h / 2 + 0.015, bb = [cx - hx, cy - hy, cx + hx, cy + hy];
        const hitT = ov(bb, boxes), hitH = ov(bb, holeBoxes), cand = { bx, by, cx, cy, bb };
        if (!best) best = cand;
        if (!hitT && !hitH) { best = cand; near = null; break; }
        if (!hitT && !near && Math.abs(sh) <= 0.25) near = cand;
      }
      if (near) best = near;
      if (leaderMode && (ov(best.bb, boxes) || ov(best.bb, holeBoxes))) {
        // no clean spot right at the dimension: put the number in clear space nearby, joined to the dimension by a thin leader
        let far2 = null;
        for (const r of [0.35, 0.55, 0.8, 1.1]) { for (let a = 0; a < 16; a++) { const an = a * Math.PI / 8, cx = x + Math.cos(an) * r, cy = y + Math.sin(an) * r, hx = w / 2 + 0.03, hy = h / 2 + 0.03, bb = [cx - hx, cy - hy, cx + hx, cy + hy];
          if (ov(bb, boxes) || ov(bb, holeBoxes) || dimSegs.some(sg2 => segBoxF(sg2[0], sg2[1], bb)) || [[bb[0], bb[1]], [bb[2], bb[3]], [cx, cy], [bb[0], bb[3]], [bb[2], bb[1]]].some(q => insideS(q))) continue;
          far2 = { cx, cy, bb }; break; } if (far2) break; }
        if (far2) {
          const ex = Math.max(far2.bb[0], Math.min(x, far2.bb[2])), ey = Math.max(far2.bb[1], Math.min(y, far2.bb[3]));
          L(x, y, ex, ey, { w: 0.006 });
          Pg([[[far2.bb[0], far2.bb[1]], [far2.bb[2], far2.bb[1]], [far2.bb[2], far2.bb[3]], [far2.bb[0], far2.bb[3]]]], { fill: '#ffffff', stroke: null, w: 0 });
          boxes.push(far2.bb); Tx(far2.cx, far2.cy + h * 0.45, text, Object.assign({}, o, { size, rot: 0, anchor: 'middle' })); return;
        }
      }
      const hw = w / 2 + 0.02, hh = h / 2 + 0.02, c = (a, b2) => [best.cx + dx * a + nx * b2, best.cy + dy * a + ny * b2];
      Pg([[c(-hw, -hh), c(hw, -hh), c(hw, hh), c(-hw, hh)]], { fill: '#ffffff', stroke: null, w: 0 });
      boxes.push(best.bb);
      Tx(best.bx, best.by, text, Object.assign({}, o, { size }));
    };
    const seenDim = new Set(), dimSegs = [], leadSegs = [], holeBoxes = []; let leaderMode = false, segBoxF = () => false, insideS = () => false;
    const dim = (p1, p2, o, off, text, d2, noExt) => {
      { const key = text + '|' + [p1, p2].map(q => q.map(v => Math.round(v * 40)).join(',')).sort().join('|') + '|' + Math.round(off * 40); if (seenDim.has(key)) return; seenDim.add(key); }
      const a = [p1[0] + o[0] * off, p1[1] + o[1] * off], b = [p2[0] + o[0] * off, p2[1] + o[1] * off];
      if (Math.abs(off) > 0.02 && !noExt) { const sg = Math.sign(off); L(p1[0] + o[0] * 0.04 * sg, p1[1] + o[1] * 0.04 * sg, a[0] + o[0] * 0.05 * sg, a[1] + o[1] * 0.05 * sg, { w: 0.006 }); L(p2[0] + o[0] * 0.04 * sg, p2[1] + o[1] * 0.04 * sg, b[0] + o[0] * 0.05 * sg, b[1] + o[1] * 0.05 * sg, { w: 0.006 }); }
      L(a[0], a[1], b[0], b[1], { w: 0.007 }); dimSegs.push([a, b]); if (Math.abs(off) > 0.02 && !noExt) { dimSegs.push([p1, a]); dimSegs.push([p2, b]); }
      const dx = b[0] - a[0], dy = b[1] - a[1], ln = Math.hypot(dx, dy) || 1, ux = dx / ln, uy = dy / ln;
      arrow(a[0], a[1], ux, uy); arrow(b[0], b[1], -ux, -uy);
      if (ln < 0.42) {                                                 // short: the number goes beside the dimension, horizontal
        let t = Math.abs(off) > 0.02 ? [o[0] * Math.sign(off), o[1] * Math.sign(off)] : [-uy, ux];
        if (Math.abs(off) <= 0.02 && (t[0] < -1e-6 || (Math.abs(t[0]) < 1e-6 && t[1] > 0))) t = [-t[0], -t[1]];
        const mx2 = (a[0] + b[0]) / 2 + t[0] * 0.07, my2 = (a[1] + b[1]) / 2 + t[1] * 0.07;
        dtext(mx2, my2 + (Math.abs(t[0]) > 0.4 ? 0.04 : (t[1] < 0 ? -0.01 : 0.11)), text, { size: 0.115, anchor: t[0] > 0.4 ? 'start' : t[0] < -0.4 ? 'end' : 'middle', slide: [-uy, ux] });
        return;
      }
      let ang = Math.atan2(dy, dx) * R2D; if (ang > 90) ang -= 180; if (ang <= -90) ang += 180;
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, c = Math.cos((ang - 90) * D2R), s = Math.sin((ang - 90) * D2R);
      { // number goes on the outside of the dimension line (away from the part) when the dimension is pushed out
        const up = [Math.sin(ang * D2R), -Math.cos(ang * D2R)]; let side = up;
        if (Math.abs(off) > 0.02) side = [o[0] * Math.sign(off), o[1] * Math.sign(off)];
        const sd2 = up[0] * side[0] + up[1] * side[1] >= 0 ? 0.04 : -(0.04 + 0.1);
        const sn = Math.hypot(side[0], side[1]) || 1, uu = up[0] * side[0] / sn + up[1] * side[1] / sn >= 0 ? up : [-up[0], -up[1]];
        dtext(mx + uu[0] * Math.abs(sd2) * (sd2 >= 0 ? 1 : 1), my + uu[1] * Math.abs(sd2), text, { anchor: 'middle', rot: ang, size: 0.115 });
      }
    };

    // frame, zones
    L(0.25, 0.25, 10.75, 0.25, { w: 0.02 }); L(10.75, 0.25, 10.75, 8.25, { w: 0.02 }); L(10.75, 8.25, 0.25, 8.25, { w: 0.02 }); L(0.25, 8.25, 0.25, 0.25, { w: 0.02 });
    L(0.4, 0.4, 10.6, 0.4, { w: 0.008 }); L(10.6, 0.4, 10.6, 8.1, { w: 0.008 }); L(10.6, 8.1, 0.4, 8.1, { w: 0.008 }); L(0.4, 8.1, 0.4, 0.4, { w: 0.008 });
    for (let i = 1; i <= 8; i++) { const x = 0.25 + (10.5 / 8) * (i - 0.5); Tx(x, 0.35, i, { anchor: 'middle', size: 0.09 }); Tx(x, 8.2, i, { anchor: 'middle', size: 0.09 }); if (i < 8) { const xx = 0.25 + (10.5 / 8) * i; L(xx, 0.25, xx, 0.4, { w: 0.006 }); L(xx, 8.1, xx, 8.25, { w: 0.006 }); } }
    ['A', 'B', 'C', 'D'].forEach((c, i) => { const y = 0.25 + (8 / 4) * (i + 0.5); Tx(0.325, y + 0.03, c, { anchor: 'middle', size: 0.09 }); Tx(10.675, y + 0.03, c, { anchor: 'middle', size: 0.09 }); if (i < 3) { const yy = 0.25 + 2 * (i + 1); L(0.25, yy, 0.4, yy, { w: 0.006 }); L(10.6, yy, 10.75, yy, { w: 0.006 }); } });

    // title block
    const tb = 7.3, tbH = 0.8;
    L(0.4, tb, 10.6, tb, { w: 0.02 });
    [1.4, 4.2, 7.3].forEach(x => L(x, tb, x, 8.1, { w: 0.012 }));
    L(7.3, tb + 0.4, 10.6, tb + 0.4, { w: 0.008 });
    if (opts.logo) { const lw = opts.logo.w / opts.logo.h; let h = 0.68, w = h * lw; if (w > 0.88) { w = 0.88; h = w / lw; } ops.push({ k: 'img', x: 0.9 - w / 2, y: tb + 0.4 - h / 2, w, h, img: opts.logo }); }
    const tbx = opts.team || 'FRC 2046', tby = opts.teamName || 'Bear Metal', tbs = opts.season || '';
    const XF = xol.reg || xol.bold ? 'xol' : undefined;
    { const rows = [tbx, tby, tbs].filter(Boolean), ys = rows.length === 3 ? [0.26, 0.5, 0.73] : rows.length === 2 ? [0.34, 0.62] : [0.47]; rows.forEach((r, i) => Tx(2.8, tb + ys[i], r, { size: i ? 0.17 : 0.2, anchor: 'middle', font: XF })); }
    Tx(4.35, tb + 0.2, 'Material:', { size: 0.12, font: XF }); Tx(4.35, tb + 0.47, opts.material || '', { size: 0.18, font: XF }); Tx(4.35, tb + 0.72, opts.thicknessText || '', { size: 0.12, font: XF });
    Tx(7.4, tb + 0.17, 'FLAT PATTERN - BEND DRAWING', { size: 0.1, font: XF }); { const fn = opts.fileName || ''; let fs = 0.22; while (fs > 0.1 && twid(fn, false, XF) * fs > 3.15) fs -= 0.01; Tx(7.4, tb + 0.64, fn, { size: fs, font: XF }); }
    Tx(7.4, tb + 0.34, (opts.date || '') + (opts.scaleText ? '    ' + opts.scaleText : ''), { size: 0.09, font: XF });
    Tx(10.55, tb + 0.34, 'SHEET 1 OF 1', { size: 0.09, anchor: 'end', font: XF });
    const generalNoteAt = 7.22;
    Tx(0.5, 7.22, 'Angles are the included angle set on the press brake (flat = 180\u00b0). Bend line = centre of the bend. Dimensions in inches.' + (opts.unfoldNote ? ' ' + opts.unfoldNote : ''), { size: 0.085 });

    // ---- flat front view
    const fb = { x0: 0.5, x1: 6.95, y0: 0.55, y1: 5.5 };
    const mx = 0.95, my = 0.8;                                    // room for dimensions around the part
    const sc = Math.min((fb.x1 - fb.x0 - 2 * mx) / (data.W / IN), (fb.y1 - fb.y0 - 2 * my) / (data.H / IN), 1.5);
    const k = sc / IN;                                              // inches per mm on the sheet
    const ox = (fb.x0 + fb.x1) / 2 - data.W * k / 2, oy = (fb.y0 + fb.y1) / 2 - data.H * k / 2 + 0.05;
    const X = p => [ox + p[0] * k, oy + (data.H - p[1]) * k];
    const outPoly = data.outline.map(X);
    Pg([outPoly].concat(data.holes.map(h => h.map(X))), { fill: '#f6f6f6', rule: 'evenodd', w: 0.016 });
    const dirI = d => [d[0], -d[1]];                                 // direction in sheet space
    const inPoly = (pt, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b2 = poly[j]; if ((a[1] > pt[1]) !== (b2[1] > pt[1]) && pt[0] < (b2[0] - a[0]) * (pt[1] - a[1]) / (b2[1] - a[1]) + a[0]) c = !c; } return c; };
    const nearOutline = (pt) => { for (const q of dense2) if (Math.abs(q[0] - pt[0]) < 3.2 / k * 0.1 + 1 && Math.abs(q[1] - pt[1]) < 3.2 / k * 0.1 + 1) return true; return false; };
    const dense2 = []; for (let i = 0; i < data.outline.length; i++) { const p0 = data.outline[i], q = data.outline[(i + 1) % data.outline.length], nn = Math.max(1, Math.ceil(Math.hypot(q[0] - p0[0], q[1] - p0[1]) / 1.5)); for (let j = 0; j < nn; j++) dense2.push([p0[0] + (q[0] - p0[0]) * j / nn, p0[1] + (q[1] - p0[1]) * j / nn]); }
    const inside = pt => inPoly(pt, data.outline);
    const lab = [];
    const boxFor = (q, txt, hz, c0) => { const w = txt.length * 0.088 + 0.05; if (hz) { const right = q[0] >= c0[0]; return right ? [q[0], q[1] - 0.1, q[0] + w, q[1] + 0.07] : [q[0] - w, q[1] - 0.1, q[0], q[1] + 0.07]; } const up2 = q[1] <= c0[1]; return up2 ? [q[0] - w / 2, q[1] - 0.17, q[0] + w / 2, q[1]] : [q[0] - w / 2, q[1], q[0] + w / 2, q[1] + 0.17]; };
    const hit = (b1) => boxes.some(b2 => b1[0] < b2[2] && b1[2] > b2[0] && b1[1] < b2[3] && b1[3] > b2[1]);
    const Xi = q => [(q[0] - ox) / k, data.H - (q[1] - oy) / k];
    const boxClear = bb => { const pts = [[bb[0], bb[1]], [bb[2], bb[1]], [bb[0], bb[3]], [bb[2], bb[3]], [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2], [(bb[0] + bb[2]) / 2, bb[1]], [(bb[0] + bb[2]) / 2, bb[3]]].map(Xi); if (pts.some(p => inside(p))) return false; const f0 = Xi([bb[0] - 0.03, bb[3] + 0.03]), f1 = Xi([bb[2] + 0.03, bb[1] - 0.03]); return !dense2.some(q => q[0] > f0[0] && q[0] < f1[0] && q[1] > f0[1] && q[1] < f1[1]) && bb[0] > 0.5 && bb[2] < 6.95 && bb[1] > 0.5 && bb[3] < 5.42; };
    // holes count as occupied space for dimension numbers and labels
    data.holes.forEach(h => { let a = 1e9, b2 = 1e9, c = -1e9, d = -1e9; h.forEach(q => { const S2 = X(q); a = Math.min(a, S2[0]); b2 = Math.min(b2, S2[1]); c = Math.max(c, S2[0]); d = Math.max(d, S2[1]); }); if (c - a < 0.6 && d - b2 < 0.6) holeBoxes.push([a - 0.01, b2 - 0.01, c + 0.01, d + 0.01]); });
    // geometry helpers for keeping dimensions and leaders apart
    const segX = (p, q, r, t) => { const d = (a, b2, c) => (b2[0] - a[0]) * (c[1] - a[1]) - (b2[1] - a[1]) * (c[0] - a[0]); const d1 = d(r, t, p), d2 = d(r, t, q), d3 = d(p, q, r), d4 = d(p, q, t); return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0)); };
    const segBox = (p, q, bb) => { if (Math.max(p[0], q[0]) < bb[0] || Math.min(p[0], q[0]) > bb[2] || Math.max(p[1], q[1]) < bb[1] || Math.min(p[1], q[1]) > bb[3]) return false;
      for (let i = 0; i <= 16; i++) { const x = p[0] + (q[0] - p[0]) * i / 16, y = p[1] + (q[1] - p[1]) * i / 16; if (x > bb[0] && x < bb[2] && y > bb[1] && y < bb[3]) return true; } return false; };
    segBoxF = segBox; insideS = q => inside(Xi(q));
    const segHits = (p, q) => dimSegs.filter(sg2 => segX(p, q, sg2[0], sg2[1])).length + boxes.filter(bb => segBox(p, q, bb)).length;
    const segNear = (p, q, r, t) => { // two dimension lines running on top of each other
      const dd = (a, b2, c) => { const dx = c[0] - b2[0], dy = c[1] - b2[1], L2 = dx * dx + dy * dy || 1, tt = Math.max(0, Math.min(1, ((a[0] - b2[0]) * dx + (a[1] - b2[1]) * dy) / L2)); return Math.hypot(b2[0] + dx * tt - a[0], b2[1] + dy * tt - a[1]); };
      return Math.min(dd(p, r, t), dd(q, r, t), dd(r, p, q), dd(t, p, q)) < 0.12; };
    // first offset (from `off`, stepping outward) where this dimension line crosses no other dimension, number or leader and stays off the part
    const laneOff = (p1, p2, o, off) => {
      for (let st = 0; st < 7; st++) {
        const of = off + st * 0.24, a = [p1[0] + o[0] * of, p1[1] + o[1] * of], b2 = [p2[0] + o[0] * of, p2[1] + o[1] * of];
        let bad = false; for (let i = 0; i <= 12 && !bad; i++) { const q = [a[0] + (b2[0] - a[0]) * i / 12, a[1] + (b2[1] - a[1]) * i / 12]; if (inside(Xi(q))) bad = true; }
        if (bad) continue;
        if (a[0] < 0.5 || b2[0] < 0.5 || a[0] > 6.95 || b2[0] > 6.95 || a[1] < 0.5 || b2[1] < 0.5 || a[1] > 5.45 || b2[1] > 5.45) return null;
        if (dimSegs.some(sg2 => segX(a, b2, sg2[0], sg2[1]) || segNear(a, b2, sg2[0], sg2[1])) || boxes.some(bb => segBox(a, b2, bb))) continue;
        return of;
      }
      return null;
    };
    const widthSeen = new Set();                                   // parallel bends with the same width and span: dimension the width once
    const holeDense = []; data.holes.forEach(h => { for (let i = 0; i < h.length; i++) { const p0 = h[i], q = h[(i + 1) % h.length], nn = Math.max(1, Math.ceil(Math.hypot(q[0] - p0[0], q[1] - p0[1]) / 1.2)); for (let j = 0; j < nn; j++) holeDense.push([p0[0] + (q[0] - p0[0]) * j / nn, p0[1] + (q[1] - p0[1]) * j / nn]); } });
    // bends on one bend line that are formed together (same planner group), all the same way and the same distance from the edge,
    // are labelled and dimensioned once ("4X ...") and explained in a note, instead of repeating the same callout on every flange
    const notes = [];
    { const byG = new Map(); data.bends.forEach(b => { b._merged = false; b._count = 0; b._note = 0; if (b.group != null) (byG.get(b.group) || byG.set(b.group, []).get(b.group)).push(b); });
      byG.forEach(L2 => { if (L2.length < 2) return; const lf = b => b.gaugeFar != null ? b.gaugeFar : (b.edgePoint && b[b.edgeSide] ? b[b.edgeSide].far : null), b0 = L2[0], far0 = lf(b0);
        const same = L2.every(b => dirTxt(b, data.flipView) === dirTxt(b0, data.flipView) && Math.abs(b.theta - b0.theta) < 0.5 && (far0 == null ? lf(b) == null : (lf(b) != null && Math.abs(lf(b) - far0) < 0.13)));
        if (!same) return;
        const rep = L2.slice().sort((a, c) => (a.c[0] + a.d[0] * a.t0) - (c.c[0] + c.d[0] * c.t0) || (a.c[1] - c.c[1]))[0];
        L2.forEach(b => { b._merged = b !== rep; }); rep._count = L2.length; rep._note = notes.length + 1;
        // where the line is, as the reader sees the front view
        const S0 = X([rep.c[0] + rep.d[0] * (rep.t0 + rep.t1) / 2, rep.c[1] + rep.d[1] * (rep.t0 + rep.t1) / 2]), Cn = X([data.W / 2, data.H / 2]), dS0 = dirI(rep.d);
        const where = Math.abs(dS0[0]) > 0.7 ? (S0[1] < Cn[1] ? 'TOP' : 'BOTTOM') : (S0[0] < Cn[0] ? 'LEFT' : 'RIGHT');
        const words = ['', '', 'BOTH', 'ALL THREE', 'ALL FOUR', 'ALL FIVE', 'ALL SIX', 'ALL SEVEN', 'ALL EIGHT'];
        notes.push(L2.length + 'X ' + dirTxt(b0, data.flipView) + ' ' + angTxt(b0.theta) + ' ON THE ' + where + ' BEND LINE: ' + (words[L2.length] || 'ALL ' + L2.length) + ' FLANGES ARE BENT TOGETHER IN ONE STROKE' + (far0 != null ? ', ' + f3(far0) + ' FROM THE EDGE' : '') + '. TOTAL BEND WIDTH ' + fW(L2.reduce((a, b) => a + b.width, 0)) + '. SHOWN ONCE.');
      }); }
    data.bends.forEach(b => {
      const sg = b.edgeSide === 'plus' ? 1 : -1, nOut = dirI([b.n[0] * sg, b.n[1] * sg]);
      // width of the bent flange (= bend line length)
      const e0 = X([b.c[0] + b.d[0] * b.t0, b.c[1] + b.d[1] * b.t0]), e1 = X([b.c[0] + b.d[0] * b.t1, b.c[1] + b.d[1] * b.t1]);
      const off = (b[b.edgeSide].far * k) + 0.42;
      { const dS0 = dirI(b.d), pa0 = e0[0] * dS0[0] + e0[1] * dS0[1], pb0 = e1[0] * dS0[0] + e1[1] * dS0[1], wk = f2(b.width) + '|' + Math.round(Math.abs(dS0[0]) * 10) + '|' + [pa0, pb0].map(v => Math.round(Math.abs(v) * 20)).sort().join(',');
        if (!widthSeen.has(wk)) { widthSeen.add(wk); const o2 = laneOff(e0, e1, nOut, off); dim(e0, e1, nOut, o2 == null ? off : o2, fW(b.width), 0); } }
      // bend line location, measured from the free edge (or to the next bend line); from the back gauge edge when the plan gives it
      const lsg = (b.gaugeSide || b.edgeSide) === 'plus' ? 1 : -1;
      const w0 = b.t1 - b.t0, mid = (b.t0 + b.t1) / 2, thr = 0.07 / k;
      const segScore = (A, B) => { let sc = 0; const dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy || 1; for (const q of holeDense) { let t = ((q[0] - A[0]) * dx + (q[1] - A[1]) * dy) / L2; t = Math.max(0, Math.min(1, t)); if (Math.hypot(A[0] + dx * t - q[0], A[1] + dy * t - q[1]) < thr) sc++; } return sc; };
      let ttE = null;
      if ((b.gaugePoint || b.edgePoint) && !b._merged) {
        const ua = q => (q[0] - b.c[0]) * b.d[0] + (q[1] - b.c[1]) * b.d[1], un = q => ((q[0] - b.c[0]) * b.n[0] + (q[1] - b.c[1]) * b.n[1]) * lsg;
        // the free edge: the straight edge parallel to the bend line that runs along most of it (not a corner of some other tab)
        let far = b.gaugeFar != null ? b.gaugeFar : b[b.edgeSide].far; if (b.gaugeFar == null) { const cov = new Map(), ol = data.outline;
          for (let i = 0; i < ol.length; i++) { const p0 = ol[i], p1 = ol[(i + 1) % ol.length], dx = p1[0] - p0[0], dy = p1[1] - p0[1], l = Math.hypot(dx, dy); if (l < 1) continue;
            if (Math.abs(dx * b.d[1] - dy * b.d[0]) / l > 0.02) continue; const v0 = un(p0), v1 = un(p1); if (v0 < 0.5 || Math.abs(v0 - v1) > 0.05) continue;
            const a0 = Math.max(b.t0, Math.min(ua(p0), ua(p1))), a1 = Math.min(b.t1, Math.max(ua(p0), ua(p1))); if (a1 - a0 < 0.5) continue;
            const key = Math.round(v0 * 10); cov.set(key, (cov.get(key) || 0) + (a1 - a0)); }
          let bk = null, bv = 0; cov.forEach((v, key) => { if (v > bv + 1e-6) { bv = v; bk = key; } });
          if (bk != null && bv > 0.25 * w0) { const vals = []; for (let i = 0; i < ol.length; i++) { const v = un(ol[i]); if (Math.abs(v * 10 - bk) <= 0.6) vals.push(v); } if (vals.length) { const av = vals.reduce((a, c) => a + c, 0) / vals.length; if (Math.abs(av - far) > 0.1) far = av; } } }
        // where along the bend line that edge really is
        const tts = []; for (let i = 0; i <= 48; i++) { const tt = b.t0 + w0 * i / 48; if (dense2.some(q => Math.abs(ua(q) - tt) < 1.5 && Math.abs(un(q) - far) < 0.1)) tts.push(tt); }
        // preferred: outside the part, beyond the end of the bend line, with extension lines off the bend line and the edge corner
        let done = false;
        if (tts.length) {
          const cands = [];
          for (const s2 of [1, -1]) {
            const ttS = s2 > 0 ? Math.max(...tts) : Math.min(...tts);
            const A = [b.c[0] + b.d[0] * ttS, b.c[1] + b.d[1] * ttS], B = [A[0] + b.n[0] * lsg * far, A[1] + b.n[1] * lsg * far];
            // the part's reach in this direction within the band between the bend line and the edge
            let ext = s2 * ttS; for (const q of dense2) { const v = un(q); if (v > -0.5 && v < far + 0.5) ext = Math.max(ext, s2 * ua(q)); }
            const offIn = (ext - s2 * ttS) * k + 0.3;
            // the extension line from the edge corner must run in the clear (not back across the part)
            let clear = true; for (let j = 1; j <= 24 && clear; j++) { const dq = s2 * (j / 24) * (offIn / k);
              const q = [B[0] + b.n[0] * lsg * 0.6 + b.d[0] * dq, B[1] + b.n[1] * lsg * 0.6 + b.d[1] * dq]; if (inside(q)) clear = false;
              const tq = ttS + dq; if (s2 * tq > s2 * (s2 > 0 ? b.t1 : b.t0) + 1) { const q1 = [b.c[0] + b.d[0] * tq + b.n[0] * 0.6, b.c[1] + b.d[1] * tq + b.n[1] * 0.6], q2 = [b.c[0] + b.d[0] * tq - b.n[0] * 0.6, b.c[1] + b.d[1] * tq - b.n[1] * 0.6]; if (inside(q1) || inside(q2)) clear = false; } }
            if (clear) cands.push({ A, B, ttS, s2, offIn });
          }
          cands.sort((p, q) => p.offIn - q.offIn);
          for (const c of cands) {
            const o = dirI([b.d[0] * c.s2, b.d[1] * c.s2]), off = laneOff(X(c.A), X(c.B), o, c.offIn);
            if (off == null) continue;
            if (typeof window !== 'undefined' && window.__dimDbg) console.log('OUT', b.i, f3(far), c.s2, off.toFixed(2));
            ttE = c.ttS; dim(X(c.A), X(c.B), o, off, (b._count ? b._count + 'X ' : '') + f3(far), 1); done = true; break;
          }
        }
        if (!done) {   // fallback: across the part, along the clearest line between the bend line and the edge
          let best = null;
          for (let i = 2; i <= 46; i++) {
            const tt = b.t0 + w0 * i / 48, ok = dense2.some(q => Math.abs(ua(q) - tt) < 1.5 && Math.abs(un(q) - far) < 0.1); if (!ok) continue;
            const A = [b.c[0] + b.d[0] * tt, b.c[1] + b.d[1] * tt], B = [A[0] + b.n[0] * lsg * far, A[1] + b.n[1] * lsg * far], endD = Math.min(tt - b.t0, b.t1 - tt) * k;
            const SA = X(A), SB = X(B), ux = SB[0] - SA[0], uy = SB[1] - SA[1], ul = Math.hypot(ux, uy) || 1, tw2 = twid(f3(far), false) * 0.115 / 2 + 0.03, mc = [(SA[0] + SB[0]) / 2, (SA[1] + SB[1]) / 2];
            const tbox = sd => { const cx = mc[0] - uy / ul * 0.09 * sd, cy = mc[1] + ux / ul * 0.09 * sd, hx = Math.abs(ux / ul) * tw2 + Math.abs(uy / ul) * 0.08, hy = Math.abs(uy / ul) * tw2 + Math.abs(ux / ul) * 0.08; return [cx - hx, cy - hy, cx + hx, cy + hy]; };
            const textBad = [1, -1].every(sd => { const bb = tbox(sd); return hit(bb) || holeBoxes.some(q => bb[0] < q[2] && bb[2] > q[0] && bb[1] < q[3] && bb[3] > q[1]); });
            const sc = segScore(A, B) * 2 + Math.abs(tt - mid) / (w0 || 1) * 2 + segHits(SA, SB) * 6 + (endD < 0.7 ? 3 : 0) + (textBad ? 4 : 0);
            if (!best || sc < best.sc) best = { sc, A, B, tt };
          }
          if (!best) { const A = [(b.gaugePoint || b.edgePoint)[0] - b.n[0] * lsg * far, (b.gaugePoint || b.edgePoint)[1] - b.n[1] * lsg * far]; best = { A, B: (b.gaugePoint || b.edgePoint), tt: ua(A) }; }
          if (typeof window !== 'undefined' && window.__dimDbg) console.log('IN', b.i, f3(far), JSON.stringify(best && best.sc), tts.length, best && segScore(best.A, best.B), best && segHits(X(best.A), X(best.B)), best && ((best.tt - b.t0) / w0).toFixed(2));
          ttE = best.tt; leaderMode = true; dim(X(best.B), X(best.A), dirI(b.d), 0, (b._count ? b._count + 'X ' : '') + f3(far), 1); leaderMode = false;
        }
      }
      // other side: to the next bend line when there is one
      const ot = b.edgeSide === 'plus' ? 'minus' : 'plus', os = b[ot];
      if (false && os.next && (b.i < os.next.b.i)) {   // bend-to-bend distance: not needed at the brake (the back gauge X sets it)
        const so = ot === 'plus' ? 1 : -1; let best = null;
        for (let i = 1; i <= 11; i++) {
          const tt = b.t0 + w0 * i / 12, A = [b.c[0] + b.d[0] * tt, b.c[1] + b.d[1] * tt], B = [A[0] + b.n[0] * so * os.next.u, A[1] + b.n[1] * so * os.next.u];
          const sc = segScore(A, B) + (ttE != null && Math.abs(tt - ttE) < 0.5 / k ? 3 : 0) + Math.abs(tt - mid) / (w0 || 1) * 0.5;
          if (!best || sc < best.sc) best = { sc, A, B };
        }
        dim(X(best.A), X(best.B), dirI(b.d), 0, f3(os.next.u), 1);
      }
    });
    // flanges on one bend line bent together in one stroke: the brake wants the total bent width, so add it up for the operator
    { const byG = new Map(); data.bends.forEach(b => { if (b.group != null) (byG.get(b.group) || byG.set(b.group, []).get(b.group)).push(b); });
      byG.forEach(L2 => { if (L2.length < 2) return;
        const tot = L2.reduce((a, b) => a + b.width, 0), b0 = L2[0], dS0 = dirI(b0.d), sg0 = b0.edgeSide === 'plus' ? 1 : -1, nO = dirI([b0.n[0] * sg0, b0.n[1] * sg0]);
        const ends = []; L2.forEach(b => { ends.push(X([b.c[0] + b.d[0] * b.t0, b.c[1] + b.d[1] * b.t0]), X([b.c[0] + b.d[0] * b.t1, b.c[1] + b.d[1] * b.t1])); });
        const pr = q => q[0] * dS0[0] + q[1] * dS0[1]; ends.sort((p, q) => pr(p) - pr(q));
        // both ends on one line square to the flanges, at the outermost point the flanges reach
        const on = q => q[0] * nO[0] + q[1] * nO[1], base = Math.max(...ends.map(on)), lift = q => { const d = base - on(q); return [q[0] + nO[0] * d, q[1] + nO[1] * d]; };
        const P1 = lift(ends[0]), P2 = lift(ends[ends.length - 1]), far = Math.max(...L2.map(b => b[b.edgeSide].far)) * k;
        const txt = 'TOTAL BEND WIDTH ' + fW(tot), tw = twid(txt, true) * 0.115;
        let ang = Math.atan2(P2[1] - P1[1], P2[0] - P1[0]) * R2D; if (ang > 90) ang -= 180; if (ang <= -90) ang += 180;
        const c = Math.cos(ang * D2R), sn = Math.sin(ang * D2R), hw = tw / 2 + 0.05, hh = 0.09;
        // first lane past the width dimensions where the whole box is on the sheet and clear of the part, numbers and dimension lines
        let pick = null;
        for (let st = 0; st < 10 && !pick; st++) {
          const of = far + 0.42 + 0.22 + st * 0.2, mx = (P1[0] + P2[0]) / 2 + nO[0] * of, my = (P1[1] + P2[1]) / 2 + nO[1] * of;
          const cr = (u, v) => [mx + c * u - sn * v, my + sn * u + c * v], xs = [cr(-hw, -hh), cr(hw, -hh), cr(hw, hh), cr(-hw, hh)];
          const bb = [Math.min(...xs.map(q => q[0])), Math.min(...xs.map(q => q[1])), Math.max(...xs.map(q => q[0])), Math.max(...xs.map(q => q[1]))];
          if (bb[0] < 0.45 || bb[1] < 0.45 || bb[2] > 7.0 || bb[3] > 5.45) continue;
          if (boxes.some(q => bb[0] < q[2] && bb[2] > q[0] && bb[1] < q[3] && bb[3] > q[1])) continue;
          if (dimSegs.some(sg2 => segBox(sg2[0], sg2[1], bb))) continue;
          let hitPart = false; for (let u = 0; u <= 8 && !hitPart; u++) for (let v = 0; v <= 2 && !hitPart; v++) if (inside(Xi([bb[0] + (bb[2] - bb[0]) * u / 8, bb[1] + (bb[3] - bb[1]) * v / 2]))) hitPart = true;
          if (hitPart) continue;
          pick = { mx, my, xs, bb };
        }
        if (!pick) return;   // no room: the total is still in the note
        Pg([pick.xs], { w: 0.01, fill: '#ffffff' });
        Tx(pick.mx - sn * 0.04, pick.my + c * 0.04, txt, { anchor: 'middle', size: 0.115, bold: true, rot: ang });
        boxes.push(pick.bb);
      }); }
    const bendSegs = data.bends.map(b => [X([b.c[0] + b.d[0] * b.t0, b.c[1] + b.d[1] * b.t0]), X([b.c[0] + b.d[0] * b.t1, b.c[1] + b.d[1] * b.t1]), b]);
    data.bends.forEach(b => {
      const txt0 = (b._count ? b._count + 'X ' : '') + dirTxt(b, data.flipView) + ' ' + angTxt(b.theta) + (b._note ? ' (NOTE ' + b._note + ')' : ''), tw = twid(txt0, true) * 0.13;
      const pt = (t, off) => [b.c[0] + b.d[0] * (t + off), b.c[1] + b.d[1] * (t + off)];
      const a = X(pt(b.t0, -0.22 / k)), z = X(pt(b.t1, 0.22 / k));
      L(a[0], a[1], z[0], z[1], { w: 0.011, dash: [0.14, 0.04, 0.02, 0.04] });
      if (b._merged) return;   // labelled once on the first flange of its bend line (see the note)
      // label with a leader arrow pointing at the bend line, set off in clear space near one end of the line
      const dS = dirI(b.d), pS = [-dS[1], dS[0]], inset = Math.min(0.35 / k, (b.t1 - b.t0) * 0.3);
      let best = null;
      // candidates: off either end of the bend line, or straight out to the side from a point along it; score = short leader that
      // crosses no dimension, number or other leader and enters the part only once
      const outCross = (A, B2) => { let c = 0, prev = null; for (let i = 0; i <= 20; i++) { const q = Xi([A[0] + (B2[0] - A[0]) * i / 20, A[1] + (B2[1] - A[1]) * i / 20]), v = inside(q); if (prev !== null && v !== prev) c++; prev = v; } return c; };
      const cands = [];
      for (const e of [{ t: b.t1, sg: 1 }, { t: b.t0, sg: -1 }]) for (const stage of [0.35, 0.6, 0.9, 1.2, 1.6]) for (const side of [1, -1]) for (const sw of [0.3, 0.55])
        cands.push({ T: X(pt(e.t, -e.sg * inset)), E: (() => { const E0 = X(pt(e.t, e.sg * stage / k)); return [E0[0] + pS[0] * side * sw, E0[1] + pS[1] * side * sw]; })() });
      for (const f of [0.15, 0.3, 0.5, 0.7, 0.85]) { const tt = b.t0 + (b.t1 - b.t0) * f, T = X(pt(tt, 0)); for (const side of [1, -1]) for (let sw = 0.3; sw <= 2.41; sw += 0.3) for (const lean of [-0.25, 0, 0.25]) { const E = [T[0] + pS[0] * side * sw + dS[0] * lean, T[1] + pS[1] * side * sw + dS[1] * lean]; cands.push({ T, E }); } }
      cands.forEach(c => { c.l = Math.hypot(c.E[0] - c.T[0], c.E[1] - c.T[1]); }); cands.sort((p, q) => p.l - q.l);
      for (const c of cands) {
        const { T, E } = c, right = E[0] >= T[0] - 1e-6, x0 = right ? E[0] + 0.05 : E[0] - 0.05 - tw, bb = [x0 - 0.03, E[1] - 0.08, x0 + tw + 0.03, E[1] + 0.07];
        const ln = Math.hypot(E[0] - T[0], E[1] - T[1]); if (best && ln >= best.sc) continue;
        if (hit([bb[0] - 0.06, bb[1] - 0.06, bb[2] + 0.06, bb[3] + 0.06]) || !boxClear(bb)) continue;
        const stub = [right ? x0 - 0.02 : x0 + tw + 0.02, E[1]];
        const crosses = segHits(T, E) + segHits(E, stub) + dimSegs.filter(sg2 => segBox(sg2[0], sg2[1], bb)).length + leadSegs.filter(sg2 => segX(T, E, sg2[0], sg2[1]) || segBox(sg2[0], sg2[1], bb)).length;
        let sc = ln + crosses * 10; if (best && sc >= best.sc) continue;
        sc += bendSegs.filter(q => q[2] !== b && segX(T, E, q[0], q[1])).length * 0.5; if (best && sc >= best.sc) continue;
        sc += Math.max(0, outCross(T, E) - 1) * 0.8;
        if (!best || sc < best.sc) best = { sc, T, E, right, x0, bb };
      }
      if (!best) { const T = X(pt(b.t1, -inset)), E = X(pt(b.t1, 0.4 / k)); const right = E[0] >= T[0]; best = { T, E, right, x0: right ? E[0] + 0.05 : E[0] - 0.05 - tw, bb: [0, 0, 0, 0] }; }
      boxes.push(best.bb); leadSegs.push([best.T, best.E]);
      lab.push({ b, txt: txt0, tw, ...best });
    });
    if (typeof window !== 'undefined' && window.__dimDbg) console.log('BOXES', JSON.stringify(boxes.map(q => q.map(v => +v.toFixed(2)))), 'LABS', JSON.stringify(lab.map(l => l.bb.map(v => +v.toFixed(2)))));
    lab.forEach(l => {
      const dx = l.T[0] - l.E[0], dy = l.T[1] - l.E[1], ln = Math.hypot(dx, dy) || 1;
      L(l.E[0], l.E[1], l.T[0], l.T[1], { w: 0.009 }); arrow(l.T[0], l.T[1], -dx / ln, -dy / ln);
      L(l.E[0], l.E[1], l.right ? l.x0 - 0.02 : l.x0 + l.tw + 0.02, l.E[1], { w: 0.009 });
      Pg([[[l.x0 - 0.02, l.E[1] - 0.075], [l.x0 + l.tw + 0.02, l.E[1] - 0.075], [l.x0 + l.tw + 0.02, l.E[1] + 0.07], [l.x0 - 0.02, l.E[1] + 0.07]]], { fill: '#ffffff', stroke: null, w: 0 });
      Tx(l.x0, l.E[1] + 0.045, l.txt, { size: 0.13, bold: true });
    });
    if (notes.length) {   // notes for repeated bends, just above the general note at the foot of the sheet
      const y0 = 7.22 - 0.16 * notes.length - 0.22;
      Tx(0.5, y0, 'NOTES:', { size: 0.1, bold: true });
      notes.forEach((t, i) => Tx(0.5, y0 + 0.16 * (i + 1), (i + 1) + '.  ' + t, { size: 0.095 }));
    }
    Tx((fb.x0 + fb.x1) / 2, fb.y1 + 0.02, 'FLAT PATTERN - FRONT VIEW (A SIDE TOWARD VIEWER)', { anchor: 'middle', size: 0.13, bold: true });
    { // "A SIDE" tag at the roomiest spot inside the part, clear of holes, bend lines and other text
      const blines = data.bends.map(b => [[b.c[0] + b.d[0] * b.t0, b.c[1] + b.d[1] * b.t0], [b.c[0] + b.d[0] * b.t1, b.c[1] + b.d[1] * b.t1]]);
      const segD = (p, a, c) => { const dx = c[0] - a[0], dy = c[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]); };
      const tw = twid('A SIDE', true) * 0.14 / k, th = 0.16 / k; let best = null;
      for (let i = 1; i < 40; i++) for (let j = 1; j < 30; j++) {
        const p = [data.W * i / 40, data.H * j / 30]; if (!inside(p)) continue;
        const pts = [[p[0] - tw / 2, p[1] - th / 2], [p[0] + tw / 2, p[1] - th / 2], [p[0] - tw / 2, p[1] + th / 2], [p[0] + tw / 2, p[1] + th / 2]]; if (!pts.every(inside)) continue;
        let dm = 1e9; for (const q of dense2) dm = Math.min(dm, Math.max(Math.abs(q[0] - p[0]) - tw / 2, Math.abs(q[1] - p[1]) - th / 2)); for (const q of holeDense) dm = Math.min(dm, Math.max(Math.abs(q[0] - p[0]) - tw / 2, Math.abs(q[1] - p[1]) - th / 2));
        for (const bl of blines) dm = Math.min(dm, segD(p, bl[0], bl[1]) - Math.max(tw, th) / 2);
        const S = X(p), bb = [S[0] - tw * k / 2 - 0.04, S[1] - th * k / 2 - 0.04, S[0] + tw * k / 2 + 0.04, S[1] + th * k / 2 + 0.04]; if (hit(bb)) continue;
        if (!best || dm > best.dm) best = { dm, S, bb };
      }
      if (best) { const S = best.S, w2 = tw * k / 2 + 0.05; Pg([[[S[0] - w2, S[1] - 0.11], [S[0] + w2, S[1] - 0.11], [S[0] + w2, S[1] + 0.09], [S[0] - w2, S[1] + 0.09]]], { fill: '#ffffff', w: 0.01 }); Tx(S[0], S[1] + 0.05, 'A SIDE', { size: 0.14, bold: true, anchor: 'middle' }); boxes.push(best.bb); }
    }

    // ---- flat side view: the thickness
    const sy = fb.y1 + 0.5, th = Math.max(data.t * k, 0.03);
    Pg([[[ox, sy], [ox + data.W * k, sy], [ox + data.W * k, sy + th], [ox, sy + th]]], { fill: '#f6f6f6', w: 0.014 });
    { const xr = ox + data.W * k; L(xr + 0.03, sy, xr + 0.3, sy, { w: 0.006 }); L(xr + 0.03, sy + th, xr + 0.3, sy + th, { w: 0.006 }); arrow(xr + 0.2, sy - 0.0, 0, 1); arrow(xr + 0.2, sy + th, 0, -1); L(xr + 0.2, sy - 0.12, xr + 0.2, sy, { w: 0.007 }); L(xr + 0.2, sy + th, xr + 0.2, sy + th + 0.12, { w: 0.007 }); Tx(xr + 0.35, sy + th / 2 + 0.04, f3(data.t), { size: 0.115 }); }
    data.bends.forEach(b => { if (Math.abs(b.d[1]) > 0.98) { const xx = ox + b.c[0] * k; L(xx, sy - 0.08, xx, sy + th + 0.08, { w: 0.007, dash: [0.1, 0.03, 0.02, 0.03] }); } });
    Tx((fb.x0 + fb.x1) / 2, sy + th + 0.3, 'FLAT PATTERN - SIDE VIEW', { anchor: 'middle', size: 0.13, bold: true });

    // ---- folded views (raster renders from the app, with vector dimensions on top)
    const cells = [];
    if (fold && fold.iso) cells.push({ v: fold.iso, title: 'ISOMETRIC VIEW - FOLDED', h: 2.6 });
    (fold && fold.sides || []).forEach(v => cells.push({ v, title: v.title || 'SIDE VIEW - FOLDED', h: 2.0 }));
    const rx0 = 7.05, rx1 = 10.5, ry0 = 0.55; let ry = ry0;
    const tot = cells.reduce((a, c) => a + c.h, 0), avail = 6.55 - ry0, f = Math.min(1, avail / (tot + 0.35 * cells.length));
    cells.forEach(c => {
      const ch = c.h * f, v = c.v, asp = v.w / v.h, dm = (v.dims && v.dims.length) ? 0.4 : 0.1; let iw = rx1 - rx0 - dm * 2, ih = iw / asp; if (ih > ch - dm * 2) { ih = ch - dm * 2; iw = ih * asp; }
      const ix = rx0 + (rx1 - rx0 - iw) / 2, iy = ry + (ch - ih) / 2;
      if (v.url) ops.push({ k: 'img', x: ix, y: iy, w: iw, h: ih, img: v });
      if (v.vec) v.vec.forEach(q => L(ix + q[0] * iw, iy + q[1] * ih, ix + q[2] * iw, iy + q[3] * ih, { w: 0.01 }));
      (v.tags || []).forEach(t => { const P = [ix + t.p[0] * iw, iy + t.p[1] * ih], tw = twid(t.text, true) * 0.13, E = [ix + 0.05, iy + 0.12]; const dx = P[0] - E[0] - tw - 0.06, dy = P[1] - E[1] + 0.04, ln = Math.hypot(dx, dy) || 1;
        Tx(E[0], E[1], t.text, { size: 0.13, bold: true }); L(E[0] + tw + 0.06, E[1] - 0.04, P[0], P[1], { w: 0.009 }); arrow(P[0], P[1], -dx / ln, -dy / ln); });
      (v.dims || []).forEach(d => {
        const p1 = [ix + d.a[0] * iw, iy + d.a[1] * ih], p2 = [ix + d.b[0] * iw, iy + d.b[1] * ih];
        if (d.e1 && d.o) {
          // side-view flange length: extension lines from the real edges, dimension line pushed outside the part
          const ol = Math.hypot(d.o[0], d.o[1]) || 1, o = [d.o[0] / ol, d.o[1] / ol], off = 0.2;
          [[d.e1, p1], [d.e2, p2]].forEach(([e, p]) => { const E = [ix + e[0] * iw, iy + e[1] * ih], s0 = (p[0] - E[0]) * o[0] + (p[1] - E[1]) * o[1];
            L(E[0] + o[0] * 0.03, E[1] + o[1] * 0.03, E[0] + o[0] * (s0 + off + 0.06), E[1] + o[1] * (s0 + off + 0.06), { w: 0.006 }); });
          dim(p1, p2, o, off, d.text, 0, true);
          return;
        }
        const dx = p2[0] - p1[0], dy = p2[1] - p1[1], ln = Math.hypot(dx, dy);
        let o = [-dy / (ln || 1), dx / (ln || 1)]; const cx = (p1[0] + p2[0]) / 2 - (ix + iw / 2), cy = (p1[1] + p2[1]) / 2 - (iy + ih / 2); if (o[0] * cx + o[1] * cy < 0) o = [-o[0], -o[1]];
        dim(p1, p2, o, 0.16, d.text, 0);
      });
      Tx((rx0 + rx1) / 2, ry + ch + (v.dims && v.dims.length ? 0.2 : 0.1), c.title, { anchor: 'middle', size: 0.13, bold: true });
      ry += ch + 0.35 * f;
    });
    return { w: W, h: Hh, ops, scale: sc };
  }

  /* ---------------- SVG ---------------- */
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const n = x => (+x.toFixed(4)).toString();
  const b64enc = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  function toSVG(sh, embedFonts) {
    const o = ['<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + sh.w + 'in" height="' + sh.h + 'in" viewBox="0 0 ' + sh.w + ' ' + sh.h + '" font-family="Helvetica, Arial, sans-serif">', '<rect width="' + sh.w + '" height="' + sh.h + '" fill="#fff"/>'];
    if (embedFonts && sh.ops.some(p => p.font === 'xol')) { let css = ''; if (xol.reg) css += '@font-face{font-family:Xolonium;font-weight:400;src:url(data:font/ttf;base64,' + b64enc(xol.reg.buf) + ') format("truetype")}'; if (xol.bold) css += '@font-face{font-family:Xolonium;font-weight:700;src:url(data:font/ttf;base64,' + b64enc(xol.bold.buf) + ') format("truetype")}'; o.splice(1, 0, '<style>' + css + '</style>'); }
    for (const p of sh.ops) {
      if (p.k === 'line') o.push('<line x1="' + n(p.x1) + '" y1="' + n(p.y1) + '" x2="' + n(p.x2) + '" y2="' + n(p.y2) + '" stroke="#000" stroke-width="' + p.w + '"' + (p.dash ? ' stroke-dasharray="' + p.dash.join(' ') + '"' : '') + '/>');
      else if (p.k === 'path') o.push('<path d="' + p.subs.map(s => 'M' + s.map(q => n(q[0]) + ' ' + n(q[1])).join('L') + 'Z').join('') + '" fill="' + (p.fill || 'none') + '" fill-rule="' + (p.rule || 'nonzero') + '" stroke="' + (p.stroke || 'none') + '" stroke-width="' + p.w + '" stroke-linejoin="round"/>');
      else if (p.k === 'text') o.push('<text x="' + n(p.x) + '" y="' + n(p.y) + '" font-size="' + p.size + '" text-anchor="' + p.anchor + '"' + (p.font === 'xol' ? ' font-family="Xolonium, Helvetica, Arial, sans-serif"' : '') + (p.bold ? ' font-weight="bold"' : '') + (p.rot ? ' transform="rotate(' + n(p.rot) + ' ' + n(p.x) + ' ' + n(p.y) + ')"' : '') + '>' + esc(p.s) + '</text>');
      else if (p.k === 'img') o.push('<image x="' + n(p.x) + '" y="' + n(p.y) + '" width="' + n(p.w) + '" height="' + n(p.h) + '" preserveAspectRatio="none" xlink:href="' + p.img.url + '"/>');
    }
    o.push('</svg>'); return o.join('\n');
  }

  /* ---------------- PDF (hand written: lines, paths, Helvetica text, JPEG pictures) ---------------- */
  const HW = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
  const HB = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
  // minimal TrueType reader: widths for WinAnsi characters and the metrics a PDF font descriptor needs
  function readTTF(buf) {
    const dv = new DataView(buf), n = dv.getUint16(4), T = {};
    for (let i = 0; i < n; i++) { const o = 12 + 16 * i, tag = String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3)); T[tag] = dv.getUint32(o + 8); }
    const upm = dv.getUint16(T.head + 18), bbox = [dv.getInt16(T.head + 36), dv.getInt16(T.head + 38), dv.getInt16(T.head + 40), dv.getInt16(T.head + 42)];
    const asc = dv.getInt16(T.hhea + 4), desc = dv.getInt16(T.hhea + 6), nh = dv.getUint16(T.hhea + 34);
    const cap = T['OS/2'] && dv.getUint16(T['OS/2']) >= 2 ? dv.getInt16(T['OS/2'] + 88) : asc;
    const adv = g => dv.getUint16(T.hmtx + 4 * Math.min(g, nh - 1));
    let sub = 0; const nt = dv.getUint16(T.cmap + 2);
    for (let i = 0; i < nt; i++) { const pid = dv.getUint16(T.cmap + 4 + 8 * i), eid = dv.getUint16(T.cmap + 6 + 8 * i), off = dv.getUint32(T.cmap + 8 + 8 * i); if (pid === 3 && eid === 1 && dv.getUint16(T.cmap + off) === 4) sub = T.cmap + off; }
    const glyph = c => { if (!sub) return 0; const sc = dv.getUint16(sub + 6) / 2, ends = sub + 14, starts = ends + sc * 2 + 2, dels = starts + sc * 2, ros = dels + sc * 2;
      for (let i = 0; i < sc; i++) { const e = dv.getUint16(ends + 2 * i); if (c > e) continue; const st = dv.getUint16(starts + 2 * i); if (c < st) return 0; const d = dv.getInt16(dels + 2 * i), ro = dv.getUint16(ros + 2 * i);
        if (!ro) return (c + d) & 0xffff; const g = dv.getUint16(ros + 2 * i + ro + 2 * (c - st)); return g ? (g + d) & 0xffff : 0; } return 0; };
    const W = []; for (let c = 32; c <= 255; c++) W.push(Math.round(adv(glyph(c)) * 1000 / upm));
    const sc2 = v => Math.round(v * 1000 / upm);
    return { widths: W, bbox: bbox.map(sc2), asc: sc2(asc), desc: sc2(desc), cap: sc2(cap) };
  }
  const xol = { reg: null, bold: null };
  function setXolonium(regBuf, boldBuf) { xol.reg = regBuf ? Object.assign(readTTF(regBuf), { buf: regBuf }) : null; xol.bold = boldBuf ? Object.assign(readTTF(boldBuf), { buf: boldBuf }) : null; }
  const twid = (s, bold, font) => { if (font === 'xol') { const f = bold ? (xol.bold || xol.reg) : (xol.reg || xol.bold); if (f) { let w = 0; for (const ch of s) { const c = ch.charCodeAt(0); w += c >= 32 && c <= 255 ? f.widths[c - 32] : 600; } return w / 1000; } }
    return twid0(s, bold); };
  const twid0 = (s, bold) => { let w = 0; for (const ch of s) { const c = ch.charCodeAt(0); w += c >= 32 && c <= 126 ? (bold ? HB : HW)[c - 32] : (c === 176 ? 400 : 584); } return w / 1000; };
  const b64 = u => { const s = atob(u.split(',')[1]); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };
  function toPDF(sh, meta) {
    const PT = 72, enc = new TextEncoder(), chunks = [], offs = []; let len = 0;
    const push = x => { const a = typeof x === 'string' ? Uint8Array.from(x, c => c.charCodeAt(0) & 255) : x; chunks.push(a); len += a.length; };
    const imgs = []; sh.ops.forEach(p => { if (p.k === 'img' && !imgs.includes(p.img)) imgs.push(p.img); });
    const fx = x => (x * PT).toFixed(2), fy = y => ((sh.h - y) * PT).toFixed(2), num = x => (+x.toFixed(3)).toString();
    let cs = '';
    for (const p of sh.ops) {
      if (p.k === 'line') { cs += (p.dash ? '[' + p.dash.map(d => (d * PT).toFixed(2)).join(' ') + '] 0 d ' : '[] 0 d ') + (p.w * PT).toFixed(3) + ' w ' + fx(p.x1) + ' ' + fy(p.y1) + ' m ' + fx(p.x2) + ' ' + fy(p.y2) + ' l S\n'; }
      else if (p.k === 'path') {
        const hex = c => { const v = parseInt(c.slice(1), 16); return [(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255].map(x => x.toFixed(3)).join(' '); };
        let d = ''; p.subs.forEach(s => { s.forEach((q, i) => { d += fx(q[0]) + ' ' + fy(q[1]) + (i ? ' l ' : ' m '); }); d += 'h '; });
        cs += '[] 0 d ' + (p.w * PT).toFixed(3) + ' w 1 j ' + (p.fill ? hex(p.fill) + ' rg ' : '') + (p.stroke ? '0 0 0 RG ' : '') + d + ((p.fill && p.stroke) ? (p.rule === 'evenodd' ? 'B*' : 'B') : p.fill ? (p.rule === 'evenodd' ? 'f*' : 'f') : 'S') + '\n';
        if (p.fill) cs += '0 g\n';
      } else if (p.k === 'text') {
        const w = twid(p.s, p.bold, p.font) * p.size * PT, dx = p.anchor === 'middle' ? -w / 2 : p.anchor === 'end' ? -w : 0, r = -(p.rot || 0) * D2R, c = Math.cos(r), s = Math.sin(r);
        const tx = p.x * PT + dx * c, ty = (sh.h - p.y) * PT + dx * s;   // shift along the text direction (c, s)
        const txt = Array.from(p.s, ch => { const k = ch.charCodeAt(0); return k > 255 ? '?' : ch; }).join('').replace(/[\\()]/g, m => '\\' + m);
        const fid = p.font === 'xol' && (xol.reg || xol.bold) ? ((p.bold && xol.bold) || !xol.reg ? 'F4' : 'F3') : (p.bold ? 'F2' : 'F1');
        cs += 'BT /' + fid + ' ' + (p.size * PT).toFixed(2) + ' Tf ' + [c, s, -s, c, tx, ty].map(x => (+x.toFixed(3))).join(' ') + ' Tm (' + txt + ') Tj ET\n';
      } else if (p.k === 'img') cs += 'q ' + (p.w * PT).toFixed(2) + ' 0 0 ' + (p.h * PT).toFixed(2) + ' ' + fx(p.x) + ' ' + fy(p.y + p.h) + ' cm /Im' + (imgs.indexOf(p.img) + 1) + ' Do Q\n';
    }
    const objs = [];                                                  // each: [dictString, streamBytes|null]
    objs.push(['<< /Type /Catalog /Pages 2 0 R >>']);
    objs.push(['<< /Type /Pages /Kids [3 0 R] /Count 1 >>']);
    const imRes = imgs.map((_, i) => '/Im' + (i + 1) + ' ' + (7 + i) + ' 0 R').join(' ');
    const xf = [['F3', xol.reg, 'Xolonium'], ['F4', xol.bold, 'Xolonium-Bold']].filter(x => x[1]);
    const fbase = 7 + imgs.length;                                   // each embedded font: font dict, descriptor, font file
    const xres = xf.map((x, i) => '/' + x[0] + ' ' + (fbase + 3 * i) + ' 0 R').join(' ');
    objs.push(['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + (sh.w * PT) + ' ' + (sh.h * PT) + '] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R ' + xres + ' >> /XObject << ' + imRes + ' >> >> >>']);
    objs.push(['<< /Length ' + cs.length + ' >>', cs]);
    objs.push(['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>']);
    objs.push(['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>']);
    imgs.forEach(im => { const by = b64(im.url); objs.push(['<< /Type /XObject /Subtype /Image /Width ' + im.w + ' /Height ' + im.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + by.length + ' >>', by]); });
    xf.forEach((x, i) => { const f = x[1], id = fbase + 3 * i, by = new Uint8Array(f.buf);
      objs.push(['<< /Type /Font /Subtype /TrueType /BaseFont /' + x[2] + ' /FirstChar 32 /LastChar 255 /Widths [' + f.widths.join(' ') + '] /Encoding /WinAnsiEncoding /FontDescriptor ' + (id + 1) + ' 0 R >>']);
      objs.push(['<< /Type /FontDescriptor /FontName /' + x[2] + ' /Flags 32 /FontBBox [' + f.bbox.join(' ') + '] /ItalicAngle 0 /Ascent ' + f.asc + ' /Descent ' + f.desc + ' /CapHeight ' + f.cap + ' /StemV ' + (x[0] === 'F4' ? 140 : 80) + ' /FontFile2 ' + (id + 2) + ' 0 R >>']);
      objs.push(['<< /Length ' + by.length + ' /Length1 ' + by.length + ' >>', by]); });
    objs.push(['<< /Title (' + String((meta && meta.title) || 'Flat pattern drawing').replace(/[^\x20-\x7e]/g, '').replace(/[\\()]/g, '') + ') /Producer (Bear Metal 2046 Bend Trainer) >>']);
    push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
    objs.forEach((o, i) => { offs.push(len); push((i + 1) + ' 0 obj\n' + o[0] + '\n'); if (o[1] !== undefined) { push('stream\n'); push(o[1]); push('\nendstream\n'); } push('endobj\n'); });
    const xr = len; push('xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n'); offs.forEach(o => push(String(o).padStart(10, '0') + ' 00000 n \n'));
    push('trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R /Info ' + objs.length + ' 0 R >>\nstartxref\n' + xr + '\n%%EOF\n');
    const out = new Uint8Array(len); let p = 0; chunks.forEach(c => { out.set(c, p); p += c.length; }); return out;
  }

  /* Flat pattern as a DXF (R12 ASCII, inches, 1:1), seen from the A side like the front view.
   * Flat pattern only: CUT (outline and holes; round holes as circles) and BEND_UP / BEND_DOWN (bend centre lines, own layers so they can be hidden). */
  function toDXF(data, opts) {
    opts = opts || {}; const o = [], g = (c, v) => o.push(String(c), String(v)), n = v => (v / IN).toFixed(5);
    const W = data.W, H = data.H, ext = [0, 0, W / IN, H / IN];
    g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1009'); g(9, '$INSUNITS'); g(70, 1); g(9, '$EXTMIN'); g(10, ext[0]); g(20, ext[1]); g(9, '$EXTMAX'); g(10, ext[2].toFixed(4)); g(20, ext[3].toFixed(4)); g(0, 'ENDSEC');
    g(0, 'SECTION'); g(2, 'TABLES');
    g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 2);
    g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0);
    g(0, 'LTYPE'); g(2, 'CENTER'); g(70, 0); g(3, 'Center ____ _ ____ _'); g(72, 65); g(73, 4); g(40, 0.5); g(49, 0.3); g(49, -0.075); g(49, 0.05); g(49, -0.075);
    g(0, 'ENDTAB');
    g(0, 'TABLE'); g(2, 'LAYER'); g(70, 4);
    [['CUT', 7, 'CONTINUOUS'], ['BEND_UP', 5, 'CENTER'], ['BEND_DOWN', 1, 'CENTER'], ['NOTES', 3, 'CONTINUOUS']].forEach(([nm, col, lt]) => { g(0, 'LAYER'); g(2, nm); g(70, 0); g(62, col); g(6, lt); });
    g(0, 'ENDTAB'); g(0, 'ENDSEC');
    g(0, 'SECTION'); g(2, 'ENTITIES');
    const line = (a, b, layer) => { g(0, 'LINE'); g(8, layer); g(10, n(a[0])); g(20, n(a[1])); g(30, 0); g(11, n(b[0])); g(21, n(b[1])); g(31, 0); };
    const loop = (pts, layer) => { for (let i = 0; i < pts.length; i++) line(pts[i], pts[(i + 1) % pts.length], layer); };
    loop(data.outline, 'CUT');
    (data.holes || []).forEach(h => {
      // least-squares circle (vertices of a tessellated hole are not evenly spaced, so their average is not the centre)
      let mx = 0, my = 0; h.forEach(p => { mx += p[0]; my += p[1]; }); mx /= h.length; my /= h.length;
      let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0; h.forEach(p => { const u = p[0] - mx, v = p[1] - my; suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u; });
      const det = suu * svv - suv * suv, bu = (suuu + suvv) / 2, bv = (svvv + svuu) / 2;
      const uc = det ? (bu * svv - bv * suv) / det : 0, vc = det ? (svv * 0 + suu * bv - suv * bu) / det : 0, cx = mx + uc, cy = my + vc;
      const rs = h.map(p => Math.hypot(p[0] - cx, p[1] - cy)), r = rs.reduce((a, b) => a + b, 0) / rs.length;
      if (h.length >= 8 && rs.every(x => Math.abs(x - r) < Math.max(0.02, r * 0.01))) { g(0, 'CIRCLE'); g(8, 'CUT'); g(10, n(cx)); g(20, n(cy)); g(30, 0); g(40, n(r)); }
      else loop(h, 'CUT');
    });
    data.bends.forEach(b => {
      const up = dirTxt(b, data.flipView) === 'UP', a = [b.c[0] + b.d[0] * b.t0, b.c[1] + b.d[1] * b.t0], c = [b.c[0] + b.d[0] * b.t1, b.c[1] + b.d[1] * b.t1];
      line(a, c, up ? 'BEND_UP' : 'BEND_DOWN');
      if (opts.notes) {   // optional callout beside the middle of the line, along it
        const m = [(a[0] + c[0]) / 2 + b.n[0] * 1.5, (a[1] + c[1]) / 2 + b.n[1] * 1.5]; let ang = Math.atan2(b.d[1], b.d[0]) * 180 / Math.PI; if (ang > 90) ang -= 180; if (ang <= -90) ang += 180;
        g(0, 'TEXT'); g(8, 'NOTES'); g(10, n(m[0])); g(20, n(m[1])); g(30, 0); g(40, 0.1); g(1, dirTxt(b, data.flipView) + ' ' + angTxt(b.theta).replace('\u00b0', '%%d')); g(50, ang.toFixed(2));
      }
    });
    g(0, 'ENDSEC'); g(0, 'EOF');
    return o.join('\r\n') + '\r\n';
  }

  /* Unfolded part as a STEP solid (AP214, millimetres): the flat outline extruded by the sheet thickness, A side on top (+Z).
   * Straight edges become planar side faces; round holes become true cylinders so CAD and CAM recognise them as holes. */
  function toSTEP(data, opts) {
    opts = opts || {}; const t = opts.t || 1.5875, name = String(opts.name || 'flat pattern').replace(/'/g, '');
    const L = []; let id = 0; const E = s => { L.push('#' + (++id) + '=' + s + ';'); return '#' + id; };
    const f = v => { const r = (+v).toFixed(6).replace(/0+$/, ''); return r.endsWith('.') ? r + '0' : r; };
    const P = (x, y, z) => E(`CARTESIAN_POINT('',(${f(x)},${f(y)},${f(z)}))`), D = (x, y, z) => E(`DIRECTION('',(${f(x)},${f(y)},${f(z)}))`);
    const AX = (o, z, x) => E(`AXIS2_PLACEMENT_3D('',${o},${z},${x})`);
    const area = pts => { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
    const clean = pts => {   // drop repeated and in-line points
      let q = pts.filter((p, i) => { const r = pts[(i + 1) % pts.length]; return Math.hypot(p[0] - r[0], p[1] - r[1]) > 1e-4; });
      for (let pass = 0; pass < 3; pass++) q = q.filter((p, i) => { const a = q[(i + q.length - 1) % q.length], b = q[(i + 1) % q.length]; const cr = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]); return Math.abs(cr) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1) > 1e-4; });
      return q;
    };
    const circleOf = h => {
      if (h.length < 8) return null; let mx = 0, my = 0; h.forEach(p => { mx += p[0]; my += p[1]; }); mx /= h.length; my /= h.length;
      let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0; h.forEach(p => { const u = p[0] - mx, v = p[1] - my; suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u; });
      const det = suu * svv - suv * suv; if (!det) return null; const bu = (suuu + suvv) / 2, bv = (svvv + svuu) / 2, cx = mx + (bu * svv - bv * suv) / det, cy = my + (suu * bv - suv * bu) / det;
      const rs = h.map(p => Math.hypot(p[0] - cx, p[1] - cy)), r = rs.reduce((a, b) => a + b, 0) / rs.length;
      return rs.every(x => Math.abs(x - r) < Math.max(0.02, r * 0.01)) ? { cx, cy, r } : null;
    };
    const Zt = t, faces = [], topBounds = [], botBounds = [];
    const zU = D(0, 0, 1), zD = D(0, 0, -1), xD = D(1, 0, 0);
    const polyLoop = (pts, outer) => {   // outer: CCW seen from +Z; holes: CW
      pts = clean(pts); if (pts.length < 3) return; if ((area(pts) > 0) !== outer) pts = pts.slice().reverse();
      const n = pts.length, vb = pts.map(p => E(`VERTEX_POINT('',${P(p[0], p[1], 0)})`)), vt = pts.map(p => E(`VERTEX_POINT('',${P(p[0], p[1], Zt)})`));
      const line = (a, b, va, vb2) => { const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz); return E(`EDGE_CURVE('',${va},${vb2},${E(`LINE('',${P(a[0], a[1], a[2])},${E(`VECTOR('',${D(dx / l, dy / l, dz / l)},${f(l)})`)})`)},.T.)`); };
      const eb = [], et = [], ev = [];
      for (let i = 0; i < n; i++) { const j = (i + 1) % n, a = pts[i], b = pts[j]; eb.push(line([a[0], a[1], 0], [b[0], b[1], 0], vb[i], vb[j])); et.push(line([a[0], a[1], Zt], [b[0], b[1], Zt], vt[i], vt[j])); ev.push(line([a[0], a[1], 0], [a[0], a[1], Zt], vb[i], vt[i])); }
      for (let i = 0; i < n; i++) {   // side face, outward normal to the right of the travel direction
        const j = (i + 1) % n, a = pts[i], b = pts[j], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
        const loop = E(`EDGE_LOOP('',(${E(`ORIENTED_EDGE('',*,*,${eb[i]},.T.)`)},${E(`ORIENTED_EDGE('',*,*,${ev[j]},.T.)`)},${E(`ORIENTED_EDGE('',*,*,${et[i]},.F.)`)},${E(`ORIENTED_EDGE('',*,*,${ev[i]},.F.)`)}))`);
        const pl = E(`PLANE('',${AX(P(a[0], a[1], 0), D(dy / l, -dx / l, 0), D(dx / l, dy / l, 0))})`);
        faces.push(E(`ADVANCED_FACE('',(${E(`FACE_OUTER_BOUND('',${loop},.T.)`)}),${pl},.T.)`));
      }
      const tl = E(`EDGE_LOOP('',(${et.map(e => E(`ORIENTED_EDGE('',*,*,${e},.T.)`)).join(',')}))`);
      const bl = E(`EDGE_LOOP('',(${eb.slice().reverse().map(e => E(`ORIENTED_EDGE('',*,*,${e},.F.)`)).join(',')}))`);
      topBounds.push(outer ? E(`FACE_OUTER_BOUND('',${tl},.T.)`) : E(`FACE_BOUND('',${tl},.T.)`));
      botBounds.push(outer ? E(`FACE_OUTER_BOUND('',${bl},.T.)`) : E(`FACE_BOUND('',${bl},.T.)`));
    };
    const circleHole = c => {
      const vb = E(`VERTEX_POINT('',${P(c.cx + c.r, c.cy, 0)})`), vt = E(`VERTEX_POINT('',${P(c.cx + c.r, c.cy, Zt)})`);
      const cb = E(`EDGE_CURVE('',${vb},${vb},${E(`CIRCLE('',${AX(P(c.cx, c.cy, 0), zU, xD)},${f(c.r)})`)},.T.)`);
      const ct = E(`EDGE_CURVE('',${vt},${vt},${E(`CIRCLE('',${AX(P(c.cx, c.cy, Zt), zU, xD)},${f(c.r)})`)},.T.)`);
      const seam = E(`EDGE_CURVE('',${vb},${vt},${E(`LINE('',${P(c.cx + c.r, c.cy, 0)},${E(`VECTOR('',${zU},${f(Zt)})`)})`)},.T.)`);
      const loop = E(`EDGE_LOOP('',(${E(`ORIENTED_EDGE('',*,*,${cb},.F.)`)},${E(`ORIENTED_EDGE('',*,*,${seam},.T.)`)},${E(`ORIENTED_EDGE('',*,*,${ct},.T.)`)},${E(`ORIENTED_EDGE('',*,*,${seam},.F.)`)}))`);
      faces.push(E(`ADVANCED_FACE('',(${E(`FACE_OUTER_BOUND('',${loop},.T.)`)}),${E(`CYLINDRICAL_SURFACE('',${AX(P(c.cx, c.cy, 0), zU, xD)},${f(c.r)})`)},.F.)`));
      topBounds.push(E(`FACE_BOUND('',${E(`EDGE_LOOP('',(${E(`ORIENTED_EDGE('',*,*,${ct},.F.)`)}))`)},.T.)`));
      botBounds.push(E(`FACE_BOUND('',${E(`EDGE_LOOP('',(${E(`ORIENTED_EDGE('',*,*,${cb},.T.)`)}))`)},.T.)`));
    };
    polyLoop(data.outline, true);
    (data.holes || []).forEach(h => { const c = circleOf(h); if (c) circleHole(c); else polyLoop(h, false); });
    faces.push(E(`ADVANCED_FACE('',(${topBounds.join(',')}),${E(`PLANE('',${AX(P(0, 0, Zt), zU, xD)})`)},.T.)`));
    faces.push(E(`ADVANCED_FACE('',(${botBounds.join(',')}),${E(`PLANE('',${AX(P(0, 0, 0), zD, xD)})`)},.T.)`));
    const brep = E(`MANIFOLD_SOLID_BREP('${name}',${E(`CLOSED_SHELL('',(${faces.join(',')}))`)})`);
    const lu = E(`(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))`), au = E(`(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))`), su = E(`(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())`);
    const unc = E(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-04),${lu},'distance_accuracy_value','confusion accuracy')`);
    const ctx = E(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${lu},${au},${su})) REPRESENTATION_CONTEXT('Context3D','3D Context with 1E-04 uncertainty'))`);
    const rep = E(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${AX(P(0, 0, 0), zU, xD)},${brep}),${ctx})`);
    const ac = E(`APPLICATION_CONTEXT('core data for automotive mechanical design processes')`);
    E(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${ac})`);
    const prod = E(`PRODUCT('${name}','${name}','',(${E(`PRODUCT_CONTEXT('',${ac},'mechanical')`)}))`);
    const pdf = E(`PRODUCT_DEFINITION_FORMATION('','',${prod})`), pd = E(`PRODUCT_DEFINITION('design','',${pdf},${E(`PRODUCT_DEFINITION_CONTEXT('part definition',${ac},'design')`)})`);
    E(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${prod}))`);
    E(`SHAPE_DEFINITION_REPRESENTATION(${E(`PRODUCT_DEFINITION_SHAPE('','',${pd})`)},${rep})`);
    const now = new Date().toISOString().slice(0, 19);
    return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Flat pattern (unfolded) of ${name}'),'2;1');\nFILE_NAME('${name}.step','${now}',('Bear Metal 2046'),(''),'Bear Metal Bend Trainer','Bear Metal Bend Trainer','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n${L.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  }

  const api = { flatData, legSegs, compose, toSVG, toPDF, toDXF, toSTEP, angTxt, setXolonium, IN };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Drawing = Object.assign(root.Drawing || {}, api);
})(typeof window !== 'undefined' ? window : globalThis);
