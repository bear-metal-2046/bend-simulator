import { Object3D, Vector3 } from './three.module.js';

const svgNS = 'http://www.w3.org/2000/svg';

export function toolSetupDetails(stack, blocks) {
  if (!stack) return ['Stack unavailable'];
  const groups = stack.split || [stack.parts];
  const pieces = groups.map(group => group.map(length => `${length}"`).join(' + ')).join(' | ');
  const details = [`Stack: ${pieces}`];
  if (groups.some(group => group.length > 1)) details.push(`Piece gaps: ${stack.gap || 0}"`);
  else details.push('Piece gaps: none');
  if (blocks.length > 1) {
    const sorted = blocks.slice().sort((a, b) => a.c - b.c);
    const gaps = sorted.slice(1).map((block, i) => (block.c - block.len / 2 - sorted[i].c - sorted[i].len / 2) / 25.4);
    details.push(`Block spacing: ${gaps.map(gap => `${Number(gap.toFixed(3))}"`).join(', ')}`);
  }
  return details;
}

export function createToolLabel(role, name, details = []) {
  const anchor = new Object3D();
  anchor.userData.toolLabel = { role, name, details };
  return anchor;
}

export function projectToolLabel(anchor, camera, width, height) {
  const world = anchor.getWorldPosition(new Vector3());
  if (world.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0) return null;
  const point = world.project(camera);
  if (point.z < -1 || point.z > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1) return null;
  return { x: (point.x + 1) * width / 2, y: (1 - point.y) * height / 2 };
}

export function toolLabelPosition(role, point, width, height, cardWidth, cardHeight) {
  const clamp = (value, max) => Math.max(0, Math.min(value, Math.max(0, max)));
  return {
    x: clamp(width ? point.x * (width - cardWidth) / width : 0, width - cardWidth),
    y: clamp(role === 'PUNCH' ? point.y - cardHeight - 40 : point.y + 40, height - cardHeight)
  };
}

export function createToolCallouts(container) {
  const svg = document.createElementNS(svgNS, 'svg');
  container.append(svg);
  const entries = new Map();
  const create = anchor => {
    const card = document.createElement('div'); card.className = 'tool-callout';
    const heading = document.createElement('b'), name = document.createElement('span');
    heading.textContent = anchor.userData.toolLabel.role;
    name.textContent = anchor.userData.toolLabel.name;
    card.append(heading, name);
    anchor.userData.toolLabel.details.forEach(detail => {
      const line = document.createElement('span'); line.textContent = detail; card.append(line);
    });
    container.append(card);
    const outline = document.createElementNS(svgNS, 'line'), line = document.createElementNS(svgNS, 'line');
    outline.setAttribute('class', 'tool-line-outline'); line.setAttribute('class', 'tool-line');
    const dot = document.createElementNS(svgNS, 'circle'); dot.setAttribute('r', '3');
    svg.append(outline, line, dot);
    const entry = { card, outline, line, dot }; entries.set(anchor, entry); return entry;
  };
  return {
    update(scene, camera, width, height) {
      scene.updateMatrixWorld(); camera.updateMatrixWorld();
      const seen = new Set();
      scene.traverse(anchor => {
        if (!anchor.userData.toolLabel) return;
        seen.add(anchor);
        const entry = entries.get(anchor) || create(anchor);
        let visible = true;
        for (let object = anchor; object; object = object.parent) if (!object.visible) { visible = false; break; }
        const point = visible && projectToolLabel(anchor, camera, width, height);
        entry.card.hidden = !point;
        [entry.outline, entry.line, entry.dot].forEach(node => { node.style.display = point ? '' : 'none'; });
        if (!point) return;
        const pos = toolLabelPosition(anchor.userData.toolLabel.role, point, width, height, entry.card.offsetWidth, entry.card.offsetHeight);
        entry.card.style.left = `${pos.x}px`; entry.card.style.top = `${pos.y}px`;
        [entry.outline, entry.line].forEach(node => {
          const endX = Math.max(pos.x, Math.min(point.x, pos.x + entry.card.offsetWidth));
          const endY = Math.max(pos.y, Math.min(point.y, pos.y + entry.card.offsetHeight));
          node.setAttribute('x1', endX); node.setAttribute('y1', endY);
          node.setAttribute('x2', point.x); node.setAttribute('y2', point.y);
        });
        entry.dot.setAttribute('cx', point.x); entry.dot.setAttribute('cy', point.y);
      });
      for (const [anchor, entry] of entries) if (!seen.has(anchor)) {
        entry.card.remove(); entry.outline.remove(); entry.line.remove(); entry.dot.remove(); entries.delete(anchor);
      }
    }
  };
}
