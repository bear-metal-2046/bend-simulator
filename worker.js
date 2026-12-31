/* Web Worker for non-blocking STEP parsing, mesh analysis, and bend sequence planning. */
/* global importScripts, occtimportjs, SM */
'use strict';

importScripts('./occt-import-js.js', './engine.js?v=20');

let occtPromise = null;
let cachedModel = null;
let cachedPartKey = null;

function ensureOcct() {
  if (!occtPromise) {
    occtPromise = occtimportjs({ locateFile: (n) => './' + n });
  }
  return occtPromise;
}

function serializePlan(plan, extra) {
  return Object.assign({
    order: plan.order,
    cost: plan.cost,
    feasible: plan.feasible,
    toolChanges: plan.toolChanges,
    approximate: !!plan.approximate,
    unifiedPunch: plan.unifiedPunch || null,
    steps: (plan.steps || []).map((st) => ({
      group: st.group,
      formedBefore: [...(st.formedBefore || [])],
      eval: st.eval,
      gauge: st.gauge || null,
      setup: st.setup,
      toolChange: !!st.toolChange,
      changePunch: !!st.changePunch,
      changeDie: !!st.changeDie,
      changeWhy: st.changeWhy || null,
    })),
  }, extra || {});
}

function resolveSavedOrder(n, rec) {
  if (!rec) return { order: null, src: null };
  if (rec.own && rec.own.n === n) return rec.own.off ? { order: null, src: null } : { order: rec.own.order, src: 'yours' };
  if (rec.proven && rec.proven.n === n) return { order: rec.proven.order, src: 'proven' };
  return { order: null, src: null };
}

function computePlannedExtra(model, cfg, plan, fixedOrder) {
  let plannedFix = false;
  let plannedLens = [];
  if (!plan.feasible && !cfg.usePlanned && cfg.plannedSegments && cfg.plannedSegments.length) {
    try {
      const pp = SM.planSequence(model, Object.assign({}, cfg, { usePlanned: true }), null, fixedOrder);
      plannedFix = pp.feasible;
      if (pp.feasible) {
        const own = new Set(cfg.dies.concat(cfg.punches).flatMap((t) => (t.segments || cfg.segments)).map((x) => (+x).toFixed(2)));
        plannedLens = [...new Set(
          pp.steps
            .flatMap((st) => [].concat((st.eval.stack && st.eval.stack.parts) || [], (st.eval.dieStack && st.eval.dieStack.parts) || []))
            .map((x) => (+x).toFixed(2))
            .filter((x) => !own.has(x))
        )].map(Number).sort((a, b) => a - b);
      }
    } catch (e) {}
  }
  return { plannedFix, plannedLens };
}

