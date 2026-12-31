/* Sheet-metal unfold engine.  Works in browser (global SM) and Node (module.exports).
 * Units: millimetres internally.
 * Pipeline: tessellated STEP faces -> classify (plane / cylinder) -> find bends (inner+outer
 * cylinders) -> panels (pairs of parallel faces t apart) -> panel tree -> kinematics. */
(function (root) {
'use strict';
const SM = {};
const PI = Math.PI, D2R = PI / 180, R2D = 180 / PI;

/* ---------- small vector / matrix helpers (mat4 = row-major array of 16) ---------- */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mmul = (a, b) => { const r = new Array(16); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[i * 4 + k] * b[k * 4 + j]; r[i * 4 + j] = s; } return r; };
const mapp = (m, p) => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];
const mrot = (m, p) => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2], m[4] * p[0] + m[5] * p[1] + m[6] * p[2], m[8] * p[0] + m[9] * p[1] + m[10] * p[2]];
const frame = (o, x, y, z) => [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1];
const minv = m => {
  const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
  const t = [m[3], m[7], m[11]];
  r[3] = -(r[0] * t[0] + r[1] * t[1] + r[2] * t[2]); r[7] = -(r[4] * t[0] + r[5] * t[1] + r[6] * t[2]); r[11] = -(r[8] * t[0] + r[9] * t[1] + r[10] * t[2]);
  return r;
};
const rodrigues = (v, k, ang) => { // rotate v about unit axis k
  const c = Math.cos(ang), s = Math.sin(ang), kv = cross(k, v), kd = dot(k, v) * (1 - c);
  return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
};
SM.math = { sub, add, mul, dot, cross, len, norm, I4, mmul, mapp, mrot, frame, minv, rodrigues };

function eig3(A) { // symmetric 3x3 Jacobi; returns {vals, vecs(columns as arrays)} ascending
  const a = A.map(r => r.slice()), v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 60; it++) {
    let p = 0, q = 1, mx = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > mx) { p = 0; q = 2; mx = Math.abs(a[0][2]); }
    if (Math.abs(a[1][2]) > mx) { p = 1; q = 2; mx = Math.abs(a[1][2]); }
    if (mx < 1e-15) break;
    const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
    const t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
    for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
  }
  const o = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  return { vals: o.map(i => a[i][i]), vecs: o.map(i => [v[0][i], v[1][i], v[2][i]]) };
}

/* ---------- configuration defaults (user-editable in UI) ---------- */
SM.IN = 25.4;
SM.defaultConfig = () => ({
  // tested values supplied by the user (inside radius mm, K-factor), keyed by thickness in inches
  materials: [
    { name: '0.040"', t: 0.040 * 25.4, radius: 0.039 * 25.4, k: 0.43, die: 'acute16', springback: 0 },
    { name: '0.0625"', t: 0.0625 * 25.4, radius: 0.039 * 25.4, k: 0.43, die: 'acute16', springback: 0 },
    { name: '0.125"', t: 0.125 * 25.4, radius: 0.080 * 25.4, k: 0.43, die: 'acute25', springback: 0 },
  ],
  uts: 228,            // MPa, 5052-H32 typical (editable)
  dies: [
    { id: 'acute16', segments: [1, 2, 2, 4, 8, 16], name: 'Acute Die 16 mm / 30\u00b0', v: 16, angle: 30, height: 47.29, width: 30,
      /* measured from the team's CAD of the 4" die: [y across, z up] mm, shoulders at z = 0. The 0.5" x 0.5" tang that sits in the T-slot is not part of the height. */
      points: [[-14.986,-47.295],[-14.986,-0.254],[-14.912,-0.074],[-14.732,0.0],[-8.443,0.0],[-8.207,-0.071],[-8.031,-0.246],[-2.751,-21.016],[-2.494,-21.417],[-2.012,-21.59],[2.088,-21.585],[2.441,-21.458],[2.69,-21.176],[8.534,-0.554],[8.672,-0.287],[8.938,-0.076],[9.268,0.0],[14.745,0.0],[14.902,-0.066],[14.983,-0.216],[14.948,-47.295]] },
    { id: 'acute25', segments: [1, 2, 2, 4, 8, 16], name: 'Acute Die 25 mm / 30\u00b0', v: 25, angle: 30, height: 47.29, width: 45,
      /* measured from the team's CAD of the 4" die (file named "30 mm"): V opening 1.03 in at the shoulders, 30 deg, [y across, z up] mm */
      points: [[-22.492,-47.295],[-22.492,-0.254],[-22.418,-0.074],[-22.238,0.0],[-13.124,0.0],[-12.888,-0.071],[-12.713,-0.244],[-5.065,-29.908],[-4.78,-30.33],[-4.328,-30.48],[4.366,-30.48],[4.727,-30.368],[4.989,-30.099],[13.251,-0.556],[13.414,-0.259],[13.691,-0.061],[13.985,0.0],[22.25,0.0],[22.484,-0.193],[22.492,-47.295]] },
  ],
  // Langmuir punches, profiles measured from the team's CAD (Dec 2026): [y across (+ toward the back gauge), z up] mm, tip at 0,0.
  // height = shoulder the holder clamps on; segments = lengths on hand for that punch (inches; omit = the shared set below).
  // Goosenecks are stored with the relief (throat) toward the operator; Setup can turn them round.
  // Auto choice: 30 deg narrow acute for everything; 85 deg extreme gooseneck (same 0.039" tip) when the acute cannot clear;
  // 35 deg heavy duty only for parts drawn with a 0.125" inside radius (third-party / FRC field parts), with the 88 deg gooseneck as
  // their fallback (no gooseneck has a 0.125" tip); otherwise the 88 deg gooseneck only when picked.
  punches: [
    { id: 'acute30', name: '30\u00b0 Narrow Acute Punch', segments: [1, 1, 2, 2, 4, 8, 16], angle: 30, tipRadius: 0.99, height: 117.094, maxHalfWidth: 9.52, throat: 0, primary: true, penalty: 0,
      points: [[0.0,0],[-0.29,0.036],[-0.598,0.183],[-0.808,0.386],[-0.951,0.641],[-3.199,9.012],[-3.207,76.25],[-3.422,76.677],[-9.352,82.608],[-9.491,82.828],[-9.548,83.082],[-9.549,116.713],[-9.168,117.094],[-7.136,117.094],[-7.077,116.799],[-6.881,116.525],[-6.621,116.373],[-6.324,116.334],[-5.877,116.517],[-5.63,116.931],[-5.632,117.269],[-5.78,117.572],[-6.045,117.781],[-6.374,117.856],[-6.374,132.207],[-5.612,132.969],[5.564,132.969],[6.326,132.207],[6.326,117.856],[5.997,117.781],[5.732,117.572],[5.584,117.269],[5.574,116.969],[5.801,116.542],[6.02,116.396],[6.276,116.334],[6.573,116.373],[6.833,116.525],[7.029,116.799],[7.088,117.094],[9.12,117.094],[9.501,116.713],[9.493,83.008],[9.278,82.581],[3.348,76.65],[3.155,76.213],[3.151,9.012],[0.903,0.641],[0.76,0.386],[0.55,0.183],[0.289,0.051]] },
    { id: 'gn85', name: '85\u00b0 Extreme Gooseneck Punch', angle: 85, tipRadius: 0.99, height: 115.087, maxHalfWidth: 55.57, throat: 1, primary: false, penalty: 6, segments: [1, 2, 4, 8, 16],
      points: [[0.0,0],[0.377,0.074],[0.697,0.287],[5.725,5.78],[5.806,5.978],[6.352,9.065],[6.48,9.401],[6.654,9.644],[55.172,62.591],[55.454,63.033],[55.57,63.545],[55.572,104.717],[55.472,105.02],[45.561,114.939],[45.301,115.078],[6.858,115.087],[6.619,115.147],[6.422,115.334],[6.35,115.595],[6.35,130.2],[5.588,130.962],[-5.588,130.962],[-6.35,130.2],[-6.35,115.849],[-6.021,115.775],[-5.781,115.594],[-5.629,115.335],[-5.593,114.999],[-5.668,114.747],[-5.825,114.535],[-6.262,114.33],[-6.561,114.355],[-6.857,114.518],[-7.053,114.793],[-7.112,115.087],[-9.071,115.087],[-9.579,114.579],[-9.579,98.173],[-9.529,97.953],[-9.408,97.793],[-9.211,97.684],[25.143,87.834],[25.856,87.591],[26.871,87.097],[28.091,86.216],[29.114,85.113],[29.9,83.83],[30.748,81.838],[31.398,79.773],[31.844,77.654],[32.081,75.502],[32.108,73.336],[32.043,72.255],[31.754,70.11],[31.258,68.002],[30.559,65.953],[29.664,63.981],[-4.45,4.837],[-4.489,4.547],[-4.378,4.303],[-0.73,0.321],[-0.377,0.074]] },
    { id: 'gn88', name: '88\u00b0 Gooseneck Punch', angle: 88, tipRadius: 0.76, height: 95.098, maxHalfWidth: 23.97, throat: 1, primary: false, penalty: 8, auto: false, heavyAlt: true, segments: [1, 2, 4, 8, 16],
      points: [[0.0,0],[-0.291,0.05],[-0.567,0.233],[-8.66,8.613],[-8.767,8.883],[-8.678,9.123],[0.942,20.59],[1.131,20.918],[1.234,21.283],[1.235,69.059],[1.105,69.487],[0.805,69.913],[-13.957,84.675],[-14.056,84.931],[-14.056,94.59],[-13.548,95.098],[-7.131,95.098],[-7.072,94.803],[-6.903,94.554],[-6.652,94.39],[-6.319,94.337],[-5.901,94.496],[-5.644,94.862],[-5.62,95.235],[-5.775,95.576],[-6.04,95.785],[-6.369,95.86],[-6.369,110.211],[-5.607,110.973],[5.569,110.973],[6.331,110.211],[6.331,95.86],[6.036,95.8],[5.788,95.632],[5.638,95.415],[5.569,95.123],[5.667,94.724],[5.957,94.434],[6.356,94.336],[6.716,94.44],[7.001,94.735],[7.093,95.098],[23.202,95.098],[23.493,95.04],[23.713,94.9],[23.874,94.695],[23.963,94.373],[23.953,24.563],[23.857,24.389],[0.529,0.233],[0.287,0.064]] },
    { id: 'hd35', name: '35\u00b0 Heavy Duty Punch', angle: 35, tipRadius: 3.175, height: 103.861, maxHalfWidth: 14.22, throat: 0, primary: false, penalty: 0, heavy: true, segments: [1, 2, 4, 8, 16],
      points: [[0.0,0.001],[-0.935,0.118],[-1.379,0.278],[-1.925,0.591],[-2.601,1.246],[-3.056,2.071],[-14.302,37.813],[-14.303,103.099],[-13.541,103.861],[-7.191,103.861],[-7.132,103.566],[-6.963,103.317],[-6.712,103.153],[-6.454,103.099],[-6.023,103.216],[-5.747,103.52],[-5.667,103.886],[-5.771,104.245],[-6.066,104.531],[-6.429,104.623],[-6.429,118.974],[-5.667,119.736],[5.509,119.736],[6.271,118.974],[6.271,104.623],[5.908,104.531],[5.613,104.245],[5.509,103.886],[5.589,103.52],[5.865,103.216],[6.296,103.099],[6.554,103.153],[6.805,103.317],[6.974,103.566],[7.033,103.861],[13.383,103.861],[14.145,103.099],[14.138,37.747],[2.898,2.071],[2.443,1.246],[1.767,0.591],[0.927,0.164]] },
  ],
  gooseRelief: 'auto',   // 'auto' = either way round, whichever keeps folded flanges off the back gauge; or 'front' / 'back'
  // tooling segments on hand (inches): the dies and the 30 deg punch (two 2" pieces each); other punches list their own
  segments: [1, 2, 2, 4, 8, 16], plannedSegments: [1.25, 1.5, 1.75], usePlanned: false, stackGapMax: 0.25, stackShortMax: 0.375,
  machine: { fingerWidth: 50.8, fingerBody: 76.2, fingerFoot: 25.4, fingerBelow: 9.525, slotW: 31.78, slotD: 29.2, fingerCount: 2, tonLimit: 25, bedLength: 33 * 25.4, rMin: 0, rMax: 4.8 * 25.4, fingerDieGap: 0, gaugeMargin: 6.35, tableHalf: 30, baseH: 30.23, slotHalf: 6.92, slotDepth: 13.34, bedHalf: 420.29, fingerHeight: 9.525, strokeLimit: 4 * 25.4, daylight: 9 * 25.4 },
});

/* =====================================================================
 *  analyze(): raw tessellation -> bends / panels / tree
 * ===================================================================== */
SM.analyze = function (mesh, cfg) {
  cfg = cfg || SM.defaultConfig();
  const pos = mesh.pos, nor = mesh.nor, idx = mesh.idx, nV = pos.length / 3;
  const P = i => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]];
  const Nn = i => [nor[3 * i], nor[3 * i + 1], nor[3 * i + 2]];
  const warnings = [];
  const key = p => Math.round(p[0] / 0.004) + ',' + Math.round(p[1] / 0.004) + ',' + Math.round(p[2] / 0.004);

  /* --- faces --- */
  const faces = mesh.faces.map((f, id) => {
    const set = new Set(); let area = 0;
    for (let t = f.first; t <= f.last; t++) {
      const a = idx[3 * t], b = idx[3 * t + 1], c = idx[3 * t + 2];
      set.add(a); set.add(b); set.add(c);
      area += 0.5 * len(cross(sub(P(b), P(a)), sub(P(c), P(a))));
    }
    const vs = [...set];
    return { id, first: f.first, last: f.last, vs, area, keys: new Set(vs.map(v => key(P(v)))), kind: 'other' };
  });

  /* --- classify --- */
  for (const f of faces) {
    const n = f.vs.length; if (!n) continue;
    let mn = [0, 0, 0]; for (const v of f.vs) mn = add(mn, Nn(v)); mn = norm(mn);
    let dev = 0; for (const v of f.vs) dev = Math.max(dev, 1 - dot(Nn(v), mn));
    if (dev < 2e-6) {
      let d = 0; for (const v of f.vs) d += dot(mn, P(v)); f.kind = 'plane'; f.n = mn; f.d = d / n; continue;
    }
    // cylinder test: all normals perpendicular to one axis
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const v of f.vs) { const q = Nn(v); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += q[i] * q[j] / n; }
    const E = eig3(C);
    if (E.vals[0] > 2e-5 || E.vals[1] < 1e-4) continue;
    let a = norm(E.vecs[0]);
    const tmp = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = norm(cross(a, tmp)), w = cross(a, u); // u x w = a
    // Kasa circle fit in (u,w)
    let ctr = [0, 0, 0]; for (const v of f.vs) ctr = add(ctr, P(v)); ctr = mul(ctr, 1 / n); const PL = v => sub(P(v), ctr);   // fit about the face centroid: parts placed metres from the origin lose the fit to rounding otherwise
    let Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0, Sz = 0, Sxz = 0, Syz = 0, sa = 0;
    for (const v of f.vs) {
      const p = PL(v), x = dot(p, u), y = dot(p, w), z = x * x + y * y; sa += dot(p, a);
      Sx += x; Sy += y; Sxx += x * x; Syy += y * y; Sxy += x * y; Sz += z; Sxz += x * z; Syz += y * z;
    }
    // solve [Sxx Sxy Sx; Sxy Syy Sy; Sx Sy n] [D E F]^T = -[Sxz Syz Sz]
    const M3 = [[Sxx, Sxy, Sx], [Sxy, Syy, Sy], [Sx, Sy, n]], rhs = [-Sxz, -Syz, -Sz];
    const det3 = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const dM = det3(M3); if (Math.abs(dM) < 1e-12) continue;
    const sol = [0, 1, 2].map(c => { const m = M3.map((r, i) => r.map((x, j) => j === c ? rhs[i] : x)); return det3(m) / dM; });
    const cx = -sol[0] / 2, cy = -sol[1] / 2, rr2 = cx * cx + cy * cy - sol[2];
    if (!(rr2 > 0)) continue;
    let r = Math.sqrt(rr2), c0 = add(ctr, add(add(mul(u, cx), mul(w, cy)), mul(a, sa / n)));
    // short arcs (a few degrees of a small radius) make the point fit unreliable: then intersect the surface normals instead
    { let rs0 = 0; for (const v of f.vs) { const q = sub(P(v), c0), qr = sub(q, mul(a, dot(q, a))); rs0 = Math.max(rs0, Math.abs(len(qr) - r)); }
      if (rs0 > 0.02 + 0.002 * r) {
        let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
        for (const v of f.vs) { const p = PL(v), q = Nn(v), x = dot(p, u), y = dot(p, w); let nx = dot(q, u), ny = dot(q, w); const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
          const m11 = 1 - nx * nx, m12 = -nx * ny, m22 = 1 - ny * ny; a11 += m11; a12 += m12; a22 += m22; b1 += m11 * x + m12 * y; b2 += m12 * x + m22 * y; }
        const dA = a11 * a22 - a12 * a12;
        if (Math.abs(dA) > 1e-9) { const ncx = (b1 * a22 - b2 * a12) / dA, ncy = (a11 * b2 - a12 * b1) / dA; let rs = 0; for (const v of f.vs) { const p = PL(v); rs += Math.hypot(dot(p, u) - ncx, dot(p, w) - ncy); }
          r = rs / n; c0 = add(ctr, add(add(mul(u, ncx), mul(w, ncy)), mul(a, sa / n))); f.normFit = true; }
      } }
    let res = 0, rad = 0;
    for (const v of f.vs) { const q = sub(P(v), c0), qr = sub(q, mul(a, dot(q, a))); res = Math.max(res, Math.abs(len(qr) - r)); rad += dot(Nn(v), qr) / (len(qr) || 1); }
    if (res > (f.normFit ? 0.04 : 0.02) + 0.002 * r) continue;
    f.kind = 'cyl'; f.a = a; f.cu = u; f.cw = w; f.c0 = c0; f.r = r; f.concave = rad < 0;
    // angular span (right-handed about a: angle measured from u toward w)
    const angs = f.vs.map(v => { const q = sub(P(v), c0), qr = sub(q, mul(a, dot(q, a))); return Math.atan2(dot(qr, w), dot(qr, u)); }).sort((p, q) => p - q);
    let gap = 0, gi = 0;
    for (let i = 0; i < angs.length; i++) { const g = i === angs.length - 1 ? angs[0] + 2 * PI - angs[i] : angs[i + 1] - angs[i]; if (g > gap) { gap = g; gi = i; } }
    f.a0 = angs[(gi + 1) % angs.length]; f.span = 2 * PI - gap;
    let zmin = 1e18, zmax = -1e18; for (const v of f.vs) { const z = dot(sub(P(v), c0), a); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
    f.zmin = zmin; f.zmax = zmax;
    f.radialAt = ang => add(mul(u, Math.cos(ang)), mul(w, Math.sin(ang)));
    f.midDir = f.radialAt(f.a0 + f.span / 2);
  }

  SM._dbgFaces = faces;
  /* --- pair inner (concave) with outer (convex) cylinders => bend candidates --- */
  const cyls = faces.filter(f => f.kind === 'cyl' && f.span < 2 * PI - 0.35);
  const inner = cyls.filter(f => f.concave), outer = cyls.filter(f => !f.concave);
  const coaxial = (A, B) => {
    if (Math.abs(dot(A.a, B.a)) < 0.99995) return false;
    const d = sub(B.c0, A.c0), perp = sub(d, mul(A.a, dot(d, A.a)));
    return len(perp) < ((A.span < 0.7 || B.span < 0.7 || A.normFit || B.normFit) ? 0.12 : 0.03);
  };
  const pairs = [];
  for (const I of inner) for (const O of outer) {
    if (!coaxial(I, O) || O.r <= I.r + 0.05) continue;
    if (Math.abs(O.span - I.span) > 0.02 || dot(I.midDir, mul(O.midDir, dot(I.a, O.a) > 0 ? 1 : 1)) < (I.span < 0.7 ? 0.995 : 0.9999)) continue;
    // axial overlap
    const oI = [I.zmin, I.zmax], aoff = dot(sub(O.c0, I.c0), I.a), sg = dot(I.a, O.a) > 0 ? 1 : -1;
    const o1 = sg > 0 ? O.zmin + aoff : -O.zmax + aoff, o2 = sg > 0 ? O.zmax + aoff : -O.zmin + aoff;
    if (Math.min(oI[1], o2) - Math.max(oI[0], o1) < 0.01) continue;
    pairs.push({ I, O, t: O.r - I.r });
  }
  // sheet thickness = most common (O.r - I.r)
  let t = 0;
  if (pairs.length) {
    const bins = {}; for (const p of pairs) { const k = Math.round(p.t / 0.02); bins[k] = (bins[k] || 0) + 1; }
    const best = Object.keys(bins).sort((a, b) => bins[b] - bins[a])[0]; t = +best * 0.02;
    const ts = pairs.filter(p => Math.abs(p.t - t) < 0.04).map(p => p.t); t = ts.reduce((a, b) => a + b, 0) / ts.length;
  }
  if (!t) return { ok: false, error: 'No bends found. This tool needs a solid sheet-metal body with cylindrical bend faces (not a flat pattern or a surface model).', warnings, faces };
  // outer bend faces left without an inner partner: the inner face of a short, small-radius arc is easy to mis-fit from its own
  // points, so look for a face lying exactly one thickness inside the outer cylinder and adopt the outer cylinder's axis
  if (t) {
    const pairedO = new Set(pairs.filter(p => Math.abs(p.t - t) < 0.04).map(p => p.O.id)), pairedI = new Set(pairs.filter(p => Math.abs(p.t - t) < 0.04).map(p => p.I.id));
    for (const O of outer) {
      if (pairedO.has(O.id) || O.r - t < 0.2) continue;
      const ri = O.r - t;
      for (const f of faces) {
        if (pairedI.has(f.id) || f === O || !(f.kind === 'other' || (f.kind === 'cyl' && f.concave)) || f.vs.length < 3) continue;
        let ok = true, zmin = 1e18, zmax = -1e18; for (const v of f.vs) { const q = sub(P(v), O.c0), z = dot(q, O.a), qr = sub(q, mul(O.a, z)); if (Math.abs(len(qr) - ri) > 0.03) { ok = false; break; } zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
        if (!ok || Math.min(zmax, O.zmax) - Math.max(zmin, O.zmin) < 0.01) continue;
        const u = O.cu, w = O.cw, angs = f.vs.map(v => { const q = sub(P(v), O.c0), qr = sub(q, mul(O.a, dot(q, O.a))); return Math.atan2(dot(qr, w), dot(qr, u)); }).sort((p, q) => p - q);
        let gap = 0, gi = 0; for (let i = 0; i < angs.length; i++) { const g = i === angs.length - 1 ? angs[0] + 2 * PI - angs[i] : angs[i + 1] - angs[i]; if (g > gap) { gap = g; gi = i; } }
        const span = 2 * PI - gap; if (Math.abs(span - O.span) > 0.03) continue;
        Object.assign(f, { kind: 'cyl', a: O.a, cu: u, cw: w, c0: O.c0, r: ri, concave: true, a0: angs[(gi + 1) % angs.length], span, zmin, zmax });
        f.radialAt = ang => add(mul(u, Math.cos(ang)), mul(w, Math.sin(ang))); f.midDir = f.radialAt(f.a0 + f.span / 2);
        pairs.push({ I: f, O, t }); pairedO.add(O.id); pairedI.add(f.id); break;
      }
    }
    // symmetric fallback: inner bend faces left without an outer partner (e.g., slight draft/chord error on outer fillet)
    for (const I of inner) {
      if (pairedI.has(I.id)) continue;
      const ro = I.r + t;
      for (const f of faces) {
        if (pairedO.has(f.id) || f === I || !(f.kind === 'other' || (f.kind === 'cyl' && !f.concave)) || f.vs.length < 3) continue;
        let ok = true, zmin = 1e18, zmax = -1e18; for (const v of f.vs) { const q = sub(P(v), I.c0), z = dot(q, I.a), qr = sub(q, mul(I.a, z)); if (Math.abs(len(qr) - ro) > 0.035) { ok = false; break; } zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
        if (!ok || Math.min(zmax, I.zmax) - Math.max(zmin, I.zmin) < 0.01) continue;
        const u = I.cu, w = I.cw, angs = f.vs.map(v => { const q = sub(P(v), I.c0), qr = sub(q, mul(I.a, dot(q, I.a))); return Math.atan2(dot(qr, w), dot(qr, u)); }).sort((p, q) => p - q);
        let gap = 0, gi = 0; for (let i = 0; i < angs.length; i++) { const g = i === angs.length - 1 ? angs[0] + 2 * PI - angs[i] : angs[i + 1] - angs[i]; if (g > gap) { gap = g; gi = i; } }
        const span = 2 * PI - gap; if (Math.abs(span - I.span) > 0.04) continue;
        const radialAt = ang => add(mul(u, Math.cos(ang)), mul(w, Math.sin(ang)));
        const midDir = radialAt(angs[(gi + 1) % angs.length] + span / 2);
        if (dot(I.midDir, midDir) < (I.span < 0.7 ? 0.99 : 0.995)) continue;
        Object.assign(f, { kind: 'cyl', a: I.a, cu: u, cw: w, c0: I.c0, r: ro, concave: false, a0: angs[(gi + 1) % angs.length], span, zmin, zmax, radialAt, midDir });
        pairs.push({ I, O: f, t }); pairedO.add(f.id); pairedI.add(I.id); break;
      }
    }
  }
  if (SM._dbg) console.log('pairs', pairs.map(p => p.I.id + '/' + p.O.id + ':' + p.t.toFixed(2)).join(' '), 't', t);
  const pairOf = new Map(); for (const p of pairs) if (Math.abs(p.t - t) < 0.04 && !pairOf.has(p.I.id)) pairOf.set(p.I.id, p);

  /* --- planar faces -> panels (pairs of parallel faces t apart) --- */
  const planes = faces.filter(f => f.kind === 'plane');
  const basis = n => { const tmp = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]; const e1 = norm(cross(n, tmp)); return [e1, cross(n, e1)]; };
  const bbox2 = (f, B) => { let a = 1e18, b = 1e18, c = -1e18, d = -1e18; for (const v of f.vs) { const p = P(v), x = dot(p, B[0]), y = dot(p, B[1]); a = Math.min(a, x); c = Math.max(c, x); b = Math.min(b, y); d = Math.max(d, y); } return [a, b, c, d]; };
  const partnerOf = Q => {
    const B = basis(Q.n), bq = bbox2(Q, B); let best = null, bo = 0;
    for (const R of planes) {
      if (R === Q || dot(R.n, Q.n) > -0.9999) continue;
      if (Math.abs(-R.d - (Q.d - t)) > 0.03) continue;
      const br = bbox2(R, B), ov = Math.max(0, Math.min(bq[2], br[2]) - Math.max(bq[0], br[0])) * Math.max(0, Math.min(bq[3], br[3]) - Math.max(bq[1], br[1]));
      if (ov > bo) { bo = ov; best = R; }
    }
    return best;
  };
  const panels = [], faceToPanel = new Map();
  const panelFor = Q => {
    if (faceToPanel.has(Q.id)) return faceToPanel.get(Q.id);
    const R = partnerOf(Q); if (R && faceToPanel.has(R.id)) { faceToPanel.set(Q.id, faceToPanel.get(R.id)); return faceToPanel.get(Q.id); }
    const pn = { id: panels.length, faces: R ? [Q, R] : [Q], area: Q.area, n: Q.n, d: Q.d, partner: !!R };
    panels.push(pn); faceToPanel.set(Q.id, pn.id); if (R) faceToPanel.set(R.id, pn.id);
    if (!R) warnings.push('A flat face has no partner face one sheet-thickness away (face #' + Q.id + ').');
    return pn.id;
  };

  /* --- bend pieces: one per inner cylinder face, with the two tangent panels --- */
  const pieces = [];
  for (const [iid, pr] of pairOf) {
    const I = pr.I, ends = [[], []];
    for (const Q of planes) {
      if (Math.abs(dot(Q.n, I.a)) > 2e-3) continue;
      if (Math.abs(Math.abs(dot(Q.n, sub(I.c0, mul(Q.n, 0))) - Q.d) - I.r) > 0.05) continue;
      let shared = 0, angSum = 0;
      for (const v of I.vs) if (Q.keys.has(key(P(v)))) { shared++; const q = sub(P(v), I.c0), qr = sub(q, mul(I.a, dot(q, I.a))); let ang = Math.atan2(dot(qr, I.cw), dot(qr, I.cu)) - I.a0; ang = ((ang % (2 * PI)) + 3 * PI) % (2 * PI) - PI; angSum += ang; }
      if (shared < 2) continue;
      (angSum / shared < I.span / 2 ? ends[0] : ends[1]).push(Q);
    }
    if (SM._dbg) console.log('inner', I.id, 'span', (I.span*57.3).toFixed(1), 'ends', ends[0].map(q=>q.id), ends[1].map(q=>q.id));
    if (!ends[0].length || !ends[1].length) continue; // hole / corner round, not a bend
    const QA = ends[0].sort((x, y) => y.area - x.area)[0], QB = ends[1].sort((x, y) => y.area - x.area)[0];
    const pa = panelFor(QA), pb = panelFor(QB);
    if (pa === pb) continue;
    // exact end directions / bend angle from the two analytic tangent planes
    const endDir = Q => { let sm = [0, 0, 0], c = 0; for (const v of I.vs) if (Q.keys.has(key(P(v)))) { sm = add(sm, P(v)); c++; } const q = sub(mul(sm, 1 / c), I.c0), qr = sub(q, mul(I.a, dot(q, I.a))); return norm(dot(Q.n, qr) > 0 ? mul(Q.n, -1) : Q.n) && (dot(mul(Q.n, -1), qr) > 0 ? mul(Q.n, -1) : Q.n); };
    const eA = endDir(QA), eB = endDir(QB), cr = cross(eA, eB);
    let th = Math.acos(Math.max(-1, Math.min(1, dot(eA, eB)))), ax = len(cr) > 1e-6 ? norm(cr) : I.a;
    if (Math.abs(th - I.span) > 0.03) { th = I.span; ax = I.a; }
    pieces.push({ id: pieces.length, inner: I, outers: [pr.O], panelA: pa, panelB: pb, theta: th, r: I.r, eA, eB, ax });
  }
  if (!pieces.length) return { ok: false, error: 'Cylindrical faces were found but none connect two flat flanges, so no bends could be identified.', warnings, faces };
  // extra outer faces (split bends) -> nearest piece
  const usedOuter = new Set(pieces.map(p => p.outers[0].id));
  for (const O of outer) if (!usedOuter.has(O.id)) for (const pc of pieces) if (coaxial(pc.inner, O) && Math.abs(O.r - pc.inner.r - t) < 0.05 && Math.abs(O.span - pc.theta) < 0.02) { pc.outers.push(O); break; }

  /* --- panel graph -> spanning tree from the largest panel --- */
  const used = new Set(); pieces.forEach(p => { used.add(p.panelA); used.add(p.panelB); });
  let rootId = [...used].sort((a, b) => panels[b].area - panels[a].area)[0];
  const adj = panels.map(() => []); pieces.forEach(p => { adj[p.panelA].push(p); adj[p.panelB].push(p); });
  const seen = new Set([rootId]), queue = [rootId], edges = [], treePieces = new Set(), pairEdges = new Map();
  while (queue.length) {
    const cur = queue.shift();
    for (const pc of adj[cur]) {
      const other = pc.panelA === cur ? pc.panelB : pc.panelA;
      const pk = Math.min(cur, other) + ':' + Math.max(cur, other);
      if (seen.has(other)) {
        const existing = pairEdges.get(pk);
        if (existing) {
          for (const e of existing) {
            if (!treePieces.has(pc.id) && coaxial(e.piece.inner, pc.inner) && Math.abs(e.piece.theta - pc.theta) < 0.02 && dot(e.piece.inner.midDir, pc.inner.midDir) > 0.99) {
              e.pieces.push(pc);
              if ((pc.inner.zmax - pc.inner.zmin) > (e.piece.inner.zmax - e.piece.inner.zmin)) e.piece = pc;
              treePieces.add(pc.id);
              break;
            }
          }
        }
        continue;
      }
      seen.add(other); queue.push(other); treePieces.add(pc.id);
      const e = { i: edges.length, piece: pc, pieces: [pc], parent: cur, child: other, parentEnd: pc.panelA === cur ? 0 : 1 };
      edges.push(e);
      if (!pairEdges.has(pk)) pairEdges.set(pk, []);
      pairEdges.get(pk).push(e);
    }
  }
  const extra = pieces.filter(p => !treePieces.has(p.id));
  if (extra.length) warnings.push(extra.length + ' bend(s) close a loop (box-like geometry) and cannot be unfolded independently; they are shown in the folded position.');
  const unreached = [...used].filter(p => !seen.has(p));
  if (unreached.length) warnings.push('Some flat regions are not connected to the main sheet through bends and are left in place.');

  const model = { ok: true, mesh, nV, faces, panels, pieces, edges, root: rootId, t, warnings, cfgUsed: null, treePieces };
  assignZones(model, P, Nn, key);
  return model;
};

