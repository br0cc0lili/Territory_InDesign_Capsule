// Test 5: 1× vs 2× resolution consistency (Color Detection shared-color-v1.1).
// SAME layout as test 3 (split-shared, measured in InDesign 21.6): 1× = the 1080 px
// background with the measured line boxes in pixels (1 px/pt); 2× = the same
// background pixel-doubled to 2160 px with every line box scaled ×2. v1.1 must decide
// the same for both; v1 (shared-color-v1) flipped to Audi Black at 2× (darkShare 0.49).
//
//   node poc/standalone-cd/make-resolution-test.mjs <standalone dist dir> <upload dir>
//   reads  <dist>/config-split-shared.json + <upload>/test3-split-shared.background.png
//   writes <upload>/test5a-resolution-1x.{background,config}.png + .expected.json
//          <upload>/test5b-resolution-2x.{background,config}.png + .expected.json
//          <dist>/photoshop-resolution-1x|2x.psjs  (desktop check harness)
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))
const { Jimp } = require('jimp')
const { makeConfigPng } = await import('../photoshop-action-v2/make-config-png.mjs')
const { detectSharedTextColor, ALGORITHM } = require('../photoshop-action-v2/src/shared-color.js')
const X = require('../photoshop-action-v2/src/decision-xmp.js')
const raster = require('../../src/shared/raster.js')

const [distArg, uploadArg] = process.argv.slice(2)
if (!distArg || !uploadArg) { console.error('usage: make-resolution-test.mjs <standalone dist dir> <upload dir>'); process.exit(2) }
const dist = resolve(distArg), upload = resolve(uploadArg)
const J = JSON.stringify

const base = JSON.parse(readFileSync(join(dist, 'config-split-shared.json'), 'utf8'))
const cs = base.textLayout.coordinateSpace
if (cs.unit !== 'pt' || J(cs.pageBounds) !== J([0, 0, 1080, 1080])) throw new Error('expected the 1080 pt test-3 layout')
const bg1 = readFileSync(join(upload, 'test3-split-shared.background.png'))

// pixel-exact 2× (each pixel → 2×2): the "same layout rendered at 2×"
async function doubled(png) {
  const a = await Jimp.read(png)
  const W = a.bitmap.width, H = a.bitmap.height
  const b = new Jimp({ width: W * 2, height: H * 2, color: 0x000000ff })
  for (let y = 0; y < H * 2; y++) for (let x = 0; x < W * 2; x++) {
    const s = ((y >> 1) * W + (x >> 1)) * 4, d = (y * W * 2 + x) * 4
    b.bitmap.data[d] = a.bitmap.data[s]; b.bitmap.data[d + 1] = a.bitmap.data[s + 1]; b.bitmap.data[d + 2] = a.bitmap.data[s + 2]; b.bitmap.data[d + 3] = 255
  }
  return b.getBuffer('image/png')
}
// line boxes in background pixels at scale s (1080 pt page → 1080·s px)
const config = (tag, s) => ({
  id: `resolution-${tag}/${base.id.replace(/^split-shared\//, '')}`,
  textLayout: { coordinateSpace: { unit: 'px' }, roles: base.textLayout.roles.map((r) => ({ ...r, lines: r.lines.map((b) => b.map((v) => Math.round(v * s * 100) / 100)) })) },
  palette: base.palette,
  options: base.options || {},
})

const out = {}
for (const [tag, s, name] of [['1x', 1, 'test5a-resolution-1x'], ['2x', 2, 'test5b-resolution-2x']]) {
  const bg = s === 1 ? bg1 : await doubled(bg1)
  const cfg = config(tag, s)
  const image = await raster.decodeImage(bg)
  if (image.width !== 1080 * s || image.height !== 1080 * s) throw new Error(`${name}: background is ${image.width}×${image.height}`)
  const expected = X.compactDecision(detectSharedTextColor({ image, layout: cfg.textLayout, palette: cfg.palette, options: cfg.options }), image)
  writeFileSync(join(upload, `${name}.background.png`), bg)
  writeFileSync(join(upload, `${name}.config.png`), await makeConfigPng(J(cfg)))
  writeFileSync(join(upload, `${name}.expected.json`), J(expected, null, 2) + '\n')
  out[tag] = { name, expected }
}
// the point of the test: identical decision at 1× and 2×
const key = (d) => J({ status: d.status, shared: d.shared.id, basis: d.shared.basis, roles: d.roles.map((r) => [r.role, r.swatch && r.swatch.id, r.readability]) })
if (key(out['1x'].expected) !== key(out['2x'].expected) || Math.abs(out['1x'].expected.shared.darkShare - out['2x'].expected.shared.darkShare) > 0.01 + 1e-9) {
  throw new Error(`${ALGORITHM}: 1× and 2× decide differently — not writing a consistency test\n${key(out['1x'].expected)}\n${key(out['2x'].expected)}`)
}
// desktop check harness (unchanged production script, like make-tests.mjs finalize)
const prod = readFileSync(join(HERE, '../photoshop-action-v2/dist/color-decision.psjs'), 'utf8').replace(/\nawait __colorDetection\.run\(\);\n$/, '\n')
for (const tag of ['1x', '2x']) {
  const { name } = out[tag]
  const bgPath = join(upload, `${name}.background.png`)
  writeFileSync(join(dist, `photoshop-resolution-${tag}.psjs`), `${prod.split('__ADDITIONAL_CONTENTS_PATH_0__').join(join(upload, `${name}.config.png`))}
await (async function check() {
  const ps = require('photoshop'); const lfs = require('uxp').storage.localFileSystem; const st = {};
  try { await ps.core.executeAsModal(async () => { const doc = await ps.app.open(await lfs.getEntryWithUrl(${J('file:' + bgPath)}));
    try { st.decision = await __colorDetection.run(); const folder = await lfs.getEntryWithUrl(${J('file:' + dist)}); const f = await folder.createFile(${J(`processed-resolution-${tag}.png`)}, { overwrite: true });
      await ps.app.batchPlay([{ _obj: 'save', as: { _obj: 'PNGFormat', method: { _enum: 'PNGMethod', _value: 'quick' } }, in: { _path: lfs.createSessionToken(f), _kind: 'local' }, documentID: doc.id, copy: true, lowerCase: true }], {});
    } finally { await doc.closeWithoutSaving(); } }, { commandName: 'Territory resolution check' }); } catch (e) { st.error = String(e && e.message || e); }
  const folder = await lfs.getEntryWithUrl(${J('file:' + dist)}); const o = await folder.createFile(${J(`photoshop-resolution-${tag}.status.json`)}, { overwrite: true }); await o.write(JSON.stringify(st));
})();
`)
}
for (const tag of ['1x', '2x']) {
  const d = out[tag].expected
  console.log(`${out[tag].name}: ${d.image.width}×${d.image.height} ${d.status} — shared ${d.shared.name}, darkShare ${d.shared.darkShare}, basis "${d.shared.basis}" | ` + d.roles.map((r) => `${r.role} ${r.weakestZone}:1 ${r.readability}`).join(' | '))
}
