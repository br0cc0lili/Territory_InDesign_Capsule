// InDesign API (Firefly Services) Custom Scripts capability — UXP.
// Two operations around the Photoshop action V2 Color Detection:
//   "measure"  final layout (after text fitting) → per page a COLOR INPUT PNG:
//              the page rendered without the text frame + the Color Detection
//              config (measured glyph lines, default Audi Black/White palette,
//              layout id) in its iTXt chunk. Wire that one PNG to BOTH the
//              node's Input Image and Assets ports — the script is unchanged.
//   "apply"    (default) applies the decisions (XMP of the processed images) to
//              the text, after re-measuring each page: a decision whose layout
//              id no longer matches the page geometry is refused.
//
// Contract (AdobeDocs/indesign-api-docs, UXP sample "idmlConversion"):
//   script.args[0] = 'parameters={"params":{…},"workingFolder":"…",…}'
//   assets of the request are downloaded into workingFolder under their
//   "destination" names; outputs listed in assetsToBeUploaded are uploaded;
//   the result goes back via script.setResult(JSON string).
//
// params:
//   operation        "apply" (default) | "measure"
//   targetDocument   (required) INDD, relative to the working folder
// measure:
//   palette          "digital" (default) | "print" | { swatches, selectedIds }
//   renderDpi        default 72 (1 px per pt)
//   colorInputPrefix default "color-input-"  → color-input-<page>.png, layout-report.json
// apply:
//   decisionImages   { "<page name>": "<processed image>" } — per page decisions
//   export           optional { formats: ["jpg","png"], resolution: 72, prefix }: after applying
//                    and saving the NEW INDD, the same in-memory document (= the saved
//                    state) is exported per page — only pages that were applied / review;
//                    refused pages get no campaign asset (reported as not exported)
//   verifyLayout     default true: decisions must carry a measured layout id
//                    (configId "layout/…", from "measure") and match the page after
//                    re-measuring + re-rendering it — otherwise refused (also for
//                    decisions read from the placed image). false = explicit opt-out
//   outputDocument   default "colored-<targetDocument>"
//   decisionImage    optional: processed image (asset) whose XMP carries the
//                    decision — applied to every page; without it each page's
//                    placed "<<MainImage>>" is read (link XMP, then the file)
//   expectConfigId   optional: refuse decisions made for a different config
//   textFrame / imageFrame / roles   override the plugin's conventions
//   failOnSkipped    true → FAILURE if any page could not be coloured
//   reportFile       default "color-decision-report.json" (uploaded with the INDD)
const core = require('./apply-core.js')
const measure = require('./measure-core.js')
const X = require('../../photoshop-action-v2/src/decision-xmp.js')
const { withConfigChunk } = require('../../palette-picker/src/config-png.js')
const { pngPixelDigest } = require('./png-digest.js')

const req = (m) => require(m) // eslint-disable-line
const msg = (e) => String((e && e.message) || e).slice(0, 500)

function resolveIn(base, rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('..') || /^([\\/]|[A-Za-z]:)/.test(rel)) throw new Error(`invalid relative path: ${rel}`)
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/'
  return base.replace(/[\\/]+$/, '') + sep + rel.replace(/[\\/]+/g, sep)
}

// "c:\\wf\\a.png" → file:///c:/wf/a.png ; "/tmp/a.png" → file:///tmp/a.png
const fileUrl = (p) => /^[A-Za-z]:/.test(p) ? 'file:///' + p.replace(/\\/g, '/') : 'file://' + p
async function readBytes(path) {
  const uxp = req('uxp')
  const entry = await uxp.storage.localFileSystem.getEntryWithUrl(fileUrl(path))
  return new Uint8Array(await entry.read({ format: uxp.storage.formats.binary }))
}
const readFileText = async (path) => X.xmpTextFromBytes(await readBytes(path))
async function writeBytes(path, bytes) {
  const uxp = req('uxp')
  const entry = await uxp.storage.localFileSystem.getEntryWithUrl(fileUrl(path))
  await entry.write(bytes, { format: uxp.storage.formats.binary })
}

const pageFile = (prefix, page) => `${prefix}${String(page.name).replace(/[^\w.-]+/g, '_')}.png`

