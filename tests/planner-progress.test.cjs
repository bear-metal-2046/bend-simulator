'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const SM = require('../engine.js');

function model(n) {
  return { groups: Array.from({ length: n }, (_, id) => ({
    id, dir: id % 2, theta: Math.PI / 2, axis: [1, 0, 0]
  })) };
}

function withMockedPlanner(run) {
  const saved = [SM.evaluateBend, SM.toolStacks, SM.gaugeSelect];
  SM.evaluateBend = (m, cfg, group, formed, opts = {}) => ({
    ok: true, span: 10,
    stack: opts.stack || { length: 25.4 * (group.id + 1), parts: [group.id + 1] },
    die: { id: 'die' }, best: { soft: [], reasons: [], punch: { id: 'punch' } }
  });
  SM.toolStacks = () => [];
  SM.gaugeSelect = (m, cfg, step) => ({ eval: step.eval, gauge: null });
  try { run(); }
  finally { [SM.evaluateBend, SM.toolStacks, SM.gaugeSelect] = saved; }
}

function checkProgress(events) {
  assert.equal(events[0].fraction, 0);
  assert.equal(events[0].details.phase, 'start');
  assert.equal(events.at(-1).fraction, 1);
  assert.equal(events.at(-1).details.phase, 'complete');
  for (let i = 1; i < events.length; i++) {
    assert.ok(events[i].fraction >= events[i - 1].fraction, 'progress must not go backwards');
    assert.ok(events[i].fraction <= 1, 'progress must not exceed 100%');
  }
}

test('fixed and unrestricted DP plans report progress without changing the chosen plan', () => {
  withMockedPlanner(() => {
    for (const fixed of [null, [4, 3, 2, 1, 0]]) {
      const events = [], expected = SM.planSequence0(model(5), {}, null, fixed);
      const actual = SM.planSequence0(model(5), {}, (fraction, details) => events.push({ fraction, details }), fixed);
      assert.deepEqual(actual.order, expected.order);
      assert.equal(actual.cost, expected.cost);
      assert.equal(actual.feasible, expected.feasible);
      if (fixed) assert.deepEqual(actual.order, fixed);
      checkProgress(events);
      assert.ok(events.some(e => e.details.phase === 'dp' && e.fraction > 0.25 && e.fraction < 0.95));
      assert.ok(events.some(e => e.details.phase === 'dp' && e.fraction >= 0.9 && e.fraction < 0.99));
    }
  });
});

test('beam search reports an approximate search pass without changing the plan', () => {
  withMockedPlanner(() => {
    const fixed = Array.from({ length: 8 }, (_, i) => i), events = [];
    const expected = SM.planSequence0(model(8), {}, null, fixed);
    const actual = SM.planSequence0(model(8), {}, (fraction, details) => events.push({ fraction, details }), fixed);
    assert.deepEqual(actual.order, expected.order);
    assert.equal(actual.cost, expected.cost);
    assert.equal(actual.approximate, true);
    checkProgress(events);
    assert.ok(events.some(e => e.details.phase === 'beam' && e.details.depth > 1));
  });
});

test('worker distinguishes new search passes and the planned-tool check', () => {
  const messages = [], self = { postMessage: message => messages.push(message) };
  self.SM = {
    planWithSplits(m, c, progress) {
      progress(0, { phase: 'start' });
      progress(1, { phase: 'complete' });
      progress(0, { phase: 'start' });
      progress(1, { phase: 'complete' });
      return { feasible: false };
    },
    planSequence(m, c, progress) {
      progress(0, { phase: 'start' });
      progress(1, { phase: 'complete' });
      return { feasible: true };
    }
  };
  const context = { self, importScripts() {}, Date, WeakSet, Set, Map, ArrayBuffer };
  vm.runInNewContext(fs.readFileSync(require.resolve('../planner-worker.js'), 'utf8'), context);
  self.onmessage({ data: { id: 1, model: {}, config: {}, orderOptions: {}, plannedConfig: {} } });
  const starts = messages.filter(m => m.type === 'progress' && m.details.phase === 'start');
  assert.deepEqual(starts.map(m => m.details.pass), [1, 2, 3]);
  assert.equal(starts[2].details.scope, 'planned-tool-check');
  assert.equal(messages.at(-1).type, 'result');
});
