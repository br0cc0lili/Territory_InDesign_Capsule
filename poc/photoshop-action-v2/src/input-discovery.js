// DIAGNOSTIC (not production): how does the "Photoshop action V2" node hand its
// optional inputs to the script? Needed to let designers pick palette colours
// per run without generating config PNGs:
//   - which placeholders are replaced (Assets, input[0], …) and with what
//     (a path? inline text?), what the files are (PNG / CSV / JSON / text) and
//     how they start
//   - whether uxp.script.args, process.env or extra globals carry anything
// Shows the findings as a text layer on the image (diagnostic run only) and in
// the XMP caption "TCD1:{…}" (decode-carrier.mjs).
const ps = require('photoshop')
const fs = require('fs')

const C = {
  a0: '__ADDITIONAL_CONTENTS_PATH_0__', a1: '__ADDITIONAL_CONTENTS_PATH_1__', a2: '__ADDITIONAL_CONTENTS_PATH_2__',
  a3: '__ADDITIONAL_CONTENTS_PATH_3__', out: '__UXP_OUTPUT_PATH__',
  i0: '__INPUT_0__', i1: '__INPUT[0]__', i2: '{{input[0]}}', i3: '${input[0]}', i4: '__INPUT_PATH_0__', i5: '{{input_0}}', i6: '__INPUT_TEXT_0__',
}
const O = {
  a0: ['__ADDITIONAL', '_CONTENTS_PATH_0__'], a1: ['__ADDITIONAL', '_CONTENTS_PATH_1__'], a2: ['__ADDITIONAL', '_CONTENTS_PATH_2__'],
  a3: ['__ADDITIONAL', '_CONTENTS_PATH_3__'], out: ['__UXP', '_OUTPUT_PATH__'],
  i0: ['__INPUT', '_0__'], i1: ['__INPUT', '[0]__'], i2: ['{{input', '[0]}}'], i3: ['$', '{input[0]}'], i4: ['__INPUT', '_PATH_0__'], i5: ['{{input', '_0}}'], i6: ['__INPUT', '_TEXT_0__'],
}
// broader sweep: [literal, part1, part2] — the platform may replace the literal, never the parts
const SWEEP = {
  s0: ["__ADDITIONAL_CONTENTS_PATH_4__", "__A", "DDITIONAL_CONTENTS_PATH_4__"],
  s1: ["__ADDITIONAL_CONTENTS_PATH_5__", "__A", "DDITIONAL_CONTENTS_PATH_5__"],
  s2: ["__ADDITIONAL_CONTENTS_PATH_9__", "__A", "DDITIONAL_CONTENTS_PATH_9__"],
  s3: ["{{ input[0] }}", "{{ ", "input[0] }}"],
  s4: ["{{input0}}", "{{i", "nput0}}"],
  s5: ["{{inputs[0]}}", "{{i", "nputs[0]}}"],
  s6: ["{{input.0}}", "{{i", "nput.0}}"],
  s7: ["{{input}}", "{{i", "nput}}"],
  s8: ["{{text}}", "{{t", "ext}}"],
  s9: ["{{prompt}}", "{{p", "rompt}}"],
  s10: ["{{value}}", "{{v", "alue}}"],
  s11: ["${input0}", "${i", "nput0}"],
  s12: ["${inputs[0]}", "${i", "nputs[0]}"],
  s13: ["$input[0]", "$in", "put[0]"],
  s14: ["%input[0]%", "%in", "put[0]%"],
  s15: ["<<input[0]>>", "<<i", "nput[0]>>"],
  s16: ["[[input[0]]]", "[[i", "nput[0]]]"],
  s17: ["{input[0]}", "{in", "put[0]}"],
  s18: ["__INPUT0__", "__I", "NPUT0__"],
  s19: ["__INPUT_0_PATH__", "__I", "NPUT_0_PATH__"],
  s20: ["__INPUTS_0__", "__I", "NPUTS_0__"],
  s21: ["__INPUT_TEXT__", "__I", "NPUT_TEXT__"],
  s22: ["__INPUT_CONTENT_0__", "__I", "NPUT_CONTENT_0__"],
  s23: ["__TEXT_0__", "__T", "EXT_0__"],
  s24: ["__TEXT__", "__T", "EXT__"],
  s25: ["__PARAM_0__", "__P", "ARAM_0__"],
  s26: ["__PARAMETER_0__", "__P", "ARAMETER_0__"],
  s27: ["__ARG_0__", "__A", "RG_0__"],
  s28: ["__ARGS__", "__A", "RGS__"],
  s29: ["__VAR_0__", "__V", "AR_0__"],
  s30: ["__UXP_INPUT_0__", "__U", "XP_INPUT_0__"],
  s31: ["__UXP_INPUT_PATH__", "__U", "XP_INPUT_PATH__"],
  s32: ["__SCRIPT_ARGS__", "__S", "CRIPT_ARGS__"],
  s33: ["__INPUT_IMAGE_PATH__", "__I", "NPUT_IMAGE_PATH__"],
  s34: ["__PROMPT__", "__P", "ROMPT__"],
  s35: ["__USER_INPUT__", "__U", "SER_INPUT__"],
  s36: ["__USER_INPUT_0__", "__U", "SER_INPUT_0__"],
}
const msg = (e) => String((e && e.message) || e).slice(0, 100)
const printable = (s) => String(s).replace(/[^\x20-\x7e]/g, '.').slice(0, 60)

