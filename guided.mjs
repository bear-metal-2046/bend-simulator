const stackKey = stack => stack && [stack.parts, stack.split, stack.gap || 0];
export function guidedToolChanges(previous, current) {
  const punch = st => JSON.stringify([st.b.punch.id, !!st.b.punch.reliefBack,
    stackKey(st.ev.stack), st.b.toolBlocks, st.b.toolOff || 0]);
  const die = st => JSON.stringify([st.ev.die.id, stackKey(st.ev.dieStack || st.ev.stack),
    st.b.dieBlocks || st.b.toolBlocks, st.b.dieBlocks ? 0 : st.b.toolOff || 0]);
  return {
    punch: !previous || !!current.changePunch || punch(previous) !== punch(current),
    die: !previous || !!current.changeDie || die(previous) !== die(current)
  };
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
    if (st.toolChange || changes.punch || changes.die) {
      add('tools', prev ? 'Change tooling or layout' : 'Review initial tooling');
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
