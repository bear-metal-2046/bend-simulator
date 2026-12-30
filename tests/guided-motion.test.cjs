const test = require('node:test');
const assert = require('node:assert/strict');

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} should equal ${b}`);

test('flips and rotations are separate rigid motions with exact seated endpoints', async () => {
  const { Quaternion, Vector3 } = await import('../three.module.js');
  const { makePartMotion } = await import('../guided-motion.mjs');
  const from = new Quaternion(), flip = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI);
  const target = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2).multiply(flip);
  const staging = new Vector3(0, -200, 150), seated = new Vector3(0, 50, 0);
  const sample = makePartMotion(from, target, staging, seated, { flip: true, rotate: true });
  near(sample('flip', 1).rotation.angleTo(flip), 0);
  near(sample('rotate', 0).rotation.angleTo(flip), 0);
  near(sample('rotate', 1).rotation.angleTo(target), 0);
  near(sample('position', 1).center.distanceTo(seated), 0);
  near(sample('position', 1).rotation.angleTo(target), 0);
  const a = new Vector3(10, 0, 0), b = new Vector3(0, 20, 0);
  const midway = sample('flip', 0.5);
  near(a.clone().applyQuaternion(midway.rotation).distanceTo(b.clone().applyQuaternion(midway.rotation)), a.distanceTo(b));
  near(sample('settings', 0.5).center.distanceTo(staging), 0);
});

test('part withdrawal waits for punch retraction without undoing the bend', async () => {
  const { Quaternion, Vector3 } = await import('../three.module.js');
  const { makePartMotion, punchRetractProgress, stagingPosition } = await import('../guided-motion.mjs');
  const q = new Quaternion(), seated = new Vector3(30, 20, -40), staging = stagingPosition(seated, 100);
  const sample = makePartMotion(q, q, staging, seated, {});
  near(sample('withdraw', 0.3).center.distanceTo(seated), 0);
  near(punchRetractProgress(0.35), 1);
  near(sample('withdraw', 1).center.distanceTo(staging), 0);
  near(sample('withdraw', 0.7).rotation.angleTo(q), 0);
  for (const progress of [0.35, 0.5, 0.7, 1]) {
    const center = sample('withdraw', progress).center;
    near(center.x, seated.x);
    near(center.z, seated.z);
    assert.ok(center.y <= seated.y);
  }
  assert.ok(staging.y <= seated.y - 100);
  assert.ok(stagingPosition(new Vector3(10, -400, 50), 100).y <= -500);
});

test('tool exchanges remove the old tool before bringing in the new one', async () => {
  const { toolExchange } = await import('../guided-motion.mjs');
  assert.deepEqual(toolExchange(0), { outgoing: 0, incoming: 0 });
  assert.deepEqual(toolExchange(0.5), { outgoing: 1, incoming: 0 });
  assert.deepEqual(toolExchange(1), { outgoing: 1, incoming: 1 });
});

test('punch and die exchanges slide along the bed without moving forward', async () => {
  const { Group, Object3D } = await import('../three.module.js');
  const { toolExchange, moveToolExchange } = await import('../guided-motion.mjs');
  for (const tool of ['punch', 'die']) {
    const outgoing = new Group(), incoming = new Object3D();
    incoming.position.set(20, 7, 3);
    const bases = new Map([[incoming, incoming.position.clone()]]);
    moveToolExchange(outgoing, [incoming], bases, toolExchange(0.25), 120, 0.25);
    assert.ok(outgoing.position.x < 0, `${tool} moves left`);
    near(outgoing.position.y, 0);
    assert.equal(incoming.visible, false);
    moveToolExchange(outgoing, [incoming], bases, toolExchange(0.75), 120, 0.75);
    assert.ok(incoming.position.x > bases.get(incoming).x);
    near(incoming.position.y, 7);
    assert.equal(incoming.visible, true);
    moveToolExchange(outgoing, [incoming], bases, toolExchange(1), 120, 1);
    near(incoming.position.x, 20);
    moveToolExchange(outgoing, [incoming], bases, toolExchange(0), 120, 0);
    near(outgoing.position.x, 0);
    near(incoming.position.y, 7);
  }
});

test('unchanged tool segments slide between layouts without leaving the bed', async () => {
  const { Mesh, BoxGeometry } = await import('../three.module.js');
  const { describeToolLayout, matchToolLayout, moveToolLayout } = await import('../guided-motion.mjs');
  const mesh = (width, x) => { const m = new Mesh(new BoxGeometry(width, 10, 10)); m.position.set(x, 7, 3); return m; };
  const source = [mesh(20, -20), mesh(10, 10)];
  const target = [mesh(10, 40), mesh(20, 70)];
  const bases = new Map(target.map(m => [m, m.position.clone()]));
  const layout = matchToolLayout(describeToolLayout(source), target);
  for (const [progress, x] of [[0, 10], [0.5, 25], [1, 40]]) {
    moveToolLayout(layout, bases, progress);
    near(target[0].position.x, x);
    near(target[0].position.y, 7);
    near(target[0].position.z, 3);
  }
  near(target[1].position.x, 70);
  assert.equal(matchToolLayout(describeToolLayout(source), [mesh(30, 0)]), null);
});

test('gauge X/R and lateral finger positions interpolate to the configured endpoints', async () => {
  const { interpolateGauge } = await import('../guided-motion.mjs');
  const from = { y: 80, z: 2, foot: 0, height: 0, fingers: [-30, 30] };
  const to = { y: 120, z: 12, foot: 25.4, height: 3, fingers: [-50, 60] };
  assert.deepEqual(interpolateGauge(from, to, 0), from);
  assert.deepEqual(interpolateGauge(from, to, 1), to);
  near(interpolateGauge(from, to, 0.5).y, 100);
  near(interpolateGauge(from, to, 0.5).z, 7);
  assert.deepEqual(interpolateGauge(from, to, 0.5).fingers, [-40, 45]);
});

test('brake frames preserve the engine transform and tool centering offset', async () => {
  const { Quaternion, Vector3 } = await import('../three.module.js');
  const { brakeFrame } = await import('../guided-motion.mjs');
  const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7);
  const translation = new Vector3(20, 40, 60), offset = 12;
  const pose = {
    toBrakeDir: p => new Vector3(...p).applyQuaternion(rotation).toArray(),
    toBrake: p => new Vector3(...p).applyQuaternion(rotation).add(translation).toArray()
  };
  const point = new Vector3(3, 5, 7);
  const expected = new Vector3(...pose.toBrake(point.toArray())).add(new Vector3(-offset, 0, 0));
  near(point.applyMatrix4(brakeFrame(pose, offset)).distanceTo(expected), 0);
});

test('setup phase endpoints stay continuous and positioning resolves remaining tilt', async () => {
  const { Quaternion, Vector3 } = await import('../three.module.js');
  const { makePartMotion } = await import('../guided-motion.mjs');
  const from = new Quaternion(), target = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.4);
  const staging = new Vector3(0, -100, 100), seated = new Vector3(0, 0, 0);
  const sample = makePartMotion(from, target, staging, seated, {});
  near(sample('settings', 1).rotation.angleTo(sample('position', 0).rotation), 0);
  near(sample('settings', 1).center.distanceTo(sample('position', 0).center), 0);
  near(sample('position', 1).rotation.angleTo(target), 0);
  near(sample('position', 1).center.distanceTo(seated), 0);
});

test('flip decomposition respects STEP parts whose base normal is not the global Z axis', async () => {
  const { Quaternion, Vector3 } = await import('../three.module.js');
  const { makePartMotion } = await import('../guided-motion.mjs');
  const normal = new Vector3(0, 1, 0);
  const flip = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI);
  const target = new Quaternion().setFromAxisAngle(new Vector3(0, -1, 0), Math.PI / 2).multiply(flip);
  const sample = makePartMotion(new Quaternion(), target, new Vector3(), new Vector3(), { flip: true, rotate: true, normal });
  near(sample('flip', 1).rotation.angleTo(flip), 0);
  near(sample('rotate', 1).rotation.angleTo(target), 0);
});
