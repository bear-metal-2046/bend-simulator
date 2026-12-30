import { Matrix4, Quaternion, Vector3 } from './three.module.js';

const clamp = value => Math.max(0, Math.min(1, value));
const ease = value => { const t = clamp(value); return t * t * (3 - 2 * t); };
export const withdrawProgress = progress => ease((progress - 0.35) / 0.65);
export const punchRetractProgress = progress => ease(progress / 0.35);

export function stagingPosition(seated, radius) {
  return new Vector3(seated.x, Math.min(-radius - 100, seated.y - 100), seated.z);
}

export function brakeFrame(pose, offset) {
  const direction = axis => new Vector3(...pose.toBrakeDir(axis));
  return new Matrix4().makeBasis(direction([1, 0, 0]), direction([0, 1, 0]), direction([0, 0, 1]))
    .setPosition(new Vector3(...pose.toBrake([0, 0, 0])).add(new Vector3(-offset, 0, 0)));
}

export function makePartMotion(fromRotation, toRotation, staging, seated, operations) {
  const normal = (operations.normal || new Vector3(0, 0, 1)).clone().normalize();
  const fromNormal = normal.clone().applyQuaternion(fromRotation).normalize();
  const toNormal = normal.clone().applyQuaternion(toRotation).normalize();
  const tangent = new Vector3(1, 0, 0).projectOnPlane(normal);
  if (tangent.lengthSq() < 1e-12) tangent.set(0, 1, 0).projectOnPlane(normal);
  tangent.normalize().applyQuaternion(fromRotation);
  const tilt = fromNormal.dot(toNormal) < -1 + 1e-8
    ? new Quaternion().setFromAxisAngle(tangent, Math.PI)
    : new Quaternion().setFromUnitVectors(fromNormal, toNormal);
  const aligned = tilt.multiply(fromRotation).normalize();
  const turn = toRotation.clone().multiply(aligned.clone().invert());
  const flipped = operations.flip ? aligned : fromRotation.clone();
  const rotated = operations.rotate ? turn.multiply(flipped).normalize() : flipped.clone();
  return (kind, progress) => {
    const t = ease(progress), rotation = fromRotation.clone(), center = staging.clone();
    switch (kind) {
      case 'tools': case 'handles': break;
      case 'flip': rotation.slerp(flipped, t); break;
      case 'rotate': rotation.copy(flipped).slerp(rotated, t); break;
      case 'settings': rotation.copy(rotated); break;
      case 'position':
        rotation.copy(rotated).slerp(toRotation, t);
        center.lerp(seated, t);
        break;
      case 'withdraw':
        rotation.copy(toRotation);
        center.copy(seated).lerp(staging, withdrawProgress(progress));
        break;
      case 'restore': case 'complete': rotation.copy(toRotation); break;
      case 'bend': rotation.copy(toRotation); center.copy(seated); break;
      default: throw new Error('Unknown guided motion: ' + kind);
    }
    return { rotation, center };
  };
}

export function toolExchange(progress) {
  return { outgoing: ease(progress / 0.45), incoming: ease((progress - 0.5) / 0.5) };
}

export function moveToolExchange(outgoing, incoming, bases, exchange, travel, progress) {
  if (outgoing) outgoing.position.x = -travel * exchange.outgoing;
  incoming.forEach(mesh => {
    mesh.position.x = bases.get(mesh).x + travel * (1 - exchange.incoming);
    mesh.visible = progress >= 0.5;
  });
}

export function describeToolLayout(meshes) {
  return meshes.map(mesh => {
    mesh.geometry.computeBoundingBox();
    return { type: mesh.geometry.type, width: mesh.geometry.boundingBox.max.x - mesh.geometry.boundingBox.min.x, x: mesh.position.x };
  });
}

export function matchToolLayout(source, destination) {
  const positions = new Map(), remaining = source.slice();
  for (const mesh of destination) {
    mesh.geometry.computeBoundingBox();
    const width = mesh.geometry.boundingBox.max.x - mesh.geometry.boundingBox.min.x;
    const index = remaining.findIndex(entry => entry.type === mesh.geometry.type && Math.abs(entry.width - width) < 0.01);
    if (index < 0) return null;
    positions.set(mesh, remaining.splice(index, 1)[0].x);
  }
  return remaining.length ? null : positions;
}

export function moveToolLayout(positions, bases, progress) {
  const t = ease(progress);
  positions.forEach((start, mesh) => { mesh.position.x = start + (bases.get(mesh).x - start) * t; });
}

export function interpolateGauge(from, to, progress) {
  const t = ease(progress);
  return {
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t,
    foot: from.foot + (to.foot - from.foot) * t,
    height: from.height + (to.height - from.height) * t,
    fingers: to.fingers.map((x, i) => {
      const start = from.fingers[Math.min(i, from.fingers.length - 1)];
      return start + (x - start) * t;
    })
  };
}