/* ---------- vertex -> zone assignment ---------- */
function assignZones(m, P, Nn, key) {
  const nV = m.nV, zT = new Int8Array(nV).fill(-1), zI = new Int32Array(nV).fill(-1);
  const hash = new Map();
  const put = (v, type, id) => {
    zT[v] = type; zI[v] = id;
    const k = key(P(v));
    let arr = hash.get(k);
    if (!arr) { arr = []; hash.set(k, arr); }
    for (let i = 0; i < arr.length; i++) if (arr[i][0] === type && arr[i][1] === id) return;
    arr.push([type, id]);
  };
  m.panels.forEach(pn => pn.faces.forEach(f => f.vs.forEach(v => put(v, 0, pn.id))));
  m.pieces.forEach(pc => { pc.inner.vs.forEach(v => put(v, 1, pc.id)); pc.outers.forEach(o => o.vs.forEach(v => put(v, 1, pc.id))); });
  const loose = [];
  for (const f of m.faces) {
    let anyUnassigned = false;
    for (let i = 0; i < f.vs.length; i++) if (zT[f.vs[i]] < 0) { anyUnassigned = true; break; }
    if (!anyUnassigned) continue;
    const counts = new Map();
    const cands = new Array(f.vs.length);
    for (let i = 0; i < f.vs.length; i++) {
      const arr = hash.get(key(P(f.vs[i])));
      cands[i] = arr || null;
      if (arr) {
        for (let j = 0; j < arr.length; j++) {
          const zk = arr[j][0] + ':' + arr[j][1];
          counts.set(zk, (counts.get(zk) || 0) + 1);
        }
      }
    }
    for (let i = 0; i < f.vs.length; i++) {
      const v = f.vs[i];
      if (zT[v] >= 0) continue;
      const arr = cands[i];
      if (!arr) { loose.push(v); continue; }
      let best = arr[0], bestCount = -1;
      for (let j = 0; j < arr.length; j++) {
        const c = counts.get(arr[j][0] + ':' + arr[j][1]) || 0;
        if (c > bestCount) { bestCount = c; best = arr[j]; }
      }
      zT[v] = best[0]; zI[v] = best[1];
    }
  }
  // geometric fallback
  for (const v of loose) {
    const p = P(v); let got = false;
    for (const pc of m.pieces) {
      const I = pc.inner, q = sub(p, I.c0), z = dot(q, I.a), qr = sub(q, mul(I.a, z)), rho = len(qr);
      if (z < I.zmin - 0.05 || z > I.zmax + 0.05 || rho < I.r - 0.05 || rho > I.r + m.t + 0.05) continue;
      let ang = Math.atan2(dot(qr, I.cw), dot(qr, I.cu)) - I.a0; ang = ((ang % (2 * PI)) + 2 * PI) % (2 * PI);
      if (ang <= I.span + 1e-3) { zT[v] = 1; zI[v] = pc.id; got = true; break; }
    }
    if (got) continue;
    let bd = 1e18, bp = 0;
    for (const pn of m.panels) { if (!pn.faces) continue; for (const f of pn.faces) for (const w of f.vs) { const d = len(sub(P(w), p)); if (d < bd) { bd = d; bp = pn.id; } } }
    zT[v] = 0; zI[v] = bp;
  }
  m.zT = zT; m.zI = zI;
}

/* =====================================================================
 *  Kinematics: given K-factor build per-edge frames, per-vertex bend coords
 * ===================================================================== */
SM.buildKinematics = function (m, K) {
  const pos = m.mesh.pos; const P = i => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]];
  m.K = K;
  m._planCache = null;
  m._gpose = null;
  m._uniq = null;
  for (const e of m.edges) {
    const I = e.piece.inner, th = e.piece.theta;
    const ax0 = e.piece.ax, eA = e.piece.eA, eB = e.piece.eB;
    const ep = e.parentEnd === 0 ? eA : eB;
    const u = e.parentEnd === 0 ? norm(cross(ax0, ep)) : mul(norm(cross(ax0, ep)), -1);
    const nc = mul(ep, -1), ax = norm(cross(u, nc));
    e.ep = ep; e.u = u; e.nc = nc; e.ax = ax; e.theta = th; e.rhoN = I.r + K * m.t; e.BA = th * e.rhoN;
    e.c0 = I.c0; e.E = add(I.c0, mul(ep, e.rhoN));
    const O0 = pointAt(e, th, e.rhoN, 0, 0);
    e.FcInv = minv(frame(O0, add(mul(u, Math.cos(th)), mul(nc, Math.sin(th))), sub(mul(nc, Math.cos(th)), mul(u, Math.sin(th))), ax));
  }
  const nV = m.nV; m.bF = new Float32Array(nV); m.bEps = new Float32Array(nV); m.bW = new Float32Array(nV);
  m.edgeOfPiece = new Map();
  for (const e of m.edges) for (const pc of (e.pieces || [e.piece])) m.edgeOfPiece.set(pc.id, e);
  for (let v = 0; v < nV; v++) {
    if (m.zT[v] !== 1) continue;
    const e = m.edgeOfPiece.get(m.zI[v]); if (!e) continue;
    const q = sub(P(v), e.c0), w = dot(q, e.ax), qr = sub(q, mul(e.ax, w)), rho = len(qr);
    let phi = Math.atan2(dot(qr, e.u), dot(qr, e.ep)); phi = Math.max(0, Math.min(e.theta, phi));
    m.bF[v] = phi / e.theta; m.bEps[v] = e.rhoN - rho; m.bW[v] = w;
  }
  // choose "up" so that most bends fold upward in the flat state; orient display frame
  const T0 = SM.panelTransforms(m, m.edges.map(() => 0));
  let sum = 0; m.edges.forEach(e => { e.dirRaw = Math.sign(dot(mrot(T0[e.parent], e.nc), m.panels[m.root].n)) || 1; sum += e.dirRaw; });
  m.up = sum >= 0 ? m.panels[m.root].n : mul(m.panels[m.root].n, -1);
  m.edges.forEach(e => { e.dir = sum >= 0 ? e.dirRaw : -e.dirRaw; });
  // bend groups (collinear identical bends = one brake operation)
  const groups = [];
  for (const e of m.edges) {
    const T = T0[e.parent], p0 = mapp(T, e.E), a0 = norm(mrot(T, e.ax));
    let g = groups.find(g => Math.abs(dot(g.axis, a0)) > 0.9999 && Math.abs(e.theta - g.theta) < 0.01 && Math.abs(e.piece.r - g.r) < 0.02 && e.dir === g.dir && len(cross(sub(p0, g.p0), g.axis)) < 0.1);
    if (!g) { g = { id: groups.length, edges: [], axis: a0, p0, theta: e.theta, r: e.piece.r, dir: e.dir }; groups.push(g); }
    g.edges.push(e); e.group = g.id;
  }
  m.groups = groups;
  return m;
};

function pointAt(e, phi, rho, eps, w) {
  const s2 = Math.sin(phi / 2), omc = 2 * s2 * s2, c = Math.cos(phi), s = Math.sin(phi);
  const a = rho * omc + eps * c, b = (rho - eps) * s;
  return [e.E[0] + e.nc[0] * a + e.u[0] * b + e.ax[0] * w, e.E[1] + e.nc[1] * a + e.u[1] * b + e.ax[1] * w, e.E[2] + e.nc[2] * a + e.u[2] * b + e.ax[2] * w];
}
SM.pointAt = pointAt;

/* panel transforms for fold fractions s[i] (0 = flat, 1 = folded) */
SM.panelTransforms = function (m, s) {
  const T = new Array(m.panels.length); T[m.root] = I4();
  for (const e of m.edges) {
    const al = Math.max(s[e.i] * e.theta, 1e-6), rho = e.BA / al, c = Math.cos(al), sn = Math.sin(al);
    const O = pointAt(e, al, rho, 0, 0);
    const Fc = frame(O, add(mul(e.u, c), mul(e.nc, sn)), sub(mul(e.nc, c), mul(e.u, sn)), e.ax);
    T[e.child] = mmul(T[e.parent], mmul(Fc, e.FcInv));
  }
  for (let i = 0; i < T.length; i++) if (!T[i]) T[i] = I4();
  return T;
};

/* pose the whole mesh; returns {pos, nor, T}.  `s` = per-edge fraction */
SM.poseMesh = function (m, s, outPos, outNor, subset, skipNor) {
  const T = SM.panelTransforms(m, s), pos = m.mesh.pos, nor = m.mesh.nor, nV = m.nV;
  const op = outPos || new Float32Array(nV * 3), on = skipNor ? null : (outNor || new Float32Array(nV * 3));
  const needNor = !subset && !skipNor;
  const nE = m.edges.length;
  const cacheAl = new Float64Array(nE), cacheRho = new Float64Array(nE);
  for (let i = 0; i < nE; i++) { const al = Math.max(s[i] * m.edges[i].theta, 1e-6); cacheAl[i] = al; cacheRho[i] = m.edges[i].BA / al; }
  const cnt = subset ? subset.length : nV;
  const zT = m.zT, zI = m.zI, edgeOfPiece = m.edgeOfPiece, bF = m.bF, bEps = m.bEps, bW = m.bW, pieces = m.pieces, root = m.root;
  for (let k = 0; k < cnt; k++) {
    const v = subset ? subset[k] : k;
    const v3 = 3 * v, px = pos[v3], py = pos[v3 + 1], pz = pos[v3 + 2];
    if (zT[v] === 1 && edgeOfPiece.has(zI[v])) {
      const e = edgeOfPiece.get(zI[v]), ei = e.i, al = cacheAl[ei], rho = cacheRho[ei], f = bF[v];
      const phi = f * al, s2 = Math.sin(phi * 0.5), omc = 2 * s2 * s2, c = Math.cos(phi), sn = Math.sin(phi);
      const eps = bEps[v], w = bW[v], a = rho * omc + eps * c, b = (rho - eps) * sn;
      const gx = e.E[0] + e.nc[0] * a + e.u[0] * b + e.ax[0] * w;
      const gy = e.E[1] + e.nc[1] * a + e.u[1] * b + e.ax[1] * w;
      const gz = e.E[2] + e.nc[2] * a + e.u[2] * b + e.ax[2] * w;
      const Tp = T[e.parent];
      op[v3] = Tp[0] * gx + Tp[1] * gy + Tp[2] * gz + Tp[3];
      op[v3 + 1] = Tp[4] * gx + Tp[5] * gy + Tp[6] * gz + Tp[7];
      op[v3 + 2] = Tp[8] * gx + Tp[9] * gy + Tp[10] * gz + Tp[11];
      if (needNor) {
        const nn = mrot(Tp, rodrigues([nor[v3], nor[v3 + 1], nor[v3 + 2]], e.ax, f * (al - e.theta)));
        on[v3] = nn[0]; on[v3 + 1] = nn[1]; on[v3 + 2] = nn[2];
      }
    } else {
      const pi = zT[v] === 0 ? zI[v] : (pieces[zI[v]] ? pieces[zI[v]].panelA : root);
      const Tp = T[pi];
      op[v3] = Tp[0] * px + Tp[1] * py + Tp[2] * pz + Tp[3];
      op[v3 + 1] = Tp[4] * px + Tp[5] * py + Tp[6] * pz + Tp[7];
      op[v3 + 2] = Tp[8] * px + Tp[9] * py + Tp[10] * pz + Tp[11];
      if (needNor) {
        const nx = nor[v3], ny = nor[v3 + 1], nz = nor[v3 + 2];
        on[v3] = Tp[0] * nx + Tp[1] * ny + Tp[2] * nz;
        on[v3 + 1] = Tp[4] * nx + Tp[5] * ny + Tp[6] * nz;
        on[v3 + 2] = Tp[8] * nx + Tp[9] * ny + Tp[10] * nz;
      }
    }
  }
  return { pos: op, nor: on, T };
};

/* flat-pattern size (min-area bounding rectangle in the root plane) + per-bend table */
function convexHull2D(pts) {
  const n = pts.length;
  if (n <= 3) return pts;
  const s = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross2 = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (let i = 0; i < n; i++) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], s[i]) <= 0) lower.pop();
    lower.push(s[i]);
  }
  const upper = [];
  for (let i = n - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], s[i]) <= 0) upper.pop();
    upper.push(s[i]);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}
SM.flatInfo = function (m) {
  const pose = SM.poseMesh(m, m.edges.map(() => 0));
  const up = m.up, e1 = norm(cross(up, Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(up, e1);
  const ug = SM.uniqueGeom(m), uV = ug.uniqV, P = pose.pos;
  const pts = new Array(uV.length);
  let zmin = 1e18, zmax = -1e18;
  for (let i = 0; i < uV.length; i++) {
    const v3 = 3 * uV[i], x = P[v3], y = P[v3 + 1], z = P[v3 + 2];
    pts[i] = [x * e1[0] + y * e1[1] + z * e1[2], x * e2[0] + y * e2[1] + z * e2[2]];
    const dz = x * up[0] + y * up[1] + z * up[2];
    if (dz < zmin) zmin = dz;
    if (dz > zmax) zmax = dz;
  }
  const hull = convexHull2D(pts);
  let best = null;
  for (let a = 0; a < 90; a += 0.5) {
    const c = Math.cos(a * D2R), s = Math.sin(a * D2R); let x0 = 1e18, x1 = -1e18, y0 = 1e18, y1 = -1e18;
    for (let i = 0; i < hull.length; i++) { const p = hull[i], x = p[0] * c + p[1] * s, y = -p[0] * s + p[1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const A = (x1 - x0) * (y1 - y0); if (!best || A < best.A - 1e-6) best = { A, w: x1 - x0, h: y1 - y0, a };
  }
  return { width: Math.max(best.w, best.h), height: Math.min(best.w, best.h), flatThickness: zmax - zmin, pose };
};

SM.bendTable = function (m, cfg) {
  return m.groups.map((g, gi) => {
    const th = g.theta, r = g.r, t = m.t, K = m.K;
    const BA = th * (r + K * t), osb = (r + t) * Math.tan(th / 2), BD = 2 * osb - BA;
    // bend length = union of axial extents of the group's pieces
    let L = 0; g.edges.forEach(e => { for (const pc of (e.pieces || [e.piece])) L += pc.inner.zmax - pc.inner.zmin; });
    return { group: g.id, angle: th * R2D, radius: r, bendAllowance: BA, bendDeduction: BD, length: L, dir: g.dir, outsideSetback: osb, pieces: g.edges.length };
  });
};

SM.matchMaterial = function (cfg, t, m) {
  let best = null, bd = 1e9; for (const mt of cfg.materials) { const d = Math.abs(mt.t - t); if (d < bd) { bd = d; best = mt; } }
  // FIRST field elements (GE-xxxxx files) in 0.125" sheet drawn with a 0.125" inside radius: made with the 35 deg heavy duty punch, which
  // gives about 0.125" in 0.125" 5052, so the part is unfolded with that radius and K 0.43 (our own parts use the tested 0.080")
  if (m && SM.isFieldRadius(m)) return Object.assign({}, best, { name: best.name + ' field element', radius: 0.125 * 25.4, k: 0.43, field: true });
  return best;
};
SM.isFieldRadius = function (m) {
  if (!m || !m.fieldPart || Math.abs(m.t - 3.175) > 0.25 || !m.groups || !m.groups.length) return false;
  const rs = m.groups.map(g => g.r || 0).sort((a, b) => a - b), med = rs[Math.floor(rs.length / 2)];
  return Math.abs(med - 3.175) < 0.6;
};
SM.materialDelta = (cfg, t) => Math.abs(SM.matchMaterial(cfg, t).t - t);

/* =====================================================================
 *  PRESS BRAKE PLANNER
 *  Brake frame: X along the beam, Y front(-) to back(+) (back gauge side), Z up.
 *  The die V-centre is at Y=0, die top (shoulders) at Z=0, punch descends from +Z.
 * ===================================================================== */
const polyArea2 = poly => { let a = 0; for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
function pip(poly, y, z) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a[1] > z) !== (b[1] > z) && y < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; }
function distEdges(poly, y, z) { let d = 1e18; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length], ex = b[0] - a[0], ez = b[1] - a[1], l2 = ex * ex + ez * ez; let t = l2 ? ((y - a[0]) * ex + (z - a[1]) * ez) / l2 : 0; t = Math.max(0, Math.min(1, t)); d = Math.min(d, Math.hypot(y - a[0] - t * ex, z - a[1] - t * ez)); } return d; }
function inside(poly, y, z, margin) { return pip(poly, y, z) && distEdges(poly, y, z) > margin; }
function compilePoly(poly) {
  const n = poly.length;
  const ay = new Float64Array(n), az = new Float64Array(n), by = new Float64Array(n), bz = new Float64Array(n);
  const ex = new Float64Array(n), ez = new Float64Array(n), invL2 = new Float64Array(n), slope = new Float64Array(n);
  let minY = 1e18, maxY = -1e18, minZ = 1e18, maxZ = -1e18;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    ay[i] = a[0]; az[i] = a[1]; by[i] = b[0]; bz[i] = b[1];
    ex[i] = b[0] - a[0]; ez[i] = b[1] - a[1];
    const l2 = ex[i] * ex[i] + ez[i] * ez[i];
    invL2[i] = l2 ? 1 / l2 : 0;
    slope[i] = Math.abs(ez[i]) > 1e-18 ? ex[i] / ez[i] : 0;
    if (a[0] < minY) minY = a[0]; if (a[0] > maxY) maxY = a[0];
    if (a[1] < minZ) minZ = a[1]; if (a[1] > maxZ) maxZ = a[1];
  }
  return { n, ay, az, by, bz, ex, ez, invL2, slope, minY, maxY, minZ, maxZ };
}
function _pipAndDistSq(cp, y, z) {
  const n = cp.n, ay = cp.ay, az = cp.az, by = cp.by, bz = cp.bz, ex = cp.ex, ez = cp.ez, invL2 = cp.invL2;
  let c = false, md2 = 1e18;
  for (let i = 0; i < n; i++) {
    if ((az[i] > z) !== (bz[i] > z) && y < cp.slope[i] * (z - az[i]) + ay[i]) c = !c;
    let t = (y - ay[i]) * ex[i] + (z - az[i]) * ez[i];
    if (t <= 0) t = 0;
    else { const il2 = invL2[i]; if (!il2) t = 0; else { t *= il2; if (t > 1) t = 1; } }
    const dy = y - ay[i] - t * ex[i], dz = z - az[i] - t * ez[i], d2 = dy * dy + dz * dz;
    if (d2 < md2) md2 = d2;
  }
  return c ? md2 : -md2;
}
function buildPolyGrid(cp, marginSq) {
  const span = Math.max(cp.maxY - cp.minY, cp.maxZ - cp.minZ);
  const h = span > 250 ? 2 : 0.5, invH = 1 / h;
  const ny = Math.floor((cp.maxY - cp.minY) * invH) + 1;
  const nz = Math.floor((cp.maxZ - cp.minZ) * invH) + 1;
  const data = new Uint8Array(ny * nz);
  const margin = Math.sqrt(marginSq), cellDiag = Math.SQRT1_2 * h + 1e-4;
  const pad = margin + cellDiag, padSq = pad * pad;
  const minY = cp.minY, minZ = cp.minZ;
  for (let iy = 0; iy < ny; iy++) {
    const cy = minY + (iy + 0.5) * h, row = iy * nz;
    for (let iz = 0; iz < nz; iz++) {
      const cz = minZ + (iz + 0.5) * h;
      const r = _pipAndDistSq(cp, cy, cz);
      if (Math.abs(r) <= padSq) data[row + iz] = 254;
      else if (r > 0) data[row + iz] = 255;
      else {
        const safeR = Math.sqrt(-r) - pad;
        data[row + iz] = safeR > 0 ? Math.min(253, (safeR * 2) | 0) : 0;
      }
    }
  }
  return { invH, ny, nz, minY, minZ, data };
}
function insideFast(cp, y, z, marginSq) {
  if (y < cp.minY || y > cp.maxY || z < cp.minZ || z > cp.maxZ) return false;
  let gr = marginSq === 0.1225 ? cp._g12 : (marginSq === 0.25 ? cp._g25 : null);
  if (!gr && (marginSq === 0.1225 || marginSq === 0.25)) {
    cp._calls = (cp._calls || 0) + 1;
    if (cp._calls >= 8) {
      gr = buildPolyGrid(cp, marginSq);
      if (marginSq === 0.1225) cp._g12 = gr; else cp._g25 = gr;
    }
  }
  if (gr) {
    const iy = ((y - gr.minY) * gr.invH) | 0, iz = ((z - gr.minZ) * gr.invH) | 0;
    if (iy >= 0 && iy < gr.ny && iz >= 0 && iz < gr.nz) {
      const gv = gr.data[iy * gr.nz + iz];
      if (gv !== 254) return gv === 255;
    }
  }
  const n = cp.n, ay = cp.ay, az = cp.az, by = cp.by, bz = cp.bz;
  let c = false;
  for (let i = 0; i < n; i++) {
    if ((az[i] > z) !== (bz[i] > z) && y < cp.slope[i] * (z - az[i]) + ay[i]) c = !c;
  }
  if (!c) return false;
  const ex = cp.ex, ez = cp.ez, invL2 = cp.invL2;
  for (let i = 0; i < n; i++) {
    let t = (y - ay[i]) * ex[i] + (z - az[i]) * ez[i];
    if (t <= 0) t = 0;
    else {
      const il2 = invL2[i];
      if (!il2) t = 0;
      else { t *= il2; if (t > 1) t = 1; }
    }
    const dy = y - ay[i] - t * ex[i], dz = z - az[i] - t * ez[i];
    if (dy * dy + dz * dz <= marginSq) return false;
  }
  return true;
}
function pipFast(cp, y, z) {
  if (y < cp.minY || y > cp.maxY || z < cp.minZ || z > cp.maxZ) return false;
  const n = cp.n, ay = cp.ay, az = cp.az, bz = cp.bz;
  let c = false;
  for (let i = 0; i < n; i++) {
    if ((az[i] > z) !== (bz[i] > z) && y < cp.slope[i] * (z - az[i]) + ay[i]) c = !c;
  }
  return c;
}
const _FRAME_CP = compilePoly((() => {
  const P = [[12.7, -335.0], [12.7, -68.3]];
  for (let i = 0; i <= 8; i++) { const a = -Math.PI / 2 - Math.PI / 2 * i / 8; P.push([-(-87.1 + 50.8 * Math.cos(a)), (12.7 + 50.8 * Math.sin(a)) - 30.2]); }
  for (let i = 0; i <= 8; i++) { const a = Math.PI - Math.PI / 2 * i / 8; P.push([-(-87.1 + 50.8 * Math.cos(a)), (146.0 + 50.8 * Math.sin(a)) - 30.2]); }
  P.push([33.2, 166.6], [33.2, 268.2], [393.7, 268.2], [393.7, -335.0]);
  return P;
})());
const _HOLDER_MOUNT_CP = compilePoly([[6.3, 119.7], [18.9, 119.7], [18.9, 184.4], [-9.2, 184.4], [-9.2, 159.0], [-3.7, 159.0], [-3.7, 154.5], [-2.6, 154.5], [-2.6, 135.5], [6.3, 135.5]]);
const _CP_CACHE = new WeakMap();
const _DIE_CP_CACHE = new Map();
const _PUNCH_CP_CACHE = new Map();
function getCompiledPoly(poly) {
  let cp = _CP_CACHE.get(poly);
  if (!cp) { cp = compilePoly(poly); _CP_CACHE.set(poly, cp); }
  return cp;
}
function getDieCompiled(die) {
  const k = die.points ? die.id + ':' + die.points.length : `${die.id}|${die.v}|${die.angle}|${die.width}|${die.height}`;
  let cp = _DIE_CP_CACHE.get(k);
  if (!cp) { const pts = SM.dieProfile(die); cp = compilePoly(pts); cp.pts = pts; _DIE_CP_CACHE.set(k, cp); }
  return cp;
}
function getPunchCompiled(pu) {
  const k = pu.points ? `${pu.id}|${pu.reliefBack ? 1 : 0}|${pu.throat ? 1 : 0}|p` : `${pu.id}|${pu.angle}|${pu.maxHalfWidth}|${pu.height}|${pu.tipRadius}|${pu.throat || 0}|${pu.reliefBack ? 1 : 0}`;
  let cp = _PUNCH_CP_CACHE.get(k);
  if (!cp) { const pts = SM.punchPoints(pu); cp = compilePoly(pts); cp.pts = pts; _PUNCH_CP_CACHE.set(k, cp); }
  return cp;
}
SM._inside = inside;

