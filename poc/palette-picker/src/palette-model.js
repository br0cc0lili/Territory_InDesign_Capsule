// Palette picker — pure logic (no DOM): load a brand palette file, describe
// swatches with their ORIGINAL definitions, build the Color Detection config
// (whole palette + the designer's selection), read a decision back.
//
// Uses the same code as the InDesign plugin / Custom Node / Photoshop script:
// palette.js (ASE parser, unchanged) and decision-xmp.js.
const pal = require('../../../src/core/palette.js')
const X = require('../../photoshop-action-v2/src/decision-xmp.js')
const { utf8Decode } = require('../../photoshop-action-v2/src/payload.js')

const MODEL_SIZES = { RGB: 3, CMYK: 4, LAB: 3, Gray: 1 }

// The definition as stored in the file — nothing derived, nothing rounded.
const original = (s) => ({ id: s.id, name: s.name, group: s.group || '', model: s.model, values: s.values.slice(), type: s.type || 'global' })

// JSON palettes: [{ name, model, values, group?, type? }] or { swatches: [...] }
function parseJsonPalette(text) {
  const j = JSON.parse(text)
  const list = Array.isArray(j) ? j : j && Array.isArray(j.swatches) ? j.swatches : null
  if (!list) throw new Error('JSON palette must be an array of swatches or { "swatches": [...] }')
  return list.map((s, i) => {
    if (!s || typeof s.name !== 'string' || !MODEL_SIZES[s.model] || !Array.isArray(s.values) || s.values.length !== MODEL_SIZES[s.model]) throw new Error(`swatch ${i + 1}: needs name, model (RGB/CMYK/LAB/Gray) and matching values (0–1)`)
    const rgb = pal.toRgb(s.model, s.values)
    const group = s.group || ''
    return { name: s.name, group, model: s.model, values: s.values, type: s.type || 'global', rgb, hex: pal.hex(rgb), id: s.id || (group ? group + '/' : '') + s.name }
  })
}

// → { format, swatches: [{ …original, rgb, hex }], groups: [name] }
function loadPaletteFile(fileName, bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const isAse = b.length > 4 && String.fromCharCode(b[0], b[1], b[2], b[3]) === 'ASEF'
  let format, swatches
  if (isAse) { format = 'ase'; swatches = pal.parseASE(b) } else if (/\.json$/i.test(fileName)) { format = 'json'; swatches = parseJsonPalette(utf8Decode(b)) } else {
    throw new Error(/\.(aco|csv)$/i.test(fileName) ? `${fileName.split('.').pop().toUpperCase()} palettes are planned but not supported yet — use ASE or JSON` : 'not an ASE (.ase) or JSON palette')
  }
  if (!swatches.length) throw new Error('the palette has no colour swatches')
  const ids = new Set()
  for (const s of swatches) { if (ids.has(s.id)) throw new Error(`duplicate swatch "${s.id}"`); ids.add(s.id) }
  return { format, swatches, groups: [...new Set(swatches.map((s) => s.group || ''))] }
}

// "RGB 245 · 5 · 55" / "CMYK 40 · 0 · 0 · 100 %" / "LAB 54 · 81 · 70" / "Gray 50 %"
function describeValues(s) {
  const v = s.values
  const r = (x, d = 0) => Number(x.toFixed(d))
  if (s.model === 'RGB') return `RGB ${v.map((x) => r(x * 255)).join(' · ')}`
  if (s.model === 'CMYK') return `CMYK ${v.map((x) => r(x * 100, 1)).join(' · ')} %`
  if (s.model === 'LAB') return `LAB ${r(v[0] * 100, 1)} · ${r(v[1], 1)} · ${r(v[2], 1)}`
  return `Gray ${r((1 - v[0]) * 100, 1)} %`
}

function shortHash(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 } return h.toString(36) }

// Whole palette (original definitions) + the selection → config for the Assets port.
/** @param {{ paletteName: string, swatches: any[], selectedIds: string[], textLayout: any, label?: string }} p */
function buildConfig({ paletteName, swatches, selectedIds, textLayout, label }) {
  if (!selectedIds.length) throw new Error('select at least one colour')
  const known = new Set(swatches.map((s) => s.id))
  const unknown = selectedIds.filter((id) => !known.has(id))
  if (unknown.length) throw new Error(`not in the palette: ${unknown.join(', ')}`)
  if (!textLayout || !Array.isArray(textLayout.roles) || !textLayout.roles.length) throw new Error('choose a text layout')
  const ordered = swatches.filter((s) => selectedIds.includes(s.id)).map((s) => s.id) // palette order
  const base = String(label || paletteName || 'palette').replace(/\.[a-z]+$/i, '').replace(/[^\w .-]+/g, '-').slice(0, 60)
  return {
    id: `${base}/${ordered.length}-of-${swatches.length}-${shortHash(ordered.join('|'))}`,
    source: { file: paletteName, swatches: swatches.length },
    textLayout,
    palette: { swatches: swatches.map(original), selectedIds: ordered },
    options: {},
  }
}

// processed image bytes → decision (or null)
const decisionFromImage = (bytes) => X.extractFromXmp(X.xmpTextFromBytes(new Uint8Array(bytes)))

module.exports = { loadPaletteFile, describeValues, buildConfig, decisionFromImage, original, parseJsonPalette }
