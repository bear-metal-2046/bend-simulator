const test = require('node:test');
const assert = require('node:assert/strict');

const step = (overrides = {}) => ({
  b: { punch: { id: 'punch' }, toolOff: 0 },
  ev: { die: { id: 'die' }, stack: { parts: [2], length: 50.8 } },
  ...overrides
});

test('guide reviews initial tools, then retains unchanged tools across bends', async () => {
  const { buildGuidedStages } = await import('../guided.mjs');
  const stages = buildGuidedStages([step(), step()]);
  assert.deepEqual(stages.map(s => [s.i, s.kind]), [
    [0, 'tools'], [0, 'settings'], [0, 'position'], [0, 'bend'], [0, 'withdraw'],
    [1, 'settings'], [1, 'position'], [1, 'bend'], [1, 'withdraw'], [1, 'complete']
  ]);
  assert.deepEqual(buildGuidedStages([]), []);
});

test('guide separates clamp transitions, flips and rotations before settings and previews', async () => {
  const { buildGuidedStages } = await import('../guided.mjs');
  const first = step(); first.ev.handlesOff = true;
  const stages = buildGuidedStages([first, step({ flipPart: true, rotate: true })]);
  assert.deepEqual(stages.filter(s => s.i === 1).map(s => s.kind), [
    'handles', 'flip', 'rotate', 'settings', 'position', 'bend', 'withdraw', 'complete'
  ]);
  assert.ok(stages.some(s => s.i === 0 && s.kind === 'handles'));
});

test('tool changes include stacks, relief orientation, die and layout', async () => {
  const { buildGuidedStages } = await import('../guided.mjs');
  for (const mutate of [
    s => { s.b.punch.id = 'other'; },
    s => { s.b.punch.reliefBack = true; },
    s => { s.ev.die.id = 'other'; },
    s => { s.ev.stack.parts = [1, 1]; },
    s => { s.ev.dieStack = { parts: [3] }; },
    s => { s.b.toolOff = 20; },
    s => { s.b.toolBlocks = [{ c: 10, len: 20 }]; }
  ]) {
    const next = step(); mutate(next);
    const stages = buildGuidedStages([step(), next]);
    assert.equal(stages.find(s => s.i === 1).kind, 'tools');
  }
  assert.equal(buildGuidedStages([step(), step({ toolChange: true })]).find(s => s.i === 1).kind, 'settings');
});

test('guide restores clamp setup after the final bend when needed', async () => {
  const { buildGuidedStages } = await import('../guided.mjs');
  const last = step(); last.ev.handlesOff = true;
  assert.deepEqual(buildGuidedStages([last]).slice(-3).map(s => s.kind), [
    'withdraw', 'restore', 'complete'
  ]);
});

test('tool changes distinguish punch-only and die-only exchanges', async () => {
  const { guidedToolChanges } = await import('../guided.mjs');
  const punch = step(); punch.b.punch.id = 'other';
  assert.deepEqual(guidedToolChanges(step(), punch), { punch: true, die: false });
  const die = step(); die.ev.die.id = 'other';
  assert.deepEqual(guidedToolChanges(step(), die), { punch: false, die: true });
});

test('explicit and implicit die stacks with different positions do not cause a die exchange', async () => {
  const { buildGuidedStages, guidedToolChanges, guidedToolLayoutChanges } = await import('../guided.mjs');
  const first = step(), next = step();
  first.ev.stack = { parts: [2, 1], length: 76.2 };
  first.ev.dieStack = { parts: [8], length: 203.2 };
  first.b.dieBlocks = [{ c: 0, len: 203.2 }];
  next.ev.stack = { parts: [8], length: 203.2 };
  next.b.toolBlocks = [{ c: 14.878, len: 203.2 }];
  next.b.toolOff = 14.878;
  next.changePunch = true;
  next.changeDie = false;
  assert.deepEqual(guidedToolChanges(first, next), { punch: true, die: false });
  assert.equal(guidedToolLayoutChanges(first, next).die, true);
  assert.equal(buildGuidedStages([first, next]).find(s => s.i === 1).title, 'Change tooling or layout');
  next.ev.dieStack = { parts: [4, 4], length: 203.2 };
  assert.deepEqual(guidedToolChanges(first, next), { punch: true, die: true });
});

test('rearranging the same segments creates a layout stage, not an exchange', async () => {
  const { buildGuidedStages, guidedToolChanges, guidedToolLayoutChanges } = await import('../guided.mjs');
  const first = step(), next = step();
  first.ev.stack = { parts: [2, 1], length: 76.2 };
  next.ev.stack = { parts: [1, 2], length: 76.2, gap: 0.1 };
  next.b.toolOff = 20;
  assert.deepEqual(guidedToolChanges(first, next), { punch: false, die: false });
  assert.deepEqual(guidedToolLayoutChanges(first, next), { punch: true, die: true });
  assert.equal(buildGuidedStages([first, next]).find(s => s.i === 1).title, 'Reposition tooling');
  next.ev.stack = { parts: [2, 1], split: [[2], [1]], length: 76.2 };
  assert.deepEqual(guidedToolChanges(first, next), { punch: false, die: false });
});

test('guide entry resumes a substep on the selected bend or starts a newly selected bend', async () => {
  const { buildGuidedStages, guideEntryIndex } = await import('../guided.mjs');
  const stages = buildGuidedStages([step(), step()]);
  const saved = stages.find(stage => stage.i === 0 && stage.kind === 'position');
  assert.equal(stages[guideEntryIndex(stages, 0, saved)], saved);
  assert.equal(stages[guideEntryIndex(stages, 1, saved)].kind, 'settings');
  assert.equal(stages[guideEntryIndex(stages, 1, saved)].i, 1);
  assert.equal(guideEntryIndex(stages, 0, { i: 0, kind: 'removed' }), 0);
  assert.equal(guideEntryIndex(stages, 1, null), stages.findIndex(stage => stage.i === 1));
  assert.equal(guideEntryIndex([], 0, saved), 0);
});