SM.dieProfile = function (d) { // (y,z) polygon of die material; shoulders at z=0
  if (d.points && d.points.length >= 3) return d.points.map(q => [q[0], q[1]]);
  const half = d.v / 2, depth = half / Math.tan(d.angle * D2R / 2), W = d.width / 2, H = d.height;
  return [[-W, -H], [W, -H], [W, 0], [half, 0], [0, -depth], [-half, 0], [-W, 0]];
};
/* Punch outline as (y,z) points with the tip at (0,0): +y toward the back gauge, +z up.  If the punch has measured `points` (mm) they are used as is;
 * otherwise the outline is built from angle, tip radius, height, body half-width (maxHalfWidth) and, for goosenecks, the throat. */
SM.punchPoints = function (p) {
  if (p.points && p.points.length >= 3) { const sg = p.throat && p.reliefBack ? -1 : 1; return p.points.map(q => [sg * q[0], q[1]]); }
  const ha = p.angle * D2R / 2, hw = Math.min(p.maxHalfWidth, p.height * Math.tan(ha)), hz = hw / Math.tan(ha), r = p.tipRadius;
  if (!p.throat) return [[-r, 0], [r, 0], [hw, hz], [hw, p.height], [-hw, p.height], [-hw, hz]];
  const th = p.throat, hf = hw + 12; // gooseneck: body set back from the tip, relief on the +Y side
  return [[-r, 0], [r, 0], [hw, hz], [hw - th * 0.6, hz + 8], [hw - th, hz + th * 0.9], [hw - th, p.height], [-hf, p.height], [-hf, hz + 10], [-hw, hz]];
};
SM.punchProfile = function (p, tipZ) { return SM.punchPoints(p).map(q => [q[0], q[1] + tipZ]); };

/* pre-pick a decimated sample of mesh vertices for collision work */
SM.collisionSample = function (m, maxN) {
  const seen = new Map(), out = [], pos = m.mesh.pos;
  for (let v = 0; v < m.nV; v++) { const k = Math.round(pos[3 * v] / 0.5) + ',' + Math.round(pos[3 * v + 1] / 0.5) + ',' + Math.round(pos[3 * v + 2] / 0.5); if (!seen.has(k)) { seen.set(k, 1); out.push(v); } }
  if (out.length <= maxN) return out;
  const step = out.length / maxN, r = []; for (let i = 0; i < maxN; i++) r.push(out[Math.floor(i * step)]); return r;
};

/* Pose the part in the brake for bend-group `g`, with set `formed` (Set of group ids already folded),
 * progress sg in [0,1], side flip (0/1).  Returns brake-frame positions for the vertex list `vl`. */
SM.brakePose = function (m, g, formed, sg, flip, cfgDie, vl, extraSpringback, skipNor, poseSubset) {
  const s = m.edges.map(e => (formed.has(e.group) ? 1 : 0));
  g.edges.forEach(e => { s[e.i] = sg; });
  const pose = vl.length
    ? SM.poseMesh(m, s, m._tp || (m._tp = new Float32Array(m.nV * 3)), m._tn || (m._tn = new Float32Array(m.nV * 3)), vl, true)
    : SM.poseMesh(m, s, m._tpFull || (m._tpFull = new Float32Array(m.nV * 3)), skipNor ? null : (m._tnFull || (m._tnFull = new Float32Array(m.nV * 3))), poseSubset || null, !!skipNor);
  const e0 = g.edges[0], Tp = pose.T[e0.parent];
  const al = Math.max(sg * e0.theta, 1e-6), rho = e0.BA / al, half = al / 2, ch = Math.cos(half), sh = Math.sin(half);
  const O = pointAt(e0, half, rho, 0, 0), u = add(mul(e0.u, ch), mul(e0.nc, sh)), nn = sub(mul(e0.nc, ch), mul(e0.u, sh));
  const Fmid = mmul(Tp, frame(O, u, nn, e0.ax));
  const inv = minv(Fmid);
  // outer-surface rise above the apex at the shoulder (Y = V/2)
  const t = m.t, K = m.K, Ro = rho + (1 - K) * t, vh = cfgDie.v / 2;
  let rise; const ye = Ro * Math.sin(al / 2);
  if (al < 1e-5) rise = 0; else if (vh <= ye) rise = Ro - Math.sqrt(Math.max(0, Ro * Ro - vh * vh)); else rise = Ro * (1 - Math.cos(al / 2)) + (vh - ye) * Math.tan(al / 2);
  const zOrigin = (1 - K) * t - rise;
  const sgn = flip ? -1 : 1;
  const toBrake = p => { const q = mapp(inv, p); return [sgn * q[2], sgn * q[0], q[1] + zOrigin]; };
  const toBrakeDir = d => { const q = mrot(inv, d); return [sgn * q[2], sgn * q[0], q[1]]; };
  const pts = new Array(vl.length);
  const posArr = pose.pos;
  for (let i = 0; i < vl.length; i++) {
    const v3 = 3 * vl[i], px = posArr[v3], py = posArr[v3 + 1], pz = posArr[v3 + 2];
    pts[i] = [
      sgn * (inv[8] * px + inv[9] * py + inv[10] * pz + inv[11]),
      sgn * (inv[0] * px + inv[1] * py + inv[2] * pz + inv[3]),
      inv[4] * px + inv[5] * py + inv[6] * pz + inv[7] + zOrigin,
    ];
  }
  return { pts, zOrigin, innerApexZ: zOrigin + K * t, pose, toBrake, toBrakeDir, rise, inv, sgn };
};

/* Choose punch/die segments (cheapest combination whose length covers the bend). */
/* Tool stacks that cover a bend, best first. Fewer pieces wins (a single 8 in tool beats 4+2+1: quicker to set up and no seams
 * between segments), with a small charge for every inch of extra length. Returns [{length, parts:[in...], count}]. */
/* The Titan's punch holder (team CAD, Titan25T_PunchHolder): mount bar + clamp plates along the ram, and 10 clamp-screw handles on the
 * operator side. Coordinates: x along the beam from the holder centre, y front(-)/back(+), zt height above the tip of the
 * 30 deg narrow acute punch, whose shoulder (punch height) is 119.9 mm. Handles 'up' as modelled; 'down' = turned half a turn about the screw. */
SM.HOLDER = {
  len: 420.3, mount: [[6.3, 119.7], [18.9, 119.7], [18.9, 184.4], [-9.2, 184.4], [-9.2, 159.0], [-3.7, 159.0], [-3.7, 154.5], [-2.6, 154.5], [-2.6, 135.5], [6.3, 135.5]],
  plate: [-14.6, -3.6, 118.1, 157.9], handleX: [400.07, 311.17, 222.27, 133.37, 44.47, -44.43, -133.33, -222.23, -311.13, -400.03],
  axisZ: 145.0, screw: [-45.6, 5.2, 5.4], hub: [-30.1, -14.6, 6.8], lever: { a: [-33.8, 145.1], b: [-55.8, 205.1], r: 9.5 }, half: 9.5
};
/* The machine under and behind the T-slot base, from the team's CAD (T-SlotBase.stp):
 *  - a 1" thick bed plate standing under the middle of the T-slot base, 9.25" deep;
 *  - two 1" side frames at 14.55"..15.55" either side of the bed centre, behind the die (the back), with a C-shaped throat
 *    that is 5.43" deep behind the die centre and runs from 2.69" below the base top to 6.56" above it.
 * Frame outline is [y back from the die centre, h above the top of the T-slot base] mm. */
SM.FRAME = (() => {
  const P = [[12.7, -335.0], [12.7, -68.3]];
  for (let i = 0; i <= 8; i++) { const a = -Math.PI / 2 - Math.PI / 2 * i / 8; P.push([-(-87.1 + 50.8 * Math.cos(a)), (12.7 + 50.8 * Math.sin(a)) - 30.2]); }   // throat fillet, bottom
  for (let i = 0; i <= 8; i++) { const a = Math.PI - Math.PI / 2 * i / 8; P.push([-(-87.1 + 50.8 * Math.cos(a)), (146.0 + 50.8 * Math.sin(a)) - 30.2]); }     // throat fillet, top
  P.push([33.2, 166.6], [33.2, 268.2], [393.7, 268.2], [393.7, -335.0]);
  return { poly: P, xIn: 369.5, xOut: 394.9, plateHalf: 12.7, plateDepth: 234.9, throat: 137.9 };
})();
/* Bed plate and side frames: x along the bed from the bed centre, y back(+), z up (die shoulders at 0), H = die height, bt = base height. */
SM.frameHit = function (dx, y, z, H, bt) {
  const F = SM.FRAME, ax = Math.abs(dx), zb = z + H;   // zb: height above the top of the T-slot base
  if (ax < 420.29 && Math.abs(y) < F.plateHalf - 0.35 && zb < -bt + 0.35 && zb > -bt - F.plateDepth) return 'the machine bed plate under the T-slot base';
  if (ax > F.xIn + 0.35 && ax < F.xOut - 0.35 && y > F.plateHalf && zb < 268.2 && zb > -335 && insideFast(_FRAME_CP, y, zb, 0.1225)) return 'the machine side frame (' + (dx < 0 ? 'left' : 'right') + ')';
  return null;
};
const _HX_MAP = (() => {
  const a = new Uint8Array(846), hx = [400.07, 311.17, 222.27, 133.37, 44.47, -44.43, -133.33, -222.23, -311.13, -400.03];
  for (let i = -421; i <= 421; i++) for (let k = 0; k < 10; k++) if (Math.abs(i - hx[k]) < 9.5 + 1.1) { a[i + 422] = 1; break; }
  return a;
})();
SM.holderHit = function (x, y, zt, down, off) {
  const H = SM.HOLDER; if (Math.abs(x) > H.len || zt < 75 || zt > 215 || y < -66 || y > 20) return null;
  if (zt >= 118 && zt <= 185 && y >= -15 && y <= 19 && (pipFast(_HOLDER_MOUNT_CP, y, zt) || (y >= H.plate[0] && y <= H.plate[1] && zt >= H.plate[2] && zt <= H.plate[3]))) return 'the punch holder';
  if (y > 5.2 || !_HX_MAP[(x + 422) | 0]) return null;
  let near = false; for (let i = 0; i < 10; i++) if (Math.abs(x - H.handleX[i]) < H.half) { near = true; break; } if (!near) return null;
  const dz = zt - H.axisZ;
  // handles swapped for 1/4-20 button head cap screws: only the screw head (0.44 in across, 0.13 in tall) stands off the clamp plate
  if (off) return (y >= H.hub[1] - 3.4 && y <= H.hub[1] && Math.abs(dz) <= 5.6) ? 'a punch clamp screw head' : null;
  if (y >= H.screw[0] && y <= H.screw[1] && Math.abs(dz) <= H.screw[2]) return 'a punch clamp handle';
  if (y >= H.hub[0] && y <= H.hub[1] && Math.abs(dz) <= H.hub[2]) return 'a punch clamp handle';
  const a = H.lever.a, b = down ? [H.lever.b[0], 2 * H.axisZ - H.lever.b[1]] : H.lever.b, vx = b[0] - a[0], vz = b[1] - a[1], t = Math.max(0, Math.min(1, ((y - a[0]) * vx + (zt - a[1]) * vz) / (vx * vx + vz * vz)));
  if (Math.hypot(a[0] + vx * t - y, a[1] + vz * t - zt) <= H.lever.r) return 'a punch clamp handle' + (down ? ' (turned down)' : '');
  return null;
};
/* What a point of the part (brake coordinates) runs into for a chosen setup, or null. Used to show collisions in the simulator. */
SM.obstacleHit = function (cfg, ev, b, tip, x, y, z) {
  const mach = cfg.machine, die = ev.die, pu = b.punch, lay = b.layout, L = ev.stack ? ev.stack.length : 50;
  const iv = lay && lay.intervals ? lay.intervals : [[b.xc - L / 2, b.xc + L / 2]], div = lay && lay.dieIntervals ? lay.dieIntervals : iv;
  const inI = (I, x) => I.some(q => x >= q[0] && x <= q[1]);
  const c = b._obs || (b._obs = { dieP: SM.dieProfile(die) }); if (c.tip !== tip) { c.tip = tip; c.pun = SM.punchProfile(pu, tip); }
  const tcm = (Math.min(...div.map(q => q[0])) + Math.max(...div.map(q => q[1]))) / 2, th = mach.tableHalf || 30, bh = mach.bedHalf || 420.29, bt = mach.baseH || 30.23, sh = mach.slotHalf || 6.92, sd = mach.slotDepth || 13.34;
  if (Math.abs(x - tcm) < bh && Math.abs(y) < th) {
    if (z < -die.height + 0.35 && z > -die.height - bt) { const inSlot = Math.abs(y) < sh && z > -die.height - sd; if (!(inSlot && inI(div, x))) return 'the T-slot base'; }
  }
  { const fh = SM.frameHit(x - tcm, y, z, die.height, bt); if (fh) return fh; }
  const zb = -die.height - bt + 21.97, BX = [-381, -228.6, -76.2, 76.2, 228.6, 381];
  if (Math.abs(z - zb) < 6.6 && y < -(th - 0.5) && y > -(th + 8.4)) for (let q = 0; q < 6; q++) if (Math.abs(x - tcm - BX[q]) < 6.6) return 'a die clamp bolt';
  if (inI(div, x) && inside(c.dieP, y, z, 0.35)) return 'the die';
  if (inI(iv, x) && inside(c.pun, y, z, 0.35)) return 'the punch';
  const hh = SM.holderHit(x - tcm, y, z - tip - pu.height + 119.9, !!mach.handlesDown, !!mach.handlesOff); if (hh) return hh;
  return null;
};
SM.TOOL_PIECE_COST = 1.0; SM.TOOL_EXTRA_PER_IN = 0.3;
/* Tool inventory: each punch and die lists the lengths on hand (inches, one entry per piece); a tool without a list uses cfg.segments.
 * Planned pieces (cfg.plannedSegments, when "planned" is ticked) are added to every tool. */
SM.poolFor = function (cfg, tool) { return ((tool && tool.segments && tool.segments.length) ? tool.segments : cfg.segments).concat(cfg.usePlanned ? cfg.plannedSegments || [] : []).map(x => +x); };
SM.poolIntersect = function (a, b) { const rest = b.slice(), out = []; a.forEach(x => { const i = rest.findIndex(y => Math.abs(y - x) < 0.01); if (i >= 0) { out.push(x); rest.splice(i, 1); } }); return out; };
SM.poolHas = function (pool, parts) { const rest = pool.slice(); for (const q of parts) { const i = rest.findIndex(h => Math.abs(h - q) < 0.01); if (i < 0) return false; rest.splice(i, 1); } return true; };
SM.toolStacks = function (cfg, bendLen, pool) {
  pool = pool || SM.poolFor(cfg, null);
  // distinct lengths with their counts: combinations are enumerated by count, so a large inventory stays quick
  const kinds = []; pool.map(x => +(+x).toFixed(3)).sort((a, b) => b - a).forEach(x => { const k = kinds.find(q => Math.abs(q.len - x) < 0.001); if (k) k.n++; else kinds.push({ len: x, n: 1 }); });
  const seen = new Map();
  // shop practice: pieces may be spread with a gap (up to stackGapMax each) to reach an odd length, and the stack may stop a little
  // short of the bend ends (stackShortMax in total, i.e. about 1/8 in of unpunched flange at each side works fine)
  const gapMax = (cfg.stackGapMax != null ? cfg.stackGapMax : 0.25) * 25.4, shortMax = (cfg.stackShortMax != null ? cfg.stackShortMax : 0.375) * 25.4;
  const cnt = new Array(kinds.length).fill(0);
  const memoKey = Math.round(bendLen * 10) + '|' + pool.join(',') + '|' + gapMax + '|' + shortMax;
  SM._stkMemo = SM._stkMemo || new Map(); if (SM._stkMemo.has(memoKey)) return SM._stkMemo.get(memoKey);
  const rec = (i, sum, c) => {
    if (i === kinds.length || sum >= bendLen - 0.01) {   // once the pieces cover the bend, adding more only makes it worse
      if (!c) return; const gapRoom = (c - 1) * gapMax;
      if (sum + gapRoom + shortMax + 0.01 < bendLen) return;
      const gap = c > 1 ? Math.min(gapMax, Math.max(0, (bendLen - sum) / (c - 1))) : 0, len = sum + gap * (c - 1), short = Math.max(0, bendLen - len);
      const parts = []; kinds.forEach((k, j) => { for (let q = 0; q < cnt[j]; q++) parts.push(k.len); });
      const key = parts.join('+'), score = c * SM.TOOL_PIECE_COST + Math.max(0, len - bendLen) / 25.4 * SM.TOOL_EXTRA_PER_IN + (gap > 1.5 ? 1.5 : gap > 0.01 ? 0.15 : 0) + short / 25.4 * 0.8;
      const g3 = +(gap / 25.4).toFixed(3);
      if (!seen.has(key) || seen.get(key).score > score) seen.set(key, { length: len, parts, count: c, score, gap: g3 > 0.001 ? g3 : 0 });
      return;
    }
    for (let q = 0; q <= kinds[i].n; q++) { cnt[i] = q; rec(i + 1, sum + q * kinds[i].len * 25.4, c + q); if (c + q > 8) break; }
    cnt[i] = 0;
  };
  rec(0, 0, 0);
  const res = [...seen.values()].sort((a, b) => a.score - b.score || a.length - b.length);
  if (SM._stkMemo.size > 2000) SM._stkMemo.clear(); SM._stkMemo.set(memoKey, res); return res;
};
SM.toolStack = function (cfg, bendLen, pool) { const l = SM.toolStacks(cfg, bendLen, pool); return l.length ? { length: l[0].length, parts: l[0].parts, gap: l[0].gap } : null; };
SM.shortMax = cfg => (cfg.stackShortMax != null ? cfg.stackShortMax : 0.375) * 25.4;

SM.uniqueGeom = function (m) {
  if (m._uniq) return m._uniq;
  const pos = m.mesh.pos, nV = m.nV, zT = m.zT, zI = m.zI;
  const canon = new Int32Array(nV), uniqV = [], mapV = new Map();
  for (let v = 0; v < nV; v++) {
    const v3 = 3 * v;
    const k = zT[v] + ':' + zI[v] + ':' + pos[v3] + ',' + pos[v3 + 1] + ',' + pos[v3 + 2];
    let c = mapV.get(k);
    if (c === undefined) { c = v; mapV.set(k, v); uniqV.push(v); }
    canon[v] = c;
  }
  const idx = m.mesh.idx, seenE = new Set(), ea = [], longEa = [];
  for (let i = 0; i < idx.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = canon[idx[i + k]], c = canon[idx[i + (k + 1) % 3]];
      if (a === c) continue;
      const lo = a < c ? a : c, hi = a < c ? c : a, ek = lo * 4194304 + hi;
      if (!seenE.has(ek)) {
        seenE.add(ek);
        const ei = ea.length;
        ea.push(lo, hi);
        if (Math.hypot(pos[3 * lo] - pos[3 * hi], pos[3 * lo + 1] - pos[3 * hi + 1], pos[3 * lo + 2] - pos[3 * hi + 2]) >= 3) longEa.push(ei);
      }
    }
  }
  return (m._uniq = { canon, uniqV: Int32Array.from(uniqV), edgeList: Int32Array.from(ea), longEdges: Int32Array.from(longEa) });
};
SM.longEdges = function (m) {   // indices (into the edge list) of mesh edges longer than 3 mm in the flat state: points are sampled along these
  if (m._longE) return m._longE;
  const E = SM.edgeList(m), p = m.mesh.pos, r = [];
  for (let k = 0; k < E.length; k += 2) { const a = E[k], c = E[k + 1]; if (Math.hypot(p[3 * a] - p[3 * c], p[3 * a + 1] - p[3 * c + 1], p[3 * a + 2] - p[3 * c + 2]) >= 3) r.push(k); }
  return (m._longE = Int32Array.from(r));
};
SM.edgeList = function (m) {
  if (m._edgeList) return m._edgeList;
  const seen = new Set(), ea = [], idx = m.mesh.idx;
  for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) { const a = idx[i + k], c = idx[i + (k + 1) % 3], lo = Math.min(a, c), hi = Math.max(a, c), key = lo * 4194304 + hi; if (!seen.has(key)) { seen.add(key); ea.push(lo, hi); } }
  return (m._edgeList = Int32Array.from(ea));
};

/* Where the back gauge sits for a part posed flat in the brake: R (die centre to riser face), the leg toward you, and the finger X positions.
 * P = [x (relative to the bend centre), y, z] points; fingers are 2 in wide, so they cannot sit closer than that. */
/* Panels that earlier bends have tilted to some angle other than 90 degrees (an angled flange), including everything hanging off them */
SM.tiltedPanels = function (m, formed) {
  const key = [...formed].sort().join(','); m._tilt = m._tilt || {}; if (m._tilt[key]) return m._tilt[key];
  const out = new Set(), kids = {}; m.edges.forEach(ed => (kids[ed.parent] = kids[ed.parent] || []).push(ed));
  const add = p => { if (out.has(p)) return; out.add(p); (kids[p] || []).forEach(ed => add(ed.child)); };
  m.edges.forEach(ed => { if (formed.has(ed.group) && Math.abs(m.groups[ed.group].theta * R2D - 90) > 1) add(ed.child); });
  return (m._tilt[key] = out);
};
SM.fingerRef = function (P, mach, zlo, zhi) {
  const zc = zhi != null ? zhi : mach.fingerHeight, zl = zlo != null ? zlo : -0.5, fwid = mach.fingerWidth || 50.8, half = fwid / 2; let R = 0, front = 0;
  P.forEach(p => { if (p[2] <= zc && p[2] > zl) { if (p[1] > R) R = p[1]; if (-p[1] > front) front = -p[1]; } });
  const contact = []; P.forEach(p => { if (p[2] <= zc && p[2] > zl && p[1] > R - 1.0) contact.push(p[0]); });
  let fingers = [];
  if (contact.length) {
    contact.sort((a, b) => a - b);
    const gs = []; let st = contact[0], pv = contact[0]; for (let i = 1; i < contact.length; i++) { if (contact[i] - pv > 6) { gs.push([st, pv]); st = contact[i]; } pv = contact[i]; } gs.push([st, pv]);
    const lo = contact[0], hi = contact[contact.length - 1], span = hi - lo, mid = (lo + hi) / 2, ins = Math.max(half, Math.min(25.4, 0.2 * span));
    if (span <= fwid) fingers = [mid];
    else if (span < 2 * fwid) fingers = [mid - half, mid + half];
    else if (gs.length >= 2) { const c0 = (gs[0][0] + gs[0][1]) / 2, c1 = (gs[gs.length - 1][0] + gs[gs.length - 1][1]) / 2;   // separate tabs: a finger centred on each outer tab
      fingers = c1 - c0 >= fwid ? [c0, c1] : [Math.max(c0, lo + half), Math.min(c1, hi - half)]; }
    else fingers = [lo + ins, hi - ins];
  }
  return { R, front, fingers };
};

