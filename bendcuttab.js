/* Bendcut export tab: compiles the current simulator model & tooling plan into .bendcut-part v2. */
export function initBendcutTab({ SM, S, $, getFlip, captureThumb, download, onQtyChange }) {
  const pane = $('paneBendcut');
  const BC = window.BendcutExport;
  const D = window.Drawing;
  const IN = SM.IN || 25.4;

  const opts = {
    units: 'in',
    quantity: 1,
    note: '',
    name: '',
    includeFolded: true,
    includeToolingNote: true,
    includeThumb: true,
  };

  let dirty = true;
  let lastBuild = null;

  const baseName = () => String(S.name || 'Part').replace(/\.(stp|step)$/i, '').trim() || 'Part';

  function buildExport(withThumb) {
    if (!S.model || !S.model.ok) return null;
    const partName = opts.name.trim() || baseName();
    let thumbB64 = null;
    if (withThumb && opts.includeThumb && captureThumb) {
      thumbB64 = captureThumb();
    }
    const { spec, warnings, flatData, diagnostics } = BC.buildPartSpec({
      SM,
      Drawing: D,
      S,
      opts: {
        units: opts.units,
        name: partName,
        quantity: opts.quantity,
        note: opts.note,
        flipView: getFlip ? getFlip() : true,
        includeFolded: opts.includeFolded,
        thumbnailPngB64: thumbB64,
      },
    });
    const compiled = BC.compileBendcutPart(spec, {
      includeToolingNote: opts.includeToolingNote,
    });
    return { spec, warnings, flatData, diagnostics, compiled };
  }

  function render() {
    if (!pane) return;
    if (!S.model || !S.model.ok) {
      pane.innerHTML = '<p class="hint">Open a STEP file to export a <code>.bendcut-part</code> file for your Titan 25T.</p>';
      return;
    }

    const partName = opts.name || baseName();
    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    pane.innerHTML = `
      <div id="bcSummary" class="sum"></div>
      <div id="bcStatus"></div>
      <div class="form">
        <div class="row">
          <label for="bcName">Part name</label>
          <input id="bcName" type="text" maxlength="120" value="${esc(partName)}">
        </div>
        <div class="row">
          <label for="bcUnits">Units</label>
          <select id="bcUnits">
            <option value="in"${opts.units === 'in' ? ' selected' : ''}>Inches (in)</option>
            <option value="mm"${opts.units === 'mm' ? ' selected' : ''}>Millimeters (mm)</option>
          </select>
        </div>
        <div class="row">
          <label for="bcQty">Quantity</label>
          <input id="bcQty" type="number" min="1" max="1000000" step="1" value="${opts.quantity}">
        </div>
        <div class="row" style="grid-template-columns:1fr">
          <label for="bcNote">Operator note (optional — appended before tooling summary)</label>
          <textarea id="bcNote" rows="2" maxlength="1000" style="width:100%;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink);font:inherit;resize:vertical">${esc(opts.note)}</textarea>
        </div>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px">
          <input id="bcFolded" type="checkbox" ${opts.includeFolded ? 'checked' : ''} style="width:auto">
          Embed 3D folded mesh (auto-dropped if &gt; 16 MiB)
        </label>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px">
          <input id="bcToolNote" type="checkbox" ${opts.includeToolingNote ? 'checked' : ''} style="width:auto">
          Include solved bend order, punch/die &amp; gauge in machine note
        </label>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px">
          <input id="bcThumb" type="checkbox" ${opts.includeThumb ? 'checked' : ''} style="width:auto">
          Embed PNG thumbnail preview
        </label>
      </div>
      <div class="acts" style="margin-top:12px">
        <button type="button" class="btn primary" id="bcDownload">Download .bendcut-part</button>
        <button type="button" class="btn" id="bcDownloadSpec">Download .partspec.json</button>
      </div>
      <details class="pdet" open style="margin-top:12px">
        <summary>Machine Note Preview (shown on Titan 25T)</summary>
        <pre id="bcNotePreview" role="region" aria-label="Machine note preview" tabindex="0" style="margin:8px 0 0;padding:8px;border-radius:6px;background:var(--bg);border:1px solid var(--line);font:12px/1.4 var(--f-mono);white-space:pre-wrap;max-height:180px;overflow:auto"><code></code></pre>
      </details>
      <p class="foot">Exports plain UTF-8 JSON (<code>.bendcut-part</code> v2) ready for USB CAD Import on 9th Axis Bendcut. Copy the downloaded file onto a USB drive.</p>
    `;

    const refreshPreview = () => {
      const statusEl = $('bcStatus');
      const sumEl = $('bcSummary');
      const noteEl = $('bcNotePreview').querySelector('code');
      const dlBtn = $('bcDownload');
      try {
        lastBuild = buildExport(false);
        const { spec, warnings, flatData, diagnostics, compiled } = lastBuild;
        const sc = opts.units === 'in' ? 1 / IN : 1;
        const fmtLen = (mm, d) => `${(mm * sc).toFixed(d != null ? d : (opts.units === 'in' ? 4 : 2))} ${opts.units}`;
        const sizeKb = (compiled.byteLength / 1024).toFixed(1);
        sumEl.innerHTML =
          `<div><b>Blank (${opts.units})</b><span>${(flatData.W * sc).toFixed(3)} × ${(flatData.H * sc).toFixed(3)}</span></div>` +
          `<div><b>Thickness</b><span>${compiled.payload.thickness} ${opts.units}</span></div>` +
          `<div><b>Bends / K</b><span>${compiled.payload.bends.length} / ${compiled.payload.k_factor}${diagnostics && diagnostics.springbackDeg ? ` (+${diagnostics.springbackDeg}°)` : ''}</span></div>` +
          `<div><b>File size</b><span>${sizeKb} KB</span></div>`;

        const diagHtml = [];
        if (diagnostics) {
          if (diagnostics.blockedSteps && diagnostics.blockedSteps.length) {
            diagHtml.push(`<p class="note bad">Blocked bends in Steps (${diagnostics.blockedSteps.join(', ')}): resolve tooling/collisions or review carefully before running on the brake.</p>`);
          }
          if (diagnostics.thicknessDeltaMm > 0.05) {
            diagHtml.push(`<p class="note">Non-standard thickness: STEP measures ${fmtLen(S.model.t, 4)} vs nearest shop rule (${esc(diagnostics.materialRule)}).</p>`);
          }
          if (diagnostics.radiusDrift && diagnostics.radiusDrift.length) {
            const firstR = diagnostics.radiusDrift[0];
            const shiftTxt = (diagnostics.totalBaShiftMm >= 0 ? '+' : '−') + fmtLen(Math.abs(diagnostics.totalBaShiftMm), 4);
            diagHtml.push(`<p class="note"><b>Bend Deduction Audit:</b> ${diagnostics.radiusDrift.length} bend(s) use a CAD inside R (${fmtLen(firstR.cadRadiusMm, 3)}) differing from your ${esc(diagnostics.materialRule)} brake rule (${fmtLen(diagnostics.ruleRadiusMm, 3)}). Expect ~${shiftTxt} cumulative flat-length shift when formed on the brake.</p>`);
          } else if (diagnostics.materialRule) {
            diagHtml.push(`<p class="note" style="background:var(--good-soft);color:var(--good)">CAD inside radii match your ${esc(diagnostics.materialRule)} brake rule (K = ${diagnostics.modelKMm}).</p>`);
          }
        }
        const allNotes = warnings.concat(compiled.notes || []);
        statusEl.innerHTML =
          `<p class="note" style="background:var(--good-soft);color:var(--good)">Ready to export: <b>${esc(compiled.filename)}</b> (${compiled.payload.bends.length} bend(s), ${spec.flat.holes.length} cutout(s)).</p>` +
          diagHtml.join('') +
          allNotes.map((w) => `<p class="note">${esc(w)}</p>`).join('');
        noteEl.textContent = (compiled.payload.request && compiled.payload.request.note) || '(none)';
        dlBtn.disabled = false;
      } catch (err) {
        lastBuild = null;
        sumEl.innerHTML = '';
        statusEl.innerHTML = `<p class="note bad">Cannot export: ${esc(err.message || String(err))}</p>`;
        noteEl.textContent = '';
        dlBtn.disabled = true;
      }
    };

    let timer = null;
    const scheduleRefresh = () => {
      clearTimeout(timer);
      timer = setTimeout(refreshPreview, 120);
    };

    $('bcName').addEventListener('input', (e) => { opts.name = e.target.value; scheduleRefresh(); });
    $('bcUnits').addEventListener('change', (e) => { opts.units = e.target.value; refreshPreview(); });
    $('bcQty').addEventListener('input', (e) => {
      const q = parseInt(e.target.value, 10);
      opts.quantity = Number.isFinite(q) && q >= 1 ? q : 1;
      if (onQtyChange) onQtyChange(opts.quantity);
      scheduleRefresh();
    });
    $('bcNote').addEventListener('input', (e) => { opts.note = e.target.value; scheduleRefresh(); });
    $('bcFolded').addEventListener('change', (e) => { opts.includeFolded = e.target.checked; refreshPreview(); });
    $('bcToolNote').addEventListener('change', (e) => { opts.includeToolingNote = e.target.checked; refreshPreview(); });
    $('bcThumb').addEventListener('change', (e) => { opts.includeThumb = e.target.checked; refreshPreview(); });

    $('bcDownload').addEventListener('click', async () => {
      try {
        const res = buildExport(true);
        await download(res.compiled.filename, res.compiled.jsonText);
      } catch (err) {
        $('bcStatus').innerHTML = `<p class="note bad">Export failed: ${esc(err.message || String(err))}</p>`;
      }
    });

    $('bcDownloadSpec').addEventListener('click', async () => {
      try {
        const res = buildExport(false);
        const specName = res.compiled.filename.replace(/\.bendcut-part$/i, '.partspec.json');
        await download(specName, JSON.stringify(res.spec, null, 2) + '\n');
      } catch (err) {
        $('bcStatus').innerHTML = `<p class="note bad">Export failed: ${esc(err.message || String(err))}</p>`;
      }
    });

    dirty = false;
    refreshPreview();
  }

  return {
    invalidate() {
      dirty = true;
      lastBuild = null;
      if (!pane.hidden) render();
    },
    setQuantity(q) {
<<<<<<< Updated upstream
      opts.quantity = Number.isFinite(Number(q)) && Number(q) >= 1 ? Math.round(Number(q)) : 1;
=======
      const n = Math.max(1, parseInt(q, 10) || 1);
      if (opts.quantity === n) return;
      opts.quantity = n;
      const el = $('bcQty');
      if (el && el.value !== String(n)) el.value = String(n);
>>>>>>> Stashed changes
      dirty = true;
      lastBuild = null;
      if (!pane.hidden) render();
    },
    show() {
      if (dirty || !pane.firstElementChild) render();
    },
  };
}
