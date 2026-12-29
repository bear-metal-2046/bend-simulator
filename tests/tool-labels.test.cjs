const test = require('node:test');
const assert = require('node:assert/strict');

test('tool callout anchors identify their tool and track its movement', async () => {
  const { Group, PerspectiveCamera, Vector3 } = await import('../three.module.js');
  const { createToolLabel, projectToolLabel } = await import('../tool-labels.mjs');
  const label = createToolLabel('DIE', '16 mm die');
  assert.deepEqual(label.userData.toolLabel, { role: 'DIE', name: '16 mm die', details: [] });
  const tool = new Group(); tool.add(label);
  const camera = new PerspectiveCamera(60, 2, 1, 1000);
  camera.position.set(0, 0, 100); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  tool.position.set(0, 0, 0); tool.updateMatrixWorld(true);
  const before = projectToolLabel(label, camera, 400, 200);
  tool.position.x = -20; tool.updateMatrixWorld(true);
  const after = projectToolLabel(label, camera, 400, 200);
  assert.ok(after.x < before.x);
  assert.equal(after.y, before.y);
  tool.position.set(0, 0, 200); tool.updateMatrixWorld(true);
  assert.equal(projectToolLabel(label, camera, 400, 200), null);
});

test('tool callouts follow movement while staying inside desktop and mobile views', async () => {
  const { toolLabelPosition } = await import('../tool-labels.mjs');
  for (const [width, height] of [[1200, 700], [320, 140]]) {
    const point = { x: width / 2, y: height / 2 };
    const punch = toolLabelPosition('PUNCH', point, width, height, 120, 40);
    const die = toolLabelPosition('DIE', point, width, height, 120, 40);
    assert.ok(punch.x >= 0 && punch.x + 120 <= width);
    assert.ok(die.y >= punch.y + 40);
    assert.ok(die.y + 40 <= height);
    const moved = toolLabelPosition('PUNCH', { ...point, x: point.x - 30 }, width, height, 120, 40);
    assert.ok(moved.x < punch.x);
  }
});

test('tool setup details show segment gaps and split block spacing in inches', async () => {
  const { toolSetupDetails } = await import('../tool-labels.mjs');
  assert.deepEqual(toolSetupDetails({ parts: [2, 1], gap: 0.125 }, [{ c: 0, len: 79.375 }]), [
    'Stack: 2" + 1"', 'Piece gaps: 0.125"'
  ]);
  assert.deepEqual(toolSetupDetails({ parts: [2, 1], split: [[2], [1]] }, [
    { c: 50.8, len: 25.4 }, { c: 0, len: 50.8 }
  ]), ['Stack: 2" | 1"', 'Piece gaps: none', 'Block spacing: 0.5"']);
  assert.deepEqual(toolSetupDetails(null, []), ['Stack unavailable']);
  assert.deepEqual(toolSetupDetails({ parts: [8] }, [{ c: 0, len: 203.2 }]), [
    'Stack: 8"', 'Piece gaps: none'
  ]);
});