/* Another straight stretch of the back edge for the fingers. The edge profile (farthest-back point per 2 mm along X) is split into
 * flat stretches; a stretch closer to the die qualifies when two fingers fit on it with nothing behind it (a nub) inside either finger,
 * 0.05 in to spare. Picked only when the farthest-back stretch takes just one finger. */
SM.fingerLevel = function (P, mach, zlo, zhi, fr) {
  if (fr.fingers.length >= 2) return null;                   // already two fingers on the farthest-back edge: keep it
  const fwid = mach.fingerWidth || 50.8, half = fwid / 2, gap = 1.27, bin = 2, minOv = 12;
  const pts = P.filter(p => p[2] <= zhi && p[2] > zlo); if (pts.length < 4) return null;
  let x0 = 1e9, x1 = -1e9; pts.forEach(p => { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; });
  const nb = Math.ceil((x1 - x0) / bin) + 1, prof = new Array(nb).fill(-1e9);
  pts.forEach(p => { const k = Math.round((p[0] - x0) / bin); if (p[1] > prof[k]) prof[k] = p[1]; });
  const X = k => x0 + k * bin;
  // best finger set on level y: fingers sit where the edge is at y (contact) and nothing in their width reaches farther back
  const place = y => {
    const ok = fx => { let ov = 0; for (let k = 0; k < nb; k++) { const x = X(k); if (prof[k] < -1e8) continue;
        if (Math.abs(x - fx) <= half + gap && prof[k] > y + 0.5) return false;
        if (Math.abs(x - fx) <= half && Math.abs(prof[k] - y) <= 0.5) ov += bin; }
      return ov >= minOv; };
    const cs = []; for (let fx = x0 - half; fx <= x1 + half; fx += 2) if (ok(fx)) cs.push(fx);
    if (!cs.length) return null;
    const a = cs[0], b = cs[cs.length - 1];
    return b - a >= fwid ? { fingers: [a + Math.min(25.4, (b - a - fwid) / 4), b - Math.min(25.4, (b - a - fwid) / 4)], spread: b - a } : { fingers: [(a + b) / 2], spread: 0 };
  };
  const cur = fr.fingers.length >= 2 ? Math.abs(fr.fingers[fr.fingers.length - 1] - fr.fingers[0]) : 0;
  if (fr.fingers.length >= 2) return null;                   // already two fingers on the farthest-back edge: keep it
  const levels = [...new Set(prof.filter(v => v > -1e8).map(v => Math.round(v * 2) / 2))].filter(y => y < fr.R - 0.5).sort((a, b) => b - a);
  for (const y0 of levels.slice(0, 12)) {
    const ys = prof.filter(v => Math.abs(v - y0) <= 0.5); if (ys.length * bin < fwid) continue;
    const ys2 = ys.slice().sort((a, b) => a - b), y = ys2[ys2.length >> 1], pl = place(y);   // the edge itself (median), not a corner blend next to it
    if (!pl || pl.fingers.length < 2 || pl.spread < cur + 25.4) continue;
    let front = 0; pts.forEach(p => { if (-p[1] > front) front = -p[1]; });
    return { R: y, fingers: pl.fingers, front, level: true };
  }
  return null;
};

/* Several separate tool blocks (one per flange) built from the segments you own: every segment goes to at most one block.
 * Returns {lens:[block length mm], parts:[segment inches...], blocks:[[segment inches]]} with the least total length, or null. */
SM.toolBlocks = function (cfg, lens, pool) {
  // at most two of each length and ten pieces in all are considered (the search grows fast with the number of pieces)
  pool = (pool || SM.poolFor(cfg, null)).slice().sort((a, b) => a - b); { const keep = [], c = {}; pool.forEach(x => { const k2 = x.toFixed(3); c[k2] = (c[k2] || 0) + 1; if (c[k2] <= 2 && keep.length < 10) keep.push(x); }); pool = keep; }
  const key = lens.map(x => Math.round(x)).join(',') + '|' + pool.join(',');
  SM._blkMemo = SM._blkMemo || {}; if (key in SM._blkMemo) return SM._blkMemo[key];
  const segs = pool.map(x => x * 25.4), n = segs.length, k = lens.length;
  let best = null; const asg = new Array(n).fill(0), sums = new Array(k).fill(0);
  const rec = i => {
    if (i === n) { if (sums.every((v, j) => v + 0.01 >= lens[j])) { const tot = sums.reduce((a, b) => a + b, 0), cnt = asg.filter(x => x).length; if (!best || tot < best.tot - 0.01 || (Math.abs(tot - best.tot) < 0.01 && cnt < best.cnt)) best = { tot, cnt, asg: asg.slice(), sums: sums.slice() }; } return; }
    asg[i] = 0; rec(i + 1);
    for (let j = 0; j < k; j++) { asg[i] = j + 1; sums[j] += segs[i]; rec(i + 1); sums[j] -= segs[i]; }
    asg[i] = 0;
  };
  rec(0);
  const res = best ? { lens: best.sums, blocks: best.sums.map((_, j) => segs.filter((_, i) => best.asg[i] === j + 1).map(x => +(x / 25.4).toFixed(3)).sort((a, b) => b - a)), parts: segs.filter((_, i) => best.asg[i]).map(x => +(x / 25.4).toFixed(3)).sort((a, b) => b - a) } : null;
  SM._blkMemo[key] = res; return res;
};

/* Evaluate one bend operation. Returns {ok, best:{flip,R,fingers,punch,reasons,soft,depth,...}, tons, stack} */
/* Fallbacks when the preferred setup fails, in order: other stacks; then, for a long part that only runs into the punch clamp handles,
   the same with the handles taken off for that bend (plain 1/4-20 button head cap screws clamp the punches; the step card says so);
   then the other dies in the library (a different V changes the inside radius, so the step card says so). */