// page → PNG with the given items hidden (InDesign's own rendering: images,
// effects and transparency as exported); export prefs and visibility restored
function exportPagePng(doc, page, hide, path, idm, dpi) {
  const prefs = idm.app.pngExportPreferences
  const keys = ['exportResolution', 'pngExportRange', 'pageString', 'transparentBackground', 'pngColorSpace', 'pngQuality', 'antiAlias']
  const saved = {}
  for (const k of keys) { try { saved[k] = prefs[k] } catch (e) { /* not available */ } }
  const visible = hide.map((it) => { try { return it.visible } catch (e) { return true } })
  try {
    hide.forEach((it) => { try { it.visible = false } catch (e) { /* locked */ } })
    prefs.exportResolution = dpi
    prefs.pngExportRange = idm.PNGExportRangeEnum.EXPORT_RANGE
    prefs.pageString = '+' + (Number(page.documentOffset) + 1) // absolute page position
    prefs.transparentBackground = false
    try { prefs.pngColorSpace = idm.PNGColorSpaceEnum.RGB } catch (e) { /* default RGB */ }
    try { prefs.pngQuality = idm.PNGQualityEnum.MAXIMUM } catch (e) { /* default */ }
    try { prefs.antiAlias = true } catch (e) { /* default */ }
    doc.exportFile(idm.ExportFormat.PNG_FORMAT, path, false)
  } finally {
    hide.forEach((it, i) => { try { it.visible = visible[i] !== false } catch (e) { /* locked */ } })
    for (const k of Object.keys(saved)) { try { prefs[k] = saved[k] } catch (e) { /* read-only */ } }
  }
}

// page → JPG (InDesign's own rendering), export prefs restored
function exportPageJpg(doc, page, path, idm, dpi) {
  const prefs = idm.app.jpegExportPreferences
  const keys = ['exportResolution', 'jpegQuality', 'jpegColorSpace', 'jpegExportRange', 'pageString']
  const saved = {}
  for (const k of keys) { try { saved[k] = prefs[k] } catch (e) { /* not available */ } }
  try {
    prefs.exportResolution = dpi
    try { prefs.jpegQuality = idm.JPEGOptionsQuality.MAXIMUM } catch (e) { /* default */ }
    try { prefs.jpegColorSpace = idm.JpegColorSpaceEnum.RGB } catch (e) { /* default */ }
    prefs.jpegExportRange = idm.ExportRangeOrAllPages.EXPORT_RANGE
    prefs.pageString = '+' + (Number(page.documentOffset) + 1) // absolute page position
    doc.exportFile(idm.ExportFormat.JPG, path, false)
  } finally {
    for (const k of Object.keys(saved)) { try { prefs[k] = saved[k] } catch (e) { /* read-only */ } }
  }
}

// After apply + save: export every coloured page (applied / review) of the SAME document.
// → mutates result.pages[i].exports, returns the relative paths to upload
function exportColouredPages(doc, idm, result, opts, workingFolder, outRel) {
  const formats = (opts.formats || ['jpg', 'png']).map((x) => String(x).toLowerCase())
  if (formats.some((x) => !['jpg', 'png'].includes(x))) throw new Error('export.formats may only contain "jpg" and "png"')
  const dpi = Number(opts.resolution) || 72
  const prefix = String(opts.prefix || outRel.replace(/\.indd$/i, '')).replace(/[^\w.-]+/g, '_')
  const files = []
  for (let i = 0; i < doc.pages.length; i++) {
    const page = doc.pages.item(i)
    const entry = result.pages[i]
    if (!['applied', 'review'].includes(entry.status)) { entry.exports = []; entry.notExported = 'text colour not applied — no campaign asset'; continue }
    entry.exports = []
    for (const fmt of formats) {
      const rel = `${prefix}-p${String(page.name).replace(/[^\w.-]+/g, '_')}.${fmt}`
      if (fmt === 'jpg') exportPageJpg(doc, page, resolveIn(workingFolder, rel), idm, dpi)
      else exportPagePng(doc, page, [], resolveIn(workingFolder, rel), idm, dpi)
      entry.exports.push(rel)
      files.push(rel)
    }
  }
  return files
}

