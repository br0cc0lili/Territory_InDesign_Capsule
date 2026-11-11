// Standalone Color Detection tests for Workflow Builder (Photoshop action V2 only).
// Synthetic backgrounds (no client assets) + REAL text layouts: a scratch
// InDesign document is laid out and MEASURED with the same line-box logic as
// the plugin (poc/indesign-apply measure), so each test has its own geometry.
//
//   step 1  node poc/standalone-cd/make-tests.mjs layouts <out dir>
//           → backgrounds + <out>/measure-tests.idjs  (run it in desktop InDesign:
//             it creates, measures and closes ONLY its own unsaved document)
//   step 2  node poc/standalone-cd/make-tests.mjs finalize <out dir>
//           → per test: background-<name>.png (Input Image), config-<name>.png (Assets),
//             expected-<name>.json, + photoshop-<name>.psjs desktop check harness
import { build } from 'esbuild'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))
const { Jimp } = require('jimp')
const [step, outArg] = process.argv.slice(2)
const out = resolve(outArg || '')
if (!['layouts', 'finalize'].includes(step) || !outArg) { console.error('usage: make-tests.mjs layouts|finalize <out dir>'); process.exit(2) }
mkdirSync(out, { recursive: true })
const J = JSON.stringify

// name, background painter (x, y → rgb), text, sizes, subline space-before (pt)
export const TESTS = [
  { name: 'both-white', expect: 'headline White · subline White',
    paint: (x, y) => { const t = (x + y) / 2160; const v = Math.round(22 + 70 * t + ((x * 7 + y * 13) % 11)); return [v, v + 2, v + 10] },
    text: 'Night drive ready\rSubline sits on the dark texture', head: 80, sub: 34, gap: 24 },
  { name: 'both-black', expect: 'ONE colour: Audi Black for headline + subline',
    paint: (x, y) => { const t = (x + y) / 2160; const v = Math.round(236 - 40 * t - ((x * 5 + y * 11) % 9)); return [v, v, v - 4] },
    text: 'Daylight edition\rSubline sits on the light texture', head: 80, sub: 34, gap: 24 },
  { name: 'split-shared', expect: 'ONE shared colour (no longer White/Black) → status review, one role LOW',
    paint: (x, y) => (y < 540 ? [28, 30, 36] : [234, 233, 228]),
    text: 'Split background\rSubline on the light half', head: 90, sub: 40, gap: 560 },
  { name: 'review-low', expect: 'ONE shared colour, subline over stripes LOW → status review (optional test)',
    paint: (x, y) => (y < 600 ? [26, 26, 30] : (Math.floor(x / 3) % 2 ? [250, 250, 250] : [8, 8, 8])),
    text: 'Contrast warning test\rSubline over fine black and white stripes', head: 80, sub: 34, gap: 560 },
]

if (step === 'layouts') {
  for (const t of TESTS) {
    const img = new Jimp({ width: 1080, height: 1080, color: 0x000000ff })
    for (let y = 0; y < 1080; y++) for (let x = 0; x < 1080; x++) img.bitmap.data.set([...t.paint(x, y), 255], (y * 1080 + x) * 4)
    await img.write(join(out, `source-${t.name}.png`))
  }
  const lib = (await build({ entryPoints: [join(HERE, '../indesign-apply/src/capability.js')], bundle: true, write: false, format: 'iife', globalName: '__cap', platform: 'neutral', target: 'es2019', external: ['indesign', 'uxp'], mainFields: ['main'], legalComments: 'none' })).outputFiles[0].text
  writeFileSync(join(out, 'measure-tests.idjs'), `${lib}
await (async function measureTests() {
  const idm = require('indesign'); const app = idm.app;
  const report = { before: app.documents.length };
  const tests = ${J(TESTS.map((t) => ({ name: t.name, bg: join(out, `source-${t.name}.png`), text: t.text, head: t.head, sub: t.sub, gap: t.gap })))};
  let doc = null;
  try {
    doc = app.documents.add(false); // new, unsaved scratch document
    doc.viewPreferences.horizontalMeasurementUnits = idm.MeasurementUnits.POINTS;
    doc.viewPreferences.verticalMeasurementUnits = idm.MeasurementUnits.POINTS;
    doc.documentPreferences.facingPages = false;
    doc.documentPreferences.pageWidth = 1080; doc.documentPreferences.pageHeight = 1080;
    while (doc.pages.length < tests.length) doc.pages.add();
    report.fonts = [];
    for (let i = 0; i < tests.length; i++) {
      const t = tests[i]; const page = doc.pages.item(i);
      const rect = page.rectangles.add(); rect.geometricBounds = [0, 0, 1080, 1080]; rect.name = '<<MainImage>>'; rect.place(t.bg);
      const tf = page.textFrames.add(); tf.geometricBounds = [70, 60, 1040, 760]; tf.name = '<<Headline>>'; tf.contents = t.text;
      const paras = tf.parentStory.paragraphs;
      paras.item(0).pointSize = t.head; paras.item(1).pointSize = t.sub; paras.item(1).spaceBefore = t.gap;
      report.fonts.push(String(paras.item(0).appliedFont.name));
    }
    report.result = await __cap.measureDocument(doc, idm, { colorInputPrefix: 'color-input-' }, ${J(out)});
  } catch (e) { report.error = String((e && e.stack) || e); }
  finally { if (doc && doc.isValid) { doc.close(idm.SaveOptions.NO); report.closed = true; } report.after = app.documents.length; }
  const folder = await require('uxp').storage.localFileSystem.getEntryWithUrl(${J('file:' + out)});
  const f = await folder.createFile('measure-tests.report.json', { overwrite: true }); await f.write(JSON.stringify(report, null, 2));
})();
`)
  console.log(`wrote ${TESTS.length} backgrounds + measure-tests.idjs to ${out}`)
}