SM.evaluateBend = function (m, cfg, g, formed, opts) {
  const r = SM.evaluateStacks(m, cfg, g, formed, opts);
  if (r.ok) return r;
  const why = o => (o.reasons || []).concat(o.hitInfo ? [o.hitInfo.what] : []).some(x => /clamp handle/.test(x));
  if (!cfg.machine.handlesOff && ((r.options || []).some(why) || (r.best && why(r.best)))) {
    const c2 = Object.assign({}, cfg, { machine: Object.assign({}, cfg.machine, { handlesOff: true }) }), r2 = SM.evaluateStacks(m, c2, g, formed, opts);
    if (r2.ok) { r2.handlesOff = true; r2.best.handlesOff = true; r2.best.layoutPen = (r2.best.layoutPen || 0) + 4; return r2; }
  }
  if (!cfg.forceDie && !cfg._dieTry && !(opts && (opts.stack || opts.dieStack || opts.punchStack))) for (const d of cfg.dies) {
    if (r.die && d.id === r.die.id) continue;
    const c2 = Object.assign({}, cfg, { forceDie: d.id, _dieTry: true }), r2 = SM.evaluateBend(m, c2, g, formed, opts);
    if (r2.ok) { r2.dieFallback = { from: r.die, to: d }; r2.best.layoutPen = (r2.best.layoutPen || 0) + 10; return r2; }
  }
  return r;
};
SM.evaluateStacks = function (m, cfg, g, formed, opts) {
  const ov = cfg.stepOverrides && cfg.stepOverrides[g.id];
  if (ov && Array.isArray(ov.stack) && ov.stack.length && !(opts && (opts.stack || opts.dieStack || opts.punchStack))) {
    const fLen = ov.stack.reduce((a, b) => a + b, 0) * 25.4;
    const fGap = ov.stack.length > 1 ? Math.max(0, +(ov.gap || 0)) : 0;
    const rov = SM.evaluateBend0(m, cfg, g, formed, Object.assign({}, opts, { stack: { length: fLen, parts: ov.stack.slice(), gap: fGap } }));
    rov.forcedOverrideStack = true;
    return rov;
  }
  const r = SM.evaluateBend0(m, cfg, g, formed, opts);
  if (r.ok || (opts && (opts.stack || opts.dieStack || opts.punchStack)) || !r.span) return r;
  // If both flips already failed die-minimum leg lengths (or tonnage), another stack on the same die cannot help.
  if (r._bothFailedCommons) return r;
  // the preferred (fewest pieces) stack does not work here: try the next ones, e.g. a shorter stack that does not overhang into the part
  const alts = SM.toolStacks(cfg, r.span, r.pool).slice(1, 6);
  for (const a of alts) { const r2 = SM.evaluateBend0(m, cfg, g, formed, { stack: { length: a.length, parts: a.parts, gap: a.gap } }); if (r2.ok) { r2.forcedStack = false; r2.altStack = true; return r2; } }
  return r;
};
SM.evaluateBend0 = function (m, cfg, g, formed, opts) {
  opts = opts || {};
  const ov = cfg.stepOverrides && cfg.stepOverrides[g.id];
  const ovFlip = ov && (ov.flip === 0 || ov.flip === 1) ? ov.flip : null;
  const ovPunch = ov && ov.punchId && cfg.punches.some(p => p.id === ov.punchId) ? ov.punchId : null;
  const effForcePunch = ovPunch || cfg.forcePunch;
  const mat = SM.matchMaterial(cfg, m.t, m) || cfg.materials[1];
  const die = cfg.dies.find(d => d.id === (cfg.forceDie || mat.die)) || cfg.dies.find(d => d.id === mat.die) || cfg.dies[0];
  const mach = cfg.machine, vl = opts.sample || (m.sample = m.sample || SM.collisionSample(m, 500));
  const thetaDeg = g.theta * R2D;
  let Ltot = 0; g.edges.forEach(e => { for (const pc of (e.pieces || [e.piece])) Ltot += pc.inner.zmax - pc.inner.zmin; });
  const out = { ok: false, options: [], mat, die, length: Ltot, forcedFlip: ovFlip, forcedPunch: ovPunch };
  const tons = 1.42 * cfg.uts * m.t * m.t * Ltot / die.v / 8896.44; out.tons = tons;   // air-bend estimate
  const dieCP = getDieCompiled(die), dieP = dieCP.pts;
  const springDeg = mat.springback || 0, samples = [0, 0.25, 0.5, 0.75, 1.0].concat(springDeg ? [1 + springDeg / thetaDeg] : []);

  const cfgSig = [mach.bedHalf, mach.tableHalf, mach.slotHalf, mach.slotDepth, mach.baseH, mach.handlesDown ? 1 : 0, mach.handlesOff ? 1 : 0, mach.fingerWidth, mach.fingerHeight, mach.fingerBelow, mach.fingerBody, mach.fingerFoot, mach.fingerDieGap].join('|');
  const pc = m._planCache && m._planCache._cfgSig === cfgSig ? m._planCache : (m._planCache = { _cfgSig: cfgSig, fullPose: new Map(), samplePose: new Map(), commons: new Map(), fingerBase: new Map(), fingerHits: new Map(), bandEdges: new Map(), denseDieClean: new Set(), denseResult: new Map(), underData: new Map(), underResult: new Map() });
  let fKey = '';
  if (formed && formed.size) {
    const arr = [...formed];
    if (arr.length > 1) arr.sort((a, b) => a - b);
    fKey = arr.join(',');
  }
  const geomKey = g.id + '|' + fKey;
  const baseKey = geomKey + '|' + die.id + '|' + die.v;

  const getSamplePose = (sg, flip) => {
    const k0 = (sg === 0 ? geomKey : baseKey) + '|' + sg;
    let base = pc.samplePose.get(k0);
    if (!base) {
      const pz = SM.brakePose(m, g, formed, sg, 0, die, vl, null, true);
      base = { pts0: pz.pts, pts1: null, innerApexZ: pz.innerApexZ, zOrigin: pz.zOrigin, dieObs: new Map(), punObs: new Map(), hang: [null, null] };
      pc.samplePose.set(k0, base);
    }
    if (!flip) return { pts: base.pts0, innerApexZ: base.innerApexZ, zOrigin: base.zOrigin, _base: base };
    if (!base.pts1) {
      const p0 = base.pts0, n = p0.length, pts1 = new Array(n);
      for (let i = 0; i < n; i++) { const p = p0[i]; pts1[i] = [-p[0], -p[1], p[2]]; }
      base.pts1 = pts1;
    }
    return { pts: base.pts1, innerApexZ: base.innerApexZ, zOrigin: base.zOrigin, _base: base };
  };

  const ug = SM.uniqueGeom(m), uV = ug.uniqV, uE = ug.edgeList, uLE = ug.longEdges, nU = uV.length;

  const getFullPose = (sg, flip) => {
    const k0 = (sg === 0 ? geomKey : baseKey) + '|' + sg;
    let base = pc.fullPose.get(k0);
    if (!base) {
      const pz = SM.brakePose(m, g, formed, sg, 0, die, [], null, true, uV);
      const P = pz.pose.pos, nV = m.nV, M = pz.inv, zo = pz.zOrigin;
      const X0 = new Float32Array(nV), Y0 = new Float32Array(nV), Z = new Float32Array(nV);
      const m0 = M[0], m1 = M[1], m2 = M[2], m3 = M[3], m4 = M[4], m5 = M[5], m6 = M[6], m7 = M[7] + zo, m8 = M[8], m9 = M[9], m10 = M[10], m11 = M[11];
      for (let ui = 0; ui < nU; ui++) {
        const v = uV[ui], v3 = 3 * v, px = P[v3], py = P[v3 + 1], pzv = P[v3 + 2];
        X0[v] = m8 * px + m9 * py + m10 * pzv + m11;
        Y0[v] = m0 * px + m1 * py + m2 * pzv + m3;
        Z[v] = m4 * px + m5 * py + m6 * pzv + m7;
      }
      base = { X0, Y0, Z, tip: pz.innerApexZ, zOrigin: zo, p0: { X: X0, Y: Y0, Z, tip: pz.innerApexZ, zOrigin: zo }, p1: null };
      pc.fullPose.set(k0, base);
    }
    if (!flip) return base.p0;
    if (!base.p1) {
      const nV = m.nV, X1 = new Float32Array(nV), Y1 = new Float32Array(nV), X0 = base.X0, Y0 = base.Y0;
      for (let ui = 0; ui < nU; ui++) { const v = uV[ui]; X1[v] = -X0[v]; Y1[v] = -Y0[v]; }
      base.X1 = X1; base.Y1 = Y1;
      base.p1 = { X: X1, Y: Y1, Z: base.Z, tip: base.tip, zOrigin: base.zOrigin };
    }
    return base.p1;
  };

  const cKey = geomKey + '|' + mach.rMax;
  let cachedCommons = pc.commons.get(cKey);
  if (!cachedCommons) {
    const edgeToSlot = new Map();
    g.edges.forEach((e, idx) => { for (const pc of (e.pieces || [e.piece])) edgeToSlot.set(pc.id, idx); });
    const nEdge = g.edges.length;
    cachedCommons = [0, 1].map(flip => {
      const cm = { flip, reasons: [], soft: [] };
      const p0 = getSamplePose(0, flip);
      const fp0 = getFullPose(0, flip);
      const X = fp0.X, Y = fp0.Y, Z = fp0.Z;
      const iv = Array.from({ length: nEdge }, () => [1e18, -1e18]);
      for (let ui = 0; ui < nU; ui++) {
        const v = uV[ui];
        if (m.zT[v] === 1) {
          const k = edgeToSlot.get(m.zI[v]);
          if (k !== undefined) {
            const x = X[v];
            if (x < iv[k][0]) iv[k][0] = x;
            if (x > iv[k][1]) iv[k][1] = x;
          }
        }
      }
      const ok = iv.filter(q => q[0] < q[1]).sort((a, b) => a[0] - b[0]);
      let xlo, xhi;
      if (ok.length) { xlo = ok[0][0]; xhi = Math.max(...ok.map(q => q[1])); }
      else { const bendV = []; vl.forEach((v, i) => { if (m.zT[v] === 1 && edgeToSlot.has(m.zI[v])) bendV.push(p0.pts[i]); }); xlo = 1e18; xhi = -1e18; (bendV.length ? bendV : p0.pts).forEach(p => { xlo = Math.min(xlo, p[0]); xhi = Math.max(xhi, p[0]); }); ok.push([xlo, xhi]); }
      const cl = []; ok.forEach(q => { const last = cl[cl.length - 1]; if (last && q[0] - last[1] < 3) last[1] = Math.max(last[1], q[1]); else cl.push([q[0], q[1]]); });
      const xc = (xlo + xhi) / 2; cm.xc = xc; cm.xlo = xlo; cm.xhi = xhi; cm.clusters = cl;
      {
        let wl = false, wr = false; p0.pts.forEach(p => { if (Math.abs(p[2]) > m.t + 2 && Math.abs(p[1]) < 60) { if (p[0] < xlo + 0.5 && p[0] > xlo - 40) wl = true; if (p[0] > xhi - 0.5 && p[0] < xhi + 40) wr = true; } });
        cm.wallL = wl; cm.wallR = wr;
      }
      const fr = SM.fingerRef(p0.pts.map(p => [p[0] - xc, p[1], p[2]]), mach), R = fr.R, front = fr.front, fingers = fr.fingers;
      cm.R = R; cm.fingers = fingers; cm.frontLeg = front; cm.backLeg = R;
      if (formed.size) {
        let Rf = -1e9; const band = [];
        for (let ui = 0; ui < nU; ui++) {
          const v = uV[ui], z = Z[v];
          if (z <= mach.fingerHeight && z > -0.5) {
            const y = Y[v];
            band.push(v, y);
            if (y > Rf) Rf = y;
          }
        }
        const cp = new Set();
        for (let k = 0; k < band.length; k += 2) {
          if (band[k + 1] > Rf - 1.0) {
            const v = band[k];
            cp.add(m.zT[v] === 0 ? m.zI[v] : m.pieces[m.zI[v]].panelA);
          }
        }
        {
          const gid = g.id, island = new Set(), stk = [...cp]; stk.forEach(q => island.add(q));
          while (stk.length) { const q = stk.pop(); for (const e of m.edges) { if (formed.has(e.group) || e.group === gid) continue; const o = e.parent === q ? e.child : e.child === q ? e.parent : null; if (o != null && !island.has(o)) { island.add(o); stk.push(o); } } }
          if (!g.edges.some(e => island.has(e.parent) || island.has(e.child))) cm.foldedContact = true;
        }
        for (const pn of cp) {
          const pts = [];
          for (let ui = 0; ui < nU; ui++) { const v = uV[ui]; if (m.zT[v] === 0 && m.zI[v] === pn) pts.push([X[v], Y[v], Z[v]]); }
          if (pts.length < 3) continue;
          let c = [0, 0, 0]; pts.forEach(p => { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }); c[0] /= pts.length; c[1] /= pts.length; c[2] /= pts.length;
          const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; pts.forEach(p => { const dx = p[0] - c[0], dy = p[1] - c[1], dz = p[2] - c[2]; C[0][0] += dx * dx; C[0][1] += dx * dy; C[0][2] += dx * dz; C[1][1] += dy * dy; C[1][2] += dy * dz; C[2][2] += dz * dz; });
          C[1][0] = C[0][1]; C[2][0] = C[0][2]; C[2][1] = C[1][2];
          const E = eig3(C), nrm = norm(E.vecs[0]);
          if (Math.abs(nrm[2]) < 0.9986 && Math.abs(nrm[2]) > 0.052) { cm.angledContact = true; cm.angledPanel = pn; break; }
        }
      }
      if (R > mach.rMax) cm.soft.push('back gauge reach ' + (R / 25.4).toFixed(2) + '" exceeds X travel ' + (mach.rMax / 25.4).toFixed(1) + '"');
      return cm;
    });
    pc.commons.set(cKey, cachedCommons);
  }
  const minFlange = die.v * 0.5 + m.t;
  const commons = cachedCommons.map(cm => {
    const reasons = cm.reasons.slice();
    if (cm.R < minFlange) reasons.push('back leg ' + (cm.R / 25.4).toFixed(2) + '" shorter than the die minimum ' + (minFlange / 25.4).toFixed(2) + '"');
    if (cm.frontLeg < minFlange) reasons.push('front leg ' + (cm.frontLeg / 25.4).toFixed(2) + '" shorter than the die minimum ' + (minFlange / 25.4).toFixed(2) + '"');
    return Object.assign({}, cm, { reasons, soft: cm.soft.slice() });
  });
  if (commons[0].reasons.length > 0 && commons[1].reasons.length > 0) out._bothFailedCommons = true;
  out.flipInfo = { 0: { R: commons[0].R, frontLeg: commons[0].frontLeg }, 1: { R: commons[1].R, frontLeg: commons[1].frontLeg } };
  // one continuous tool stack must cover the whole span of the bend line (several edges on one line, e.g. a flange at each end of a part)
  const span = Math.max(Ltot, commons[0].xhi - commons[0].xlo); out.span = span;
  const forced = opts.stack && opts.stack.length + SM.shortMax(cfg) + 0.01 >= span ? opts.stack : null;   // reuse a longer stack already in the brake (saves a tool change)
  // the punch stack and the die stack need not be the same length: a wider die (or a wider punch) already in the brake can stay
  // heavy-radius parts: drawn with a 0.125" inside radius, or a FIRST field element (GE-xxxxx file, 0.125" sheet) with a large radius.
  // They get the heavy duty punch, and the 88 deg gooseneck when the heavy duty cannot clear (no gooseneck has the 0.125" tip; the 88 is the best fit)
  const heavyPart = (g.r || 0) >= 2.5 || (!!m.fieldPart && Math.abs(m.t - 3.175) < 0.25 && (g.r || 0) >= 2.0);
  // the pieces both the die and the punch most likely to be used have on hand: stacks are made from these
  const prefPunch = (effForcePunch && cfg.punches.find(p => p.id === effForcePunch)) || cfg.punches.find(p => heavyPart ? p.heavy : (p.primary && !p.heavy)) || cfg.punches[0];
  const pool = SM.poolIntersect(SM.poolFor(cfg, die), SM.poolFor(cfg, prefPunch)); out.pool = pool;
  const natural = forced || opts.base || SM.toolStack(cfg, span, pool);
  let stack = natural, dieStackF = null;
  if (!forced && natural && opts.dieStack && opts.dieStack.length > natural.length + 0.01) dieStackF = opts.dieStack;
  if (!forced && natural && opts.punchStack && opts.punchStack.length > natural.length + 0.01) { stack = opts.punchStack; dieStackF = natural; out.punchWide = true; }
  out.stack = stack; out.forcedStack = !!forced; out.dieStack = dieStackF || null;
  const clusterLens = commons[0].clusters.map(q => q[1] - q[0]);
  const splitSet = !forced && !dieStackF && commons[0].clusters.length >= 2 && commons[0].clusters.length <= 3 ? SM.toolBlocks(cfg, clusterLens, pool) : null;
  if ((!stack || stack.length > mach.bedLength + 1) && !splitSet) { out.best = { flip: 0, reasons: ['no combination of your tool segments covers a ' + (span / 25.4).toFixed(2) + '" bend'], soft: [], punch: cfg.punches[0] }; return out; }
  const hl = stack ? stack.length / 2 : 0;
  // Tool layouts. shift: the stack/blocks may be centred on the bend or slid so the extra length sticks out one side only.
  // 'split': separate blocks, one per flange (needs qty of segments, e.g. two 2 in), with a clear gap between them for walls formed earlier.
  const SHIFT_PEN = 2, SPLIT_PEN = 3;
  const layouts = cm => {
    const L = [];
    if (stack && stack.length <= mach.bedLength + 1) {
      const slack = stack.length - (cm.xhi - cm.xlo);
      const prefSide = slack >= 1 && cm.wallL !== cm.wallR ? (cm.wallL ? 'left' : 'right') : null;   // part goes to the end of the tools next to the formed flange
      [0, 'left', 'right'].forEach(sh => { if (sh && slack < 1) return; const off = !sh ? 0 : (sh === 'left' ? 1 : -1) * slack / 2, tc = cm.xc + off;
        const pref = !!prefSide && sh === prefSide, demote = !!prefSide && !sh;
        const base = { kind: 'single', shift: sh || null, toolOff: off, slack, intervals: [[tc - hl, tc + hl]], blocks: [{ c: off, len: stack.length }], pen: pref ? 0 : demote ? 1 : sh ? SHIFT_PEN : 0, pref, demote };
        if (!dieStackF) {
          L.push(base);
          if (slack >= 1) {
            [0, 'left', 'right'].forEach(dw => {
              if ((dw || null) === (sh || null)) return;
              const doff = !dw ? 0 : (dw === 'left' ? 1 : -1) * slack / 2, dc = cm.xc + doff;
              L.push(Object.assign({}, base, { dieIntervals: [[dc - hl, dc + hl]], dieBlocks: [{ c: doff, len: stack.length }], dieAlign: dw || 'centre', pen: base.pen + SHIFT_PEN + 0.5 }));
            });
          }
          return;
        }
        const dl = dieStackF.length, dh = dl / 2, seen = [];   // die centred on the punch or on the bend, or lined up with an end of the punch or of the bend; it must sit under the whole bend
        [['centre', tc], ['centre', cm.xc], ['left', tc - hl + dh], ['right', tc + hl - dh], ['left', cm.xlo + dh], ['right', cm.xhi - dh]].forEach(([dw, dc], i) => {
          if (dc - dh > cm.xlo + SM.shortMax(cfg) / 2 + 0.5 || dc + dh < cm.xhi - SM.shortMax(cfg) / 2 - 0.5 || seen.some(x => Math.abs(x - dc) < 0.5)) return; seen.push(dc);
          L.push(Object.assign({}, base, { dieIntervals: [[dc - dh, dc + dh]], dieBlocks: [{ c: dc - cm.xc, len: dl }], dieAlign: dw, pen: base.pen + (dw === 'centre' ? 0 : 0.3) }));
        });
      });
    }
    if (splitSet) {
      const cl = cm.clusters, n = cl.length, opts = cl.map((q, i) => { const B = splitSet.lens[cm.flip ? n - 1 - i : i] || splitSet.lens[i], sl = B - (q[1] - q[0]); const o = [{ sh: 0, c: (q[0] + q[1]) / 2 }]; if (sl >= 1) { o.push({ sh: 'left', c: q[0] + B / 2 }); o.push({ sh: 'right', c: q[1] - B / 2 }); } return { B, o }; });
      const rec = (i, pick) => { if (i === n) { L.push({ kind: 'split', split: true, shift: null, toolOff: 0, slack: 0, intervals: pick.map((x, j) => [x.c - opts[j].B / 2, x.c + opts[j].B / 2]), blocks: pick.map((x, j) => ({ c: x.c - cm.xc, len: opts[j].B })), parts: splitSet.parts, pen: SPLIT_PEN + (pick.some(x => x.sh) ? 1 : 0), blockShifts: pick.map(x => x.sh) }); return; } opts[i].o.forEach(x => rec(i + 1, pick.concat([x]))); };
      rec(0, []);
    }
    return L;
  };
  const dieCleanSet = new Set();
  const runPunch = (pu, kinds) => {
    const res = [];
    const punCP = getPunchCompiled(pu);
    const puH = pu.height, puName = pu.name, puAng = pu.angle;
    const baseH = mach.baseH || 30.23, tableHalf = (mach.tableHalf || 30) - 0.35, bedHalf = mach.bedHalf || 420.29;
    const slotHalf = mach.slotHalf || 6.92, slotDepth = mach.slotDepth || 13.34;
    const handlesDown = !!mach.handlesDown, handlesOff = !!mach.handlesOff;
    const dieH = die.height, F = SM.FRAME, hLen = SM.HOLDER.len;
    const dY0 = dieCP.minY, dY1 = dieCP.maxY, dZ0 = dieCP.minZ, dZ1 = dieCP.maxZ;
    const pY0 = punCP.minY, pY1 = punCP.maxY, pZ0 = punCP.minZ, pZ1 = punCP.maxZ;
    const puObsKey = pu.id + '|' + (pu.reliefBack ? 1 : 0) + '|' + puH + '|' + (handlesDown ? 1 : 0) + '|' + (handlesOff ? 1 : 0);
    const dieObsKey = die.id + '|' + die.v + '|' + dieH + '|' + dieCP.pts.length;
    const getDieObs = (pz, flip) => {
      const b = pz._base, dk = dieObsKey + '|' + flip;
      let obs = b.dieObs.get(dk);
      if (obs) return obs;
      obs = [];
      const pts = pz.pts, nPts = pts.length;
      for (let i = 0; i < nPts; i++) {
        const p = pts[i], px = p[0], py = p[1], pzv = p[2], apy = py < 0 ? -py : py;
        if (py > F.plateHalf && pzv + dieH < 268.2 && pzv + dieH > -335) {
          obs.push({ i, k: 0, px, py, pzv, inSlot: false });
        } else if (apy < F.plateHalf - 0.35 && pzv + dieH < -baseH + 0.35 && pzv + dieH > -baseH - F.plateDepth) {
          obs.push({ i, k: 1, px, py, pzv, inSlot: false });
        }
        if (pzv < -dieH + 0.35 && pzv > -dieH - baseH && apy < tableHalf) {
          obs.push({ i, k: 2, px, py, pzv, inSlot: apy < slotHalf && pzv > -dieH - slotDepth });
        }
        if (py >= dY0 && py <= dY1 && pzv >= dZ0 && pzv <= dZ1 && insideFast(dieCP, py, pzv, 0.1225)) {
          obs.push({ i, k: 3, px, py, pzv, inSlot: false });
        }
      }
      b.dieObs.set(dk, obs);
      return obs;
    };
    const getPunObs = (pz, flip) => {
      const b = pz._base, pk = puObsKey + '|' + flip;
      let obs = b.punObs.get(pk);
      if (obs) return obs;
      obs = [];
      const pts = pz.pts, nPts = pts.length, tip = pz.innerApexZ;
      const hZ0 = 75 + tip + puH - 119.9, hZ1 = 215 + tip + puH - 119.9;
      const pz0 = pZ0 + tip, pz1 = pZ1 + tip;
      for (let i = 0; i < nPts; i++) {
        const p = pts[i], px = p[0], py = p[1], pzv = p[2];
        if (pzv >= hZ0 && pzv <= hZ1 && py >= -66 && py <= 20) {
          obs.push({ i, k: 4, px, py, pzv });
        }
        if (py >= pY0 && py <= pY1 && pzv >= pz0 && pzv <= pz1 && insideFast(punCP, py, pzv - tip, 0.1225)) {
          obs.push({ i, k: 5, px, py, pzv });
        }
      }
      b.punObs.set(pk, obs);
      return obs;
    };
    const activeCommons = ovFlip != null ? commons.filter(cm => cm.flip === ovFlip) : commons;
    activeCommons.forEach(cm => layouts(cm).filter(l => kinds(l)).forEach(lay => {
      const op = Object.assign({}, cm, { reasons: cm.reasons.slice(), soft: cm.soft.slice(), punch: pu, xc: cm.xc, shift: lay.shift, toolOff: lay.toolOff, slack: lay.slack, split: !!lay.split, toolBlocks: lay.blocks, dieBlocks: lay.dieBlocks || null, dieAlign: lay.dieAlign || null, layoutPen: lay.pen, layout: lay });
      if (thetaDeg > 180 - puAng + 3) op.reasons.push(puName + ' cannot form ' + thetaDeg.toFixed(0) + '° (max ' + (180 - puAng) + '°)');
      const iv = lay.intervals, dIv = lay.dieIntervals || iv;
      const dIvKey = cm.flip + '|' + (dIv.length === 1 ? dIv[0][0].toFixed(2) + ',' + dIv[0][1].toFixed(2) : JSON.stringify(dIv));
      const dieClean = dieCleanSet.has(dIvKey);
      const tcm = (Math.min(...dIv.map(q => q[0])) + Math.max(...dIv.map(q => q[1]))) / 2;   // the tool stack sits at the middle of the bed
      let coll = null, deepest = 0, hadToolOnlyHit = false; const tips = [];
      for (const sg of samples) {
        if (coll) break;
        const pz = getSamplePose(sg, cm.flip), tip = pz.innerApexZ; deepest = Math.min(deepest, tip); tips.push(tip);
        const hOff = tip + puH - 119.9;
        const pObs = getPunObs(pz, cm.flip);
        let bestToolI = 1e9, toolMsg = null;
        for (let pi = 0; pi < pObs.length; pi++) {
          const e = pObs[pi];
          if (e.i > bestToolI) break;
          const px = e.px;
          if (e.k === 4) {
            const dx = px - tcm, adx = dx < 0 ? -dx : dx;
            if (adx <= hLen) { const hh = SM.holderHit(dx, e.py, e.pzv - hOff, handlesDown, handlesOff); if (hh) { bestToolI = e.i; toolMsg = 'a flange hits ' + hh; break; } }
          } else {
            let inT = false; for (let q = 0; q < iv.length; q++) if (px >= iv[q][0] && px <= iv[q][1]) { inT = true; break; }
            if (inT) { bestToolI = e.i; toolMsg = 'a formed flange hits the ' + puName; break; }
          }
        }
        let bestDieI = 1e9, dieMsg = null;
        if (!dieClean) {
          const dObs = getDieObs(pz, cm.flip);
          for (let di = 0; di < dObs.length; di++) {
            const e = dObs[di];
            if (e.i >= bestToolI) break;
            const px = e.px, dx = px - tcm, adx = dx < 0 ? -dx : dx;
            if (e.k === 0) {
              if (adx > F.xIn + 0.35 && adx < F.xOut - 0.35) { const fh = SM.frameHit(dx, e.py, e.pzv, dieH, baseH); if (fh) { bestDieI = e.i; dieMsg = 'a flange hits ' + fh; break; } }
            } else if (e.k === 1) {
              if (adx < 420.29) { bestDieI = e.i; dieMsg = 'a flange hits the machine bed plate under the T-slot base'; break; }
            } else if (e.k === 2) {
              if (adx < bedHalf) {
                let under = false; if (e.inSlot) for (let q = 0; q < dIv.length; q++) if (px >= dIv[q][0] && px <= dIv[q][1]) { under = true; break; }
                if (!under) { bestDieI = e.i; dieMsg = 'a formed flange hangs into the T-slot base that holds the dies'; break; }
              }
            } else {
              let inD = false; for (let q = 0; q < dIv.length; q++) if (px >= dIv[q][0] && px <= dIv[q][1]) { inD = true; break; }
              if (inD) { bestDieI = e.i; dieMsg = 'a formed flange hits the die'; break; }
            }
          }
        }
        if (bestDieI < bestToolI) coll = dieMsg;
        else if (toolMsg) { coll = toolMsg; hadToolOnlyHit = true; }
      }
      if (!dieClean && !coll && !hadToolOnlyHit) dieCleanSet.add(dIvKey);
      if (coll) op.reasons.push(coll);
      if (!coll) {
        const pzE = getSamplePose(samples[samples.length - 1], cm.flip), hb = pzE._base;
        let hg = hb.hang[cm.flip];
        if (hg === null) { hg = pzE.pts.some(p => p[1] > die.width / 2 + 5 && p[2] < -15); hb.hang[cm.flip] = hg; }
        if (hg) op.soft.push('the part hangs down behind the die toward the back gauge');
      }
      op.depth = deepest; op.tips = tips; res.push(op);
    }));
    return res;
  };
  /* Full collision check of one chosen option: EVERY vertex of the part plus points along its long mesh edges, posed at each stroke depth,
   * against this option's die blocks, punch blocks, the ram/holder and the T-slot base.  (The planner's quick test uses a thinned sample.)
   * Returns a sentence naming what is hit, or null. */
  const denseCheck = op => { SM._dc = (SM._dc || 0) + 1; const _t0 = Date.now(); try { return denseCheck0(op); } finally { SM._dt = (SM._dt || 0) + Date.now() - _t0; } };
  let _cLo = 0, _cHi = 1;
  const clipSegAABB = (xa, ya, za, dx, dy, dz, x0, x1, y0, y1, z0, z1) => {
    let lo = 0, hi = 1;
    if (dx === 0) { if (xa < x0 || xa > x1) return false; }
    else {
      const inv = 1 / dx;
      let t0 = (x0 - xa) * inv, t1 = (x1 - xa) * inv;
      if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      if (t0 > lo) lo = t0;
      if (t1 < hi) hi = t1;
      if (lo > hi) return false;
    }
    if (dy === 0) { if (ya < y0 || ya > y1) return false; }
    else {
      const inv = 1 / dy;
      let t0 = (y0 - ya) * inv, t1 = (y1 - ya) * inv;
      if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      if (t0 > lo) lo = t0;
      if (t1 < hi) hi = t1;
      if (lo > hi) return false;
    }
    if (dz === 0) { if (za < z0 || za > z1) return false; }
    else {
      const inv = 1 / dz;
      let t0 = (z0 - za) * inv, t1 = (z1 - za) * inv;
      if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      if (t0 > lo) lo = t0;
      if (t1 < hi) hi = t1;
      if (lo > hi) return false;
    }
    _cLo = lo; _cHi = hi;
    return true;
  };
  const trKey = cfg.punches.map(p => p.id + ':' + (p.maxHalfWidth || '') + ':' + (p.height || '') + ':' + (p.throat || '')).join(',');
  if (!cfg._punYRange || cfg._punYRange.k !== trKey) {
    let mn = 1e18, mx = -1e18, mnZ = 1e18, mnH = 1e18;
    for (let i = 0; i < cfg.punches.length; i++) {
      const pu0 = cfg.punches[i], pcp = getPunchCompiled(pu0);
      mn = Math.min(mn, pcp.minY, -pcp.maxY);
      mx = Math.max(mx, pcp.maxY, -pcp.minY);
      if (pcp.minZ < mnZ) mnZ = pcp.minZ;
      if (pu0.height < mnH) mnH = pu0.height;
    }
    cfg._punYRange = { k: trKey, min: mn, max: mx, minZ: mnZ, minH: mnH };
  }
  const toolFilterMinY = Math.min(-66, cfg._punYRange.min - 1), toolFilterMaxY = Math.max(20, cfg._punYRange.max + 1);
  const denseFilterPose = fp => {
    if (fp._dFilt) return fp._dFilt;
    const X = fp.X, Y = fp.Y, Z = fp.Z;
    const dAllY0 = Math.min(toolFilterMinY, dieCP.minY - 1, -(mach.tableHalf || 30) - 8.4, -SM.FRAME.plateHalf);
    const dAllY1 = Math.max(toolFilterMaxY, dieCP.maxY + 1, mach.tableHalf || 30, _FRAME_CP.maxY);
    const dAllZ0 = Math.min(-die.height - (mach.baseH || 30.23) - SM.FRAME.plateDepth, -335 - die.height, dieCP.minZ - 1);
    const punZLo = Math.min(cfg._punYRange.minZ, 75 + cfg._punYRange.minH - 119.9) + fp.tip - 2;
    const vAll = [], vPun = [], eAll = [], ePun = [];
    for (let ui = 0; ui < nU; ui++) {
      const v = uV[ui], y = Y[v], z = Z[v];
      if (z < dAllZ0 || y < dAllY0 || y > dAllY1) continue;
      vAll.push(v);
      if (z >= punZLo && y >= toolFilterMinY && y <= toolFilterMaxY) vPun.push(v);
    }
    for (let kk = 0; kk < uLE.length; kk++) {
      const k = uLE[kk], a = uE[k], c = uE[k + 1];
      const za = Z[a], zc = Z[c];
      if (za < dAllZ0 && zc < dAllZ0) continue;
      const ya = Y[a], yc = Y[c];
      const y0 = ya < yc ? ya : yc, y1 = ya > yc ? ya : yc;
      if (y1 < dAllY0 || y0 > dAllY1) continue;
      eAll.push(k);
      if ((za >= punZLo || zc >= punZLo) && y1 >= toolFilterMinY && y0 <= toolFilterMaxY) ePun.push(k);
    }
    return (fp._dFilt = { vAll: Int32Array.from(vAll), eAll: Int32Array.from(eAll), vPun: Int32Array.from(vPun), ePun: Int32Array.from(ePun) });
  };
  const denseCheck0 = op => {
    const E = uE, lay = op.layout, iv = lay.intervals, div = lay.dieIntervals || lay.intervals, bh = mach.bedHalf || 420.29, th = (mach.tableHalf || 30) - 0.35, sh = mach.slotHalf || 6.92, sd = mach.slotDepth || 13.34, pu = op.punch;
    const handlesDown = !!mach.handlesDown, handlesOff = !!mach.handlesOff;
    const ivKey = iv.map(q => q[0].toFixed(3) + ':' + q[1].toFixed(3)).join(',');
    const urKey = geomKey + '|' + op.flip + '|' + ivKey;
    let ur = pc.underResult.get(urKey);
    if (ur === undefined) {
      let minIvX0 = 1e18, maxIvX0 = -1e18; for (let q = 0; q < iv.length; q++) { if (iv[q][0] < minIvX0) minIvX0 = iv[q][0]; if (iv[q][1] > maxIvX0) maxIvX0 = iv[q][1]; }
      const inTool0 = x => { if (x < minIvX0 || x > maxIvX0) return false; for (let q = 0; q < iv.length; q++) if (x >= iv[q][0] && x <= iv[q][1]) return true; return false; };
      const cls = op.clusters && op.clusters.length ? op.clusters : [[op.xlo, op.xhi]], inBend = x => cls.some(q => x > q[0] - 0.5 && x < q[1] + 0.5);
      const uzLo = m.t * 0.35, uzHi = m.t + 1;
      const under = (x, y, z) => Math.abs(y) < 0.6 && z > uzLo && z < uzHi && inTool0(x) && !inBend(x);
      const uKey = geomKey + '|' + op.flip;
      let ud = pc.underData.get(uKey);
      const fp0 = getFullPose(0, op.flip);
      const X = fp0.X, Y = fp0.Y, Z = fp0.Z;
      if (!ud) {
        const uv = [], ue = [];
        for (let ui = 0; ui < nU; ui++) { const v = uV[ui]; if (Math.abs(Y[v]) < 0.6 && Z[v] > uzLo && Z[v] < uzHi) uv.push(v); }
        for (let kk = 0; kk < uLE.length; kk++) {
          const k = uLE[kk], a = E[k], c = E[k + 1];
          const ya = Y[a], yc2 = Y[c], za = Z[a], zc2 = Z[c];
          if ((za <= uzLo && zc2 <= uzLo) || (za >= uzHi && zc2 >= uzHi) || (ya <= -0.6 && yc2 <= -0.6) || (ya >= 0.6 && yc2 >= 0.6)) continue;
          const xa = X[a], dx = X[c] - xa, dy = yc2 - ya, dz = zc2 - za;
          if (clipSegAABB(xa, ya, za, dx, dy, dz, -1e9, 1e9, -0.6 - 1e-5, 0.6 + 1e-5, uzLo - 1e-5, uzHi + 1e-5)) ue.push(k);
        }
        ud = { uv: Int32Array.from(uv), ue: Int32Array.from(ue) };
        pc.underData.set(uKey, ud);
      }
      ur = null;
      const udv = ud.uv, ude = ud.ue;
      for (let ui = 0; ui < udv.length; ui++) { const v = udv[ui]; if (inTool0(X[v]) && !inBend(X[v])) { ur = { what: 'the punch: it would land on the part beside this bend (material on the bend line that is not being bent)', at: 0, x: X[v], y: Y[v], z: Z[v], beside: true }; break; } }
      if (!ur) {
        for (let kk = 0; kk < ude.length && !ur; kk++) {
          const k = ude[kk], a = E[k], c = E[k + 1];
          const xa = X[a], xc2 = X[c];
          if (Math.max(xa, xc2) < minIvX0 || Math.min(xa, xc2) > maxIvX0) continue;
          const ya = Y[a], yc2 = Y[c], za = Z[a], zc2 = Z[c];
          const dx = xc2 - xa, dy = yc2 - ya, dz = zc2 - za;
          if (!clipSegAABB(xa, ya, za, dx, dy, dz, minIvX0 - 1e-5, maxIvX0 + 1e-5, -0.6 - 1e-5, 0.6 + 1e-5, -1 - 1e-5, uzHi + 1e-5)) continue;
          const len = Math.hypot(dx, dy, dz), n = Math.ceil(len);
          const jLo = Math.max(1, Math.floor(_cLo * n) - 1), jHi = Math.min(n - 1, Math.ceil(_cHi * n) + 1);
          for (let j = jLo; j <= jHi; j++) { const f = j / n, x = xa + dx * f, y = ya + dy * f, z = za + dz * f; if (under(x, y, z)) { ur = { what: 'the punch: it would land on the part beside this bend (material on the bend line that is not being bent)', at: 0, x, y, z, beside: true }; break; } }
        }
      }
      pc.underResult.set(urKey, ur);
    }
    if (ur) return ur;
    const dIvKey = div.map(q => q[0].toFixed(3) + ':' + q[1].toFixed(3)).join(',');
    const drKey = baseKey + '|' + op.flip + '|' + (handlesDown ? 1 : 0) + '|' + (handlesOff ? 1 : 0) + '|' + pu.id + '|' + (pu.reliefBack ? 1 : 0) + '|' + ivKey + '|' + dIvKey;
    const cachedDr = pc.denseResult.get(drKey);
    if (cachedDr !== undefined) {
      if (cachedDr.warn) op.handleDownWarn = true;
      return cachedDr.res;
    }
    const runDense = () => {
    const tcm = (Math.min(...div.map(q => q[0])) + Math.max(...div.map(q => q[1]))) / 2;
    let minIvX = 1e18, maxIvX = -1e18; for (let q = 0; q < iv.length; q++) { if (iv[q][0] < minIvX) minIvX = iv[q][0]; if (iv[q][1] > maxIvX) maxIvX = iv[q][1]; }
    let minDivX = 1e18, maxDivX = -1e18; for (let q = 0; q < div.length; q++) { if (div[q][0] < minDivX) minDivX = div[q][0]; if (div[q][1] > maxDivX) maxDivX = div[q][1]; }
    const inTool = x => { if (x < minIvX || x > maxIvX) return false; for (let q = 0; q < iv.length; q++) if (x >= iv[q][0] && x <= iv[q][1]) return true; return false; };
    const inDie = x => { if (x < minDivX || x > maxDivX) return false; for (let q = 0; q < div.length; q++) if (x >= div[q][0] && x <= div[q][1]) return true; return false; };
    const blockOf = x => { for (let q = 0; q < iv.length; q++) if (x >= iv[q][0] && x <= iv[q][1]) return q + 1; return 0; };
    const punCP = getPunchCompiled(pu);
    const dMin0 = dieCP.minY, dMax0 = dieCP.maxY, dMin1 = dieCP.minZ, dMax1 = dieCP.maxZ;
    const pMin0 = punCP.minY, pMax0 = punCP.maxY, pMin1 = punCP.minZ, pMax1 = punCP.maxZ;
    const th0 = mach.tableHalf || 30, bt0 = mach.baseH || 30.23, zb = -die.height - bt0 + 21.97, BX = [-381, -228.6, -76.2, 76.2, 228.6, 381];
    const puH = pu.height, dieH = die.height, F = SM.FRAME;
    const hX0 = tcm - SM.HOLDER.len, hX1 = tcm + SM.HOLDER.len;
    const rfX0 = tcm + F.xIn + 0.35, rfX1 = tcm + F.xOut - 0.35;
    const lfX0 = tcm - F.xOut + 0.35, lfX1 = tcm - F.xIn - 0.35;
    const fMaxY = _FRAME_CP.maxY;
    const minAllX = Math.min(tcm - bh, minIvX, minDivX, hX0, lfX0);
    const maxAllX = Math.max(tcm + bh, maxIvX, maxDivX, hX1, rfX1);
    const minFrameZ = -335 - dieH, maxFrameZ = 268.2 - dieH;
    const minBedZ = -dieH - bt0 - F.plateDepth;
    const botY0 = Math.min(-th0 - 8.4, -F.plateHalf), botY1 = Math.max(th0, F.plateHalf);
    const botZ0 = Math.min(minBedZ, zb - 6.6, -dieH - bt0), botZ1 = Math.max(-dieH + 0.35, zb + 6.6, -dieH - bt0 + 0.35);
    const dCleanKey = baseKey + '|' + op.flip + '|' + dIvKey;
    const canCacheDieClean = (zb + 6.6 <= 8) && (-dieH + 0.35 <= 8) && (dMax1 + 1 <= 8);

    for (let si = 0; si < samples.length; si++) {
      const sg = samples[si], fp = getFullPose(sg, op.flip);
      const X = fp.X, Y = fp.Y, Z = fp.Z, tip = op.tips[si] != null ? op.tips[si] : fp.tip;
      const dSampleKey = dCleanKey + '|' + si;
      const dieClean = canCacheDieClean && pc.denseDieClean.has(dSampleKey);
      const df = denseFilterPose(fp);
      const vList = dieClean ? df.vPun : df.vAll, eList = dieClean ? df.ePun : df.eAll;
      const hMinZ = 75 + tip + puH - 119.9, hMaxZ = 215 + tip + puH - 119.9;
      const pZ0 = pMin1 + tip - 1, pZ1 = pMax1 + tip + 1;
      const pY0 = pMin0 - 1, pY1 = pMax0 + 1;
      const dZ0 = dMin1 - 1, dZ1 = dMax1 + 1, dY0 = dMin0 - 1, dY1 = dMax0 + 1;
      const sMinX = dieClean ? Math.min(hX0, minIvX) : minAllX;
      const sMaxX = dieClean ? Math.max(hX1, maxIvX) : maxAllX;
      const sMinY = dieClean ? Math.min(-66, pY0) : Math.min(-66, pY0, dY0, botY0);
      const sMaxY = dieClean ? Math.max(20, pY1) : Math.max(20, pY1, dY1, botY1, fMaxY);
      const sMaxZ = dieClean ? Math.max(hMaxZ, pZ1) : Math.max(maxFrameZ, dZ1, hMaxZ, pZ1);
      const sMinZ = dieClean ? Math.min(hMinZ, pZ0) : Math.min(minFrameZ, minBedZ, zb - 6.6, -dieH - bt0, dZ0, hMinZ, pZ0);

      const test = (x, y, z) => {
        if (z > sMaxZ || z < sMinZ || x < sMinX || x > sMaxX || y < sMinY || y > sMaxY) return null;
        const dx = x - tcm, adx = dx < 0 ? -dx : dx;
        if (!dieClean) {
          if (adx > F.xIn + 0.35 && adx < F.xOut - 0.35 && y > F.plateHalf && z + dieH < 268.2 && z + dieH > -335) {
            const fh = SM.frameHit(dx, y, z, dieH, bt0); if (fh) return fh;
          } else if (adx < 420.29 && (y < 0 ? -y : y) < F.plateHalf - 0.35 && z + dieH < -bt0 + 0.35 && z + dieH > -bt0 - F.plateDepth) {
            return 'the machine bed plate under the T-slot base';
          }
        }
        if (z > 8 && z < tip + puH + 0.1 && (y < 0 ? -y : y) > 60) return null;   // clearly beside the tools, above the die
        if (!dieClean) {
          if (z > zb - 6.6 && z < zb + 6.6 && y < -(th0 - 0.5) && y > -(th0 + 8.4)) { for (let q = 0; q < 6; q++) if (Math.abs(dx - BX[q]) < 6.6) return 'a die clamp bolt on the T-slot base'; }
          if (z < -dieH + 0.35 && z > -dieH - bt0 && (y < 0 ? -y : y) < th && adx < bh) {
            const inSlot = (y < 0 ? -y : y) < sh && z > -dieH - sd;
            if (!(inSlot && inDie(x))) return 'the T-slot base that holds the dies';
          }
          if (y >= dY0 && y <= dY1 && z >= dZ0 && z <= dZ1 && inDie(x) && insideFast(dieCP, y, z, 0.1225)) return 'the die' + (iv.length > 1 ? ' (block ' + blockOf(x) + ')' : '');
        }
        if (adx <= SM.HOLDER.len && z >= hMinZ && z <= hMaxZ && y >= -66 && y <= 20) {
          const zt = z - tip - puH + 119.9, hh = SM.holderHit(dx, y, zt, handlesDown, handlesOff); if (hh) return hh;
          if (!handlesDown && !handlesOff && !op.handleDownWarn && y <= 5.2 && _HX_MAP[(dx + 422) | 0] && SM.holderHit(dx, y, zt, true)) op.handleDownWarn = true;
        }
        if (y >= pY0 && y <= pY1 && z >= pZ0 && z <= pZ1 && inTool(x)) {
          if (z > dMax1 && z > pZ1) return null;
          if (insideFast(punCP, y, z - tip, 0.1225)) return 'the ' + pu.name + (iv.length > 1 ? ' (block ' + blockOf(x) + ')' : '');
        }
        return null;
      };
      // si === 0 under() already checked above via pc.underResult (geomKey + flip + ivKey)
      const scanPunchEdge = (xa, ya, za, dx, dy, dz, len, n, pJ0, pJ1, pgr, ppY0, ppY1, ppZ0, ppZ1) => {
        if (Math.abs(dy) < 1e-9 && Math.abs(dz) < 1e-9) {
          if (!(za > 8 && za < tip + puH + 0.1 && (ya < 0 ? -ya : ya) > 60) && insideFast(punCP, ya, za - tip, 0.1225)) {
            for (let j = pJ0; j <= pJ1; j++) {
              const f = j / n, x = xa + dx * f;
              if (inTool(x)) return { j, x, y: ya, z: za };
            }
          }
          return null;
        }
        const pgInvH = pgr.invH, pgNy = pgr.ny, pgNz = pgr.nz, pgMinY = pgr.minY, pgMinZ = pgr.minZ, pgData = pgr.data;
        const stepYZ = (Math.hypot(dy, dz) / n) * (1 + 1e-7);
        const tipZCutoff = tip + puH + 0.1;
        for (let j = pJ0; j <= pJ1; ) {
          const f = j / n, y = ya + dy * f, z = za + dz * f;
          if (z > 8 && z < tipZCutoff && (y < 0 ? -y : y) > 60) { j++; continue; }
          const ztp = z - tip;
          if (y >= ppY0 && y <= ppY1 && ztp >= pMin1 && ztp <= pMax1) {
            const iy = ((y - pgMinY) * pgInvH) | 0, iz = ((ztp - pgMinZ) * pgInvH) | 0;
            if (iy >= 0 && iy < pgNy && iz >= 0 && iz < pgNz) {
              const gv = pgData[iy * pgNz + iz];
              if (gv <= 253) {
                const skip = stepYZ > 1e-9 ? (((gv * 0.5 - 1e-4) / stepYZ) | 0) : pJ1;
                j += skip > 1 ? skip : 1;
                continue;
              }
              const x = xa + dx * f;
              if (inTool(x) && (gv === 255 || insideFast(punCP, y, ztp, 0.1225))) return { j, x, y, z };
            } else {
              const x = xa + dx * f;
              if (inTool(x) && insideFast(punCP, y, ztp, 0.1225)) return { j, x, y, z };
            }
          }
          j++;
        }
        return null;
      };
      const scanHolderEdge = (xa, ya, za, dx, dy, dz, n, hJ0, hEnd) => {
        const tipZCutoff = tip + puH + 0.1, hLenM = SM.HOLDER.len, hOffZ = -tip - puH + 119.9;
        for (let j = hJ0; j <= hEnd; j++) {
          const f = j / n, y = ya + dy * f;
          if (y < -66 || y > 20) continue;
          const z = za + dz * f;
          if (z < hMinZ || z > hMaxZ) continue;
          if (z > 8 && z < tipZCutoff && (y < 0 ? -y : y) > 60) continue;
          const x = xa + dx * f, dxh = x - tcm;
          if (dxh < -hLenM || dxh > hLenM) continue;
          const zt = z + hOffZ, hh = SM.holderHit(dxh, y, zt, handlesDown, handlesOff);
          if (hh) return { j, what: hh, x, y, z };
          if (!handlesDown && !handlesOff && !op.handleDownWarn && y <= 5.2 && _HX_MAP[(dxh + 422) | 0] && SM.holderHit(dxh, y, zt, true)) op.handleDownWarn = true;
        }
        return null;
      };
      const pgr = punCP._g12 || (punCP._g12 = buildPolyGrid(punCP, 0.1225));
      const ppY0 = pMin0, ppY1 = pMax0, ppZ0 = pMin1 + tip, ppZ1 = pMax1 + tip;
      const punFullName = 'the ' + pu.name;
      const dgr = !dieClean ? (dieCP._g12 || (dieCP._g12 = buildPolyGrid(dieCP, 0.1225))) : null;
      const testStatic = !dieClean ? (x, y, z) => {
        const dx = x - tcm, adx = dx < 0 ? -dx : dx;
        if (adx > F.xIn + 0.35 && adx < F.xOut - 0.35 && y > F.plateHalf && z + dieH < 268.2 && z + dieH > -335) {
          const fh = SM.frameHit(dx, y, z, dieH, bt0); if (fh) return fh;
        } else if (adx < 420.29 && (y < 0 ? -y : y) < F.plateHalf - 0.35 && z + dieH < -bt0 + 0.35 && z + dieH > -bt0 - F.plateDepth) {
          return 'the machine bed plate under the T-slot base';
        }
        if (z > 8 && z < tip + puH + 0.1 && (y < 0 ? -y : y) > 60) return null;
        if (z > zb - 6.6 && z < zb + 6.6 && y < -(th0 - 0.5) && y > -(th0 + 8.4)) { for (let q = 0; q < 6; q++) if (Math.abs(dx - BX[q]) < 6.6) return 'a die clamp bolt on the T-slot base'; }
        if (z < -dieH + 0.35 && z > -dieH - bt0 && (y < 0 ? -y : y) < th && adx < bh) {
          const inSlot = (y < 0 ? -y : y) < sh && z > -dieH - sd;
          if (!(inSlot && inDie(x))) return 'the T-slot base that holds the dies';
        }
        if (y >= dY0 && y <= dY1 && z >= dZ0 && z <= dZ1 && inDie(x) && insideFast(dieCP, y, z, 0.1225)) return 'the die' + (iv.length > 1 ? ' (block ' + blockOf(x) + ')' : '');
        return null;
      } : null;
      if (dieClean) {
        const hLim = tip + puH + 0.1, hOffZ = -tip - puH + 119.9;
        for (let ui = 0; ui < vList.length; ui++) {
          const v = vList[ui], z = Z[v];
          if (z > sMaxZ || z < sMinZ) continue;
          const x = X[v];
          if (x < sMinX || x > sMaxX) continue;
          const y = Y[v];
          if (y < sMinY || y > sMaxY) continue;
          if (z > 8 && z < hLim && (y < 0 ? -y : y) > 60) continue;
          if (z >= hMinZ && z <= hMaxZ && y >= -66 && y <= 20) {
            const dx = x - tcm;
            if ((dx < 0 ? -dx : dx) <= SM.HOLDER.len) {
              const hh = SM.holderHit(dx, y, z + hOffZ, handlesDown, handlesOff);
              if (hh) return { what: hh, at: sg, x, y, z };
            }
          }
          if (y >= pMin0 && y <= pMax0 && z >= pMin1 + tip && z <= pMax1 + tip && inTool(x) && insideFast(punCP, y, z - tip, 0.1225)) {
            return { what: 'the ' + pu.name + (iv.length > 1 ? ' (block ' + blockOf(x) + ')' : ''), at: sg, x, y, z };
          }
        }
      } else {
        for (let ui = 0; ui < vList.length; ui++) { const v = vList[ui], r = test(X[v], Y[v], Z[v]); if (r) return { what: r, at: sg, x: X[v], y: Y[v], z: Z[v] }; }
      }
      for (let kk = 0; kk < eList.length; kk++) {
        const k = eList[kk], a = E[k], c = E[k + 1];
        const xa = X[a], xc2 = X[c], ya = Y[a], yc2 = Y[c], za = Z[a], zc2 = Z[c];
        if ((za > sMaxZ && zc2 > sMaxZ) || (za < sMinZ && zc2 < sMinZ) || (xa < sMinX && xc2 < sMinX) || (xa > sMaxX && xc2 > sMaxX)) continue;
        const ey0 = ya < yc2 ? ya : yc2, ey1 = ya > yc2 ? ya : yc2;
        if (ey1 < sMinY || ey0 > sMaxY) continue;
        const ez0 = za < zc2 ? za : zc2, ez1 = za > zc2 ? za : zc2;
        const ex0 = xa < xc2 ? xa : xc2, ex1 = xa > xc2 ? xa : xc2;
        const hitPBox = ey1 >= ppY0 && ey0 <= ppY1 && ez1 >= ppZ0 && ez0 <= ppZ1 && ex1 >= minIvX && ex0 <= maxIvX;
        const hitHBox = ey1 >= -66 && ey0 <= 20 && ez1 >= hMinZ && ez0 <= hMaxZ && ex1 >= hX0 && ex0 <= hX1;
        let hitDBox = false, hitBotBox = false, hitRFrame = false, hitLFrame = false;
        if (!dieClean) {
          hitDBox = ey1 >= dY0 && ey0 <= dY1 && ez1 >= dZ0 && ez0 <= dZ1 && ex1 >= minDivX && ex0 <= maxDivX;
          hitBotBox = ey1 >= botY0 && ey0 <= botY1 && ez1 >= botZ0 && ez0 <= botZ1 && ex1 >= tcm - bh && ex0 <= tcm + bh;
          if (ey1 >= F.plateHalf && ey0 <= fMaxY && ez1 >= minFrameZ && ez0 <= maxFrameZ) {
            hitRFrame = ex1 >= rfX0 && ex0 <= rfX1;
            hitLFrame = ex1 >= lfX0 && ex0 <= lfX1;
          }
          if (!hitPBox && !hitHBox && !hitDBox && !hitBotBox && !hitRFrame && !hitLFrame) continue;
        } else if (!hitPBox && !hitHBox) {
          continue;
        }
        const dx = xc2 - xa, dy = yc2 - ya, dz = zc2 - za;
        let len = -1, n = 0;
        let bMin = 2, bMax = -1, bHit = null;
        if (!dieClean && (hitDBox || hitBotBox || hitRFrame || hitLFrame)) {
          if (hitDBox && clipSegAABB(xa, ya, za, dx, dy, dz, minDivX - 1e-5, maxDivX + 1e-5, dY0 - 1e-5, dY1 + 1e-5, dZ0 - 1e-5, dZ1 + 1e-5)) {
            if (_cLo < bMin) bMin = _cLo; if (_cHi > bMax) bMax = _cHi;
          }
          if (hitBotBox && clipSegAABB(xa, ya, za, dx, dy, dz, tcm - bh - 1e-5, tcm + bh + 1e-5, botY0 - 1e-5, botY1 + 1e-5, botZ0 - 1e-5, botZ1 + 1e-5)) {
            if (_cLo < bMin) bMin = _cLo; if (_cHi > bMax) bMax = _cHi;
          }
          if (hitRFrame && clipSegAABB(xa, ya, za, dx, dy, dz, rfX0 - 1e-5, rfX1 + 1e-5, F.plateHalf - 1e-5, fMaxY + 1e-5, minFrameZ - 1e-5, maxFrameZ + 1e-5)) {
            if (_cLo < bMin) bMin = _cLo; if (_cHi > bMax) bMax = _cHi;
          }
          if (hitLFrame && clipSegAABB(xa, ya, za, dx, dy, dz, lfX0 - 1e-5, lfX1 + 1e-5, F.plateHalf - 1e-5, fMaxY + 1e-5, minFrameZ - 1e-5, maxFrameZ + 1e-5)) {
            if (_cLo < bMin) bMin = _cLo; if (_cHi > bMax) bMax = _cHi;
          }
          if (bMax >= 0) {
            len = Math.hypot(dx, dy, dz); if (len < 3) continue;
            n = Math.ceil(len / 2);
            const bJ0 = Math.max(1, Math.floor(bMin * n) - 1), bJ1 = Math.min(n - 1, Math.ceil(bMax * n) + 1);
            if (bJ0 <= bJ1) {
              if (!hitBotBox && !hitRFrame && !hitLFrame) {
                // Die-only static check: sphere-trace against dieCP._g12!
                const dInvH = dgr.invH, dNy = dgr.ny, dNz = dgr.nz, dMinY = dgr.minY, dMinZ = dgr.minZ, dData = dgr.data;
                const dStepYZ = (Math.hypot(dy, dz) / n) * (1 + 1e-7), tipZCutoff = tip + puH + 0.1;
                for (let j = bJ0; j <= bJ1; ) {
                  const f = j / n, y = ya + dy * f, z = za + dz * f;
                  if (z > 8 && z < tipZCutoff && (y < 0 ? -y : y) > 60) { j++; continue; }
                  if (y >= dMin0 && y <= dMax0 && z >= dMin1 && z <= dMax1) {
                    const iy = ((y - dMinY) * dInvH) | 0, iz = ((z - dMinZ) * dInvH) | 0;
                    if (iy >= 0 && iy < dNy && iz >= 0 && iz < dNz) {
                      const gv = dData[iy * dNz + iz];
                      if (gv <= 253) {
                        const skip = dStepYZ > 1e-9 ? (((gv * 0.5 - 1e-4) / dStepYZ) | 0) : bJ1;
                        j += skip > 1 ? skip : 1;
                        continue;
                      }
                      const x = xa + dx * f;
                      if (inDie(x) && (gv === 255 || insideFast(dieCP, y, z, 0.1225))) {
                        bHit = { j, what: 'the die' + (iv.length > 1 ? ' (block ' + blockOf(x) + ')' : ''), x, y, z };
                        break;
                      }
                    } else {
                      const x = xa + dx * f;
                      if (inDie(x) && insideFast(dieCP, y, z, 0.1225)) {
                        bHit = { j, what: 'the die' + (iv.length > 1 ? ' (block ' + blockOf(x) + ')' : ''), x, y, z };
                        break;
                      }
                    }
                  }
                  j++;
                }
              } else {
                for (let j = bJ0; j <= bJ1; j++) {
                  const f = j / n, x = xa + dx * f, y = ya + dy * f, z = za + dz * f;
                  const r = testStatic(x, y, z);
                  if (r) { bHit = { j, what: r, x, y, z }; break; }
                }
              }
            }
          }
        }
        let pHit = false, pJ0 = 1, pJ1 = 0;
        if (hitPBox && clipSegAABB(xa, ya, za, dx, dy, dz, minIvX - 1e-5, maxIvX + 1e-5, ppY0 - 1e-5, ppY1 + 1e-5, ppZ0 - 1e-5, ppZ1 + 1e-5)) {
          if (len < 0) { len = Math.hypot(dx, dy, dz); if (len < 3) continue; n = Math.ceil(len / 2); }
          pJ0 = Math.max(1, Math.floor(_cLo * n) - 1);
          pJ1 = Math.min(n - 1, Math.ceil(_cHi * n) + 1);
          if (bHit) pJ1 = Math.min(pJ1, bHit.j - 1);
          pHit = pJ0 <= pJ1;
        }
        let hHit = false, hJ0 = 1, hJ1 = 0;
        if (hitHBox && clipSegAABB(xa, ya, za, dx, dy, dz, hX0 - 1e-5, hX1 + 1e-5, -66 - 1e-5, 20 + 1e-5, hMinZ - 1e-5, hMaxZ + 1e-5)) {
          if (len < 0) { len = Math.hypot(dx, dy, dz); if (len < 3) continue; n = Math.ceil(len / 2); }
          hJ0 = Math.max(1, Math.floor(_cLo * n) - 1);
          hJ1 = Math.min(n - 1, Math.ceil(_cHi * n) + 1);
          if (bHit) hJ1 = Math.min(hJ1, bHit.j - 1);
          hHit = hJ0 <= hJ1;
        }
        const punFound = pHit ? scanPunchEdge(xa, ya, za, dx, dy, dz, len, n, pJ0, pJ1, pgr, ppY0, ppY1, ppZ0, ppZ1) : null;
        if (hHit) {
          const hEnd = punFound ? Math.min(hJ1, punFound.j) : hJ1;
          if (hJ0 <= hEnd) {
            const hhRes = scanHolderEdge(xa, ya, za, dx, dy, dz, n, hJ0, hEnd);
            if (hhRes) return { what: hhRes.what, at: sg, x: hhRes.x, y: hhRes.y, z: hhRes.z };
          }
        }
        if (punFound) return { what: punFullName + (iv.length > 1 ? ' (block ' + blockOf(punFound.x) + ')' : ''), at: sg, x: punFound.x, y: punFound.y, z: punFound.z };
        if (bHit) return { what: bHit.what, at: sg, x: bHit.x, y: bHit.y, z: bHit.z };
      }
      if (!dieClean && canCacheDieClean) pc.denseDieClean.add(dSampleKey);
    }
    return null;
    };
    const res = runDense();
    pc.denseResult.set(drKey, { res, warn: !!op.handleDownWarn });
    return res;
  };
  // Where the 2 in wide fingers can stand for this option without touching the die or punch: tried with the ledge under the sheet
  // ('low') and with the finger turned over ('high'); a finger may slide along the contact edge to get clear of a tool block.
  const placeFingers = op => {
    const t = m.t, fwid = mach.fingerWidth || 50.8, half = fwid / 2, fh = mach.fingerHeight, below = mach.fingerBelow != null ? mach.fingerBelow : 9.525, body = mach.fingerBody || 76.2, foot = mach.fingerFoot || 25.4;
    const gm = mach.fingerDieGap != null ? mach.fingerDieGap : 0;
    const fbKey = geomKey + '|' + op.flip + '|' + op.xc.toFixed(4) + '|' + fwid + '|' + fh + '|' + below + '|' + body + '|' + foot;
    let baseF = pc.fingerBase.get(fbKey);
    if (!baseF) {
      const fp0 = getFullPose(0, op.flip), X0 = fp0.X, Y = fp0.Y, Z = fp0.Z, xcOff = op.xc;
      const rZlo = -0.5, rZhi = fh, tZlo = t - below, tZhi = t + 0.3;
      const allZlo = Math.min(rZlo, tZlo), allZhi = Math.max(rZhi, tZhi);
      const beKey = geomKey + '|' + op.flip + '|' + allZlo + '|' + allZhi;
      let be = pc.bandEdges.get(beKey);
      if (!be) {
        be = [];
        for (let e = 0; e < uE.length; e += 2) {
          const za = Z[uE[e]], zc = Z[uE[e + 1]];
          const zmin = za < zc ? za : zc, zmax = za > zc ? za : zc;
          if (zmin <= allZhi && zmax > allZlo) be.push(e);
        }
        pc.bandEdges.set(beKey, be);
      }
      let rx = m._pfRx || (m._pfRx = new Float32Array(4096));
      let ry = m._pfRy || (m._pfRy = new Float32Array(4096));
      let tx = m._pfTx || (m._pfTx = new Float32Array(4096));
      let ty = m._pfTy || (m._pfTy = new Float32Array(4096));
      let rn = 0, tn = 0;
      const growF32 = (arr, need) => { let c = arr.length; while (c < need) c *= 2; const n = new Float32Array(c); n.set(arr); return n; };
      for (let bi = 0; bi < be.length; bi++) {
        const e = be[bi], a = uE[e], c = uE[e + 1];
        const za = Z[a], zc = Z[c];
        const ax = Math.fround(X0[a] - xcOff), ay = Y[a], dx = Math.fround(X0[c] - xcOff) - ax, dy = Y[c] - ay, dz = zc - za;
        const adx = dx < 0 ? -dx : dx, ady = dy < 0 ? -dy : dy, adz = dz < 0 ? -dz : dz;
        const n = (adx + ady + adz <= 1.5) ? 1 : Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 1.5));
        if (dz === 0) {
          const inR = za <= rZhi && za > rZlo, inT = za <= tZhi && za > tZlo;
          if (!inR && !inT) continue;
          const need = n + 1;
          if (inR && rn + need > rx.length) { rx = m._pfRx = growF32(rx, rn + need); ry = m._pfRy = growF32(ry, rn + need); }
          if (inT && tn + need > tx.length) { tx = m._pfTx = growF32(tx, tn + need); ty = m._pfTy = growF32(ty, tn + need); }
          const invN = 1 / n, sx = dx * invN, sy = dy * invN;
          if (inR && inT) {
            for (let i = 0; i <= n; i++) { const px = ax + sx * i, py = ay + sy * i; rx[rn] = px; ry[rn++] = py; tx[tn] = px; ty[tn++] = py; }
          } else if (inR) {
            for (let i = 0; i <= n; i++) { rx[rn] = ax + sx * i; ry[rn++] = ay + sy * i; }
          } else {
            for (let i = 0; i <= n; i++) { tx[tn] = ax + sx * i; ty[tn++] = ay + sy * i; }
          }
          continue;
        }
        let u0 = (allZlo - za) / dz, u1 = (allZhi - za) / dz;
        if (u0 > u1) { const s = u0; u0 = u1; u1 = s; }
        const iLo = Math.max(0, Math.floor(u0 * n) - 1), iHi = Math.min(n, Math.ceil(u1 * n) + 1);
        const need = iHi - iLo + 1;
        if (need <= 0) continue;
        if (rn + need > rx.length) { rx = m._pfRx = growF32(rx, rn + need); ry = m._pfRy = growF32(ry, rn + need); }
        if (tn + need > tx.length) { tx = m._pfTx = growF32(tx, tn + need); ty = m._pfTy = growF32(ty, tn + need); }
        for (let i = iLo; i <= iHi; i++) {
          const u = i / n, pz = za + dz * u;
          const inR = pz <= rZhi && pz > rZlo, inT = pz <= tZhi && pz > tZlo;
          if (!inR && !inT) continue;
          const px = ax + dx * u, py = ay + dy * u;
          if (inR) { rx[rn] = px; ry[rn++] = py; }
          if (inT) { tx[tn] = px; ty[tn++] = py; }
        }
      }
      const evalBand = (xs, ys, nP, toe, off) => {
        let R = 0, front = 0;
        for (let i = 0; i < nP; i++) { const y = ys[i]; if (y > R) R = y; if (-y > front) front = -y; }
        const contact = [], c05 = [];
        const lim = R - 1.0, lim05 = R - 0.5;
        for (let i = 0; i < nP; i++) {
          const y = ys[i];
          if (y > lim) contact.push(xs[i]);
          if (y > lim05) c05.push(xs[i]);
        }
        let flatSpan = 0, c05Arr = null;
        if (c05.length) {
          c05Arr = Float64Array.from(c05);
          c05Arr.sort();
          flatSpan = c05Arr[c05Arr.length - 1] - c05Arr[0];
        }
        let fingers = [];
        if (contact.length) {
          const ctArr = Float64Array.from(contact);
          ctArr.sort();
          const gs = []; let st = ctArr[0], pv = ctArr[0];
          for (let i = 1; i < ctArr.length; i++) { if (ctArr[i] - pv > 6) { gs.push([st, pv]); st = ctArr[i]; } pv = ctArr[i]; }
          gs.push([st, pv]);
          const lo = ctArr[0], hi = ctArr[ctArr.length - 1], span = hi - lo, mid = (lo + hi) / 2, ins = Math.max(half, Math.min(25.4, 0.2 * span));
          if (span <= fwid) fingers = [mid];
          else if (span < 2 * fwid) fingers = [mid - half, mid + half];
          else if (gs.length >= 2) { const c0 = (gs[0][0] + gs[0][1]) / 2, c1 = (gs[gs.length - 1][0] + gs[gs.length - 1][1]) / 2; fingers = c1 - c0 >= fwid ? [c0, c1] : [Math.max(c0, lo + half), Math.min(c1, hi - half)]; }
          else fingers = [lo + ins, hi - ins];
        }
        if (!fingers.length) return null;
        let fr = { R, front, fingers };
        let oneAlts = null;
        if (fr.fingers.length < 2 && nP >= 4) {
          const gap = 1.27, bin = 2, minOv = 12;
          let x0 = 1e9, x1 = -1e9; for (let i = 0; i < nP; i++) { const x = xs[i]; if (x < x0) x0 = x; if (x > x1) x1 = x; }
          const nb = Math.ceil((x1 - x0) / bin) + 1, prof = new Array(nb).fill(-1e9);
          for (let i = 0; i < nP; i++) { const k = Math.round((xs[i] - x0) / bin); if (ys[i] > prof[k]) prof[k] = ys[i]; }
          const rMax = half + gap;
          const place = (y, minO, oneFinger) => {
            const stArr = new Uint8Array(nb);
            for (let k = 0; k < nb; k++) {
              const pk = prof[k];
              if (pk < -1e8) continue;
              if (pk > y + 0.5) stArr[k] = 2;
              else if (pk >= y - 0.5) stArr[k] = 1;
            }
            const ovAt = fx => {
              let ov = 0;
              let k0 = Math.floor((fx - rMax - x0) / bin); if (k0 < 0) k0 = 0;
              let k1 = Math.ceil((fx + rMax - x0) / bin); if (k1 >= nb) k1 = nb - 1;
              let o0 = Math.floor((fx - half - x0) / bin); if (o0 < k0) o0 = k0;
              let o1 = Math.ceil((fx + half - x0) / bin); if (o1 > k1) o1 = k1;
              for (let k = k0; k <= k1; k++) {
                const st = stArr[k];
                if (!st) continue;
                const x = x0 + k * bin;
                if (st === 2 && Math.abs(x - fx) <= rMax) return -1;
                if (st === 1 && k >= o0 && k <= o1 && Math.abs(x - fx) <= half) ov += bin;
              }
              return ov >= minO ? ov : -1;
            };
            const cs = [], ovs = []; for (let fx = x0 - half; fx <= x1 + half; fx += 2) { const ov = ovAt(fx); if (ov >= 0) { cs.push(fx); ovs.push(ov); } }
            if (!cs.length) return null;
            const a = cs[0], b = cs[cs.length - 1];
            if (!oneFinger && b - a >= fwid) return { fingers: [a + Math.min(25.4, (b - a - fwid) / 4), b - Math.min(25.4, (b - a - fwid) / 4)], spread: b - a, ov: Math.max(...ovs) };
            // for 1-finger inner tab: pick midpoint of the widest contiguous valid run with peak contact
            let bestScore = -1, bestFx = (a + b) / 2, bestOv = ovs[0], rs = 0;
            for (let i = 0; i <= cs.length; i++) {
              if (i < cs.length && (i === rs || cs[i] - cs[i - 1] <= 2.5)) continue;
              const midIdx = (rs + i - 1) >> 1;
              const maxOv = Math.max(...ovs.slice(rs, i));
              const score = Math.min(24, maxOv) * 100 + (cs[i - 1] - cs[rs]);
              if (score > bestScore) { bestScore = score; bestFx = cs[midIdx]; bestOv = maxOv; }
              rs = i;
            }
            return { fingers: [bestFx], spread: 0, ov: bestOv };
          };
          const lvSet = new Set(); for (let k = 0; k < nb; k++) if (prof[k] > -1e8) { const v = Math.round(prof[k] * 2) / 2; if (v < R - 0.5) lvSet.add(v); }
          const levels = [...lvSet].sort((a, b) => b - a);
          for (let li = 0; li < levels.length && li < 12; li++) {
            const y0 = levels[li], ys2 = [];
            for (let k = 0; k < nb; k++) if (Math.abs(prof[k] - y0) <= 0.5) ys2.push(prof[k]);
            if (ys2.length * bin < fwid) continue;
            ys2.sort((a, b) => a - b); const y = ys2[ys2.length >> 1], pl = place(y, minOv, false);
            if (!pl || pl.fingers.length < 2 || pl.spread < 25.4) continue;
            fr = { R: y, fingers: pl.fingers, front, level: true }; break;
          }
          // If outer edge is curved/pointed (< 20 mm flat) and no 2-finger inner shelf exists, scan all inner levels for a clear 1-finger flat tab
          if (!fr.level && flatSpan < 20) {
            const alts = [];
            for (let li = 0; li < levels.length; li++) {
              const y0 = levels[li]; if (y0 < 8.0 || y0 >= R - 1.5) continue;
              const ys2 = []; for (let k = 0; k < nb; k++) if (Math.abs(prof[k] - y0) <= 0.25) ys2.push(prof[k]);
              if (ys2.length * bin < 6) continue;
              ys2.sort((a, b) => a - b); const y = ys2[ys2.length >> 1];
              if (alts.some(q => Math.abs(q.R - y) < 1.5)) continue;
              const pl = place(y, 6, true);
              if (!pl || !pl.fingers.length) continue;
              let tightOv = 0;
              const fx0 = pl.fingers[0];
              let k0 = Math.max(0, Math.floor((fx0 - half - x0) / bin)), k1 = Math.min(nb - 1, Math.ceil((fx0 + half - x0) / bin));
              for (let k = k0; k <= k1; k++) if (Math.abs(prof[k] - y) <= 0.2) tightOv += bin;
              if (tightOv < 6) continue;
              alts.push({ R: y, Rr: y + off, zo: toe ? t : 0, fr: { R: y, fingers: pl.fingers, front, level: true }, ci: null, curved: false, flatSpan: tightOv });
            }
            if (alts.length) {
              alts.sort((a, b) => (Math.min(30, b.flatSpan) - Math.min(30, a.flatSpan)) || (b.R - a.R));
              oneAlts = alts.slice(0, 4);
              for (let ai = 0; ai < oneAlts.length; ai++) {
                const al = oneAlts[ai], ay = al.R, ciA = [], cxsA = [];
                for (let i = 0; i < nP; i++) if (ys[i] > ay - 1 && ys[i] < ay + 1) cxsA.push(xs[i]);
                if (cxsA.length) { const cxsArr = Float64Array.from(cxsA); cxsArr.sort(); let s0 = cxsArr[0], p0 = cxsArr[0]; for (let i = 1; i < cxsArr.length; i++) { if (cxsArr[i] - p0 > 3) { ciA.push([s0, p0]); s0 = cxsArr[i]; } p0 = cxsArr[i]; } ciA.push([s0, p0]); }
                al.ci = ciA;
              }
            }
          }
        }
        const R2 = fr.R, Rr = R2 + off, ci = [];
        const cxs = [];
        for (let i = 0; i < nP; i++) if (ys[i] > R2 - 1 && ys[i] < R2 + 1) cxs.push(xs[i]);
        if (cxs.length) {
          const cxsArr = Float64Array.from(cxs);
          cxsArr.sort();
          let st = cxsArr[0], pv = cxsArr[0];
          for (let i = 1; i < cxsArr.length; i++) { if (cxsArr[i] - pv > 3) { ci.push([st, pv]); st = cxsArr[i]; } pv = cxsArr[i]; }
          ci.push([st, pv]);
        }
        const isCurved = !fr.level && flatSpan < 20;
        return { R: R2, Rr, zo: toe ? t : 0, fr, ci, curved: isCurved, flatSpan: fr.level ? 50.8 : flatSpan, oneAlts };
      };
      baseF = { riser: evalBand(rx, ry, rn, false, 0), toe: evalBand(tx, ty, tn, true, foot) };
      pc.fingerBase.set(fbKey, baseF);
    }

    const punCP = getPunchCompiled(op.punch);
    const blocks = (op.toolBlocks || []).map(bl => [bl.c - bl.len / 2, bl.c + bl.len / 2]);
    const dblocks = (op.dieBlocks || op.toolBlocks || []).map(bl => [bl.c - bl.len / 2, bl.c + bl.len / 2]);
    const dY0 = dieCP.minY, dY1 = dieCP.maxY, pY0 = punCP.minY, pY1 = punCP.maxY;
    const minFl = die.v * 0.5 + m.t;
    const evalOne = (bf, orient) => {
      if (!bf || (!bf.zo && bf.R - foot < die.width / 2 - 0.5)) return null;
      const toe = orient === 'toe';
      const R = bf.R, Rr = bf.Rr, fr = bf.fr, ci = bf.ci;
      const zo = toe ? (R < die.width / 2 ? below : (below + t) / 2) : 0;
      let dieHit = false, punHit = false;
      const checkDie = Rr + body >= dY0 && Rr - foot <= dY1;
      const checkPun = Rr + body >= pY0 && Rr - foot <= pY1;
      const dHitKey = baseKey + '|' + op.flip + '|' + orient + '|' + Rr.toFixed(3) + '|' + zo.toFixed(3);
      const pHitKey = dHitKey + '|' + op.punch.id + '|' + (op.punch.reliefBack ? 1 : 0);
      const cDieHit = pc.fingerHits.get(dHitKey);
      const cPunHit = pc.fingerHits.get(pHitKey);
      const needDieScan = checkDie && cDieHit === undefined;
      const needPunScan = checkPun && cPunHit === undefined;
      if (cDieHit !== undefined) dieHit = cDieHit;
      if (cPunHit !== undefined) punHit = cPunHit;
      if (needDieScan || needPunScan) {
        for (let y = Rr - foot; y <= Rr + body; y += 3) {
          const tryDie = needDieScan && y >= dY0 && y <= dY1;
          const tryPun = needPunScan && y >= pY0 && y <= pY1;
          if (!tryDie && !tryPun) continue;
          for (let z = -below; z <= fh; z += 3) {
            if (y < Rr && z > 0) continue;
            const zw = z + zo;
            if (!dieHit && tryDie && (gm > 0 ? (pipFast(dieCP, y, zw) || distEdges(dieP, y, zw) < gm) : insideFast(dieCP, y, zw, 0.25))) dieHit = true;
            if (!punHit && tryPun) {
              for (let q = 0; q < op.tips.length; q++) {
                if (insideFast(punCP, y, zw - op.tips[q], 0.25)) { punHit = true; break; }
              }
            }
            if ((!needDieScan || dieHit) && (!needPunScan || punHit)) break;
          }
          if ((!needDieScan || dieHit) && (!needPunScan || punHit)) break;
        }
        if (needDieScan) pc.fingerHits.set(dHitKey, dieHit);
        if (needPunScan) pc.fingerHits.set(pHitKey, punHit);
      }
      const hits = fx => {
        if (dieHit && dblocks.some(bk => fx + half > bk[0] && fx - half < bk[1])) return true;
        if (punHit && blocks.some(bk => fx + half > bk[0] && fx - half < bk[1])) return true;
        return false;
      };
      const chosen = [];
      fr.fingers.forEach(f0 => {
        const iv = ci.find(q => f0 >= q[0] - half && f0 <= q[1] + half) || ci[0] || [f0, f0], ov = Math.min(6, iv[1] - iv[0]), cand = [f0];
        for (let k = 0; k <= 12; k++) cand.push(iv[0] + ov - half + (iv[1] - iv[0] - 2 * ov + fwid) * k / 12);
        cand.sort((a, b) => Math.abs(a - f0) - Math.abs(b - f0));
        const fx = cand.find(c => !hits(c) && chosen.every(o => Math.abs(c - o) >= fwid - 0.01)); if (fx != null) chosen.push(fx);
      });
      if (!chosen.length) return null;
      const cands = []; ci.forEach(iv => { const ov = Math.min(6, (iv[1] - iv[0]) / 2), a0 = iv[0] + ov - half, a1 = iv[1] - ov + half; for (let x = a0; x <= a1 + 1e-6; x += Math.max(4, (a1 - a0) / 40 || 4)) if (!hits(x)) cands.push(x); });
      return { R, front: fr.front, fingers: chosen.sort((a, b) => a - b), z: zo, cands, level: !!fr.level, curved: !!bf.curved, flatSpan: bf.flatSpan };
    };
    const res = {};
    for (const orient of ['riser', 'toe']) {
      const bf = baseF[orient];
      let picked = null;
      if (bf && bf.oneAlts) {
        for (let ai = 0; ai < bf.oneAlts.length && !picked; ai++) {
          if (bf.oneAlts[ai].R >= minFl - 0.05) picked = evalOne(bf.oneAlts[ai], orient);
        }
      }
      res[orient] = picked || evalOne(bf, orient);
    }
    return res;
  };
  // each punch: first one continuous stack centred, then slid to either end, then separate blocks, before moving on to the next punch
  let all = [];
  // which punches may be tried: the one picked, else the heavy duty for 0.125" inside-radius parts, else the 30 deg acute then the goosenecks
  // allowed in auto; a punch is only usable when its own pieces can make the punch stack
  const canStack = pu => { const st = stack; if (!st) return true; const parts = st.split ? [].concat(...st.split) : st.parts;
    if (!SM.poolHas(SM.poolFor(cfg, pu), parts)) return false; const ds = dieStackF || st; return SM.poolHas(SM.poolFor(cfg, die), ds.split ? [].concat(...ds.split) : ds.parts); };
  let plist = effForcePunch && cfg.punches.some(p => p.id === effForcePunch) ? cfg.punches.filter(p => p.id === effForcePunch)
    // heavy-radius parts: heavy duty first, then its fallback (88 deg gooseneck), then the goosenecks used when needed (85 deg extreme)
    : cfg.punches.filter(p => heavyPart ? (p.heavy || p.heavyAlt || (p.throat && p.auto !== false && !p.primary)) : (p.auto !== false && !p.heavy)).sort((a, b) => (a.heavy ? 0 : a.heavyAlt ? 1 : 2) - (b.heavy ? 0 : b.heavyAlt ? 1 : 2));
  if (!plist.length) plist = cfg.punches.filter(p => p.primary);
  const plist0 = plist; plist = plist.filter(canStack);
  if (!plist.length) out.best = { flip: 0, reasons: [plist0.map(p => p.name).join(' / ') + ': you do not have the pieces (punch and die) for this ' + (stack ? stack.parts.join(' + ') + '"' : '') + ' stack'], soft: [], punch: plist0[0], R: 0 };
  // punches in order of preference; the next one is tried when every layout of this one fails (quick check, full check or back gauge)
  let chosen = null;
  const sc = o => (o.punch.penalty || 0) + (o.layoutPen || 0) + (o.foldedContact ? 3 : 0) + (o.punch.reliefBack ? 0.01 : 0);
  // last resort: every other punch in the library (even ones normally used only when picked), so a part that can be made is never
  // reported as blocked just because it needs an unusual punch; such a choice is flagged on the step card and costs more in the plan
  const restP = effForcePunch ? [] : cfg.punches.filter(p => !plist0.includes(p) && canStack(p)).sort((a, b) => (a.penalty || 0) - (b.penalty || 0)).map(p => Object.assign({}, p, { fallback: true, penalty: (p.penalty || 0) + 10 }));
  plist = plist.concat(restP);
  const tiers = [
    l => l.kind === 'single' && (l.pref || (!l.shift && !l.demote)),
    l => l.kind === 'single' && !l.pref && (l.shift || l.demote),
    l => l.kind === 'split',
  ];
  let curvedCand = null;
  for (let k = 0; k < plist.length && !chosen; k++) {
    const pu = plist[k];
    if (pu.fallback && curvedCand) { chosen = curvedCand; break; }
    // a gooseneck can be mounted either way round: unless Setup fixes it, try both and keep the one that registers an unbent edge
    const variants = pu.throat && cfg.gooseRelief !== 'front' && cfg.gooseRelief !== 'back' ? [Object.assign({}, pu, { reliefBack: false }), Object.assign({}, pu, { reliefBack: true })] : [pu];
    for (let ti = 0; ti < tiers.length && !chosen; ti++) {
      const kinds = tiers[ti];
      let mv = [];
      for (const pv of variants) mv = mv.concat(runPunch(pv, kinds));
      if (tons > mach.tonLimit) mv.forEach(o => o.reasons.push('needs ' + tons.toFixed(1) + ' tons, limit ' + mach.tonLimit));
      all = all.concat(mv);
      const good = mv.filter(o => !o.reasons.length);
      good.sort((a, b) => (sc(a) - sc(b)) || (a.soft.length - b.soft.length) || (a.R - b.R));
      for (const o of good) {
        const dc = denseCheck(o);
        if (dc) { o.reasons.push('a part of the sheet hits ' + dc.what + ' (' + Math.round(dc.at * 100) + '% through the stroke)'); o.hitInfo = dc; continue; }
        const fit = placeFingers(o); o.fingerOK = fit;
        const d = (fit.riser && !fit.riser.curved) ? fit.riser : (fit.toe && !fit.toe.curved) ? fit.toe : (fit.riser || fit.toe);
        if (d) {
          o.R = d.R; o.backLeg = d.R; o.fingers = d.fingers; o.fingerZ = d.z || 0; o.fingerPos = fit.riser ? undefined : 'toe'; o.curved = !!d.curved; o.curvedContact = !!d.curved;
          if (d.front != null) o.frontLeg = Math.max(o.frontLeg, d.front);
          if (!d.curved) { chosen = o; break; }
          if (!curvedCand) curvedCand = o;
        } else {
          o.reasons.push('the back gauge fingers cannot clear the die or punch (back leg ' + (o.R / 25.4).toFixed(2) + '")');
        }
      }
    }
  }
  if (!chosen && curvedCand) chosen = curvedCand;
  out.options = all;
  if (chosen) { out.best = chosen; out.ok = true; }
  else {
    out.best = all.slice().sort((a, b) => a.reasons.length - b.reasons.length)[0] || out.best;
    // still show a real back gauge setup for the blocked bend (the edge that fits: upper, or lower when the flange is short),
    // so the picture never shows the lower finger parked inside the die
    const o = out.best; if (o && !o.fingerOK) { try { const fit = placeFingers(o); o.fingerOK = fit; const d = fit.riser || fit.toe; if (d) { o.R = d.R; o.backLeg = d.R; o.fingers = d.fingers; o.fingerZ = d.z || 0; o.fingerPos = fit.riser ? undefined : 'toe'; } } catch (e) { /* keep the raw numbers */ } }
  }
  if (out.best && out.best.split && splitSet) out.stack = { length: splitSet.lens.reduce((a, b) => a + b, 0), parts: splitSet.parts, split: splitSet.blocks };
  return out;
};


