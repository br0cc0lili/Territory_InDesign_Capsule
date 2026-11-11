// Stage-only InDesign API test runner for the color-decision capability.
// Default = dry run: prints what would be sent. Never prints secrets or tokens.
//
//   node stage-run.mjs plan
//   node stage-run.mjs preflight --env <stage .env>                     read-only: token, app versions, registered scripts
//   node stage-run.mjs register  --env <stage .env> --confirm           POST /v3/scripts (bundle zip) → .state.json
//   node stage-run.mjs measure   --env <stage .env> --indd-url <GET url> [--confirm]
//   node stage-run.mjs apply     --env <stage .env> --indd-url <url> --decision 1=<url> --decision 2=<url> [--swap] [--confirm]
//   node stage-run.mjs update    --env <stage .env> --bundle <zip> --expect-current <x.y.z> [--confirm]
//        upgrade (or roll forward) an existing registration: refuses unless the live version
//        equals --expect-current and the bundle's version is higher; verifies afterwards
//
// Inputs must be presigned GET URLs on storage the InDesign API accepts (AWS S3,
// Azure, Dropbox, AEM, GCP, Box, Frame.io). Without "outputs", results go to
// Adobe temporary storage (presigned, ~12–24 h) — saved to the local state dir.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const API = 'https://indesign.adobe.io'
const STATE = join(HERE, 'dist', '.state.json')
const BUNDLE = join(HERE, '..', 'dist', 'apply-color-decision.zip')

export const INDD = 'tcd-stage-test.indd'
export function measureBody(inddUrl) {
  return { assets: [{ source: { url: inddUrl }, destination: INDD }], params: { operation: 'measure', targetDocument: INDD } }
}
export function applyBody(inddUrl, decisions, swap = false) {
  const pages = Object.keys(decisions)
  const files = Object.fromEntries(pages.map((p) => [p, `processed-${p}.png`]))
  const map = swap ? Object.fromEntries(pages.map((p, i) => [p, files[pages[(i + 1) % pages.length]]])) : files
  return {
    assets: [{ source: { url: inddUrl }, destination: INDD }, ...pages.map((p) => ({ source: { url: decisions[p] }, destination: files[p] }))],
    params: { targetDocument: INDD, outputDocument: 'tcd-stage-test.colored.indd', decisionImages: map },
  }
}

const args = process.argv.slice(2)
const cmd = args[0] || 'plan'
const opt = (k) => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : undefined }
const many = (k) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : []))
const confirm = args.includes('--confirm')
const redactUrl = (u) => String(u).replace(/\?.*$/, '?…')

function readEnv(file) {
  if (!file || !existsSync(file)) throw new Error('--env <stage .env> is required (IMS_OAUTH_S2S_CLIENT_ID / _CLIENT_SECRET / _ORG_ID / _SCOPES)')
  const env = Object.fromEntries(readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
  const parse = (v) => { try { return JSON.parse(v) } catch (e) { return v } }
  const secret = parse(env.IMS_OAUTH_S2S_CLIENT_SECRET)
  const scopes = parse(env.IMS_OAUTH_S2S_SCOPES)
  return { clientId: env.IMS_OAUTH_S2S_CLIENT_ID, secret: Array.isArray(secret) ? secret[0] : secret, org: env.IMS_OAUTH_S2S_ORG_ID, scopes: Array.isArray(scopes) ? scopes.join(',') : scopes }
}
async function token(c) {
  const r = await fetch('https://ims-na1.adobelogin.com/ims/token/v3', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.secret, scope: c.scopes }) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`IMS token: HTTP ${r.status} ${j.error || ''} (secret rotated? update the Stage .env)`)
  return j.access_token
}
const headers = (c, t, json = true) => Object.assign({ Authorization: 'Bearer ' + t, 'x-api-key': c.clientId, 'x-gw-ims-org-id': c.org }, json ? { 'Content-Type': 'application/json' } : {})
const state = () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {})
const saveState = (s) => { mkdirSync(dirname(STATE), { recursive: true }); writeFileSync(STATE, JSON.stringify(s, null, 2)) }

async function poll(c, t, statusUrl) {
  for (let i = 0; i < 90; i++) {
    const r = await fetch(statusUrl, { headers: headers(c, t, false) })
    const j = await r.json()
    if (j.status === 'succeeded' || j.status === 'failed') return j
    await new Promise((res) => setTimeout(res, 4000))
  }
  throw new Error('status polling timed out')
}

