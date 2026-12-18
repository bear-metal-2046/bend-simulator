/* Multi-part Home / Batch Workspace UI, offscreen CAD thumbnail renderer, and dependency-free ZIP exporter. */

const IN = 25.4;

/* ---------------- Dependency-free ZIP builder (STORE method, IEEE CRC32) ---------------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function buildZip(entries) {
  const enc = new TextEncoder();
  const files = entries.map((e) => ({
    nameBytes: enc.encode(e.name),
    data: e.data instanceof Uint8Array ? e.data : enc.encode(String(e.data || '')),
  }));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const f of files) {
    const sum = crc32(f.data);
    const len = f.data.length;
    const nl = f.nameBytes.length;

    const lfh = new Uint8Array(30 + nl);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, len, true);
    lv.setUint32(22, len, true);
    lv.setUint16(26, nl, true);
    lfh.set(f.nameBytes, 30);

    const cdh = new Uint8Array(46 + nl);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, len, true);
    cv.setUint32(24, len, true);
    cv.setUint16(28, nl, true);
    cv.setUint32(42, offset, true);
    cdh.set(f.nameBytes, 46);

    localParts.push(lfh, f.data);
    centralParts.push(cdh);
    offset += lfh.length + len;
  }

  const cdSize = centralParts.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}

/* ---------------- Shared offscreen isometric CAD thumbnail renderer ---------------- */
let isoCtx = null;

function ensureIsoRenderer(THREE) {
  if (isoCtx) return isoCtx;
  try {
    const cv = document.createElement('canvas');
    cv.width = 264;
    cv.height = 192;
    const rd = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: false, preserveDrawingBuffer: true });
    rd.setPixelRatio(1);
    rd.setSize(264, 192, false);
    rd.setClearColor(0xf6f7f9, 1);

    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.45));
    const d1 = new THREE.DirectionalLight(0xffffff, 1.4);
    d1.position.set(1.5, -2.2, 3.0);
    scene.add(d1);
    const d2 = new THREE.DirectionalLight(0xdce6f2, 0.55);
    d2.position.set(-2.0, 2.0, -1.0);
    scene.add(d2);

    const cam = new THREE.PerspectiveCamera(28, 264 / 192, 0.1, 10000);
    cam.up.set(0, 0, 1);
    isoCtx = { cv, rd, scene, cam };
    return isoCtx;
  } catch (e) {
    return null;
  }
}

export function renderIsoThumb(THREE, mesh, model) {
  const ctx = ensureIsoRenderer(THREE);
  if (!ctx || !mesh || !mesh.pos || !mesh.idx) return null;
  const { cv, rd, scene, cam } = ctx;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(mesh.pos, 3));
  if (mesh.nor && mesh.nor.length === mesh.pos.length) geo.setAttribute('normal', new THREE.BufferAttribute(mesh.nor, 3));
  geo.setIndex(new THREE.BufferAttribute(mesh.idx, 1));
  if (!mesh.nor || !mesh.nor.length) geo.computeVertexNormals();

  const partMat = new THREE.MeshStandardMaterial({
    color: 0xd0d4da,
    metalness: 0.15,
    roughness: 0.62,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    side: THREE.DoubleSide,
  });
  const edgeGeo = new THREE.EdgesGeometry(geo, 26);
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x2a2f36, transparent: true, opacity: 0.85 });

  const solidMesh = new THREE.Mesh(geo, partMat);
  const lineMesh = new THREE.LineSegments(edgeGeo, edgeMat);
  const grp = new THREE.Group();
  if (model && model.up) {
    const up = new THREE.Vector3(...model.up).normalize();
    grp.quaternion.setFromUnitVectors(up, new THREE.Vector3(0, 0, 1));
  }
  grp.add(solidMesh);
  grp.add(lineMesh);
  grp.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(solidMesh);
  const ctr = box.getCenter(new THREE.Vector3());
  const sz = box.getSize(new THREE.Vector3());
  const rad = Math.max(sz.x, sz.y, sz.z, 10);
  scene.add(grp);

  cam.position.set(ctr.x + rad * 1.45, ctr.y - rad * 1.65, ctr.z + rad * 1.25);
  cam.lookAt(ctr);
  cam.updateProjectionMatrix();
  rd.render(scene, cam);
  const url = cv.toDataURL('image/png');

  scene.remove(grp);
  geo.dispose();
  edgeGeo.dispose();
  partMat.dispose();
  edgeMat.dispose();
  return url;
}