/* Back gauge interference check for one bend, with the Ratha finger used in one of its two stops:
 *   'riser' (top position)      = the sheet edge touches the upper step (riser); the 1 in lower step lies UNDER the sheet, toward the die.
 *   'toe'   (bottom / extended) = the sheet edge touches the toe of the lower step; the lower step runs back under/beside the sheet
 *                                 and the riser stands 1 in behind the contact (so a short leg never meets the die with the finger body).
 * R is always the distance from the die centre to the point the sheet touches.  The part is posed at 21 points of the stroke, mesh edges
 * are sampled and tested against the finger solid.  Returns {orient, R0, fingers, hit, hitAt[21], pFirst, pStart, R1, delta, depth, exceeds, angleStart}. */
SM.gaugeCheck = function (m, cfg, g, formed, b, die, orient, sol) {
  const mach = cfg.machine, N = 21, toe = orient === 'toe', t = m.t;
  const half = (mach.fingerWidth || 50.8) / 2, fh = mach.fingerHeight, below = mach.fingerBelow != null ? mach.fingerBelow : 9.525, body = mach.fingerBody || 76.2, foot = mach.fingerFoot || 25.4;
  const sw = (mach.slotW || 31.78) / 2, sd = mach.slotD || 29.2, rr = (fh + below) / 2, cz = (fh - below) / 2;
  const off = toe ? foot : 0, zo = toe ? (sol && sol.z != null ? sol.z : t) : 0;     // riser position = contact R + off; the whole finger is lifted by zo in toe mode
  const margin = mach.gaugeMargin != null ? mach.gaugeMargin : 6.35;   // safety clearance past the farthest point the flange reaches
  const ug = SM.uniqueGeom(m), E = ug.edgeList, uV = ug.uniqV, nU = uV.length, nV = m.nV, bx = new Float32Array(nV), by = new Float32Array(nV), bz = new Float32Array(nV);
  const pkey = [m.groups.indexOf(g), [...(formed || [])].join(','), b.flip, die && die.id, zo, b.xc].join('|');
  m._gpose = m._gpose || new Map(); let poses = m._gpose.get(pkey);
  if (!poses) { poses = []; if (m._gpose.size > 24) m._gpose.clear(); m._gpose.set(pkey, poses);
  for (let k = 0; k < N; k++) {
    const bp = SM.brakePose(m, g, formed, k / (N - 1), b.flip, die, [], null, true, uV), P = bp.pose.pos;
    const bxk = new Float32Array(nV), byk = new Float32Array(nV), bzk = new Float32Array(nV);
    const M = bp.inv, sg2 = bp.sgn, zo2 = bp.zOrigin, xoff = b.xc;
    for (let ui = 0; ui < nU; ui++) {
      const v = uV[ui], v3 = 3 * v, px = P[v3], py = P[v3 + 1], pz = P[v3 + 2];
      bxk[v] = sg2 * (M[8] * px + M[9] * py + M[10] * pz + M[11]) - xoff;
      byk[v] = sg2 * (M[0] * px + M[1] * py + M[2] * pz + M[3]);
      bzk[v] = M[4] * px + M[5] * py + M[6] * pz + M[7] + zo2 - zo;
    }
    poses.push([bxk, byk, bzk]);
  } }
  const R0 = sol.R, fingers = sol.fingers;
  if (!fingers.length) return null;
  let minFx = 1e18, maxFx = -1e18;
  for (let f = 0; f < fingers.length; f++) { if (fingers[f] - half < minFx) minFx = fingers[f] - half; if (fingers[f] + half > maxFx) maxFx = fingers[f] + half; }
  const out = { orient: toe ? 'toe' : 'riser', R0, fingers, hit: false };
  // Ratha finger in its own frame (riser face at y = Rr, ledge top at z = 0): 3 in body behind the riser with a fork and 5/16 pin at the back
  const need = (x, y, z, Rr, fx) => {
    const dx = x - fx; if (Math.abs(dx) >= half) return null;
    if (y > Rr + 0.5 && y < Rr + body && z > -below && z < fh) {
      if (y > Rr + body - sd && Math.abs(dx) < sw) return null;                  // inside the fork slot
      const yc = Rr + body - rr; if (y > yc && (y - yc) * (y - yc) + (z - cz) * (z - cz) >= rr * rr) return null;   // rounded end
      return { r: y + margin, d: y - Rr };
    }
    if (y > Math.max(Rr - foot + 0.5, die.v / 2 + 1) && y <= Rr + 0.5 && z > -below && z < -0.3) return { r: y + foot + margin, d: Rr - y };   // part beside / over the ledge (the die opening is ignored)
    return null;
  };
  const probe = Rg => {
    const Rr = Rg + off; let mx = -1e18, hit = false, dep = 0;
    for (let e = 0; e < E.length; e += 2) {
      const a = E[e], c = E[e + 1];
      if ((bx[a] <= minFx && bx[c] <= minFx) || (bx[a] >= maxFx && bx[c] >= maxFx)) continue;
      if (Math.max(by[a], by[c]) <= Rr - foot || Math.min(bz[a], bz[c]) >= fh || Math.max(bz[a], bz[c]) <= -below) continue;
      const ax = bx[a], ay = by[a], az = bz[a], dx = bx[c] - ax, dy = by[c] - ay, dz = bz[c] - az, len = Math.hypot(dx, dy, dz), n = Math.max(1, Math.ceil(len / 1.5));
      for (let i = 0; i <= n; i++) {
        const u = i / n, x = ax + dx * u, y = ay + dy * u, z = az + dz * u;
        for (let f = 0; f < fingers.length; f++) { const r = need(x, y, z, Rr, fingers[f]); if (r) { hit = true; if (r.r - off > mx) mx = r.r - off; if (r.d > dep) dep = r.d; } }
      }
    }
    return { hit, max: mx, depth: dep };
  };
  const load = k => { bx.set(poses[k][0]); by.set(poses[k][1]); bz.set(poses[k][2]); };
  const hitAt = []; let first = -1, depth = 0;
  for (let k = 0; k < N; k++) { load(k); const r = probe(R0); hitAt.push(r.hit); if (r.hit) { if (first < 0) first = k; depth = Math.max(depth, r.depth); } }
  out.hitAt = hitAt; if (first < 0) return out;
  let R1 = R0;   // smallest R that clears every pose from the start of the interference onward (margin included)
  for (let it = 0; it < 10; it++) {
    let mx = -1e18; for (let k = Math.max(0, first - 1); k < N; k++) { load(k); const r = probe(R1); if (r.hit && r.max > mx) mx = r.max; }
    if (mx < -1e17) break; R1 = mx;
  }
  R1 = Math.ceil(R1 / 0.254) * 0.254;   // round up to 0.01 in
  return Object.assign(out, { hit: true, pFirst: first / (N - 1), pStart: Math.max(0, (first - 1) / (N - 1)), R1, delta: R1 - R0, depth, exceeds: R1 > mach.rMax, angleStart: Math.max(0, (first - 1) / (N - 1)) * g.theta * R2D });
};
/* Try the finger both ways up and keep the better one.  Returns the step's eval (with the chosen position written into best) and its gauge result. */
SM.gaugeSelect = function (m, cfg, step) {
  const e = step.eval, b = e.best, g = m.groups[step.group];
  if (!e.ok) return { eval: e, gauge: null };
  const rawFo = b.fingerOK || { riser: { R: b.R, fingers: b.fingers } };
  const ov = cfg.stepOverrides && cfg.stepOverrides[step.group];
  const shiftMm = ov && ov.fingerOffset ? Number(ov.fingerOffset) || 0 : 0;
  const shiftSol = s => !s ? null : (!shiftMm ? s : Object.assign({}, s, { fingers: s.fingers.map(fx => fx + shiftMm), moved: true, customOffset: shiftMm }));
  const fo = { riser: shiftSol(rawFo.riser), toe: shiftSol(rawFo.toe) };
  const fwid = cfg.machine.fingerWidth || 50.8;
  const relocate = (orient, sol, r) => {
    if (shiftMm || !r || !r.hit || !sol || !sol.cands || !sol.cands.length) return [sol, r];
    const ok1 = c => { const q = SM.gaugeCheck(m, cfg, g, step.formedBefore, b, e.die, orient, Object.assign({}, sol, { fingers: [c] })); return q && !q.hit; };
    const clear = sol.cands.filter(c => ok1(c) && ok1(c - 1.27) && ok1(c + 1.27));   // 0.05 in to spare on each side, so the part cannot clip a finger set slightly off
    if (!clear.length) return [sol, r];
    const near = (c, f) => Math.abs(c - f);
    let set;
    if (sol.fingers.length >= 2) { let bp = null;   // two fingers as far apart as the clear spots allow (steadier on the edge)
      for (let i = 0; i < clear.length; i++) for (let j = i + 1; j < clear.length; j++) { const d = clear[j] - clear[i]; if (d >= fwid - 0.01 && (!bp || d > bp.d)) bp = { d, s: [clear[i], clear[j]] }; }
      set = bp ? bp.s : [clear.slice().sort((a, c) => Math.min(...sol.fingers.map(f => near(a, f))) - Math.min(...sol.fingers.map(f => near(c, f))))[0]]; }
    else set = [clear.slice().sort((a, c) => near(a, sol.fingers[0]) - near(c, sol.fingers[0]))[0]];
    const sol2 = Object.assign({}, sol, { fingers: set, moved: true }), r2 = SM.gaugeCheck(m, cfg, g, step.formedBefore, b, e.die, orient, sol2);
    return r2 && !r2.hit ? [sol2, r2] : [sol, r];
  };
  let A = fo.riser ? SM.gaugeCheck(m, cfg, g, step.formedBefore, b, e.die, 'riser', fo.riser) : null;
  if (A && A.hit) { const [s2, r2] = relocate('riser', fo.riser, A); if (s2 !== fo.riser) { fo.riser = s2; A = r2; } }
  let pick = A, alt = null;
  if (ov && ov.fingerPos === 'toe' && fo.toe) {
    let B = SM.gaugeCheck(m, cfg, g, step.formedBefore, b, e.die, 'toe', fo.toe);
    if (B && B.hit) { const [s2, r2] = relocate('toe', fo.toe, B); if (s2 !== fo.toe) { fo.toe = s2; B = r2; } }
    pick = B; alt = A;
  } else if (ov && ov.fingerPos === 'riser' && fo.riser) {
    pick = A;
    if (fo.toe) alt = SM.gaugeCheck(m, cfg, g, step.formedBefore, b, e.die, 'toe', fo.toe);
  } else if (!A || A.hit || (fo.riser && fo.riser.curved && fo.toe && !fo.toe.curved)) {
    let B = fo.toe ? SM.gaugeCheck(m, cfg, g, step.formedBefore, b, e.die, 'toe', fo.toe) : null;
    if (B && B.hit) { const [s2, r2] = relocate('toe', fo.toe, B); if (s2 !== fo.toe) { fo.toe = s2; B = r2; } }
    // shop rule: a flange long enough to reach the upper edge registers there; the lower (extended) edge is for short flanges
    if (!A) pick = B;
    else if (fo.riser.curved && fo.toe && !fo.toe.curved && B && !(B.hit && B.exceeds)) { pick = B; alt = A; }
    else { alt = B; if (A.hit && A.exceeds && B && !(B.hit && B.exceeds)) { pick = B; alt = A; } }   // unless the upper edge would need more retract than the gauge has
  }
  if (!pick) return { eval: e, gauge: null };
  const sol = pick.orient === 'toe' ? fo.toe : fo.riser;
  const cands = sol.cands && sol.cands.length ? [Math.min(...sol.cands), Math.max(...sol.cands)] : null;
  const ev = Object.assign({}, e, { best: Object.assign({}, b, { R: sol.R, backLeg: sol.R, fingers: sol.fingers, fingerZ: sol.z || 0, fingerPos: pick.orient === 'toe' ? 'toe' : undefined, fingersMoved: !!sol.moved, fingersLevel: !!sol.level, hasRiser: !!fo.riser, hasToe: !!fo.toe, fingerOffset: shiftMm, fingerCands: cands, curved: !!sol.curved, curvedContact: !!sol.curved }) });
  const gauge = pick.hit ? Object.assign({}, pick, { alt: alt && alt.hit ? { orient: alt.orient, delta: alt.delta, pFirst: alt.pFirst } : (alt ? { orient: alt.orient, delta: 0, clear: true } : null) }) : null;
  return { eval: ev, gauge };
};