// operation "measure": one color-input PNG per page with a measurable layout
async function measureDocument(doc, idm, params, workingFolder) {
  const options = { textFrame: params.textFrame, roles: params.roles }
  Object.keys(options).forEach((k) => options[k] === undefined && delete options[k])
  const prefix = params.colorInputPrefix || 'color-input-'
  const pages = []
  for (let i = 0; i < doc.pages.length; i++) {
    const page = doc.pages.item(i)
    const entry = { page: String(page.name) }
    try {
      const m = measure.measurePage(page, options)
      if (m.error) { pages.push(Object.assign(entry, { status: 'skipped', reason: m.error, warnings: m.warnings || [] })); continue }
      const rel = pageFile(prefix, page)
      const path = resolveIn(workingFolder, rel)
      exportPagePng(doc, page, [m.frame], path, idm, params.renderDpi || 72)
      const render = await readBytes(path)
      const config = measure.configFor(page.name, m.textLayout, params.palette, pngPixelDigest(render))
      await writeBytes(path, withConfigChunk(render, JSON.stringify(config)))
      pages.push(Object.assign(entry, { status: 'measured', file: rel, layoutId: config.id, roles: m.textLayout.roles.map((r) => ({ role: r.role, lines: r.lines.length, fontSizePt: r.fontSizePt })), warnings: m.warnings }))
    } catch (e) {
      pages.push(Object.assign(entry, { status: 'skipped', reason: msg(e), warnings: [] }))
    }
  }
  return { pages, summary: { measured: pages.filter((p) => p.status === 'measured').length, skipped: pages.filter((p) => p.status === 'skipped').length } }
}

// core of the capability, also used by the local desktop test
// Layout check (verifyLayout, default ON): the decision must be bound to a MEASURED
// layout (configId "layout/<page>/<geometry hash>[.<render digest>]", written by
// "measure") and that layout must still match the page (re-measured geometry and,
// if the id carries one, a re-rendered background digest). Anything else is
// refused — never applied unchecked. Error decisions are left to validateDecision.
// io: { readFileText(path), renderDigest(doc, page, frame) } — injectable for tests.
async function layoutCheck(doc, page, decision, options, io) {
  const id = decision.configId || ''
  if (!/^layout\//.test(id)) {
    return { ok: false, reason: `decision is not bound to a measured layout (configId "${id || 'none'}") — layout check cannot run; use measure → Color Detection decisions, or set verifyLayout: false` }
  }
  const m = measure.measurePage(page, options)
  if (m.error) return { ok: false, reason: `page not measurable for the layout check: ${m.error}` }
  const digest = /\./.test(id.split('/').pop()) ? await io.renderDigest(doc, page, m.frame) : undefined
  return { ok: true, expectConfigId: measure.layoutId(page.name, m.textLayout, digest) }
}

// the decision for one page: per-page images > one decision image for all pages > the placed image
async function decisionForPage(page, params, workingFolder, given, options, io) {
  if (params.decisionImages) {
    const rel = params.decisionImages[String(page.name)]
    if (!rel) return { decision: null, source: 'no decision image for this page' }
    return { decision: X.extractFromXmp(await io.readFileText(resolveIn(workingFolder, rel))), source: `decisionImages[${page.name}] ${rel}` }
  }
  if (given) return given
  const img = core.findNamed(page, options.imageFrame || core.DEFAULTS.imageFrame, false)
  if (!img) return { decision: null, source: `no image frame ${options.imageFrame || core.DEFAULTS.imageFrame}` }
  const graphic = img.allGraphics && img.allGraphics.length ? (img.allGraphics.item ? img.allGraphics.item(0) : img.allGraphics[0]) : null
  return core.decisionFromGraphic(graphic, io.readFileText)
}

function defaultIo(workingFolder, idm, params) {
  return {
    readFileText,
    renderDigest: async (doc, page, frame) => {
      const check = resolveIn(workingFolder, pageFile('_verify-', page))
      exportPagePng(doc, page, [frame], check, idm, params.renderDpi || 72)
      return pngPixelDigest(await readBytes(check))
    },
  }
}

