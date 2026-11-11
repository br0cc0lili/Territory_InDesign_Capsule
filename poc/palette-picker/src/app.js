// Palette picker — browser UI. Everything happens locally in the page: files
// are read with FileReader, nothing is uploaded. (Stage 2 would add a "Run"
// button that hands the config + image to the Workflow Builder API.)
const M = require('./palette-model.js')
const { withConfigChunk } = require('./config-png.js')
const { encodePixelPayload } = require('../../photoshop-action-v2/src/payload.js')
const { pngTextChunks, CONFIG_CHUNK } = require('../../photoshop-action-v2/src/config-input.js')
const LAYOUTS = require('./layouts.js')

const $ = (id) => document.getElementById(id)
const el = (tag, props, ...kids) => { const e = document.createElement(tag); Object.assign(e, props || {}); for (const k of kids) e.append(k); return e }
const state = { paletteName: '', swatches: [], selected: new Set(), layoutKey: Object.keys(LAYOUTS)[0], customLayout: null, background: null, decision: null }

const readBytes = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(new Uint8Array(r.result)); r.onerror = () => reject(r.error); r.readAsArrayBuffer(file) })
const layout = () => state.customLayout || LAYOUTS[state.layoutKey].textLayout
function setMsg(id, text, kind) { const m = $(id); m.textContent = text || ''; m.dataset.kind = kind || '' }

// ---------- 1. palette ----------
async function loadPalette(file) {
  try {
    const p = M.loadPaletteFile(file.name, await readBytes(file))
    state.paletteName = file.name
    state.swatches = p.swatches
    state.selected = new Set()
    setMsg('palette-msg', `${file.name} — ${p.swatches.length} swatches${p.groups.filter(Boolean).length ? ' in ' + p.groups.filter(Boolean).join(', ') : ''} (${p.format.toUpperCase()}, definitions kept as in the file)`, 'ok')
  } catch (e) {
    setMsg('palette-msg', String(e.message || e), 'error')
  }
  renderSwatches(); renderConfig()
}

// ---------- 2. swatches ----------
function renderSwatches() {
  const grid = $('swatches')
  grid.replaceChildren()
  $('swatch-tools').hidden = !state.swatches.length
  const groups = [...new Set(state.swatches.map((s) => s.group || ''))]
  for (const g of groups) {
    if (g) grid.append(el('h3', { className: 'group', textContent: g }))
    const row = el('div', { className: 'chips' })
    for (const s of state.swatches.filter((x) => (x.group || '') === g)) {
      const on = state.selected.has(s.id)
      const b = el('button', { type: 'button', className: 'chip', title: s.id },
        el('span', { className: 'sw' }),
        el('span', { className: 'meta' }, el('span', { className: 'name', textContent: s.name }), el('span', { className: 'vals', textContent: M.describeValues(s) + (s.type === 'spot' ? ' · spot' : '') })),
        el('span', { className: 'tick', textContent: '✓' }))
      b.querySelector('.sw').style.background = s.hex
      b.setAttribute('aria-pressed', String(on))
      b.addEventListener('click', () => { on ? state.selected.delete(s.id) : state.selected.add(s.id); renderSwatches(); renderConfig() })
      row.append(b)
    }
    grid.append(row)
  }
  $('count').textContent = state.swatches.length ? `${state.selected.size} of ${state.swatches.length} selected` : ''
}

// ---------- 3. layout + preview ----------
function drawPreview() {
  const cv = $('preview')
  const img = state.background
  const ctx = cv.getContext('2d')
  const W = img ? img.naturalWidth : 1080, H = img ? img.naturalHeight : 1080
  cv.width = W; cv.height = H
  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--surface-2'); ctx.fillRect(0, 0, W, H)
  if (img) ctx.drawImage(img, 0, 0)
  const tl = layout()
  const pb = tl.coordinateSpace && tl.coordinateSpace.unit === 'pt' ? tl.coordinateSpace.pageBounds : [0, 0, H, W]
  const sx = W / (pb[3] - pb[1]), sy = H / (pb[2] - pb[0])
  const roles = state.decision ? Object.fromEntries(state.decision.roles.map((r) => [r.role, r])) : {}
  for (const role of tl.roles) {
    const d = roles[role.role]
    for (const [t, l, b, r] of role.lines || [role.frame]) {
      const x = (l - pb[1]) * sx, y = (t - pb[0]) * sy, w = (r - l) * sx, h = (b - t) * sy
      if (d && d.swatch) { // sample text in the decided colour
        ctx.fillStyle = d.swatch.hex || '#fff'
        ctx.font = `600 ${Math.round(h * 0.78)}px system-ui, sans-serif`
        ctx.textBaseline = 'middle'
        ctx.fillText(role.role === 'headline' ? 'Headline sample' : 'Subline sample text', x, y + h / 2, w)
      }
      ctx.setLineDash([Math.max(4, W / 200), Math.max(3, W / 300)]); ctx.lineWidth = Math.max(2, W / 400)
      ctx.strokeStyle = d ? (d.readable ? '#2fbf71' : '#f2a33a') : '#4f8cff'
      ctx.strokeRect(x, y, w, h)
    }
  }
  $('preview-note').textContent = state.decision ? 'Sample text drawn in the decided colours; boxes: green = readable, amber = low contrast.' : img ? 'Dashed boxes: the text lines Color Detection will score.' : 'Load a background to see the text lines on it (optional, stays local).'
}