const popc = x => { let c = 0; while (x) { c += x & 1; x >>= 1; } return c; };
/* Find the best forming order: DP over subsets (\u2264 14 bend groups). cost = turnovers + rotations + penalties */
/* The tooling in the brake for one bend: punch, die and the segments in the stack (or the split blocks) */
SM.setupKey = function (e) {
  if (!e || !e.best) return '';
  const b = e.best, st = e.stack;
  const ps = st ? (st.split ? 'split:' + JSON.stringify(st.split) : st.parts.join('+')) : '', ds = e.dieStack ? e.dieStack.parts.join('+') : ps;
  return (b.punch ? b.punch.id + (b.punch.throat && b.punch.reliefBack ? '~back' : '') : '') + ':' + ps + '||' + (e.die ? e.die.id : '') + ':' + ds;
};
SM.TOOL_CHANGE_COST = 6;   // a tool change costs more than turning the part over (3) or rotating it (1)
SM.planSequence0 = function (m, cfg, onProgress, fixed, dpOpts) {
  const onlyRootGi = dpOpts && Number.isInteger(dpOpts.rootGi) ? dpOpts.rootGi : null;
  const rawOnly = !!(dpOpts && dpOpts.rawOnly);
  const n = m.groups.length, memo = new Map(), evalMemo = new Map();
  const formedOf = S => { const f = new Set(); m.groups.forEach(g => { if (S & (1 << g.id)) f.add(g.id); }); return f; };
  const ev = (S, gi) => { const k = S + ':' + gi; if (!evalMemo.has(k)) evalMemo.set(k, SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S))); return evalMemo.get(k); };
  // every stack some bend needs on its own; a shorter bend can reuse a longer stack by sliding the part to one end of it
  // candidate stacks: what each bend would use on its own, plus the next-best choices (so e.g. one 4.5 in stack can serve every bend)
  const stacks = []; { const seen = new Set(), add = st => { if (st && !st.split && !seen.has(st.parts.join('+'))) { seen.add(st.parts.join('+')); stacks.push({ length: st.length, parts: st.parts, gap: st.gap || 0 }); } };
    for (let gi = 0; gi < n; gi++) { const e = ev(0, gi); add(e.stack); if (e.span) { const l = SM.toolStacks(cfg, e.span, e.pool); if (l.length) { add(l[0]); add(l.slice().sort((a, b) => (a.gap ? 1 : 0) - (b.gap ? 1 : 0) || a.length - b.length || a.count - b.count)[0]); } } } stacks.sort((a, b) => a.length - b.length); }
  const fMemo = new Map(), eMemo = new Map(), keyStacks = new Map();
  const skey = st => st.parts.join('+');
  // one bend with a given stack already in the brake: shared punch+die, or only the die (punch matched to the bend), or only the punch
  const reuse = (S, gi, st) => {
    const k = S + ':' + gi + ':' + skey(st); if (eMemo.has(k)) return eMemo.get(k);
    const e0 = ev(S, gi), out = [];
    if (e0.span && st.length + SM.shortMax(cfg) + 0.01 >= e0.span && !(e0.stack && !e0.stack.split && skey(e0.stack) === skey(st))) {
      const e = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { stack: st }); if (e.ok) out.push(e); else {
        // the shared stack does not work: keep that (wider) die, or that wider punch, in the brake and change only the other one
        const base = e0.ok && e0.stack && !e0.stack.split ? e0.stack : null;
        if (base && st.length > base.length) {
          const e2 = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { dieStack: st, base }); if (e2.ok && e2.dieStack) out.push(e2);
          const e3 = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { punchStack: st, base }); if (e3.ok && e3.punchWide) out.push(e3);
        }
        e0.reuseFail = e0.reuseFail || {}; const rs = [].concat(...(e.options || []).map(o => o.reasons || [])); e0.reuseFail[skey(st)] = rs.find(r => /beside this bend/.test(r)) || (e.best && e.best.reasons && e.best.reasons[0]) || 'collision';
      }
    }
    out.forEach(e => { e.key = SM.setupKey(e); keyStacks.set(e.key, [e.stack, e.dieStack || e.stack]); });
    eMemo.set(k, out); return out;
  };
  // choices for the next bend: its own best stack, or reuse what is in the brake now (the first bend may start with any candidate stack)
  const options = (S, gi, key) => {
    const k = S + ':' + gi + '|' + key; if (fMemo.has(k)) return fMemo.get(k);
    const e0 = ev(S, gi); e0.key = SM.setupKey(e0); keyStacks.set(e0.key, [e0.stack, e0.dieStack || e0.stack]);
    const list = [e0], cand = key == null || key.includes('split:') ? stacks : (keyStacks.get(key) || []).filter(st => st && !st.split);
    const seen = new Set(); cand.forEach(st => { if (seen.has(skey(st))) return; seen.add(skey(st)); reuse(S, gi, st).forEach(e => list.push(e)); });
    fMemo.set(k, list); return list;
  };
  const penOf = (e, S, gi) => 0.05 * popc(S) * m.groups[gi].theta / (Math.PI / 2) + (e.ok ? (e.best.soft.length ? 4 : 0) + (e.best.angledContact ? 8 : 0) + (e.best.curvedContact ? 8 : 0) + (e.best.foldedContact ? 0.75 : 0) + (e.best.punch.penalty || 0) + (e.best.layoutPen || 0) : 1000 + e.best.reasons.length * 100);
  const trans = (a, b) => { // a,b group ids; cost of going from bend a to bend b
    if (a < 0) return 0; const A = m.groups[a], B = m.groups[b];
    let c = 0; if (A.dir !== B.dir) c += 3;                       // turn the part over
    const par = Math.abs(dot(A.axis, B.axis)); if (par < 0.999) c += 1;  // rotate the part to a new bend line
    return c;
  };
  // every tool piece put in the brake costs setup time; a change costs more on top. So: few changes, and few pieces per setup.
  const pieces = half => { const t = half.slice(half.indexOf(':') + 1); if (!t) return 1; if (t.startsWith('split:')) { try { return [].concat(...JSON.parse(t.slice(6))).length; } catch (e) { return 2; } } return t.split('+').length; };
  const toolC = (k0, k1) => { const b = k1.split('||'); if (k0 == null) return SM.TOOL_PIECE_COST * (pieces(b[0]) + pieces(b[1])); if (k0 === k1) return 0; const a = k0.split('||');
    return (a[0] !== b[0] ? SM.TOOL_CHANGE_COST + SM.TOOL_PIECE_COST * pieces(b[0]) : 0) + (a[1] !== b[1] ? SM.TOOL_CHANGE_COST + SM.TOOL_PIECE_COST * pieces(b[1]) : 0); };
  const full = (1 << n) - 1;
  const finish = (order, evs, cost, approximate) => {
    const steps = []; let S = 0;
    order.forEach((gi, i) => { steps.push({ group: gi, formedBefore: new Set(order.slice(0, i)), eval: evs[i] }); S |= 1 << gi; });
    steps.forEach(q => {
      const r = SM.gaugeSelect(m, cfg, q); q.eval = r.eval; q.gauge = r.gauge;
      if (q.eval && q.eval.span && q.eval.pool) q.eval.altStacks = SM.toolStacks(cfg, q.eval.span, q.eval.pool).slice(0, 6).map(a => a.parts);
    });
    let changes = 0; steps.forEach((q, i) => { q.setup = SM.setupKey(q.eval); q.toolChange = i > 0 && q.setup !== steps[i - 1].setup;
      if (q.toolChange) { changes++; const a = steps[i - 1].setup.split('||'), b = q.setup.split('||'); q.changePunch = a[0] !== b[0]; q.changeDie = a[1] !== b[1]; } });
    steps.forEach((q, i) => { if (!q.toolChange) return; const pst = steps[i - 1].eval.stack, e0 = [ev([...q.formedBefore].reduce((a, g) => a | (1 << g), 0), q.group)];
      const why = (q.eval && q.eval.reuseFail && pst && !pst.split && q.eval.reuseFail[pst.parts.join('+')]) || (pst && !pst.split && e0 && e0[0].reuseFail && e0[0].reuseFail[pst.parts.join('+')]); if (why) q.changeWhy = { stack: pst.parts, reason: why }; });
    const r = { order, steps, cost, feasible: steps.every(q => q.eval.ok), toolChanges: changes }; if (approximate) r.approximate = true; return r;
  };
  // an operator's own order (a permutation of the bend groups): plan tools and gauge for that order only
  const fx = Array.isArray(fixed) && fixed.length === n && new Set(fixed).size === n && fixed.every(x => Number.isInteger(x) && x >= 0 && x < n) ? fixed : null;
  const allowed = (S, gi) => !fx || fx[popc(S)] === gi;
  if (n > 7) { // beam search for big parts (exact DP is exponential)
    let beam = [{ S: 0, last: -1, key: null, cost: 0, order: [], evs: [] }];
    for (let step = 0; step < n; step++) {
      const nxt = new Map();
      for (const b of beam) for (let gi = 0; gi < n; gi++) {
        if (b.S & (1 << gi) || !allowed(b.S, gi)) continue;
        options(b.S, gi, b.key).forEach(e => {
          const c = b.cost + trans(b.last, gi) + toolC(b.key, e.key) + penOf(e, b.S, gi) + 0.001 * gi, S2 = b.S | (1 << gi), k = S2 * 64 + gi + '|' + e.key;
          if (!nxt.has(k) || nxt.get(k).cost > c) nxt.set(k, { S: S2, last: gi, key: e.key, cost: c, order: b.order.concat(gi), evs: b.evs.concat([e]) });
        });
      }
      beam = [...nxt.values()].sort((a, b) => a.cost - b.cost).slice(0, 8);
      if (onProgress) onProgress((step + 1) / n);
    }
    const win = beam[0];
    return finish(win.order, win.evs, win.cost, true);
  }
  let bestFullCost = 1e17;
  const solve = (S, last, key, gCost) => {
    const mk = S * 64 + (last + 1) + '|' + key;
    const hit = memo.get(mk);
    if (hit && gCost >= hit.minG - 1e-9) return hit;
    if (S === full) {
      if (gCost < bestFullCost) bestFullCost = gCost;
      const r = { cost: 0, next: null, minG: -1 }; memo.set(mk, r); return r;
    }
    let bestR = { cost: 1e17, next: null, e: null, minG: -1 }, anyPruned = false;
    for (let gi = 0; gi < n; gi++) {
      if (S === 0 && onlyRootGi !== null && gi !== onlyRootGi) continue;
      if (S & (1 << gi) || !allowed(S, gi)) continue;
      if (gCost + trans(last, gi) + 0.001 * gi >= bestFullCost + 1e-7) { anyPruned = true; continue; }
      const optsList = options(S, gi, key);
      for (const e of optsList) {
        const stepC = trans(last, gi) + toolC(key, e.key) + penOf(e, S, gi) + 0.001 * gi;
        if (gCost + stepC >= bestFullCost + 1e-7) { anyPruned = true; continue; }
        const sub = solve(S | (1 << gi), gi, e.key, gCost + stepC);
        const c = stepC + sub.cost;
        if (c < bestR.cost - 1e-9) bestR = { cost: c, next: gi, e, minG: -1 };
      }
      if (S === 0 && onProgress) onProgress((gi + 1) / n);
    }
    bestR.minG = anyPruned ? gCost : -1;
    memo.set(mk, bestR);
    return bestR;
  };
  const order = [], evs = []; let S = 0, last = -1, key = null, curG = 0;
  const r0 = solve(0, -1, null, 0);
  if (r0.next == null) return rawOnly ? { order: [], evs: [], cost: 1e17 } : finish([], [], 1e17, false);
  while (S !== full) {
    const r = solve(S, last, key, curG);
    curG += trans(last, r.next) + toolC(key, r.e.key) + penOf(r.e, S, r.next) + 0.001 * r.next;
    order.push(r.next); evs.push(r.e); S |= 1 << r.next; last = r.next; key = r.e.key;
  }
  if (rawOnly) return { order, evs, cost: r0.cost };
  return finish(order, evs, r0.cost, false);
};


