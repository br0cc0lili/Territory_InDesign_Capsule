// Consistency check of a Workflow Builder upload set (before uploading):
//   • every test has background + config + expected, with the same test prefix
//   • the config's id belongs to that test, the expected image size = the background size
//   • expected = the decision the CURRENT algorithm makes from that background + config
//     (so background, config and expected cannot be mixed up between tests)
//   • the script is the current build and names its algorithm version
// Writes <dir>/MANIFEST.json (SHA-256 of every file + expected summary per test).
//
//   node poc/standalone-cd/check-upload.mjs <upload dir>
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))
const { readConfigFile } = require('../photoshop-action-v2/src/config-input.js')
const { detectSharedTextColor, ALGORITHM } = require('../photoshop-action-v2/src/shared-color.js')
const X = require('../photoshop-action-v2/src/decision-xmp.js')
const raster = require('../../src/shared/raster.js')

const dir = resolve(process.argv[2] || '')
if (!process.argv[2] || !existsSync(dir)) { console.error('usage: check-upload.mjs <upload dir>'); process.exit(2) }
const sha = (b) => createHash('sha256').update(b).digest('hex')
const results = []
const ok = (name, pass, detail) => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}: ${detail}`) }

const script = readFileSync(join(dir, 'color-decision.js'))
const built = readFileSync(join(HERE, '../photoshop-action-v2/dist/color-decision.js'))
ok('script', sha(script) === sha(built) && script.includes(JSON.stringify(ALGORITHM)), `${sha(script).slice(0, 16)} (current build ${sha(built).slice(0, 16)}), algorithm ${script.includes(JSON.stringify(ALGORITHM)) ? ALGORITHM : 'NOT ' + ALGORITHM}`)

const tests = [...new Set(readdirSync(dir).filter((f) => /^test\w+-[\w-]+\.(background|config)\.png$|\.expected\.json$/.test(f)).map((f) => f.replace(/\.(background|config)\.png$|\.expected\.json$/, '')))].sort()
const manifest = { algorithm: ALGORITHM, script: { file: 'color-decision.js', sha256: sha(script) }, tests: [] }
for (const t of tests) {
  const files = { background: `${t}.background.png`, config: `${t}.config.png`, expected: `${t}.expected.json` }
  const missing = Object.values(files).filter((f) => !existsSync(join(dir, f)))
  if (missing.length) { ok(t, false, `missing ${missing.join(', ')}`); continue }
  const bg = readFileSync(join(dir, files.background)), cfgPng = readFileSync(join(dir, files.config)), expected = JSON.parse(readFileSync(join(dir, files.expected), 'utf8'))
  const { config } = readConfigFile({ readFileSync: () => cfgPng }, 'x')
  const image = await raster.decodeImage(bg)
  const decision = X.compactDecision(detectSharedTextColor({ image, layout: config.textLayout, palette: config.palette, options: config.options || {} }), image)
  const slug = t.replace(/^test\w+?-/, '').replace(/^resolution-/, 'resolution-')
  const idOk = String(config.id).startsWith(slug + '/')
  const sizeOk = expected.image.width === image.width && expected.image.height === image.height
  const same = JSON.stringify(decision) === JSON.stringify(expected)
  ok(t, idOk && sizeOk && same, `${image.width}×${image.height}, config ${config.id}${idOk ? '' : ' (≠ test)'}, ${same ? 'expected = recomputed' : 'expected ≠ recomputed'}${sizeOk ? '' : ', expected size ≠ background'} → ${expected.status}, shared ${expected.shared.name}, ` +
    expected.roles.map((r) => `${r.role} ${r.weakestZone}:1 ${r.readability}`).join(' | '))
  manifest.tests.push({ test: t, configId: config.id, image: expected.image, status: expected.status, shared: expected.shared.name, basis: expected.shared.basis, darkShare: expected.shared.darkShare,
    roles: expected.roles.map((r) => ({ role: r.role, contrast: r.weakestZone, readability: r.readability })), files: Object.fromEntries(Object.entries(files).map(([k, f]) => [k, { file: f, sha256: sha(readFileSync(join(dir, f))) }])) })
}
writeFileSync(join(dir, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n')
const pass = results.every(Boolean) && tests.length > 0
console.log(`\n${tests.length} tests — ${pass ? 'UPLOAD SET OK' : 'UPLOAD SET NOT OK'} (MANIFEST.json written)`)
process.exit(pass ? 0 : 1)