function parseStepMesh(occt, u8) {
  const r = occt.ReadStepFile(u8, {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.0005,
    angularDeflection: 0.2,
  });
  if (!r.success || !r.meshes || !r.meshes.length) {
    throw new Error('This file could not be read as a STEP solid.');
  }
  const pos = [], nor = [], idx = [], faces = [];
  for (const m of r.meshes) {
    const vo = pos.length / 3;
    const to = idx.length / 3;
    for (const x of m.attributes.position.array) pos.push(x);
    for (const x of (m.attributes.normal ? m.attributes.normal.array : [])) nor.push(x);
    for (const i of m.index.array) idx.push(i + vo);
    for (const bf of m.brep_faces) faces.push({ first: bf.first + to, last: bf.last + to });
  }
  if (nor.length !== pos.length) {
    throw new Error('The STEP file has no surface normals; export it as a solid body.');
  }
  return {
    pos: Float32Array.from(pos),
    nor: Float32Array.from(nor),
    idx: Uint32Array.from(idx),
    faces,
  };
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  const id = msg.id;

  try {
    if (msg.type === 'init') {
      await ensureOcct();
      self.postMessage({ type: 'ready', id });
      return;
    }

    if (msg.type === 'parseOnly') {
      self.postMessage({ type: 'progress', id, pct: 10, text: 'Parsing STEP geometry…' });
      const occt = await ensureOcct();
      const mesh = parseStepMesh(occt, new Uint8Array(msg.buffer));
      self.postMessage({ type: 'progress', id, pct: 30, text: 'Detecting bends and flanges…' });
      const cfg = msg.cfg;
      if (cfg && cfg.punches) cfg.punches.forEach((p) => { p.reliefBack = cfg.gooseRelief === 'back'; });
      const model = SM.analyze(mesh, cfg);
      if (!model.ok) {
        self.postMessage({ type: 'error', id, error: model.error || 'Could not unfold STEP.' });
        return;
      }
      model.fieldPart = /^GE[-_ ]?\d{4,6}/i.test(String(msg.name || '').trim());
      const mat = SM.matchMaterial(cfg, model.t, model);
      SM.buildKinematics(model, mat.k);
      const so = msg.fixedOrder ? { order: msg.fixedOrder, src: msg.orderSrc || null } : resolveSavedOrder(model.groups.length, msg.savedOrderRec);
      const heavy = (model.groups || []).some((g) => (g.r || 0) >= 2.5) || SM.isFieldRadius(model);
      const posCopy = mesh.pos.slice();
      const norCopy = mesh.nor.slice();
      const idxCopy = mesh.idx.slice();
      self.postMessage(
        {
          type: 'parseOnlyResult',
          id,
          mesh: { pos: posCopy, nor: norCopy, idx: idxCopy, faces: mesh.faces },
          nGroups: model.groups.length,
          heavy,
          orderSrc: so.src,
          fixedOrder: so.order,
        },
        [posCopy.buffer, norCopy.buffer, idxCopy.buffer]
      );
      return;
    }

    if (msg.type === 'openStep') {
      self.postMessage({ type: 'progress', id, pct: 10, text: 'Parsing STEP geometry…' });
      const occt = await ensureOcct();
      const mesh = parseStepMesh(occt, new Uint8Array(msg.buffer));

      self.postMessage({ type: 'progress', id, pct: 30, text: 'Detecting bends and flanges…' });
      const cfg = msg.cfg;
      if (cfg && cfg.punches) cfg.punches.forEach((p) => { p.reliefBack = cfg.gooseRelief === 'back'; });
      const model = SM.analyze(mesh, cfg);
      if (!model.ok) {
        cachedModel = null;
        cachedPartKey = null;
        self.postMessage({ type: 'error', id, error: model.error || 'Could not unfold STEP.' });
        return;
      }
      model.fieldPart = /^GE[-_ ]?\d{4,6}/i.test(String(msg.name || '').trim());
      const mat = SM.matchMaterial(cfg, model.t, model);
      SM.buildKinematics(model, mat.k);
      cachedModel = model;
      cachedPartKey = msg.partKey || msg.name;

      const so = msg.fixedOrder ? { order: msg.fixedOrder, src: msg.orderSrc || null } : resolveSavedOrder(model.groups.length, msg.savedOrderRec);
      const posCopy = mesh.pos.slice();
      const norCopy = mesh.nor.slice();
      const idxCopy = mesh.idx.slice();
      if (msg.allowParallel && model.groups.length >= 6 && !so.order) {
        const heavy = (model.groups || []).some((g) => (g.r || 0) >= 2.5) || SM.isFieldRadius(model);
        self.postMessage(
          {
            type: 'needParallelBeam',
            mode: model.groups.length > 7 ? 'beam' : 'dp',
            id,
            mesh: { pos: posCopy, nor: norCopy, idx: idxCopy, faces: mesh.faces },
            nGroups: model.groups.length,
            heavy,
            orderSrc: so.src,
            fixedOrder: so.order,
          },
          [posCopy.buffer, norCopy.buffer, idxCopy.buffer]
        );
        return;
      }
      self.postMessage({ type: 'progress', id, pct: 45, text: 'Planning bend order and tool clearance…' });
      const plan = msg.allowParallel
        ? SM.planSequence0(
            model,
            cfg,
            (p) => {
              self.postMessage({
                type: 'progress',
                id,
                pct: Math.round(45 + p * 50),
                text: `Planning bend sequence (${Math.round(p * 100)}%)…`,
              });
            },
            so.order
          )
        : SM.planSequence(
            model,
            cfg,
            (p) => {
              self.postMessage({
                type: 'progress',
                id,
                pct: Math.round(45 + p * 50),
                text: `Planning bend sequence (${Math.round(p * 100)}%)…`,
              });
            },
            so.order
          );
      const used = [...new Set((plan.steps || []).map((st) => st.eval && st.eval.best && st.eval.best.punch && st.eval.best.punch.id))].filter(Boolean);
      const heavy = (model.groups || []).some((g) => (g.r || 0) >= 2.5) || SM.isFieldRadius(model);
      const gooseTry = (msg.allowParallel && !cfg.forcePunch && plan.feasible && heavy && used.length >= 2)
        ? used.filter((pid) => { const p = cfg.punches.find((q) => q.id === pid); return p && p.throat; })
        : [];
      const needPlanned = msg.allowParallel && !plan.feasible && !cfg.usePlanned && cfg.plannedSegments && cfg.plannedSegments.length > 0;
      const plannedExtra = msg.allowParallel ? { plannedFix: false, plannedLens: [] } : computePlannedExtra(model, cfg, plan, so.order);

      self.postMessage(
        {
          type: 'openResult',
          id,
          mesh: { pos: posCopy, nor: norCopy, idx: idxCopy, faces: mesh.faces },
          plan: serializePlan(plan, { orderSrc: so.src, plannedFix: plannedExtra.plannedFix, plannedLens: plannedExtra.plannedLens }),
          parallelExtras: (gooseTry.length || needPlanned) ? { gooseTry, needPlanned, fixedOrder: so.order } : null,
        },
        [posCopy.buffer, norCopy.buffer, idxCopy.buffer]
      );
      return;
    }

    if (msg.type === 'replan') {
      const cfg = msg.cfg;
      if (cfg && cfg.punches) cfg.punches.forEach((p) => { p.reliefBack = cfg.gooseRelief === 'back'; });
      let model = cachedModel;
      if (!model || cachedPartKey !== (msg.partKey || msg.name)) {
        if (!msg.mesh) throw new Error('No cached model in worker');
        model = SM.analyze(msg.mesh, cfg);
        if (!model.ok) throw new Error(model.error || 'Could not analyze mesh');
        model.fieldPart = /^GE[-_ ]?\d{4,6}/i.test(String(msg.name || '').trim());
        cachedModel = model;
        cachedPartKey = msg.partKey || msg.name;
      }
      const mat = SM.matchMaterial(cfg, model.t, model);
      SM.buildKinematics(model, mat.k);
      const so = msg.fixedOrder ? { order: msg.fixedOrder, src: msg.orderSrc || null } : resolveSavedOrder(model.groups.length, msg.savedOrderRec);
      const plan = SM.planSequence(
        model,
        cfg,
        (p) => {
          self.postMessage({
            type: 'progress',
            id,
            pct: Math.round(p * 100),
            text: `Re-planning bend sequence (${Math.round(p * 100)}%)…`,
          });
        },
        so.order
      );
      const plannedExtra = computePlannedExtra(model, cfg, plan, so.order);
      self.postMessage({
        type: 'replanResult',
        id,
        plan: serializePlan(plan, { orderSrc: so.src, plannedFix: plannedExtra.plannedFix, plannedLens: plannedExtra.plannedLens }),
      });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id, error: err && err.message ? err.message : String(err) });
  }
};