/* Plan, then for heavy-radius parts (FIRST field elements) where a gooseneck had to be used for some bend: try that gooseneck for
 * every bend. The shop prefers one punch for the whole part (a slightly different radius) over a punch change at the machine. */
SM.planSequence = function (m, cfg, onProgress, fixed) {
  let r = SM.planSequence0(m, cfg, onProgress, fixed);
  if (cfg.forcePunch || !r.feasible || !r.steps) return r;
  const used = [...new Set(r.steps.map(st => st.eval && st.eval.best && st.eval.best.punch && st.eval.best.punch.id))].filter(Boolean);
  const heavy = (m.groups || []).some(g => (g.r || 0) >= 2.5) || SM.isFieldRadius(m);
  if (!heavy || used.length < 2) return r;
  const goose = used.filter(id => { const p = cfg.punches.find(q => q.id === id); return p && p.throat; });
  for (const id of goose) {
    const r2 = SM.planSequence0(m, Object.assign({}, cfg, { forcePunch: id }), null, fixed);
    if (r2.feasible && (r2.toolChanges || 0) < (r.toolChanges || 0)) { r2.unifiedPunch = id; r = r2; }
  }
  return r;
};

/* Helpers for parallel worker-pool planning (exact shared semantics with planSequence0 beam search). */
SM.beamInitStacks = function (m, cfg, giList) {
  const out = [];
  for (const gi of giList) {
    const e = SM.evaluateBend(m, cfg, m.groups[gi], new Set());
    const add = st => { if (st && !st.split) out.push({ length: st.length, parts: st.parts, gap: st.gap || 0 }); };
    add(e.stack);
    if (e.span) {
      const l = SM.toolStacks(cfg, e.span, e.pool);
      if (l.length) {
        add(l[0]);
        add(l.slice().sort((a, b) => (a.gap ? 1 : 0) - (b.gap ? 1 : 0) || a.length - b.length || a.count - b.count)[0]);
      }
    }
  }
  return out;
};
SM.dpEvalSlice = function (m, cfg, frontierSlice, stacks, keyStacksArr, fixed) {
  const n = m.groups.length;
  const fx = Array.isArray(fixed) && fixed.length === n && new Set(fixed).size === n && fixed.every(x => Number.isInteger(x) && x >= 0 && x < n) ? fixed : null;
  const allowed = (S, gi) => !fx || fx[popc(S)] === gi;
  const formedOf = S => { const f = new Set(); m.groups.forEach(g => { if (S & (1 << g.id)) f.add(g.id); }); return f; };
  const evalMemo = new Map(), eMemo = new Map(), fMemo = new Map();
  const keyStacks = new Map(keyStacksArr || []);
  const skey = st => st.parts.join('+');
  const ev = (S, gi) => { const k = S + ':' + gi; if (!evalMemo.has(k)) evalMemo.set(k, SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S))); return evalMemo.get(k); };
  const reuse = (S, gi, st) => {
    const k = S + ':' + gi + ':' + skey(st); if (eMemo.has(k)) return eMemo.get(k);
    const e0 = ev(S, gi), out = [];
    if (e0.span && st.length + SM.shortMax(cfg) + 0.01 >= e0.span && !(e0.stack && !e0.stack.split && skey(e0.stack) === skey(st))) {
      const e = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { stack: st });
      if (e.ok) out.push(e);
      else {
        const base = e0.ok && e0.stack && !e0.stack.split ? e0.stack : null;
        if (base && st.length > base.length) {
          const e2 = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { dieStack: st, base }); if (e2.ok && e2.dieStack) out.push(e2);
          const e3 = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { punchStack: st, base }); if (e3.ok && e3.punchWide) out.push(e3);
        }
        e0.reuseFail = e0.reuseFail || {}; const rs = [].concat(...(e.options || []).map(o => o.reasons || []));
        e0.reuseFail[skey(st)] = rs.find(r => /beside this bend/.test(r)) || (e.best && e.best.reasons && e.best.reasons[0]) || 'collision';
      }
    }
    out.forEach(e => { e.key = SM.setupKey(e); keyStacks.set(e.key, [e.stack, e.dieStack || e.stack]); if (e0.reuseFail) e.reuseFail = e0.reuseFail; });
    eMemo.set(k, out); return out;
  };
  const options = (S, gi, key) => {
    const k = S + ':' + gi + '|' + key; if (fMemo.has(k)) return fMemo.get(k);
    const e0 = ev(S, gi); e0.key = SM.setupKey(e0); keyStacks.set(e0.key, [e0.stack, e0.dieStack || e0.stack]);
    const list = [e0], cand = key == null || key.includes('split:') ? stacks : (keyStacks.get(key) || []).filter(st => st && !st.split);
    const seen = new Set(); cand.forEach(st => { if (seen.has(skey(st))) return; seen.add(skey(st)); reuse(S, gi, st).forEach(e => list.push(e)); });
    fMemo.set(k, list); return list;
  };
  const penOf = (e, S, gi) => 0.05 * popc(S) * m.groups[gi].theta / (Math.PI / 2) + (e.ok ? (e.best.soft.length ? 4 : 0) + (e.best.angledContact ? 8 : 0) + (e.best.curvedContact ? 8 : 0) + (e.best.foldedContact ? 0.75 : 0) + (e.best.punch.penalty || 0) + (e.best.layoutPen || 0) : 1000 + e.best.reasons.length * 100);
  const trans = (a, b) => { if (a < 0) return 0; const A = m.groups[a], B = m.groups[b]; let c = 0; if (A.dir !== B.dir) c += 3; if (Math.abs(dot(A.axis, B.axis)) < 0.999) c += 1; return c; };
  const pieces = half => { const t = half.slice(half.indexOf(':') + 1); if (!t) return 1; if (t.startsWith('split:')) { try { return [].concat(...JSON.parse(t.slice(6))).length; } catch (e) { return 2; } } return t.split('+').length; };
  const toolC = (k0, k1) => { const b = k1.split('||'); if (k0 == null) return SM.TOOL_PIECE_COST * (pieces(b[0]) + pieces(b[1])); if (k0 === k1) return 0; const a = k0.split('||');
    return (a[0] !== b[0] ? SM.TOOL_CHANGE_COST + SM.TOOL_PIECE_COST * pieces(b[0]) : 0) + (a[1] !== b[1] ? SM.TOOL_CHANGE_COST + SM.TOOL_PIECE_COST * pieces(b[1]) : 0); };
  const lexLess = (a, b) => {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) { if (a[i] !== b[i]) return a[i] < b[i]; }
    return a.length < b.length;
  };
  const nxt = new Map();
  for (const b of frontierSlice) {
    const gis = b.giList || null;
    for (let idx = 0, lim = gis ? gis.length : n; idx < lim; idx++) {
      const gi = gis ? gis[idx] : idx;
      if (b.S & (1 << gi) || !allowed(b.S, gi)) continue;
      const candOrder = Array.isArray(b.order) ? b.order.concat(gi) : null;
      options(b.S, gi, b.key).forEach(e => {
        const c = b.cost + trans(b.last, gi) + toolC(b.key, e.key) + penOf(e, b.S, gi) + 0.001 * gi, S2 = b.S | (1 << gi), k = S2 * 64 + gi + '|' + e.key;
        const cur = nxt.get(k);
        if (!cur || c < cur.cost - 1e-9 || (candOrder && cur.order && Math.abs(c - cur.cost) <= 1e-9 && lexLess(candOrder, cur.order))) {
          nxt.set(k, { S: S2, last: gi, key: e.key, cost: c, bIdx: b.bIdx, gi, ev: e, order: candOrder });
        }
      });
    }
  }
  return { cands: [...nxt.values()], keyStacks: [...keyStacks.entries()] };
};
SM.beamEvalSlice = function (m, cfg, beamSlice, stacks, keyStacksArr, fixed) {
  const n = m.groups.length;
  const fx = Array.isArray(fixed) && fixed.length === n && new Set(fixed).size === n && fixed.every(x => Number.isInteger(x) && x >= 0 && x < n) ? fixed : null;
  const allowed = (S, gi) => !fx || fx[popc(S)] === gi;
  const formedOf = S => { const f = new Set(); m.groups.forEach(g => { if (S & (1 << g.id)) f.add(g.id); }); return f; };
  const evalMemo = new Map(), eMemo = new Map(), fMemo = new Map();
  const keyStacks = new Map(keyStacksArr || []);
  const skey = st => st.parts.join('+');
  const ev = (S, gi) => { const k = S + ':' + gi; if (!evalMemo.has(k)) evalMemo.set(k, SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S))); return evalMemo.get(k); };
  const reuse = (S, gi, st) => {
    const k = S + ':' + gi + ':' + skey(st); if (eMemo.has(k)) return eMemo.get(k);
    const e0 = ev(S, gi), out = [];
    if (e0.span && st.length + SM.shortMax(cfg) + 0.01 >= e0.span && !(e0.stack && !e0.stack.split && skey(e0.stack) === skey(st))) {
      const e = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { stack: st });
      if (e.ok) out.push(e);
      else {
        const base = e0.ok && e0.stack && !e0.stack.split ? e0.stack : null;
        if (base && st.length > base.length) {
          const e2 = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { dieStack: st, base }); if (e2.ok && e2.dieStack) out.push(e2);
          const e3 = SM.evaluateBend(m, cfg, m.groups[gi], formedOf(S), { punchStack: st, base }); if (e3.ok && e3.punchWide) out.push(e3);
        }
        e0.reuseFail = e0.reuseFail || {}; const rs = [].concat(...(e.options || []).map(o => o.reasons || []));
        e0.reuseFail[skey(st)] = rs.find(r => /beside this bend/.test(r)) || (e.best && e.best.reasons && e.best.reasons[0]) || 'collision';
      }
    }
    out.forEach(e => { e.key = SM.setupKey(e); keyStacks.set(e.key, [e.stack, e.dieStack || e.stack]); if (e0.reuseFail) e.reuseFail = e0.reuseFail; });
    eMemo.set(k, out); return out;
  };
  const options = (S, gi, key) => {
    const k = S + ':' + gi + '|' + key; if (fMemo.has(k)) return fMemo.get(k);
    const e0 = ev(S, gi); e0.key = SM.setupKey(e0); keyStacks.set(e0.key, [e0.stack, e0.dieStack || e0.stack]);
    const list = [e0], cand = key == null || key.includes('split:') ? stacks : (keyStacks.get(key) || []).filter(st => st && !st.split);
    const seen = new Set(); cand.forEach(st => { if (seen.has(skey(st))) return; seen.add(skey(st)); reuse(S, gi, st).forEach(e => list.push(e)); });
    fMemo.set(k, list); return list;
  };
  const penOf = (e, S, gi) => 0.05 * popc(S) * m.groups[gi].theta / (Math.PI / 2) + (e.ok ? (e.best.soft.length ? 4 : 0) + (e.best.angledContact ? 8 : 0) + (e.best.curvedContact ? 8 : 0) + (e.best.foldedContact ? 0.75 : 0) + (e.best.punch.penalty || 0) + (e.best.layoutPen || 0) : 1000 + e.best.reasons.length * 100);
  const trans = (a, b) => { if (a < 0) return 0; const A = m.groups[a], B = m.groups[b]; let c = 0; if (A.dir !== B.dir) c += 3; if (Math.abs(dot(A.axis, B.axis)) < 0.999) c += 1; return c; };
  const pieces = half => { const t = half.slice(half.indexOf(':') + 1); if (!t) return 1; if (t.startsWith('split:')) { try { return [].concat(...JSON.parse(t.slice(6))).length; } catch (e) { return 2; } } return t.split('+').length; };
  const toolC = (k0, k1) => { const b = k1.split('||'); if (k0 == null) return SM.TOOL_PIECE_COST * (pieces(b[0]) + pieces(b[1])); if (k0 === k1) return 0; const a = k0.split('||');
    return (a[0] !== b[0] ? SM.TOOL_CHANGE_COST + SM.TOOL_PIECE_COST * pieces(b[0]) : 0) + (a[1] !== b[1] ? SM.TOOL_CHANGE_COST + SM.TOOL_PIECE_COST * pieces(b[1]) : 0); };
  const nxt = new Map();
  for (const b of beamSlice) {
    const gis = b.giList || null;
    for (let idx = 0, lim = gis ? gis.length : n; idx < lim; idx++) {
      const gi = gis ? gis[idx] : idx;
      if (b.S & (1 << gi) || !allowed(b.S, gi)) continue;
      options(b.S, gi, b.key).forEach(e => {
        const c = b.cost + trans(b.last, gi) + toolC(b.key, e.key) + penOf(e, b.S, gi) + 0.001 * gi, S2 = b.S | (1 << gi), k = S2 * 64 + gi + '|' + e.key;
        if (!nxt.has(k) || nxt.get(k).cost > c) nxt.set(k, { S: S2, last: gi, key: e.key, cost: c, bIdx: b.bIdx, gi, ev: e });
      });
    }
  }
  return { cands: [...nxt.values()].sort((a, b) => a.cost - b.cost).slice(0, 12), keyStacks: [...keyStacks.entries()] };
};
SM.finishBeamPlan = function (m, cfg, order, evs, cost, approximate) {
  const steps = [];
  order.forEach((gi, i) => { steps.push({ group: gi, formedBefore: new Set(order.slice(0, i)), eval: evs[i] }); });
  steps.forEach(q => {
    const r = SM.gaugeSelect(m, cfg, q); q.eval = r.eval; q.gauge = r.gauge;
    if (q.eval && q.eval.span && q.eval.pool) q.eval.altStacks = SM.toolStacks(cfg, q.eval.span, q.eval.pool).slice(0, 6).map(a => a.parts);
  });
  let changes = 0; steps.forEach((q, i) => { q.setup = SM.setupKey(q.eval); q.toolChange = i > 0 && q.setup !== steps[i - 1].setup;
    if (q.toolChange) { changes++; const a = steps[i - 1].setup.split('||'), b = q.setup.split('||'); q.changePunch = a[0] !== b[0]; q.changeDie = a[1] !== b[1]; } });
  steps.forEach((q, i) => {
    if (!q.toolChange) return;
    const pst = steps[i - 1].eval.stack;
    if (pst && !pst.split && q.eval && q.eval.reuseFail && q.eval.reuseFail[pst.parts.join('+')]) {
      q.changeWhy = { stack: pst.parts, reason: q.eval.reuseFail[pst.parts.join('+')] };
    } else if (pst && !pst.split) {
      const e0 = SM.evaluateBend(m, cfg, m.groups[q.group], q.formedBefore);
      if (e0 && e0.reuseFail && e0.reuseFail[pst.parts.join('+')]) q.changeWhy = { stack: pst.parts, reason: e0.reuseFail[pst.parts.join('+')] };
    }
  });
  return { order, steps, cost, feasible: steps.every(q => q.eval.ok), toolChanges: changes, approximate: approximate !== false };
};

SM.R2D = R2D; SM.D2R = D2R;
if (typeof module !== 'undefined' && module.exports) module.exports = SM; else root.SM = SM;
})(typeof self !== 'undefined' ? self : this);