function describe(bytes) {
  const b = new Uint8Array(bytes)
  const head = String.fromCharCode.apply(null, Array.from(b.subarray(0, 60)))
  const kind = b[0] === 0x89 && b[1] === 0x50 ? 'png' : b[0] === 0xff && b[1] === 0xd8 ? 'jpeg' : head.startsWith('ASEF') ? 'ase' : /^\s*[{[]/.test(head) ? 'json' : /[,;\t]/.test(head) ? 'csv/text' : 'text/other'
  return `${kind} ${b.length}B "${printable(head).slice(0, 40)}"`
}

async function main() {
  const doc = ps.app.activeDocument
  const r = { v: 'inputs2', w: doc.width, h: doc.height, ph: {} }
  for (const k of Object.keys(C)) {
    if (C[k] === O[k].join('')) continue
    let info = C[k].length > 34 ? `"...${printable(C[k].slice(-30))}"` : `"${printable(C[k])}"`
    try { info += ' -> ' + describe(fs.readFileSync(C[k])) } catch (e) { info += ` (not a file: ${msg(e)})` }
    r.ph[k] = info
  }
  for (const k of Object.keys(SWEEP)) {
    const [lit, a, b] = SWEEP[k]
    if (lit === a + b) continue
    let info = `${a + b} => "${printable(lit.length > 34 ? '...' + lit.slice(-30) : lit)}"`
    try { info += ' -> ' + describe(fs.readFileSync(lit)) } catch (e) { info += ' (text, not a file)' }
    r.ph[k] = info
  }
  // other places the platform could have put the Input Text value
  try { r.docs = ps.app.documents.length + ': ' + Array.from(ps.app.documents).map((d) => printable(d.name)).join(', ') } catch (e) { r.docs = 'n/a ' + msg(e) }
  try { r.layers = Array.from(doc.layers).slice(0, 8).map((l) => printable(l.name) + '(' + String(l.kind).replace(/^.*\./, '') + ')').join(', ') } catch (e) { r.layers = 'n/a ' + msg(e) }
  try {
    const x = (await ps.app.batchPlay([{ _obj: 'get', _target: [{ _property: 'XMPMetadataAsUTF8' }, { _ref: 'document', _id: doc.id }] }], {}))[0].XMPMetadataAsUTF8 || ''
    const pick = (tag) => { const m = new RegExp('<' + tag + '>[\\s\\S]*?(?:<rdf:li[^>]*>)?([^<]{1,80})<').exec(x); return m ? printable(m[1]) : '' }
    r.xmp = `${x.length}B title="${pick('dc:title')}" desc="${pick('dc:description')}" keywords="${pick('dc:subject')}" mentionsAudi=${/Audi/i.test(x)}`
  } catch (e) { r.xmp = 'n/a ' + msg(e) }
  try { r.pluginTemp = printable(JSON.stringify(fs.readdirSync('plugin-temp:/'))) } catch (e) { r.pluginTemp = 'n/a ' + msg(e) }
  if (C.a0 !== O.a0.join('')) { try { r.a0dir = printable(JSON.stringify(fs.readdirSync(C.a0.replace(/[\\/][^\\/]*$/, '')))) } catch (e) { r.a0dir = 'n/a ' + msg(e) } }
  try { const lfs = require('uxp').storage.localFileSystem; const t = await lfs.getTemporaryFolder(); r.tempFolder = printable((await t.getEntries()).map((e) => e.name).join(',') || 'empty') } catch (e) { r.tempFolder = 'n/a ' + msg(e) }
  try { const u = require('uxp'); r.uxpKeys = printable(Object.keys(u).join(',')) + ' | script: ' + printable(u.script ? Object.keys(u.script).join(',') : '-') } catch (e) { r.uxpKeys = 'n/a' }
  try { const s = require('uxp').script; r.scriptArgs = s && s.args !== undefined ? printable(JSON.stringify(s.args)) : 'none' } catch (e) { r.scriptArgs = 'n/a ' + msg(e) }
  try { const env = require('process').env; r.env = env ? Object.keys(env).slice(0, 15).join(',') : 'none' } catch (e) { r.env = 'n/a' }
  try { r.globals = Object.keys(globalThis).filter((k) => !/^(console|require|module|exports|setTimeout|clearTimeout|setInterval|clearInterval|URL|fetch|performance|crypto|queueMicrotask|structuredClone|atob|btoa|global|globalThis|window|self|document|navigator|location|localStorage|sessionStorage|WebSocket|XMLHttpRequest|Blob|File|FileReader|FormData|Headers|Request|Response|AbortController|AbortSignal|Event|EventTarget)$/.test(k) && !/^(_|_internal.*|setImmediate|clearImmediate|devicePixelRatio|on[a-z]+|postMessage)$/.test(k)).slice(0, 15).join(',') } catch (e) {}
  const text = JSON.stringify(r)
  const lines = ['INPUT DISCOVERY v2 (diagnostic run)', ...Object.keys(r.ph).map((k) => `${k}: ${r.ph[k]}`), `script.args: ${r.scriptArgs}`, `env: ${r.env}`, `globals: ${r.globals || '-'}`,
    `documents: ${r.docs}`, `layers: ${r.layers}`, `xmp: ${r.xmp}`, `plugin-temp: ${r.pluginTemp}`, ...(r.a0dir ? [`a0 folder: ${r.a0dir}`] : []), `temp folder: ${r.tempFolder}`, `uxp: ${r.uxpKeys}`].map((l) => l.slice(0, 95))
  if (!Object.keys(r.ph).length) lines.splice(1, 0, 'no placeholder replaced')
  try { await ps.app.batchPlay([{ _obj: 'set', _target: [{ _ref: 'property', _property: 'fileInfo' }, { _ref: 'document', _enum: 'ordinal', _value: 'targetEnum' }], to: { _obj: 'fileInfo', caption: 'TCD1:' + text } }], {}) } catch (e) {}
  const size = Math.max(10, Math.min(Math.round(doc.height / 60), Math.floor(doc.height / 1.4 / (lines.length + 2))))
  const px = (v) => ({ _unit: 'pixelsUnit', _value: v })
  try { // light panel behind the text so it reads on any background
    await ps.app.batchPlay([
      { _obj: 'make', _target: [{ _ref: 'layer' }], using: { _obj: 'layer', name: 'TCD inputs panel' } },
      { _obj: 'set', _target: [{ _ref: 'channel', _property: 'selection' }], to: { _obj: 'rectangle', top: px(0), left: px(0), bottom: px(Math.round(size * 1.25 * (lines.length + 1))), right: px(doc.width) } },
      { _obj: 'fill', using: { _enum: 'fillContents', _value: 'color' }, color: { _obj: 'RGBColor', red: 245, grain: 235, blue: 160 }, opacity: { _unit: 'percentUnit', _value: 100 }, mode: { _enum: 'blendMode', _value: 'normal' } },
      { _obj: 'set', _target: [{ _ref: 'channel', _property: 'selection' }], to: { _enum: 'ordinal', _value: 'none' } },
    ], {})
  } catch (e) {}
  try { await doc.createTextLayer({ name: 'TCD inputs', contents: lines.join('\r'), fontSize: size, position: { x: 12, y: size + 6 } }) } catch (e) {}
}
// top-level await: Photoshop drops pending async work once top-level code returns
await main()