if (step === 'finalize') {
  const { readConfigFile } = require('../photoshop-action-v2/src/config-input.js')
  const { makeConfigPng } = await import('../photoshop-action-v2/make-config-png.mjs')
  const { detectSharedTextColor } = require('../photoshop-action-v2/src/shared-color.js') // production selection
  const X = require('../photoshop-action-v2/src/decision-xmp.js')
  const raster = require('../../src/shared/raster.js')
  const report = JSON.parse(readFileSync(join(out, 'measure-tests.report.json'), 'utf8'))
  if (report.error) throw new Error('InDesign measure failed: ' + report.error)
  const prod = readFileSync(join(HERE, '../photoshop-action-v2/dist/color-decision.psjs'), 'utf8').replace(/\nawait __colorDetection\.run\(\);\n$/, '\n')
  const summary = []
  for (let i = 0; i < TESTS.length; i++) {
    const t = TESTS[i]
    const page = report.result.pages[i]
    if (page.status !== 'measured') throw new Error(`${t.name}: ${page.reason}`)
    const colorInput = readFileSync(join(out, page.file))
    const { config } = readConfigFile({ readFileSync: () => colorInput }, 'x')
    config.id = `${t.name}/${config.id}` // test name + layout fingerprint
    // Input Image: InDesign's background render WITHOUT our chunk (pixels untouched)
    const bg = stripChunk(colorInput, 'iTXt')
    writeFileSync(join(out, `background-${t.name}.png`), bg)
    writeFileSync(join(out, `config-${t.name}.png`), await makeConfigPng(JSON.stringify(config)))
    writeFileSync(join(out, `config-${t.name}.json`), JSON.stringify(config, null, 2) + '\n')
    const image = await raster.decodeImage(bg)
    const expected = X.compactDecision(detectSharedTextColor({ image, layout: config.textLayout, palette: config.palette, options: {} }), image)
    writeFileSync(join(out, `expected-${t.name}.json`), JSON.stringify(expected, null, 2) + '\n')
    summary.push(`${t.name}: ${expected.status} — ` + expected.roles.map((r) => `${r.role} ${r.swatch.name} ${r.weakestZone}:1 ${r.readability}`).join(' | '))
    // desktop check: the UNCHANGED script, Input Image = background, Assets = config PNG
    const bgPath = join(out, `background-${t.name}.png`)
    writeFileSync(join(out, `photoshop-${t.name}.psjs`), `${prod.split('__ADDITIONAL_CONTENTS_PATH_0__').join(join(out, `config-${t.name}.png`))}
await (async function check() {
  const ps = require('photoshop'); const lfs = require('uxp').storage.localFileSystem; const st = {};
  try { await ps.core.executeAsModal(async () => { const doc = await ps.app.open(await lfs.getEntryWithUrl(${J('file:' + bgPath)}));
    try { st.decision = await __colorDetection.run(); const folder = await lfs.getEntryWithUrl(${J('file:' + out)}); const f = await folder.createFile(${J(`processed-${t.name}.png`)}, { overwrite: true });
      await ps.app.batchPlay([{ _obj: 'save', as: { _obj: 'PNGFormat', method: { _enum: 'PNGMethod', _value: 'quick' } }, in: { _path: lfs.createSessionToken(f), _kind: 'local' }, documentID: doc.id, copy: true, lowerCase: true }], {});
    } finally { await doc.closeWithoutSaving(); } }, { commandName: 'Territory standalone check' }); } catch (e) { st.error = String(e && e.message || e); }
  const folder = await lfs.getEntryWithUrl(${J('file:' + out)}); const o = await folder.createFile(${J(`photoshop-${t.name}.status.json`)}, { overwrite: true }); await o.write(JSON.stringify(st));
})();
`)
  }
  console.log(summary.join('\n'))
}

// PNG without chunks of `type` (pixels and other chunks untouched)
function stripChunk(png, type) {
  const parts = [png.subarray(0, 8)]
  let i = 8
  while (i + 12 <= png.length) {
    const len = png.readUInt32BE(i)
    const t = png.toString('latin1', i + 4, i + 8)
    if (t !== type) parts.push(png.subarray(i, i + 12 + len))
    if (t === 'IEND') break
    i += 12 + len
  }
  return Buffer.concat(parts)
}