async function execute(kind, body) {
  console.log(`${kind} request (URLs redacted):\n` + JSON.stringify(body, (k, v) => (k === 'url' ? redactUrl(v) : v), 2))
  const s = state()
  if (!s.url) { console.log('\nnot registered yet (run "register --confirm" after approval) — dry run only'); return }
  if (!confirm) { console.log(`\ndry run — add --confirm to POST ${s.url.replace(API, '')}`); return }
  const c = readEnv(opt('--env')); const t = await token(c)
  const r = await fetch(s.url, { method: 'POST', headers: headers(c, t), body: JSON.stringify(body) })
  const j = await r.json(); if (!r.ok) throw new Error(`${kind}: HTTP ${r.status} ${JSON.stringify(j).slice(0, 300)}`)
  console.log(`job ${j.jobId} submitted, polling…`)
  const st = await poll(c, t, j.statusUrl)
  const out = join(HERE, 'dist', `${kind}-${j.jobId}.status.json`)
  writeFileSync(out, JSON.stringify(st, null, 2)) // contains temporary presigned output URLs — local only
  console.log(`${kind}: ${st.status}${st.errors ? ' ' + JSON.stringify(st.errors).slice(0, 400) : ''} — full status (with output URLs) in ${out}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (cmd === 'plan') {
      console.log(readFileSync(join(HERE, 'STAGE-TEST.md'), 'utf8').split('## Steps')[1]?.split('\n## ')[0] || 'see STAGE-TEST.md')
    } else if (cmd === 'preflight') {
      const c = readEnv(opt('--env')); const t = await token(c)
      for (const p of ['/v3/app-versions', '/v3/scripts']) {
        const r = await fetch(API + p, { headers: headers(c, t, false) })
        const body = await r.text()
        console.log(`GET ${p}: HTTP ${r.status} ${body.replace(/"downloadurl":"[^"]*"/g, '"downloadurl":"<signed link redacted>"').slice(0, 900)}`)
      }
    } else if (cmd === 'register') {
      if (!existsSync(BUNDLE)) throw new Error('build the bundle first: node poc/indesign-apply/build.mjs')
      if (!confirm) { console.log(`dry run — would POST ${API}/v3/scripts with ${BUNDLE} (multipart "file"). Add --confirm after approval.`); process.exit(0) }
      const c = readEnv(opt('--env')); const t = await token(c)
      const form = new FormData(); form.append('file', new Blob([readFileSync(BUNDLE)], { type: 'application/zip' }), 'apply-color-decision.zip')
      const r = await fetch(API + '/v3/scripts', { method: 'POST', headers: headers(c, t, false), body: form })
      const j = await r.json(); if (!r.ok) throw new Error(`register: HTTP ${r.status} ${JSON.stringify(j).slice(0, 300)}`)
      saveState({ url: j.url, capability: j.capability, version: j.version, registeredAt: new Date().toISOString() })
      console.log(`registered ${j.capability} ${j.version} → ${j.url}`)
    } else if (cmd === 'update') {
      const zip = opt('--bundle'), expectCurrent = opt('--expect-current')
      if (!zip || !existsSync(zip) || !expectCurrent) throw new Error('--bundle <zip> and --expect-current <x.y.z> are required')
      const m = JSON.parse(execFileSync('unzip', ['-p', zip, 'manifest.json']).toString())
      const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false }
      const c = readEnv(opt('--env')); const t = await token(c)
      // GET /v3/scripts/{name} lists EVERY retained version (oldest first) — the live one is the highest
      const get = async () => { const r = await fetch(`${API}/v3/scripts/${m.name}`, { headers: headers(c, t, false) }); const j = await r.json(); if (!r.ok) throw new Error(`GET ${m.name}: HTTP ${r.status} ${JSON.stringify(j).slice(0, 200)}`); return j.scripts.reduce((x, y) => (newer(y.version, x.version) ? y : x)) }
      const before = await get()
      console.log(`live: ${before.scriptName} ${before.version} (${before.appVersionStrategy} ${before.majorAppVersion}.${before.minorAppVersion}) | bundle: ${m.name} ${m.version} (${m.host.appVersionStrategy} ${m.host.majorAppVersion}.${m.host.minorAppVersion})`)
      if (before.version !== expectCurrent) throw new Error(`live version is ${before.version}, expected ${expectCurrent} — nothing sent`)
      if (!newer(m.version, before.version)) throw new Error(`bundle version ${m.version} is not higher than ${before.version} — nothing sent`)
      if (!confirm) { console.log(`dry run — would POST ${API}/v3/scripts with ${zip}. Add --confirm after approval.`); process.exit(0) }
      const form = new FormData(); form.append('file', new Blob([readFileSync(zip)], { type: 'application/zip' }), 'bundle.zip')
      const r = await fetch(API + '/v3/scripts', { method: 'POST', headers: headers(c, t, false), body: form })
      const j = await r.json(); if (!r.ok) throw new Error(`update: HTTP ${r.status} ${JSON.stringify(j).slice(0, 300)}`)
      const after = await get()
      const log = { at: new Date().toISOString(), from: before.version, to: after.version, urlUnchanged: after.url === before.url, response: { capability: j.capability, version: j.version } }
      writeFileSync(join(HERE, 'dist', 'backup', `update-${before.version}-to-${after.version}.json`), JSON.stringify(log, null, 2))
      saveState({ url: after.url, capability: after.scriptName, version: after.version, registeredAt: after.createdDate })
      console.log(`updated ${before.version} → ${after.version} | execute URL unchanged: ${log.urlUnchanged}`)
      if (after.version !== m.version) throw new Error(`verification: live version is ${after.version}, expected ${m.version}`)
    } else if (cmd === 'measure') {
      const u = opt('--indd-url'); if (!u) throw new Error('--indd-url <presigned GET url of tcd-stage-test.indd> is required')
      await execute('measure', measureBody(u))
    } else if (cmd === 'apply') {
      const u = opt('--indd-url'); const d = Object.fromEntries(many('--decision').map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]))
      if (!u || !Object.keys(d).length) throw new Error('--indd-url <url> and --decision <page>=<url> (per page) are required')
      await execute(args.includes('--swap') ? 'apply-swapped' : 'apply', applyBody(u, d, args.includes('--swap')))
    } else throw new Error(`unknown command ${cmd}`)
  } catch (e) { console.error('error:', e.message); process.exit(1) }
}