// ---------- 4. config ----------
function currentConfig() {
  return M.buildConfig({ paletteName: state.paletteName, swatches: state.swatches, selectedIds: [...state.selected], textLayout: layout(), label: $('label').value.trim() })
}
function renderConfig() {
  let cfg = null
  try { if (state.swatches.length) cfg = currentConfig() } catch (e) { setMsg('config-msg', String(e.message || e), 'info') }
  $('download-png').disabled = $('download-json').disabled = !cfg
  if (cfg) setMsg('config-msg', `Config ${cfg.id}: ${cfg.palette.selectedIds.length} allowed colours out of ${cfg.palette.swatches.length}, layout with ${cfg.textLayout.roles.map((r) => r.role).join(' + ')}.`, 'ok')
  else if (!state.swatches.length) setMsg('config-msg', 'Load a palette and select the allowed colours first.', 'info')
  drawPreview()
}
function download(name, bytes, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  const a = el('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
async function configPngBytes(cfg) {
  const text = JSON.stringify(cfg)
  const p = encodePixelPayload(text, 256) // same fallback payload as make-config-png.mjs
  const cv = el('canvas', { width: 256, height: p.height })
  const ctx = cv.getContext('2d')
  const id = ctx.createImageData(256, p.height)
  for (let i = 0; i < 256 * p.height; i++) id.data.set([p.data[i * 3], p.data[i * 3 + 1], p.data[i * 3 + 2], 255], i * 4)
  ctx.putImageData(id, 0, 0)
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'))
  const png = withConfigChunk(new Uint8Array(await blob.arrayBuffer()), text)
  const check = JSON.parse(pngTextChunks(png)[CONFIG_CHUNK]) // what the Photoshop script will read
  if (check.id !== cfg.id) throw new Error('config PNG self-check failed')
  return png
}
const fileBase = (cfg) => 'config.' + cfg.id.replace(/[^\w.-]+/g, '_')

// ---------- 5. result ----------
async function loadResult(file) {
  const d = M.decisionFromImage(await readBytes(file))
  state.decision = d
  const box = $('result')
  box.replaceChildren()
  if (!d) { setMsg('result-msg', `${file.name}: no Color Decision in the metadata (metadata stripped, or not a Color Detection output).`, 'error'); drawPreview(); return }
  let cfgId = null
  try { cfgId = state.swatches.length ? currentConfig().id : null } catch (e) {}
  const match = cfgId ? (d.configId === cfgId ? ' — matches the current selection' : ` — made with config ${d.configId}, not the current selection`) : ''
  setMsg('result-msg', `${file.name}: status ${d.status.toUpperCase()}${d.error ? ' — ' + d.error : ''}${match}`, d.status === 'ok' ? 'ok' : d.status === 'review' ? 'warn' : 'error')
  for (const r of d.roles) {
    const sw = el('span', { className: 'sw' }); if (r.swatch) sw.style.background = r.swatch.hex
    box.append(el('div', { className: 'role' }, sw, el('span', { className: 'meta' },
      el('span', { className: 'name', textContent: `${r.role}: ${r.swatch ? r.swatch.name : '—'}` }),
      el('span', { className: 'vals', textContent: `${r.weakestZone}:1 in its weakest part (needs ${r.threshold}:1) · ${r.readability}` }))))
  }
  for (const w of d.warnings || []) box.append(el('p', { className: 'warn', textContent: w }))
  // the processed image is the background the decision was made on
  const img = new Image(); img.onload = () => { state.background = img; drawPreview() }; img.src = URL.createObjectURL(file)
}

// ---------- wiring ----------
function dropZone(zoneId, inputId, handler) {
  const z = $(zoneId), input = $(inputId)
  input.addEventListener('change', () => input.files[0] && handler(input.files[0]))
  z.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('over') })
  z.addEventListener('dragleave', () => z.classList.remove('over'))
  z.addEventListener('drop', (e) => { e.preventDefault(); z.classList.remove('over'); if (e.dataTransfer.files[0]) handler(e.dataTransfer.files[0]) })
}
function init() {
  dropZone('palette-drop', 'palette-file', loadPalette)
  dropZone('result-drop', 'result-file', loadResult)
  const sel = $('layout')
  for (const [k, v] of Object.entries(LAYOUTS)) sel.append(el('option', { value: k, textContent: v.label }))
  sel.append(el('option', { value: '__file', textContent: 'Load layout JSON…' }))
  sel.addEventListener('change', () => { if (sel.value === '__file') $('layout-file').click(); else { state.layoutKey = sel.value; state.customLayout = null; renderConfig() } })
  $('layout-file').addEventListener('change', async () => {
    try { const j = JSON.parse(new TextDecoder().decode(await readBytes($('layout-file').files[0]))); state.customLayout = j.textLayout || j; setMsg('layout-msg', 'Custom layout loaded.', 'ok') } catch (e) { setMsg('layout-msg', 'Not a layout JSON: ' + e.message, 'error') }
    renderConfig()
  })
  $('background-file').addEventListener('change', () => { const f = $('background-file').files[0]; if (!f) return; const img = new Image(); img.onload = () => { state.background = img; drawPreview() }; img.src = URL.createObjectURL(f) })
  $('select-all').addEventListener('click', () => { state.selected = new Set(state.swatches.map((s) => s.id)); renderSwatches(); renderConfig() })
  $('select-none').addEventListener('click', () => { state.selected.clear(); renderSwatches(); renderConfig() })
  $('label').addEventListener('input', renderConfig)
  $('download-png').addEventListener('click', async () => { try { const cfg = currentConfig(); download(fileBase(cfg) + '.png', await configPngBytes(cfg), 'image/png') } catch (e) { setMsg('config-msg', String(e.message || e), 'error') } })
  $('download-json').addEventListener('click', () => { const cfg = currentConfig(); download(fileBase(cfg) + '.json', JSON.stringify(cfg, null, 2), 'application/json') })
  renderSwatches(); renderConfig()
  window.__paletteTest = { state, currentConfig, configPngBytes, M } // for automated checks
}
init()