async function applyToDocument(doc, idm, params, workingFolder, ioOverride) {
  const io = ioOverride || defaultIo(workingFolder, idm, params)
  const options = { textFrame: params.textFrame, imageFrame: params.imageFrame, roles: params.roles, expectConfigId: params.expectConfigId }
  Object.keys(options).forEach((k) => options[k] === undefined && delete options[k])
  let given = null
  if (params.decisionImage) {
    const decision = X.extractFromXmp(await io.readFileText(resolveIn(workingFolder, params.decisionImage)))
    given = { decision, source: `decisionImage ${params.decisionImage}` }
  }
  const pages = []
  for (let i = 0; i < doc.pages.length; i++) {
    const page = doc.pages.item(i)
    let r
    try {
      const pageGiven = await decisionForPage(page, params, workingFolder, given, options, io)
      let pageOptions = options
      if (pageGiven.decision && pageGiven.decision.status !== 'error' && params.verifyLayout !== false) {
        const check = await layoutCheck(doc, page, pageGiven.decision, options, io)
        if (!check.ok) r = { status: 'skipped', source: pageGiven.source, configId: pageGiven.decision.configId, reason: check.reason, applied: [], warnings: [check.reason] }
        else pageOptions = Object.assign({}, options, { expectConfigId: check.expectConfigId })
      }
      if (!r) {
        r = await core.applyToPage(doc, page, idm, pageOptions, pageGiven, io.readFileText)
        if (r.status === 'skipped' && pageOptions.expectConfigId && /^decision is for config/.test(r.reason || '')) r.reason = 'layout changed since Color Detection — ' + r.reason
      }
    } catch (e) { r = { status: 'skipped', reason: msg(e), applied: [], warnings: [] } }
    pages.push(Object.assign({ page: String(page.name), label: String(page.label || '') }, r))
  }
  const count = (s) => pages.filter((p) => p.status === s).length
  return { pages, summary: { applied: count('applied'), review: count('review'), skipped: count('skipped') } }
}

// the InDesign API passes 'parameters={…}' as script.args[0]
async function main() {
  return runWithArgs(String(req('uxp').script.args[0] || ''))
}

async function runWithArgs(raw) {
  const idm = req('indesign')
  const uxp = req('uxp')
  const all = JSON.parse(raw.slice(raw.indexOf('=') + 1))
  const params = all.params || (all.input && all.input.params)
  if (!params || typeof params !== 'object') throw new Error('missing params')
  const wf = all.workingFolder
  if (!params.targetDocument) throw new Error('params.targetDocument is required')
  const outRel = params.outputDocument || `colored-${params.targetDocument.split(/[\\/]/).pop()}`
  const doc = await idm.app.open(resolveIn(wf, params.targetDocument))
  if (params.operation === 'measure') {
    try {
      const result = await measureDocument(doc, idm, params, wf)
      const folder = await uxp.storage.localFileSystem.getEntryWithUrl(fileUrl(wf.replace(/[\\/]+$/, '')))
      const f = await folder.createFile('layout-report.json', { overwrite: true })
      await f.write(JSON.stringify(result, null, 2))
      const files = result.pages.filter((p) => p.file).map((p) => ({ path: p.file, data: null }))
      return { status: 'SUCCESS', assetsToBeUploaded: files.concat([{ path: 'layout-report.json', data: null }]), dataURL: 'layout-report.json' }
    } finally {
      try { doc.close(idm.SaveOptions.NO) } catch (e) { /* already closed */ }
    }
  }
  try {
    // never overwrite the template: the coloured document is always a NEW file
    if (resolveIn(wf, outRel).toLowerCase() === resolveIn(wf, params.targetDocument).toLowerCase()) throw new Error('outputDocument must differ from targetDocument (the template is never overwritten)')
    const result = await applyToDocument(doc, idm, params, wf)
    doc.save(resolveIn(wf, outRel))
    const exported = params.export ? exportColouredPages(doc, idm, result, params.export, wf, outRel) : []
    result.summary.status = result.summary.skipped ? 'incomplete' : result.summary.review ? 'review' : 'ok'
    result.summary.exported = exported.length
    result.outputDocument = outRel
    const reportRel = params.reportFile || 'color-decision-report.json'
    const folder = await uxp.storage.localFileSystem.getEntryWithUrl(fileUrl(wf.replace(/[\\/]+$/, '')))
    const f = await folder.createFile(reportRel, { overwrite: true })
    await f.write(JSON.stringify(result, null, 2))
    if (params.failOnSkipped && result.summary.skipped) {
      return { status: 'FAILURE', errorCode: 'capability_error', errorString: `text colour not applied on ${result.summary.skipped} page(s)` }
    }
    return { status: 'SUCCESS', assetsToBeUploaded: [{ path: outRel, data: null }, ...exported.map((p) => ({ path: p, data: null })), { path: reportRel, data: null }], dataURL: reportRel }
  } finally {
    try { doc.close(idm.SaveOptions.NO) } catch (e) { /* already closed */ }
  }
}

module.exports = { main, runWithArgs, applyToDocument, layoutCheck, exportColouredPages, exportPageJpg, measureDocument, exportPagePng, resolveIn, fileUrl, pngPixelDigest, findNamed: core.findNamed, measure }