/* ---------------- Formatting helpers ---------------- */
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const fmtIn = (mm, d = 2) => (mm / IN).toFixed(d) + '"';
const fmtTime = (ts) => {
  try {
    return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch (e) {
    return '';
  }
};
const cleanStem = (name) => String(name || 'Part').replace(/\.(stp|step)$/i, '').trim() || 'Part';

/* ---------------- Home view controller ---------------- */
export function initHomeView({
  SM, Drawing, BendcutExport, THREE, S, $,
  getFlip, downloadBlob, onOpenPart, onQueueFiles, onLoadSamples, onRemovePart, onClearAll, onReplanAll, onBackToSim, onQtyChange,
}) {
  const root = $('homeView');
  const state = {
    open: false,
    filter: 'all',
    search: '',
  };

  function statusOf(item) {
    if (item.status === 'queued') return 'queued';
    if (item.status === 'processing') return 'processing';
    if (item.status === 'error') return 'error';
    if (!item.plan || !item.plan.feasible) return 'blocked';
    if (item.hasGaugeRetract || item.toolChanges > 0 || item.needsFallbackPunch || item.stale) return 'warn';
    return 'ready';
  }

  function filteredItems(items) {
    const q = state.search.trim().toLowerCase();
    return items.filter((item) => {
      if (q && !item.name.toLowerCase().includes(q)) return false;
      const st = statusOf(item);
      if (state.filter === 'ready') return st === 'ready' || st === 'warn';
      if (state.filter === 'warn') return st === 'warn';
      if (state.filter === 'blocked') return st === 'blocked' || st === 'error';
      return true;
    });
  }

  function cardHTML(item) {
    const st = statusOf(item);
    const stem = cleanStem(item.name);
    const isActive = item.id === S.activeBatchId;

    const dimsText = item.dims
      ? `${fmtIn(item.dims[0], 2)} &times; ${fmtIn(item.dims[1], 2)} &times; ${fmtIn(item.dims[2], 2)}`
      : '&mdash;';
    const thickText = item.thicknessMm != null
      ? `${(item.thicknessMm / IN).toFixed(4).replace(/\.?0+$/, '')}" (${item.thicknessMm.toFixed(2)} mm) Aluminum`
      : 'Detecting sheet&hellip;';

    const thumbHtml = item.thumbUrl
      ? `<img src="${item.thumbUrl}" alt="${esc(stem)} preview">`
      : `<div class="part-thumb-empty">${item.status === 'error' ? 'No mesh' : 'Loading&hellip;'}</div>`;

    let badgeHtml = '';
    if (st === 'queued') badgeHtml = '<span class="chip">Queued</span>';
    else if (st === 'processing') badgeHtml = `<span class="chip flip">Planning ${item.progress || 0}%</span>`;
    else if (st === 'error') badgeHtml = '<span class="chip bad">Invalid STEP</span>';
    else if (st === 'blocked') badgeHtml = `<span class="chip bad">${item.blockedCount || 1} bend blocked</span>`;
    else if (item.stale) badgeHtml = '<span class="chip warn">Setup changed &mdash; re-plan</span>';
    else if (item.hasGaugeRetract) badgeHtml = '<span class="chip warn">Gauge retract needed</span>';
    else badgeHtml = '<span class="chip good">Ready to bend</span>';

    const bendBadge = item.bendsCount != null ? `<span class="svc-cnt">${item.bendsCount}</span>` : '';
    const punchesText = item.punchesUsed && item.punchesUsed.length ? item.punchesUsed.join(', ') : '\u2014';
    const diesText = item.diesUsed && item.diesUsed.length ? item.diesUsed.join(', ') : '\u2014';
    const flatText = item.flatSize ? `${fmtIn(item.flatSize[0], 2)} \u00d7 ${fmtIn(item.flatSize[1], 2)} flat` : '';
    const changeText = item.toolChanges != null
      ? (item.toolChanges === 0 ? 'Single tool setup' : `${item.toolChanges} tool change${item.toolChanges > 1 ? 's' : ''}`)
      : '';

    let svcRows = '';
    if (st === 'queued' || st === 'processing') {
      svcRows = `
        <div class="part-prog">
          <div class="part-prog-txt">${esc(item.progressText || 'Waiting in queue…')}</div>
          <progress max="100" value="${item.progress || 0}"></progress>
        </div>`;
    } else if (st === 'error') {
      svcRows = `<div class="part-err">${esc(item.error || 'Could not parse STEP solid.')}</div>`;
    } else {
      svcRows = `
        <div class="svc-grid">
          <div class="svc-row">
            <span class="svc-dot ${st === 'blocked' ? 'bad' : 'good'}"></span>
            <b>Bending</b>${bendBadge}
            <span class="svc-sub">${esc(changeText)}</span>
          </div>
          <div class="svc-row">
            <span class="svc-dot good"></span>
            <b>Flat DXF</b>
            <span class="svc-sub">${esc(flatText)}</span>
          </div>
          <div class="svc-meta"><b>Tools:</b> ${esc(punchesText)} &middot; ${esc(diesText)}</div>
        </div>`;
    }

    const readyActions = item.plan && item.mesh;
    return `
      <article class="part-card${isActive ? ' active' : ''}" data-id="${esc(item.id)}">
        <header class="part-card-head">
          <div class="part-title-wrap">
            <div class="part-title-row">
              <h3 title="${esc(item.name)}">${esc(stem)}</h3>
              ${badgeHtml}
              ${isActive ? '<span class="chip">Open</span>' : ''}
            </div>
            <div class="part-meta">${esc(fmtTime(item.addedAt))} &middot; ${thickText}</div>
          </div>
          <div class="part-stat"><b>Dimensions</b><span>${dimsText}</span></div>
          <label class="part-qty"><b>Qty</b><input type="number" min="1" max="9999" class="pq-in" data-id="${esc(item.id)}" value="${item.qty || 1}" aria-label="Quantity for ${esc(stem)}"></label>
          <button type="button" class="btn part-rm" data-id="${esc(item.id)}" title="Remove ${esc(stem)}" aria-label="Remove ${esc(stem)}">&times;</button>
        </header>
        <div class="part-card-body">
          <div class="part-thumb">${thumbHtml}</div>
          <div class="part-svc">
            <div class="part-svc-title">Shop Operations</div>
            ${svcRows}
          </div>
          <div class="part-acts">
            <button type="button" class="btn primary pa-open" data-id="${esc(item.id)}" data-tab="Steps" ${readyActions ? '' : 'disabled'}>Open Sim</button>
            <button type="button" class="btn pa-open" data-id="${esc(item.id)}" data-tab="Drawing" ${readyActions ? '' : 'disabled'}>Drawing</button>
            <button type="button" class="btn pa-open" data-id="${esc(item.id)}" data-tab="Bendcut" ${readyActions ? '' : 'disabled'}>Bendcut</button>
          </div>
        </div>
      </article>`;
  }

  let lastExportMsg = '';

  function batchAudit(items) {
    const blockedParts = [];
    const driftParts = [];
    for (const item of items) {
      if (!item.plan || !item.model || !item.model.ok) continue;
      const blocked = (item.plan.steps || []).filter((st) => st.eval && !st.eval.ok).length;
      if (blocked > 0) blockedParts.push({ name: cleanStem(item.name), blocked });
      const mat = SM.matchMaterial ? SM.matchMaterial(S.cfg, item.model.t, item.model) : null;
      if (mat && (item.model.groups || []).some((g) => Math.abs((g.r || 0) - mat.radius) >= 0.12)) {
        driftParts.push(cleanStem(item.name));
      }
    }
    return { blockedParts, driftParts };
  }

  function exportAllBendcutZip() {
    const ready = (S.batch || []).filter((x) => x.plan && x.mesh && x.model && x.model.ok && !x.stale);
    if (!ready.length) return;
    const audit = batchAudit(ready);
    if (audit.blockedParts.length) {
      const summary = audit.blockedParts.map((p) => `${p.name} (${p.blocked} blocked)`).join(', ');
      if (!confirm(`Some parts still have blocked bends:\n${summary}\n\nExport all ${ready.length} .bendcut-part files anyway?`)) return;
    }
    const entries = [];
    const seenNames = new Set();
    let driftCount = 0;
    for (const item of ready) {
      const steps = buildStepsForItem(item);
      const itemCfg = item.stepOverrides ? Object.assign({}, S.cfg, { stepOverrides: item.stepOverrides }) : S.cfg;
      const fakeS = { cfg: itemCfg, model: item.model, plan: item.plan, steps, name: item.name, mesh0: item.mesh };
      const { spec, diagnostics } = BendcutExport.buildPartSpec({
        SM,
        Drawing,
        S: fakeS,
        opts: {
          units: 'in',
          name: cleanStem(item.name),
          quantity: item.qty || 1,
          flipView: getFlip ? getFlip() : true,
          includeFolded: true,
        },
      });
      if (diagnostics && diagnostics.radiusDrift && diagnostics.radiusDrift.length) driftCount++;
      const compiled = BendcutExport.compileBendcutPart(spec, { includeToolingNote: true });
      let fname = compiled.filename;
      let k = 2;
      while (seenNames.has(fname.toLowerCase())) {
        fname = compiled.filename.replace(/\.bendcut-part$/i, `_${k++}.bendcut-part`);
      }
      seenNames.add(fname.toLowerCase());
      entries.push({ name: fname, data: compiled.jsonText });
    }
    const zipBlob = buildZip(entries);
    downloadBlob('bendcut-parts-batch.zip', zipBlob);
    const notes = [];
    if (audit.blockedParts.length) notes.push(`${audit.blockedParts.length} with blocked bends`);
    if (driftCount) notes.push(`${driftCount} with radius drift`);
    lastExportMsg = `Exported ${entries.length} .bendcut-part file${entries.length === 1 ? '' : 's'}${notes.length ? ' (' + notes.join(', ') + ')' : ''}.`;
    render();
  }

  function exportAllDxfZip() {
    const ready = (S.batch || []).filter((x) => x.plan && x.mesh && x.model && x.model.ok);
    if (!ready.length) return;
    const entries = [];
    const seenNames = new Set();
    for (const item of ready) {
      const gaugeR = {};
      (item.plan.steps || []).forEach((st) => {
        const R = st.eval && st.eval.ok && st.eval.best && st.eval.best.R;
        if (R > 0) item.model.edges.forEach((e) => { if (e.group === st.group) gaugeR[e.i] = R; });
      });
      const data = Drawing.flatData(SM, item.model, { flipView: getFlip ? getFlip() : true, gaugeR });
      const dxf = Drawing.toDXF(data);
      const base = cleanStem(item.name).replace(/[^\w .-]/g, '') || 'Part';
      let fname = base + ' flat pattern.dxf';
      let k = 2;
      while (seenNames.has(fname.toLowerCase())) fname = `${base}_${k++} flat pattern.dxf`;
      seenNames.add(fname.toLowerCase());
      entries.push({ name: fname, data: dxf });
    }
    const zipBlob = buildZip(entries);
    downloadBlob('flat-patterns-dxf-batch.zip', zipBlob);
  }

  function buildStepsForItem(item) {
    const m = item.model;
    return (item.plan.steps || []).map((st, i) => {
      const g = m.groups[st.group], ev = st.eval, b = ev.best, prev = i ? m.groups[item.plan.steps[i - 1].group] : null;
      return {
        i, gid: st.group, g, gauge: st.gauge || null, angle: g.theta * (180 / Math.PI),
        ev, b, formedBefore: st.formedBefore, toolChange: !!st.toolChange,
        changePunch: !!st.changePunch, changeDie: !!st.changeDie, changeWhy: st.changeWhy || null,
        reuseStack: !!ev.forcedStack,
        flipPart: !!prev && prev.dir !== g.dir,
        rotate: !!prev && Math.abs(SM.math.dot(prev.axis, g.axis)) < 0.999,
      };
    });
  }

  function render() {
    if (!root || !state.open) return;
    const items = S.batch || [];
    const shown = filteredItems(items);
    const done = items.filter((x) => x.plan && x.mesh);
    const readyCnt = items.filter((x) => statusOf(x) === 'ready' || statusOf(x) === 'warn').length;
    const warnCnt = items.filter((x) => statusOf(x) === 'warn').length;
    const blkCnt = items.filter((x) => statusOf(x) === 'blocked' || statusOf(x) === 'error').length;
    const busyCnt = items.filter((x) => x.status === 'queued' || x.status === 'processing').length;
    const staleCnt = items.filter((x) => x.stale).length;
    const totalQty = items.reduce((s, x) => s + (x.qty || 1), 0);
    const totalBends = items.reduce((s, x) => s + (x.bendsCount || 0) * (x.qty || 1), 0);

    const byThick = new Map();
    for (const x of done) {
      if (x.thicknessMm == null) continue;
      const lbl = (x.thicknessMm / IN).toFixed(4).replace(/\.?0+$/, '') + '"';
      byThick.set(lbl, (byThick.get(lbl) || 0) + (x.qty || 1));
    }
    const thickRows = [...byThick.entries()].map(([k, v]) => `<div><span>${esc(k)}</span><b>${v} pcs</b></div>`).join('') || '<div class="hint">Load parts to see gauge summary.</div>';
    const exportAudit = batchAudit(done.filter((x) => !x.stale));
    const auditHtml = [];
    if (exportAudit.blockedParts.length) {
      auditHtml.push(`<p class="note bad" style="margin:0 0 8px"><b>${exportAudit.blockedParts.length}</b> part${exportAudit.blockedParts.length > 1 ? 's have' : ' has'} blocked bends.</p>`);
    }
    if (exportAudit.driftParts.length) {
      auditHtml.push(`<p class="note" style="margin:0 0 8px"><b>${exportAudit.driftParts.length}</b> part${exportAudit.driftParts.length > 1 ? 's differ' : ' differs'} from your tested bend radius (flat-length shift possible).</p>`);
    }
    if (lastExportMsg) {
      auditHtml.push(`<p class="hint" style="margin:0 0 8px;color:var(--good)">${esc(lastExportMsg)}</p>`);
    }

    root.innerHTML = `
      <div class="home-bar">
        <div class="home-bar-l">
          <h2>Parts Workspace</h2>
          <label class="btn primary" for="homeFileIn" style="cursor:pointer">+ Add STEP files</label>
          <input id="homeFileIn" type="file" accept=".step,.stp,.STEP,.STP" multiple hidden>
          <button type="button" class="btn" id="homeSampleBtn">Load sample parts</button>
          ${S.model ? '<button type="button" class="btn" id="homeBackBtn">&larr; Back to simulator</button>' : ''}
        </div>
        <div class="home-bar-r">
          <input type="search" id="homeSearch" class="home-search" placeholder="Filter parts&hellip;" value="${esc(state.search)}" aria-label="Filter parts">
          <div class="seg" role="group" aria-label="Part status filter">
            <button type="button" class="hf" data-f="all" aria-pressed="${state.filter === 'all'}">All (${items.length})</button>
            <button type="button" class="hf" data-f="ready" aria-pressed="${state.filter === 'ready'}">Bendable (${readyCnt})</button>
            <button type="button" class="hf" data-f="warn" aria-pressed="${state.filter === 'warn'}">Attention (${warnCnt})</button>
            <button type="button" class="hf" data-f="blocked" aria-pressed="${state.filter === 'blocked'}">Blocked (${blkCnt})</button>
          </div>
        </div>
      </div>

      <div class="home-grid">
        <div class="home-list">
          <div class="home-drop" id="homeDrop">
            <span>Drop multiple <code>.stp</code> / <code>.step</code> files here or click <b>+ Add STEP files</b> to plan them together</span>
          </div>
          ${shown.length ? shown.map(cardHTML).join('') : `<p class="hint" style="padding:18px;text-align:center">${items.length ? 'No parts match the current filter.' : 'No parts loaded yet. Add STEP files or load the sample parts to start.'}</p>`}
        </div>

        <aside class="home-side" aria-label="Batch summary and export">
          <div class="home-box">
            <h3>Batch Summary</h3>
            <dl class="hkv">
              <dt>Unique parts</dt><dd>${items.length}</dd>
              <dt>Total qty</dt><dd>${totalQty}</dd>
              <dt>Total bends</dt><dd>${totalBends}</dd>
              <dt>Bendable</dt><dd style="color:var(--good)">${readyCnt}</dd>
              <dt>Blocked</dt><dd style="color:${blkCnt ? 'var(--bad)' : 'var(--muted)'}">${blkCnt}</dd>
              ${busyCnt ? `<dt>In queue</dt><dd>${busyCnt}</dd>` : ''}
            </dl>
          </div>
          <div class="home-box">
            <h3>Sheet Thicknesses</h3>
            <div class="home-thicks">${thickRows}</div>
          </div>
          <div class="home-box">
            <h3>Batch Export &amp; Actions</h3>
            ${auditHtml.join('')}
            <div class="home-acts">
              <button type="button" class="btn primary" id="hbExportBc" ${done.length && !staleCnt ? '' : 'disabled'}>Download all .bendcut-part (.zip)</button>
              <button type="button" class="btn" id="hbExportDxf" ${done.length ? '' : 'disabled'}>Download all flat DXFs (.zip)</button>
              ${staleCnt ? `<button type="button" class="btn" id="hbReplanAll">Re-plan ${staleCnt} updated part${staleCnt > 1 ? 's' : ''}</button>` : `<button type="button" class="btn" id="hbReplanAll" ${items.length ? '' : 'disabled'}>Re-plan all parts</button>`}
              <button type="button" class="btn" id="hbClearAll" ${items.length ? '' : 'disabled'}>Clear workspace</button>
            </div>
            <p class="hint" style="margin-top:8px;margin-bottom:0">Exports preserve each part&rsquo;s planned bend setup, tooling, back gauge, and quantity.</p>
          </div>
        </aside>
      </div>`;

    const dropEl = $('homeDrop');
    if (dropEl) {
      dropEl.ondragover = (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          dropEl.classList.add('over');
        }
      };
      dropEl.ondragleave = () => dropEl.classList.remove('over');
      dropEl.ondrop = (e) => {
        e.preventDefault();
        dropEl.classList.remove('over');
        const fs = Array.from((e.dataTransfer && e.dataTransfer.files) || []).filter((f) => /\.(step|stp)$/i.test(f.name));
        if (fs.length && onQueueFiles) onQueueFiles(fs, { stayHome: true });
      };
    }
    const fi = $('homeFileIn');
    if (fi) {
      fi.onchange = async (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        if (files.length && onQueueFiles) onQueueFiles(files, { stayHome: true });
      };
    }
    if ($('homeSampleBtn')) $('homeSampleBtn').onclick = () => { if (onLoadSamples) onLoadSamples(); };
    if ($('homeBackBtn')) $('homeBackBtn').onclick = () => { setOpen(false); if (onBackToSim) onBackToSim(); };
    if ($('homeSearch')) {
      $('homeSearch').oninput = (e) => {
        state.search = e.target.value;
        const caret = e.target.selectionStart;
        render();
        const s2 = $('homeSearch');
        if (s2) { s2.focus(); try { s2.setSelectionRange(caret, caret); } catch (_) {} }
      };
    }
    root.querySelectorAll('.hf').forEach((b) => { b.onclick = () => { state.filter = b.dataset.f; render(); }; });
    root.querySelectorAll('.pa-open').forEach((b) => {
      b.onclick = () => { if (onOpenPart) onOpenPart(b.dataset.id, b.dataset.tab); };
    });
    root.querySelectorAll('.part-rm').forEach((b) => {
      b.onclick = () => { if (onRemovePart) onRemovePart(b.dataset.id); };
    });
    root.querySelectorAll('.pq-in').forEach((inp) => {
      inp.onchange = () => {
        const item = (S.batch || []).find((x) => x.id === inp.dataset.id);
        if (!item) return;
        item.qty = Math.max(1, Math.min(9999, Math.round(parseFloat(inp.value) || 1)));
        inp.value = String(item.qty);
        if (onQtyChange) onQtyChange(item.id, item.qty);
        render();
      };
    });
    if ($('hbExportBc')) $('hbExportBc').onclick = exportAllBendcutZip;
    if ($('hbExportDxf')) $('hbExportDxf').onclick = exportAllDxfZip;
    if ($('hbReplanAll')) $('hbReplanAll').onclick = () => { if (onReplanAll) onReplanAll(); };
    if ($('hbClearAll')) $('hbClearAll').onclick = () => { if (onClearAll) onClearAll(); };
  }

  function setOpen(v) {
    state.open = !!v;
    if ($('homeView')) $('homeView').hidden = !state.open;
    const mainEl = document.querySelector('.main');
    if (mainEl) mainEl.hidden = state.open;
    const ptag = $('ptag');
    if (ptag) ptag.hidden = state.open || !S.name;
    const btn = $('homeBtn');
    if (btn) btn.setAttribute('aria-pressed', state.open ? 'true' : 'false');
    if (state.open) render();
  }

  function updateProgress(item) {
    if (!state.open || !root || !item) return;
    const card = root.querySelector(`.part-card[data-id="${CSS.escape(item.id)}"]`);
    if (!card) { render(); return; }
    const txt = card.querySelector('.part-prog-txt');
    const prog = card.querySelector('.part-prog progress');
    const chip = card.querySelector('.part-title-row .chip');
    if (txt) txt.textContent = item.progressText || 'Planning\u2026';
    if (prog) prog.value = item.progress || 0;
    if (chip && item.status === 'processing') chip.textContent = `Planning ${item.progress || 0}%`;
  }

  return {
    isOpen: () => state.open,
    setOpen,
    render: () => { if (state.open) render(); },
    updateProgress,
    buildStepsForItem,
  };
}
