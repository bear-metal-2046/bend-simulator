const stackParts = stack => stack ? (stack.split ? stack.split.flat() : stack.parts).slice().sort((a, b) => a - b) : null;
export function guidedToolChanges(previous, current) {
  const punch = st => JSON.stringify([st.b.punch.id, !!st.b.punch.reliefBack,
    stackParts(st.ev.stack)]);
  const die = st => JSON.stringify([st.ev.die.id, stackParts(st.ev.dieStack || st.ev.stack)]);
  return {
    punch: !previous || punch(previous) !== punch(current),
    die: !previous || die(previous) !== die(current)
  };
}

export function guidedToolLayoutChanges(previous, current) {
  if (!previous) return { punch: false, die: false };
  const blocks = st => st.b.toolBlocks?.length ? st.b.toolBlocks : [{ c: st.b.toolOff || 0, len: st.ev.stack?.length || 50 }];
  const key = (st, die) => {
    const stack = die ? st.ev.dieStack || st.ev.stack : st.ev.stack;
    const layout = die && st.b.dieBlocks ? st.b.dieBlocks : blocks(st);
    return JSON.stringify([layout.map(b => [Math.round(b.c * 100), Math.round(b.len * 100)]), stack?.parts, stack?.split, stack?.gap || 0]);
  };
  return { punch: key(previous, false) !== key(current, false), die: key(previous, true) !== key(current, true) };
}

export function guideEntryIndex(stages, bendIndex, previousStage) {
  const resume = previousStage ? stages.findIndex(stage =>
    stage.i === bendIndex && stage.kind === previousStage.kind && previousStage.i === bendIndex) : -1;
  if (resume >= 0) return resume;
  return Math.max(0, stages.findIndex(stage => stage.i === bendIndex));
}

export function buildGuidedStages(steps) {
  const stages = [];
  steps.forEach((st, i) => {
    const prev = steps[i - 1];
    const add = (kind, title) => stages.push({ i, kind, title });
    const changes = guidedToolChanges(prev, st);
    const layout = guidedToolLayoutChanges(prev, st);
    if (changes.punch || changes.die || layout.punch || layout.die) {
      add('tools', !prev ? 'Review initial tooling' : changes.punch || changes.die ? 'Change tooling or layout' : 'Reposition tooling');
    }
    if (st.ev.handlesOff || (prev && prev.ev.handlesOff)) {
      add('handles', st.ev.handlesOff ? 'Review clamp clearance' : 'Restore clamp setup');
    }
    if (st.flipPart) add('flip', 'Flip the part over');
    if (st.rotate) add('rotate', 'Rotate to the next bend line');
    add('settings', 'Review bend settings');
    add('position', 'Position the part');
    add('bend', 'Preview this bend');
    add('withdraw', 'Retract punch and withdraw part');
  });
  if (steps.length) {
    const i = steps.length - 1;
    if (steps[i].ev.handlesOff) stages.push({ i, kind: 'restore', title: 'Restore clamp setup' });
    stages.push({ i, kind: 'complete', title: 'Walkthrough complete' });
  }
  return stages;
}
