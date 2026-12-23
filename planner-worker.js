importScripts('./engine.js');

let lastProgressAt = 0;

function modelBuffers(root) {
  const seen = new WeakSet(), buffers = new Set();
  const visit = value => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (ArrayBuffer.isView(value)) { buffers.add(value.buffer); return; }
    if (value instanceof ArrayBuffer) { buffers.add(value); return; }
    if (value instanceof Map) value.forEach((v, k) => { visit(k); visit(v); });
    else if (value instanceof Set) value.forEach(visit);
    else Object.keys(value).forEach(k => visit(value[k]));
  };
  visit(root);
  return [...buffers];
}

self.onmessage = ({ data }) => {
  const { id, model, config, fixed, orderOptions, plannedConfig } = data;
  let pass = 0;
  const progress = (fraction, details = {}) => {
    const now = Date.now();
    if (details.phase === 'start') pass++;
    if (details.phase !== 'start' && details.phase !== 'complete' && now - lastProgressAt < 100) return;
    lastProgressAt = now;
    self.postMessage({ type: 'progress', id, fraction, details: Object.assign({}, details, { pass }) });
  };

  try {
    const plan = self.SM.planWithSplits(model, config, progress, fixed, n => orderOptions[n] || {});
    let plannedPlan = null;
    let plannedError = null;
    if (plannedConfig && !plan.feasible) {
      try {
        plannedPlan = self.SM.planSequence(model, plannedConfig, (fraction, details) => {
          progress(fraction, Object.assign({}, details, { scope: 'planned-tool-check' }));
        }, fixed);
      } catch (error) {
        plannedError = error && error.message ? error.message : String(error);
      }
    }
    self.postMessage({ type: 'result', id, model, plan, plannedPlan, plannedError }, modelBuffers(model));
  } catch (error) {
    self.postMessage({ type: 'error', id, message: error && error.message ? error.message : String(error) });
  }
};
