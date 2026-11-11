// Recomputes test-data/expected-decision.<variant>.json for every config.<variant>.json
// against the Marderabwehr background (client asset, git-ignored — must be present
// locally), with the PRODUCTION selection: one shared colour (shared-color.js).
//   node poc/photoshop-action-v2/test-data/regen-expected.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))
const raster = require('../../../src/shared/raster.js')
const { detectSharedTextColor } = require('../src/shared-color.js')
const X = require('../src/decision-xmp.js')
const image = await raster.decodeImage(readFileSync(join(HERE, 'marderabwehr_background_1080.png')))
for (const f of readdirSync(HERE).filter((f) => /^config\.(.+)\.json$/.test(f) && f !== 'config.marderabwehr.json')) {
  const v = /^config\.(.+)\.json$/.exec(f)[1]
  const c = JSON.parse(readFileSync(join(HERE, f), 'utf8'))
  const d = X.compactDecision(detectSharedTextColor({ image, layout: c.textLayout, palette: c.palette, options: {} }), image)
  writeFileSync(join(HERE, `expected-decision.${v}.json`), JSON.stringify(d, null, 2) + '\n')
  console.log(v.padEnd(18), d.status, '—', d.roles.map((r) => `${r.role} ${r.swatch.name} ${r.weakestZone}:1 ${r.readability}`).join(' | '))
}
