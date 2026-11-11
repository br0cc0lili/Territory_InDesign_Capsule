// Measures the FINAL layout of a page (after text fitting) for Color Detection:
// the glyph line boxes of each text role, in page coordinates — the same
// measurement as the plugin's roleLineBoxes() (render.js @ c19c056), so the
// cloud chain scores exactly the area the reader sees behind the text.
//
//   headline = 1st non-empty paragraph of "<<Headline>>", subline = 2nd
//   lines    = [t, l, b, r] per visible glyph line (baseline − ascent … baseline + descent)
//
// The layout id = page + hash of the text geometry (incl. page bounds) + digest
// of the background render (png-digest.js: page size, image content, image
// placement, Image Extension results). The Photoshop step echoes it as the
// decision's configId; the apply step re-measures and re-renders the page and
// refuses a decision whose layout id no longer matches.
// DOM-generic: InDesign UXP DOM or test doubles.
const core = require('./apply-core.js')
const PALETTES = require('../../palettes/audi-black-white.json')

const itemsOf = (coll) => { const out = []; for (let i = 0; i < coll.length; i++) out.push(coll.item ? coll.item(i) : coll[i]); return out }
const r2 = (n) => Math.round(Number(n) * 100) / 100

// glyph boxes of the visible lines of story paragraph `paraIndex` (plugin logic)
function roleLineBoxes(frame, paraIndex) {
  const boxes = []
  const para = frame.parentStory.paragraphs.item(paraIndex)
  const start = Number(para.characters.item(0).index)
  const end = start + Number(para.characters.length) - 1
  for (const ln of itemsOf(frame.lines)) {
    if (!String(ln.contents || '').replace(/\s+/g, '')) continue
    const at = Number(ln.characters.item(0).index)
    if (!(at >= start && at <= end)) continue
    const base = Number(ln.baseline), asc = Number(ln.ascent), desc = Number(ln.descent)
    const x0 = Number(ln.horizontalOffset), x1 = Number(ln.endHorizontalOffset)
    if (![base, asc, desc, x0, x1].every(isFinite)) continue
    if (base + desc > base - asc && Math.abs(x1 - x0) > 0) boxes.push([r2(base - asc), r2(Math.min(x0, x1)), r2(base + desc), r2(Math.max(x0, x1))])
  }
  return boxes
}

function hashText(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 } return h.toString(36) }

// → { frame, textLayout, warnings } | { error }
function measurePage(page, options) {
  const o = Object.assign({}, core.DEFAULTS, options || {})
  const frame = core.findNamed(page, o.textFrame, true)
  if (!frame) return { error: `no text frame ${o.textFrame}` }
  const paras = itemsOf(frame.parentStory.paragraphs)
  const nonEmpty = paras.map((p, i) => [p, i]).filter(([p]) => core.paragraphText(p) !== '').map(([, i]) => i)
  const roles = []
  const warnings = []
  for (const [role, nth] of Object.entries(o.roles)) {
    const pi = nonEmpty[nth]
    if (pi === undefined) { warnings.push(`${role}: no paragraph #${nth + 1}`); continue }
    const lines = roleLineBoxes(frame, pi)
    if (!lines.length) { warnings.push(`${role}: no visible lines (overset or empty)`); continue }
    let size
    try { size = r2(paras[pi].characters.item(0).pointSize) } catch (e) { /* threshold falls back to "normal text" */ }
    roles.push(Object.assign({ role, lines }, size ? { fontSizePt: size } : {}))
  }
  if (!roles.length) return { error: 'no measurable text lines', warnings }
  const textLayout = { coordinateSpace: { unit: 'pt', pageBounds: Array.from(page.bounds, r2) }, roles }
  return { frame, textLayout, warnings }
}

const layoutId = (pageName, textLayout, renderDigest) => `layout/${String(pageName).slice(0, 40)}/${hashText(JSON.stringify(textLayout))}${renderDigest ? '.' + renderDigest : ''}`

// palette: 'digital' (default) | 'print' | { swatches, selectedIds } (future: designer selection)
function paletteFor(palette) {
  if (palette && typeof palette === 'object') return palette
  const p = PALETTES[palette || 'digital']
  if (!p) throw new Error(`unknown palette "${palette}" (digital | print | { swatches, selectedIds })`)
  return p
}

// Color Detection config for one measured page (the Assets / Input Image PNG carries it)
function configFor(pageName, textLayout, palette, renderDigest) {
  return { id: layoutId(pageName, textLayout, renderDigest), textLayout, palette: paletteFor(palette), options: {} }
}

module.exports = { roleLineBoxes, measurePage, layoutId, configFor, paletteFor, PALETTES }
