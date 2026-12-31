/* Lightweight planning sub-worker (engine.js only, no OCCT WASM) for parallel beam search & tool retries. */
/* global importScripts, SM */
'use strict';

importScripts('./engine.js?v=20');

let cachedModel = null;
let cachedPartKey = null;

function ensureModel(msg) {
  const cfg = msg.cfg;
  if (cfg && cfg.punches) cfg.punches.forEach((p) => { p.reliefBack = cfg.gooseRelief === 'back'; });
  const pk = msg.partKey || msg.name || '';
  if (!cachedModel || cachedPartKey !== pk) {
    if (!msg.mesh) throw new Error('Missing mesh in eval-worker');
    const model = SM.analyze(msg.mesh, cfg);
    if (!model.ok) throw new Error(model.error || 'Could not unfold STEP');
    model.fieldPart = /^GE[-_ ]?\d{4,6}/i.test(String(msg.name || '').trim());
    cachedModel = model;
    cachedPartKey = pk;
  }
  const mat = SM.matchMaterial(cfg, cachedModel.t, cachedModel);
  SM.buildKinematics(cachedModel, mat.k);
  return { model: cachedModel, cfg };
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

self.onmessage = (ev) => {
  const msg = ev.data || {};
  const id = msg.id;
  try {
    if (msg.type === 'setModel') {
      const { model } = ensureModel(msg);
      self.postMessage({ type: 'modelReady', id, nGroups: model.groups.length });
      return;
    }
    if (msg.type === 'beamInit') {
      const { model, cfg } = ensureModel(msg);
      const stacks = SM.beamInitStacks(model, cfg, msg.giList);
      self.postMessage({ type: 'beamInitResult', id, stacks });
      return;
    }
    if (msg.type === 'beamStep') {
      const { model, cfg } = ensureModel(msg);
      const out = SM.beamEvalSlice(model, cfg, msg.beamSlice, msg.stacks, msg.keyStacksArr, msg.fixedOrder);
      self.postMessage({ type: 'beamStepResult', id, cands: out.cands, keyStacks: out.keyStacks });
      return;
    }
    if (msg.type === 'dpStep') {
      const { model, cfg } = ensureModel(msg);
      const out = SM.dpEvalSlice(model, cfg, msg.slice, msg.stacks, msg.keyStacksArr, msg.fixedOrder);
      self.postMessage({ type: 'dpStepResult', id, cands: out.cands, keyStacks: out.keyStacks });
      return;
    }
    if (msg.type === 'dpRoot') {
      const { model, cfg } = ensureModel(msg);
      const res = SM.planSequence0(model, cfg, null, null, { rootGi: msg.rootGi, rawOnly: true });
      self.postMessage({ type: 'dpRootResult', id, rootGi: msg.rootGi, cost: res.cost, order: res.order, evs: res.evs });
      return;
    }
    if (msg.type === 'finishBeam') {
      const { model, cfg } = ensureModel(msg);
      const plan = SM.finishBeamPlan(model, cfg, msg.order, msg.evs, msg.cost, msg.approximate);
      self.postMessage({ type: 'finishBeamResult', id, plan: serializePlan(plan, { orderSrc: msg.orderSrc || null }) });
      return;
    }
    if (msg.type === 'planSeq0') {
      const { model, cfg } = ensureModel(msg);
      const plan = SM.planSequence0(model, cfg, null, msg.fixedOrder || null);
      self.postMessage({ type: 'planSeq0Result', id, plan: serializePlan(plan, { unifiedPunch: msg.unifiedPunch || null, usePlanned: !!cfg.usePlanned }) });
      return;
    }
  } catch (err) {
    self.postMessage({ type: 'error', id, error: err && err.message ? err.message : String(err) });
  }
};
