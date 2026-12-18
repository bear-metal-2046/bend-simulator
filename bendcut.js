/* Browser + Node .bendcut-part (v2) compiler and validator for Bear Metal Bend Simulator.
 * Converts the simulator's unfolded model (SM, Drawing, S) into a decoupled PartSpec and
 * validated .bendcut-part v2 JSON, preserving die/punch tooling, stacks, back-gauge, and order.
 */
(function (root) {
  'use strict';

  const IN = 25.4;
  const FORMAT = 'bendcut-part';
  const VERSION = 2;
  const EXTENSION = 'bendcut-part';

  const MAX_TRIANGLES = 200000;
  const MAX_THUMBNAIL_BYTES = 256 * 1024;
  const MAX_THUMBNAIL_SIDE = 512;
  const MAX_BENDS = 200;
  const MAX_HOLES = 1000;
  const MAX_OUTLINE_POINTS = 100000;
  const MAX_NAME_CHARS = 120;
  const MAX_NOTE_CHARS = 2000;
  const MAX_QUANTITY = 1000000;
  const MAX_FILE_BYTES = 16 * 1024 * 1024;

  function singleLine(text, maxChars) {
    const limit = maxChars || MAX_NAME_CHARS;
    const cleaned = String(text || '')
      .replace(/[\u0000-\u001f\s]+/g, ' ')
      .trim();
    return cleaned.slice(0, limit);
  }

  function roundUnit(val, units) {
    const factor = units === 'in' ? 1e6 : 1e4;
    return Math.round(Number(val) * factor) / factor;
  }

  function round6(val) {
    return Math.round(Number(val) * 1e6) / 1e6;
  }

  function sanitizeFilename(partName) {
    const raw = String(partName || 'part').replace(/[^A-Za-z0-9 \-_.]/g, '_');
    const trimmed = raw.replace(/^[ .]+|[ .]+$/g, '') || 'part';
    return trimmed + '.' + EXTENSION;
  }

  function cleanRing(points, tolerance) {
    const tol = tolerance == null ? 1e-7 : tolerance;
    const ring = [];
    for (const pt of points || []) {
      const p = [Number(pt[0]), Number(pt[1])];
      if (!ring.length || Math.hypot(p[0] - ring[ring.length - 1][0], p[1] - ring[ring.length - 1][1]) > tol) {
        ring.push(p);
      }
    }
    if (ring.length > 1 && Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) <= tol) {
      ring.pop();
    }
    let changed = true;
    while (changed && ring.length > 3) {
      changed = false;
      for (let i = 0; i < ring.length; i++) {
        const prev = ring[(i - 1 + ring.length) % ring.length];
        const curr = ring[i];
        const next = ring[(i + 1) % ring.length];
        const inX = curr[0] - prev[0];
        const inY = curr[1] - prev[1];
        const outX = next[0] - curr[0];
        const outY = next[1] - curr[1];
        const cross = inX * outY - inY * outX;
        const dot = inX * outX + inY * outY;
        const scale = Math.max(Math.hypot(inX, inY) + Math.hypot(outX, outY), 1e-12);
        if (Math.abs(cross) <= tol * scale && dot > 0) {
          ring.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    return ring;
  }

  function ringSignedArea(points) {
    if (!points || points.length < 3) return 0;
    let total = 0;
    for (let i = 0; i < points.length; i++) {
      const p0 = points[i];
      const p1 = points[(i + 1) % points.length];
      total += p0[0] * p1[1] - p1[0] * p0[1];
    }
    return 0.5 * total;
  }

  function bendAllowance(angleDeg, insideRadius, kFactor, thickness) {
    return (angleDeg * Math.PI) / 180 * (insideRadius + kFactor * thickness);
  }

  function formatStackShort(stack) {
    if (!stack) return 'none';
    if (stack.split) {
      return stack.split.map((grp) => grp.join('+') + '"').join(' | ');
    }
    return (stack.parts || []).map((x) => x + '"').join('+') + (stack.gap ? ` (gap ${stack.gap}")` : '');
  }

  function formatToolingNote(spec) {
    const lines = [];
    const u = spec.units;
    const grouped = [];
    const bySeq = new Map();
    for (const b of spec.bends || []) {
      if (b.sequence != null) {
        if (!bySeq.has(b.sequence)) {
          const grp = [];
          bySeq.set(b.sequence, grp);
          grouped.push(grp);
        }
        bySeq.get(b.sequence).push(b);
      } else {
        grouped.push([b]);
      }
    }

    if (grouped.length > 0) {
      const seqStr = grouped
        .map((grp, i) => {
          const rep = grp[0];
          const base = String(rep.bend_id).split('.')[0];
          const mult = grp.length > 1 ? ` x${grp.length}` : '';
          return `#${i + 1}(${base}${mult}:${rep.direction} ${Number(rep.bend_angle_deg).toFixed(1).replace(/\.0$/, '')}deg)`;
        })
        .join(' -> ');
      lines.push('Bend Order: ' + seqStr);
    }

    if (spec.default_tooling) {
      const dt = spec.default_tooling;
      const parts = [];
      if (dt.die_name) parts.push('Die=' + dt.die_name);
      if (dt.punch_name) parts.push('Punch=' + dt.punch_name);
      if (dt.notes) parts.push(dt.notes);
      if (parts.length) lines.push('Tooling: ' + parts.join(', '));
    }

    const stepLines = [];
    grouped.forEach((grp, i) => {
      const b = grp[0];
      const extras = [];
      if (b.tooling) {
        const tParts = [];
        if (b.tooling.die_name) tParts.push('Die=' + b.tooling.die_name);
        if (b.tooling.punch_name) tParts.push('Punch=' + b.tooling.punch_name);
        if (b.tooling.notes) tParts.push(b.tooling.notes);
        if (tParts.length) extras.push(tParts.join(', '));
      }
      if (b.backgauge_stop != null) extras.push(`X=${Number(b.backgauge_stop)}${u}`);
      if (b.flip_part) extras.push('Flip');
      if (extras.length) {
        const base = String(b.bend_id).split('.')[0];
        const tag = base + (grp.length > 1 ? ` x${grp.length}` : '');
        stepLines.push(`#${i + 1}(${tag}): ${extras.join('; ')}`);
      }
    });
    if (stepLines.length) {
      lines.push('Steps:\n' + stepLines.join('\n'));
    }
    return lines.join('\n');
  }

  function pngDimensionsFromBase64(b64) {
    try {
      const bin = typeof atob === 'function'
        ? atob(b64)
        : Buffer.from(b64, 'base64').toString('binary');
      if (bin.length < 24) return null;
      const sig = '\x89PNG\r\n\x1a\n';
      for (let i = 0; i < 8; i++) {
        if (bin.charCodeAt(i) !== sig.charCodeAt(i)) return null;
      }
      if (bin.slice(12, 16) !== 'IHDR') return null;
      const u32 = (off) =>
        ((bin.charCodeAt(off) << 24) |
          (bin.charCodeAt(off + 1) << 16) |
          (bin.charCodeAt(off + 2) << 8) |
          bin.charCodeAt(off + 3)) >>> 0;
      return { width: u32(16), height: u32(20), byteLength: bin.length };
    } catch (_) {
      return null;
    }
  }

  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function validatePartSpec(spec) {
    const errors = [];
    if (!spec || typeof spec !== 'object') {
      return ['PartSpec must be an object'];
    }
    if (!spec.part_id || !String(spec.part_id).trim()) errors.push('part_id must be a non-empty string');
    if (!spec.name || !String(spec.name).trim()) errors.push('name must be a non-empty string');
    if (spec.units !== 'in' && spec.units !== 'mm') errors.push(`units must be 'in' or 'mm', got ${String(spec.units)}`);
    if (!isFiniteNum(spec.thickness) || spec.thickness <= 0) errors.push('thickness must be finite and > 0');
    if (!isFiniteNum(spec.k_factor) || spec.k_factor < 0 || spec.k_factor > 1) errors.push('k_factor must be in [0, 1]');

    if (!spec.flat || !Array.isArray(spec.flat.outer)) {
      errors.push('flat.outer is required');
    } else {
      const badOuter = spec.flat.outer.some((p) => !Array.isArray(p) || p.length !== 2 || !isFiniteNum(p[0]) || !isFiniteNum(p[1]));
      if (badOuter) {
        errors.push('flat.outer contains non-finite coordinates');
      } else {
        const cleaned = cleanRing(spec.flat.outer);
        if (cleaned.length < 3) {
          errors.push('flat.outer must have at least 3 distinct non-collinear vertices');
        } else if (Math.abs(ringSignedArea(cleaned)) <= 1e-10) {
          errors.push('flat.outer encloses zero area');
        }
        const holes = spec.flat.holes || [];
        if (holes.length > MAX_HOLES) errors.push(`flat.holes count ${holes.length} exceeds ${MAX_HOLES}`);
        let totalPts = cleaned.length;
        holes.forEach((h, idx) => {
          const badH = !Array.isArray(h) || h.some((p) => !Array.isArray(p) || p.length !== 2 || !isFiniteNum(p[0]) || !isFiniteNum(p[1]));
          if (badH) {
            errors.push(`flat.holes[${idx}] contains non-finite coordinates`);
            return;
          }
          const ch = cleanRing(h);
          if (ch.length < 3 || Math.abs(ringSignedArea(ch)) <= 1e-10) {
            errors.push(`flat.holes[${idx}] is degenerate`);
          }
          totalPts += ch.length;
        });
        if (totalPts > MAX_OUTLINE_POINTS) errors.push(`total outline points ${totalPts} exceeds ${MAX_OUTLINE_POINTS}`);
      }
    }

    const bends = spec.bends || [];
    if (bends.length > MAX_BENDS) errors.push(`bends count ${bends.length} exceeds ${MAX_BENDS}`);
    const seenIds = new Set();
    const zoneTol = spec.units === 'in' ? 1e-3 : 2.5e-2;
    bends.forEach((b, idx) => {
      const label = `bends[${idx}] (${b.bend_id})`;
      if (!b.bend_id || !String(b.bend_id).trim()) errors.push(`${label} has empty bend_id`);
      else if (seenIds.has(b.bend_id)) errors.push(`duplicate bend_id ${b.bend_id}`);
      seenIds.add(b.bend_id);

      const line = b.line;
      if (!Array.isArray(line) || line.length !== 2) {
        errors.push(`${label} line must have 2 points`);
      } else {
        const [p0, p1] = line;
        if (!isFiniteNum(p0[0]) || !isFiniteNum(p0[1]) || !isFiniteNum(p1[0]) || !isFiniteNum(p1[1])) {
          errors.push(`${label} line has non-finite coordinates`);
        } else if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) <= 1e-9) {
          errors.push(`${label} bend line has zero length`);
        }
      }

      if (!isFiniteNum(b.bend_angle_deg) || b.bend_angle_deg <= 0 || b.bend_angle_deg > 180) {
        errors.push(`${label} bend_angle_deg must be in (0, 180]`);
      }
      if (b.direction !== 'up' && b.direction !== 'down') {
        errors.push(`${label} direction must be 'up' or 'down'`);
      }
      if (!isFiniteNum(b.inside_radius) || b.inside_radius < 0) {
        errors.push(`${label} inside_radius must be >= 0`);
      }
      if (b.zone != null) {
        const [r, l] = b.zone;
        if (!isFiniteNum(r) || !isFiniteNum(l) || !(r < 0 && l > 0)) {
          errors.push(`${label} zone must satisfy right < 0 < left`);
        } else if (isFiniteNum(spec.thickness) && spec.thickness > 0 && isFiniteNum(spec.k_factor)) {
          const ba = bendAllowance(b.bend_angle_deg, b.inside_radius, spec.k_factor, spec.thickness);
          const actual = l - r;
          if (Math.abs(actual - ba) > Math.max(zoneTol, 0.02 * ba)) {
            errors.push(`${label} zone width (${actual.toFixed(5)}) mismatches bend allowance (${ba.toFixed(5)})`);
          }
        }
      }
    });

    if (spec.bend_order != null) {
      if (spec.bend_order.length !== bends.length || new Set(spec.bend_order).size !== bends.length) {
        errors.push('bend_order does not match bend IDs');
      } else if (spec.bend_order.some((id) => !seenIds.has(id))) {
        errors.push('bend_order contains unknown bend ID');
      }
    }

    if (spec.folded != null) {
      const vs = spec.folded.vertices || [];
      const ts = spec.folded.triangles || [];
      if (!vs.length || !ts.length) errors.push('folded mesh must have vertices and triangles');
      if (ts.length > MAX_TRIANGLES) errors.push(`folded mesh triangles ${ts.length} exceeds ${MAX_TRIANGLES}`);
      const badV = vs.some((v) => !Array.isArray(v) || v.length !== 3 || !isFiniteNum(v[0]) || !isFiniteNum(v[1]) || !isFiniteNum(v[2]));
      if (badV) errors.push('folded.vertices contains non-finite coordinate');
      const vLen = vs.length;
      const badT = ts.some((t) => !Array.isArray(t) || t.length !== 3 || t.some((i) => !Number.isInteger(i) || i < 0 || i >= vLen));
      if (badT) errors.push('folded.triangles contains out-of-range index');
    }

    if (spec.thumbnail_png_b64 != null) {
      const info = pngDimensionsFromBase64(spec.thumbnail_png_b64);
      if (!info) errors.push('thumbnail_png_b64 is not a valid PNG');
      else if (info.byteLength > MAX_THUMBNAIL_BYTES || Math.max(info.width, info.height) > MAX_THUMBNAIL_SIDE) {
        errors.push(`thumbnail exceeds ${MAX_THUMBNAIL_SIDE}px or ${MAX_THUMBNAIL_BYTES} bytes`);
      }
    }

    if (spec.request && spec.request.quantity != null) {
      const q = spec.request.quantity;
      if (!Number.isInteger(q) || q < 1 || q > MAX_QUANTITY) {
        errors.push(`request.quantity must be an integer in [1, ${MAX_QUANTITY}]`);
      }
    }

    return errors;
  }

  function buildPartSpec({ SM, Drawing, S, opts }) {
    opts = opts || {};
    const m = S.model;
    if (!m || !m.ok) throw new Error('No valid unfolded model loaded.');

    const units = opts.units === 'mm' ? 'mm' : 'in';
    const scale = units === 'in' ? 1 / IN : 1;
    const flipView = opts.flipView !== undefined ? !!opts.flipView : true;

    const gaugeR = {};
    (S.steps || []).forEach((st) => {
      const R = st.ev && st.ev.ok && st.ev.best && st.ev.best.R;
      if (R > 0) {
        m.edges.forEach((e) => {
          if (e.group === st.gid) gaugeR[e.i] = R;
        });
      }
    });

    const flatData = Drawing.flatData(SM, m, { flipView, gaugeR });
    const mat = SM.matchMaterial(S.cfg, m.t, m);
    const warnings = (m.warnings || []).slice();

    const stepByGroup = new Map();
    (S.steps || []).forEach((st) => stepByGroup.set(st.gid, st));

    // Order bends by solved step order in S.steps (falling back to group order)
    const orderedGroups = (S.steps && S.steps.length)
      ? S.steps.map((st) => st.gid)
      : m.groups.map((g) => g.id);

    const bendsByGroup = new Map();
    flatData.bends.forEach((b) => {
      if (!bendsByGroup.has(b.group)) bendsByGroup.set(b.group, []);
      bendsByGroup.get(b.group).push(b);
    });

    const bendsOut = [];
    const bendOrder = [];
    const foot = (S.cfg.machine && S.cfg.machine.fingerFoot) || 25.4;
    const rOffset = (S.cfg.machine && S.cfg.machine.rOffset) || 0;

    orderedGroups.forEach((gid, stepPos) => {
      const st = stepByGroup.get(gid);
      const groupBends = bendsByGroup.get(gid) || [];
      groupBends.forEach((b, subIdx) => {
        const bendId = groupBends.length > 1 ? `G${gid + 1}.${subIdx + 1}` : `G${gid + 1}`;
        const p0 = [
          (b.c[0] + b.d[0] * b.t0) * scale,
          (b.c[1] + b.d[1] * b.t0) * scale,
        ];
        const p1 = [
          (b.c[0] + b.d[0] * b.t1) * scale,
          (b.c[1] + b.d[1] * b.t1) * scale,
        ];
        const isUp = (b.dir * (flatData.flipView ? -1 : 1)) > 0;
        const halfBa = 0.5 * b.BA * scale;

        let tooling = null;
        let backgaugeStop = null;
        let flipPart = null;

        if (st && st.b && st.ev) {
          const ev = st.ev;
          const sb = st.b;
          const gaugeX = sb.R - (sb.fingerPos === 'toe' ? 0 : foot) + rOffset;
          const gaugeZ = sb.fingerZ != null ? sb.fingerZ : (sb.fingerPos === 'toe' ? m.t : 0);
          backgaugeStop = roundUnit(gaugeX * scale, units);
          flipPart = !!st.flipPart;

          const detailNotes = [];
          if (ev.stack) detailNotes.push('PStack=' + formatStackShort(ev.stack));
          if (ev.dieStack) detailNotes.push('DStack=' + formatStackShort(ev.dieStack));
          if (sb.dieBlocks && sb.dieBlocks.length && sb.toolBlocks && sb.toolBlocks.length) {
            const dOff = sb.dieBlocks[0].c - sb.toolBlocks[0].c;
            if (Math.abs(dOff) > 0.5) detailNotes.push(`DieOff=${(Math.abs(dOff) * scale).toFixed(2)}${units} ${dOff > 0 ? 'R' : 'L'}`);
          }
          detailNotes.push(`R=${(gaugeZ * scale).toFixed(3)}${units}`);
          detailNotes.push(sb.fingerPos === 'toe' ? 'Toe' : 'Top');
          if (st.rotate) detailNotes.push('Rotate');
          if (st.gauge) detailNotes.push('Retract');
          if (sb.shift) detailNotes.push('Shift=' + sb.shift);
          if (sb.fingerOffset) detailNotes.push(`Slide=${sb.fingerOffset > 0 ? '+' : ''}${(sb.fingerOffset * scale).toFixed(2)}${units}`);
          if (ev.tons != null) detailNotes.push(`${ev.tons.toFixed(1)}t`);

          tooling = {
            die_name: ev.die ? ev.die.name : null,
            die_v_opening: ev.die && ev.die.v != null ? roundUnit(ev.die.v * scale, units) : null,
            die_angle_deg: ev.die && ev.die.angle != null ? ev.die.angle : null,
            die_radius: null,
            punch_name: sb.punch ? sb.punch.name : null,
            punch_radius: sb.punch && sb.punch.tipRadius != null ? roundUnit(sb.punch.tipRadius * scale, units) : null,
            punch_angle_deg: sb.punch && sb.punch.angle != null ? sb.punch.angle : null,
            tonnage_per_unit_length: null,
            notes: detailNotes.join(', '),
          };
        }

        if (mat && Math.abs(b.r - mat.radius) >= 0.12) {
          warnings.push(
            `Bend ${bendId}: STEP radius ${(b.r * scale).toFixed(4)} ${units} differs from Setup tested radius ${(mat.radius * scale).toFixed(4)} ${units}.`
          );
        }

        bendOrder.push(bendId);
        bendsOut.push({
          bend_id: bendId,
          line: [p0, p1],
          bend_angle_deg: b.theta,
          direction: isUp ? 'up' : 'down',
          inside_radius: b.r * scale,
          zone: [-halfBa, halfBa],
          sequence: stepPos + 1,
          tooling,
          backgauge_stop: backgaugeStop,
          flip_part: flipPart,
        });
      });
    });

    const partName = singleLine(
      opts.name || String(S.name || 'Part').replace(/\.(stp|step)$/i, '') || 'Part'
    );
    const partKey = partName.toLowerCase().replace(/\s+/g, '_');

    let defaultTooling = null;
    if (S.steps && S.steps.length) {
      const punches = [...new Set(S.steps.map((st) => st.b && st.b.punch && st.b.punch.name).filter(Boolean))];
      const dies = [...new Set(S.steps.map((st) => st.ev && st.ev.die && st.ev.die.name).filter(Boolean))];
      defaultTooling = {
        die_name: dies.join(' + ') || null,
        die_v_opening: null,
        die_angle_deg: null,
        die_radius: null,
        punch_name: punches.join(' + ') || null,
        punch_radius: null,
        punch_angle_deg: null,
        tonnage_per_unit_length: null,
        notes: `${S.steps.length} bends, ${S.plan ? (S.plan.toolChanges || 0) : 0} tool change(s)`,
      };
    }

    let folded = null;
    if (opts.includeFolded !== false && S.mesh0 && S.mesh0.pos && S.mesh0.idx) {
      const pos = S.mesh0.pos;
      const idx = S.mesh0.idx;
      const triCount = Math.floor(idx.length / 3);
      if (triCount > MAX_TRIANGLES) {
        warnings.push(`Folded mesh omitted (${triCount} triangles exceeds machine max ${MAX_TRIANGLES}); Bendcut will fold its own.`);
      } else {
        const vertices = [];
        for (let i = 0; i < pos.length; i += 3) {
          vertices.push([pos[i] * scale, pos[i + 1] * scale, pos[i + 2] * scale]);
        }
        const triangles = [];
        for (let i = 0; i < idx.length; i += 3) {
          triangles.push([idx[i], idx[i + 1], idx[i + 2]]);
        }
        folded = { vertices, triangles };
      }
    }

    const rawMatName = opts.materialName || (mat && mat.name ? `${mat.name} 5052` : 'Aluminum 5052');

    const spec = {
      part_id: 'step:' + partKey,
      name: partName,
      units,
      thickness: m.t * scale,
      k_factor: m.K,
      flat: {
        outer: cleanRing(flatData.outline.map((p) => [p[0] * scale, p[1] * scale])),
        holes: (flatData.holes || [])
          .map((h) => cleanRing(h.map((p) => [p[0] * scale, p[1] * scale])))
          .filter((h) => h.length >= 3),
      },
      bends: bendsOut,
      bend_order: bendOrder,
      default_tooling: defaultTooling,
      material: {
        name: rawMatName,
        rule: mat && mat.name ? mat.name : null,
        tensile_strength_mpa: S.cfg && S.cfg.uts > 0 ? Number(S.cfg.uts) : null,
        yield_strength_mpa: null,
      },
      request: {
        quantity: opts.quantity != null ? Number(opts.quantity) : 1,
        note: String(opts.note || ''),
      },
      source: {
        app: 'FRC 2046 Bend Simulator',
        version: '1.0.0',
        document: String(S.name || ''),
        document_version: 0,
        component: partName,
        document_id: '',
        component_id: '',
        sent_by: '',
        computer: '',
      },
      folded,
      thumbnail_png_b64: opts.thumbnailPngB64 || null,
      unsupported: [],
    };

    const bendTable = SM.bendTable ? SM.bendTable(m, S.cfg) : [];
    const tDelta = SM.materialDelta ? SM.materialDelta(S.cfg, m.t) : 0;
    const radiusDrift = [];
    let totalBaShiftMm = 0;
    bendTable.forEach((tb) => {
      const dr = tb.radius - mat.radius;
      if (Math.abs(dr) >= 0.12) {
        const dBa = tb.angle * (mat.radius - tb.radius);
        totalBaShiftMm += dBa;
        radiusDrift.push({
          group: tb.group + 1,
          cadRadiusMm: tb.radius,
          ruleRadiusMm: mat.radius,
          baShiftMm: dBa,
        });
      }
    });
    const blockedSteps = (S.steps || []).filter((st) => st.ev && !st.ev.ok).map((st) => st.i + 1);
    const diagnostics = {
      materialRule: mat && mat.name ? mat.name : null,
      ruleRadiusMm: mat ? mat.radius : null,
      ruleKMm: mat ? mat.k : null,
      modelKMm: m.K,
      springbackDeg: mat ? (mat.springback || 0) : 0,
      thicknessDeltaMm: tDelta,
      radiusDrift,
      totalBaShiftMm,
      blockedSteps,
    };

    return { spec, warnings, flatData, diagnostics };
  }

  function compileBendcutPart(spec, opts) {
    opts = opts || {};
    const errors = validatePartSpec(spec);
    if (errors.length) {
      throw new Error('Validation failed: ' + errors.join('; '));
    }

    const units = spec.units;
    const notes = [];
    const ordered = spec.bends.slice();
    const outer = cleanRing(spec.flat.outer);
    const holes = (spec.flat.holes || []).map((h) => cleanRing(h)).filter((h) => h.length >= 3);

    const pt2 = (p) => [roundUnit(p[0], units), roundUnit(p[1], units)];
    const bendsPayload = ordered.map((b, idx) => {
      const ba = bendAllowance(b.bend_angle_deg, b.inside_radius, spec.k_factor, spec.thickness);
      const zone = b.zone != null ? b.zone : [-0.5 * ba, 0.5 * ba];
      return {
        id: String(idx + 1),
        line: [pt2(b.line[0]), pt2(b.line[1])],
        bend_angle: round6(b.bend_angle_deg),
        direction: b.direction,
        inside_radius: roundUnit(b.inside_radius, units),
        zone: [roundUnit(zone[0], units), roundUnit(zone[1], units)],
      };
    });

    const now = opts.now instanceof Date ? opts.now : new Date();
    const sentAt = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const src = spec.source || {};
    const shownName = singleLine(spec.name) || 'Part';

    const source = {
      app: singleLine(src.app || 'FRC 2046 Bend Simulator'),
      version: singleLine(src.version || '1.0.0'),
      document: singleLine(src.document || ''),
      document_version: Number(src.document_version || 0),
      component: singleLine(src.component || shownName),
      sent_at: sentAt,
    };
    ['document_id', 'component_id', 'sent_by', 'computer'].forEach((k) => {
      const v = singleLine(src[k]);
      if (v) source[k] = v;
    });

    const payload = {
      format: FORMAT,
      version: VERSION,
      id: singleLine(spec.part_id),
      name: shownName,
      source,
    };

    const req = {};
    if (spec.request && spec.request.quantity != null) {
      req.quantity = Math.trunc(spec.request.quantity);
    }
    const baseNote = (spec.request && spec.request.note ? spec.request.note : '').trim();
    const includeTooling = opts.includeToolingNote !== false;
    const toolingNote = includeTooling ? formatToolingNote(spec) : '';
    let combinedNote = [baseNote, toolingNote].filter(Boolean).join('\n').trim();
    if (combinedNote) {
      if (combinedNote.length > MAX_NOTE_CHARS) {
        notes.push(`Operator note truncated from ${combinedNote.length} to ${MAX_NOTE_CHARS} characters.`);
        combinedNote = combinedNote.slice(0, MAX_NOTE_CHARS);
      }
      req.note = combinedNote;
    }
    if (Object.keys(req).length) payload.request = req;

    payload.units = units;

    if (spec.material) {
      const mat = {};
      if (spec.material.name) mat.name = singleLine(spec.material.name);
      if (spec.material.rule) mat.rule = singleLine(spec.material.rule);
      ['tensile_strength_mpa', 'yield_strength_mpa'].forEach((k) => {
        const v = spec.material[k];
        if (isFiniteNum(v) && v > 0) mat[k] = Math.round(v * 10) / 10;
      });
      if (Object.keys(mat).length) payload.material = mat;
    }

    payload.thickness = roundUnit(spec.thickness, units);
    payload.k_factor = round6(spec.k_factor);
    payload.flat = {
      outer: outer.map(pt2),
      holes: holes.map((h) => h.map(pt2)),
    };
    payload.bends = bendsPayload;
    payload.forms = [];
    payload.unsupported = (spec.unsupported || []).map((u) => ({
      what: singleLine(u.what),
      name: singleLine(u.name),
    }));

    if (spec.folded) {
      payload.folded = {
        vertices: spec.folded.vertices.map((v) => [
          roundUnit(v[0], units),
          roundUnit(v[1], units),
          roundUnit(v[2], units),
        ]),
        triangles: spec.folded.triangles.map((t) => [t[0] | 0, t[1] | 0, t[2] | 0]),
      };
    }

    if (spec.thumbnail_png_b64) {
      payload.thumbnail_png = spec.thumbnail_png_b64;
    }

    const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
    const byteSize = (str) => (encoder ? encoder.encode(str).length : Buffer.byteLength(str, 'utf8'));

    let jsonText = JSON.stringify(payload) + '\n';
    let bytes = byteSize(jsonText);
    if (bytes > MAX_FILE_BYTES && payload.folded) {
      delete payload.folded;
      notes.push('Folded 3D mesh omitted because file exceeded 16 MiB; Bendcut will fold its own 3D model.');
      jsonText = JSON.stringify(payload) + '\n';
      bytes = byteSize(jsonText);
    }
    if (bytes > MAX_FILE_BYTES) {
      throw new Error(`Serialized .bendcut-part size (${bytes} bytes) exceeds 16 MiB limit.`);
    }

    return {
      payload,
      jsonText,
      byteLength: bytes,
      filename: sanitizeFilename(shownName),
      notes,
    };
  }

  const api = {
    FORMAT,
    VERSION,
    EXTENSION,
    buildPartSpec,
    validatePartSpec,
    compileBendcutPart,
    formatToolingNote,
    sanitizeFilename,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BendcutExport = Object.assign(root.BendcutExport || {}, api);
})(typeof window !== 'undefined' ? window : globalThis);
