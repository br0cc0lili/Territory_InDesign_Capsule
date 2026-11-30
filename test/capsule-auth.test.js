/*
* Poster Batch Capsule sign-in — territory-capsule/auth-callback + territory-capsule/api.
* Mocked: no network, no real State, no real credentials, no paid calls.
*/
jest.mock('@adobe/aio-sdk', () => ({
  Core: { Logger: jest.fn(), AuthClient: { resolveCredentials: jest.fn(), generateAccessToken: jest.fn() } },
  Files: { init: jest.fn() },
  State: { init: jest.fn() }
}))

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const yaml = require('js-yaml')
const { Core, Files, State } = require('@adobe/aio-sdk')
const logger = { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() }
const api = require('../actions/capsule-auth/api.js')
const callback = require('../actions/capsule-auth/callback.js')
const { identify } = require('../actions/capsule-auth/identity.js')
const limits = require('../actions/capsule-auth/limits.js')
const { OPS } = require('../actions/capsule-auth/ops.js')
const W = require('../actions/capsule-auth/workflow-config.json')
const realSettings = require('../actions/capsule-auth/settings.js')

const ORG = 'TERRITORYORG0000000000000@AdobeOrg'
const SPA = 'capsule-spa-client'
const S = { ...realSettings, ORG_ID: ORG, SPA_CLIENT_ID: SPA, DEFAULT_LIMITS: { enabled: true, perUserDaily: 10, globalDaily: 20 } }
const NOW = 1795000000000
const CRED = { client_id: 's2s-client', client_secret: 'never-shown', org_id: ORG, scopes: ['firefly_api', 'ff_apis'] }

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
function token (over = {}) {
  const c = { type: 'access_token', client_id: SPA, user_id: 'USER1@AdobeID', created_at: String(NOW - 3600e3), expires_in: '86400000', ...over }
  return `${b64({ alg: 'RS256' })}.${b64(c)}.c2ln`
}
const headers = (tok = token(), org = ORG) => ({ authorization: `Bearer ${tok}`, 'x-gw-ims-org-id': org })

function fakeState () {
  const m = new Map(); const puts = []
  return {
    m,
    puts,
    async get (k) { return m.has(k) ? { value: m.get(k) } : undefined },
    async put (k, v, o = {}) { puts.push([k, o]); if (o.ifNotExists && m.has(k)) return null; if (o.ifExists && !m.has(k)) return null; m.set(k, v); return k },
    async delete (k) { return m.delete(k) ? k : null }
  }
}

beforeEach(() => { Core.Logger.mockReturnValue(logger); jest.clearAllMocks(); Core.Logger.mockReturnValue(logger) })

describe('identity (after Adobe\'s validator)', () => {
  test('refuses everything while the SPA client id is not configured', () => {
    expect(identify({ __ow_headers: headers() }, { ...S, SPA_CLIENT_ID: '' }, NOW)).toMatchObject({ status: 503 })
  })
  test('no / malformed Authorization → 401', () => {
    expect(identify({}, S, NOW).status).toBe(401)
    expect(identify({ __ow_headers: { authorization: 'Basic x', 'x-gw-ims-org-id': ORG } }, S, NOW).status).toBe(401)
  })
  test('org other than Territory → 403 (even if the user belongs to it)', () => {
    expect(identify({ __ow_headers: headers(token(), 'OTHER@AdobeOrg') }, S, NOW).status).toBe(403)
  })
  test('token of another Adobe app (e.g. aio CLI) or not an access token → 403', () => {
    expect(identify({ __ow_headers: headers(token({ client_id: 'aio-cli-console-auth' })) }, S, NOW).status).toBe(403)
    expect(identify({ __ow_headers: headers(token({ type: 'id_token' })) }, S, NOW).status).toBe(403)
  })
  test('expired → 401', () => {
    expect(identify({ __ow_headers: headers(token({ created_at: String(NOW - 90000e3) })) }, S, NOW).status).toBe(401)
  })
  test('valid → stable, non-reversible user key; no user list involved', () => {
    const a = identify({ __ow_headers: headers() }, S, NOW)
    const b = identify({ __ow_headers: headers(token({ user_id: 'USER2@AdobeID' })) }, S, NOW)
    expect(a.userKey).toMatch(/^[0-9a-f]{32}$/)
    expect(a.userKey).toBe(identify({ __ow_headers: headers() }, S, NOW).userKey)
    expect(a.userKey).not.toBe(b.userKey)
    expect(a.userKey).not.toContain('USER1')
  })
})

describe('api gateway', () => {
  const call = (params, deps) => api.main({ __ow_headers: headers(), __ims_oauth_s2s: CRED, ...params }, { settings: S, now: NOW, ...deps })
  const okRun = () => jest.fn(async () => ({ statusCode: 200, body: { ok: true } }))

  test('rejected identity never reaches State or the action', async () => {
    const state = fakeState(); const run = okRun()
    const r = await api.main({ __ow_headers: headers(token({ client_id: 'other' })), action: 'expand-image' }, { settings: S, now: NOW, state, run: () => run })
    expect(r.statusCode).toBe(403)
    expect(run).not.toHaveBeenCalled()
    expect(state.puts).toHaveLength(0)
  })

  test('unknown action → 400', async () => {
    expect((await call({ action: 'generate-asset' }, { state: fakeState() })).statusCode).toBe(400)
  })

  test('whoami: masked identity + usage + serverReady, no secrets', async () => {
    const r = await call({ action: 'whoami' }, { state: fakeState() })
    expect(r.statusCode).toBe(200)
    expect(r.body).toMatchObject({ signedIn: true, enabled: true, usedToday: 0, perUserDaily: 10, serverReady: true })
    expect(JSON.stringify(r.body)).not.toMatch(/never-shown|s2s-client|USER1/)
    const foreign = await call({ action: 'whoami', __ims_oauth_s2s: { ...CRED, org_id: 'X@AdobeOrg' } }, { state: fakeState() })
    expect(foreign.body.serverReady).toBe(false)
  })

  test('kill switch in State stops every action before the call', async () => {
    const state = fakeState(); state.m.set('capsule-cfg', JSON.stringify({ enabled: false })); const run = okRun()
    for (const action of ['expand-status', 'capsule-detect']) {
      const r = await call({ action, input: { storagePaths: ['a'] } }, { state, run: () => run })
      expect(r.statusCode).toBe(503)
    }
    expect(run).not.toHaveBeenCalled()
  })

  test('per-user limit is checked BEFORE the paid call; nothing is counted on refusal', async () => {
    const state = fakeState(); state.m.set('capsule-cfg', JSON.stringify({ perUserDaily: 2 })); const run = okRun()
    const r = await call({ action: 'capsule-detect', input: { storagePaths: ['a', 'b', 'c'] } }, { state, run: () => run })
    expect(r.statusCode).toBe(429)
    expect(r.body.error).toMatch(/daily limit/)
    expect(run).not.toHaveBeenCalled()
    expect(state.puts).toHaveLength(0)
  })

  test('global limit is checked before the paid call', async () => {
    const state = fakeState(); state.m.set(limits.globalKeyName(NOW), '19'); const run = okRun()
    const r = await call({ action: 'subject-mask', input: {} }, { state, run: () => run })
    expect(r.statusCode).toBe(200)
    const r2 = await call({ action: 'subject-mask', input: {} }, { state, run: () => run })
    expect(r2.statusCode).toBe(429)
    expect(r2.body.error).toMatch(/team/)
    expect(run).toHaveBeenCalledTimes(1)
  })

  test('units: counted on success, refunded when the action rejects (4xx), kept on 5xx', async () => {
    const state = fakeState()
    const uk = identify({ __ow_headers: headers() }, S, NOW).userKey
    const used = () => Number(state.m.get(limits.userKeyName(uk, NOW)) || 0)
    await call({ action: 'capsule-place', input: { runs: [1, 2, 3] } }, { state, run: () => okRun() })
    expect(used()).toBe(3)
    await call({ action: 'capsule-place', input: { runs: [1, 2] } }, { state, run: () => async () => ({ error: { statusCode: 400, body: { error: 'bad' } } }) })
    expect(used()).toBe(3)
    await call({ action: 'expand-image', input: {} }, { state, run: () => async () => ({ error: { statusCode: 502, body: { error: 'upstream' } } }) })
    expect(used()).toBe(4)
    await call({ action: 'expand-status', input: { jobId: 'x' } }, { state, run: () => okRun() })
    expect(used()).toBe(4) // status polling is free
  })

  test('State unavailable → 503, fail closed', async () => {
    const run = okRun()
    const broken = { get: async () => { throw new Error('down') }, put: async () => { throw new Error('down') } }
    expect((await call({ action: 'expand-image' }, { state: broken, run: () => run })).statusCode).toBe(503)
    expect(run).not.toHaveBeenCalled()
  })

  test('missing or foreign workspace credential → 503 before anything is counted', async () => {
    const state = fakeState(); const run = okRun()
    expect((await call({ action: 'expand-image', __ims_oauth_s2s: undefined }, { state, run: () => run })).statusCode).toBe(503)
    expect((await call({ action: 'expand-image', __ims_oauth_s2s: { ...CRED, org_id: 'ATTACKER@AdobeOrg' } }, { state, run: () => run })).statusCode).toBe(503)
    expect(run).not.toHaveBeenCalled()
    expect(state.puts).toHaveLength(0)
  })

  test('parameter overrides cannot reach the existing action', async () => {
    const run = jest.fn(async () => ({ statusCode: 200, body: {} }))
    const evil = {
      CAPSULE_WORKFLOW_ID: 'evil-wf', PLUGIN_SHARED_KEY: 'guess', LOG_LEVEL: 'debug', client_id: 'x', clientSecret: 'y', org_id: 'z', __ims_env: 'stage', storagePaths: ['top-level-ignored']
    }
    await call({ action: 'capsule-detect', ...evil, input: { storagePaths: ['p1'], CAPSULE_WORKFLOW_ID: 'evil2', __ims_oauth_s2s: { x: 1 }, __ow_headers: { 'x-plugin-key': 'k' }, PLUGIN_SHARED_KEY: 'k', clientId: 'c' } }, { state: fakeState(), run: () => run })
    const p = run.mock.calls[0][0]
    expect(Object.keys(p).sort()).toEqual(['LOG_LEVEL', ...Object.keys(W.capsuleDetect), 'PLUGIN_SHARED_KEY', '__ims_oauth_s2s', '__ow_headers', '__ow_method', 'storagePaths'].sort())
    expect(p).toMatchObject({ ...W.capsuleDetect, LOG_LEVEL: 'info', storagePaths: ['p1'] })
    expect(p.__ims_oauth_s2s).toBe(CRED)
    expect(p.PLUGIN_SHARED_KEY).toMatch(/^[0-9a-f]{64}$/)
    expect(p.__ow_headers).toEqual({ 'x-plugin-key': p.PLUGIN_SHARED_KEY })
    await call({ action: 'capsule-detect', input: { storagePaths: ['p1'] } }, { state: fakeState(), run: () => run })
    expect(run.mock.calls[1][0].PLUGIN_SHARED_KEY).not.toBe(p.PLUGIN_SHARED_KEY)
  })

  test('free actions get no credential', async () => {
    const run = jest.fn(async () => ({ statusCode: 200, body: {} }))
    await call({ action: 'get-upload-url', input: { planId: 'EXT_00000000', contentType: 'image/png' } }, { state: fakeState(), run: () => run })
    expect(run.mock.calls[0][0].__ims_oauth_s2s).toBeUndefined()
  })

  test('the REAL existing capsule-detect runs unchanged behind the gateway (its key check passes)', async () => {
    Files.init.mockResolvedValue({ list: jest.fn(async () => []) })
    const state = fakeState()
    const r = await call({ action: 'capsule-detect', input: { storagePaths: [`subject/uploads/SUB_aaaa00000000-${Date.now() - 60000}.png`] } }, { state })
    expect(r.error.statusCode).toBe(404) // got past checkPluginKey (would be 401) and found no upload
    expect(r.error.body.error).toMatch(/upload not found/)
    const uk = identify({ __ow_headers: headers() }, S, NOW).userKey
    expect(Number(state.m.get(limits.userKeyName(uk, NOW)))).toBe(0) // 4xx → refunded
  })

  test('too large a request is refused before counting', async () => {
    const state = fakeState()
    const r = await call({ action: 'capsule-detect', input: { storagePaths: new Array(S.MAX_UNITS_PER_CALL + 1).fill('p') } }, { state })
    expect(r.statusCode).toBe(400)
    expect(state.puts).toHaveLength(0)
  })
})

describe('op table and configuration', () => {
  test('every op runs an existing action main and accepts no protected field names', () => {
    for (const [name, op] of Object.entries(OPS)) {
      expect(typeof op.run()).toBe('function')
      for (const f of op.fields) expect(f).not.toMatch(/^(__|[A-Z])/)
      expect(name).not.toBe('whoami')
    }
  })
  test('paid ops are exactly the generation starters', () => {
    expect(Object.keys(OPS).filter((n) => OPS[n].units).sort()).toEqual(['capsule-detect', 'capsule-place', 'expand-image', 'extension-expand-image', 'subject-mask'])
  })
  test('extension units = workflow runs (tiles)', () => {
    const w = (sw, sh, side) => ({ source: { width: sw, height: sh }, size: { width: sw + 2 * side, height: sh }, inset: { top: 0, right: side, bottom: 0, left: side } })
    expect(OPS['extension-expand-image'].units({ working: w(1000, 800, 200) })).toBe(1)
    expect(OPS['extension-expand-image'].units({ working: w(3000, 2000, 2500) })).toBe(3)
    expect(OPS['extension-expand-image'].units({ working: null })).toBe(1)
  })
  const manifest = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'app.config.yaml'), 'utf8')).application.runtimeManifest.packages
  test('workflow-config.json = the values the existing actions are deployed with', () => {
    const pick = (o, re) => Object.fromEntries(Object.entries(o).filter(([k]) => re.test(k)))
    expect(W.capsuleDetect).toEqual(pick(manifest['territory-app'].actions['capsule-detect'].inputs, /^CAPSULE_/))
    expect(W.capsuleDetect).toEqual(pick(manifest['territory-app'].actions['capsule-detect-status'].inputs, /^CAPSULE_/))
    expect(W.capsulePlace).toEqual(pick(manifest['territory-app'].actions['capsule-place'].inputs, /^PLACEMENT_/))
    expect(W.capsulePlace).toEqual(pick(manifest['territory-app'].actions['capsule-place-status'].inputs, /^PLACEMENT_/))
    expect(W.extension).toEqual(pick(manifest['territory-app-extension'].actions['expand-image'].inputs, /^EXTENSION_/))
    expect(W.extension).toEqual(pick(manifest['territory-app-extension'].actions['expand-status'].inputs, /^EXTENSION_/))
  })
  test('territory-capsule package: no inputs (no shared key, no IDs), Adobe auth on api only', () => {
    const p = manifest['territory-capsule'].actions
    expect(Object.keys(p).sort()).toEqual(['api', 'auth-callback'])
    expect(p.api.inputs).toBeUndefined()
    expect(p['auth-callback'].inputs).toBeUndefined()
    expect(p.api.annotations).toEqual({ 'require-adobe-auth': true, 'include-ims-credentials': true })
    expect(p['auth-callback'].annotations).toEqual({ 'require-adobe-auth': false, final: true })
    expect(fs.readFileSync(path.join(__dirname, '..', 'actions', 'capsule-auth', 'settings.js'), 'utf8')).not.toMatch(/SHARED_KEY|secret:/i)
  })
})

describe('auth-callback', () => {
  const rnd = () => crypto.randomBytes(32).toString('base64url')
  const sha = (s) => crypto.createHash('sha256').update(s).digest('base64url')
  const cb = (params, state) => callback.main(params, { settings: S, state })
  function attempt () { const st = rnd(); const secret = rnd(); return { st, secret, id: sha(st), pollHash: sha(secret) } }

  test('full flow: start → Adobe redirect → clean redirect → one pickup by the session holder', async () => {
    const state = fakeState(); const a = attempt()
    expect((await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)).statusCode).toBe(201)
    expect(state.puts[0][1]).toMatchObject({ ttl: 600, ifNotExists: true })
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret }, state)).body.status).toBe('pending')

    const g = await cb({ __ow_method: 'get', code: 'eyJ.code-123', state: a.st }, state)
    expect(g.statusCode).toBe(303)
    expect(g.headers.Location).toBe('auth-callback?result=ok')
    expect(JSON.stringify(g)).not.toContain('code-123')
    expect(state.puts[state.puts.length - 1][1]).toMatchObject({ ttl: 300, ifExists: true })

    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: rnd() }, state)).statusCode).toBe(403)
    const p = await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret }, state)
    expect(p.body).toEqual({ status: 'done', code: 'eyJ.code-123' })
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret }, state)).statusCode).toBe(404) // single use
    expect((await cb({ __ow_method: 'get', code: 'other', state: a.st }, state)).headers.Location).toMatch(/expired/)
  })

  test('callbacks for unknown attempts are not stored (no arbitrary writes)', async () => {
    const state = fakeState()
    const g = await cb({ __ow_method: 'get', code: 'abc', state: rnd() }, state)
    expect(g.headers.Location).toMatch(/expired/)
    expect(state.m.size).toBe(0)
  })

  test('a second redirect cannot replace the first code', async () => {
    const state = fakeState(); const a = attempt()
    await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)
    await cb({ __ow_method: 'get', code: 'first', state: a.st }, state)
    expect((await cb({ __ow_method: 'get', code: 'second', state: a.st }, state)).headers.Location).toMatch(/used/)
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret }, state)).body.code).toBe('first')
  })

  test('start cannot overwrite an existing attempt (pollHash hijack)', async () => {
    const state = fakeState(); const a = attempt()
    await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)
    expect((await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: sha(rnd()) }, state)).statusCode).toBe(409)
  })

  test('cancel / IMS error reaches the plugin; odd error text is normalised', async () => {
    const state = fakeState(); const a = attempt(); const b = attempt()
    await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)
    await cb({ __ow_method: 'post', action: 'start', id: b.id, pollHash: b.pollHash }, state)
    expect((await cb({ __ow_method: 'get', error: 'access_denied', state: a.st }, state)).headers.Location).toMatch(/cancelled/)
    await cb({ __ow_method: 'get', error: '<script>', state: b.st }, state)
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret }, state)).body).toEqual({ status: 'error', error: 'access_denied' })
    expect((await cb({ __ow_method: 'post', action: 'poll', id: b.id, pollSecret: b.secret }, state)).body.error).toBe('sign_in_failed')
  })

  test('input validation', async () => {
    const state = fakeState(); const a = attempt()
    expect((await cb({ __ow_method: 'post', action: 'start', id: 'short', pollHash: a.pollHash }, state)).statusCode).toBe(400)
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: 'x' }, state)).statusCode).toBe(400)
    expect((await cb({ __ow_method: 'post', action: 'nope' }, state)).statusCode).toBe(400)
    await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)
    expect((await cb({ __ow_method: 'get', code: 'has space', state: a.st }, state)).headers.Location).toMatch(/expired/)
  })

  test('result pages: fixed text only, nothing external, no referrer, not cached', async () => {
    const r = await cb({ __ow_method: 'get', result: '<script>alert(1)</script>' }, fakeState())
    expect(r.statusCode).toBe(200)
    expect(r.body).not.toContain('<script')
    expect(r.headers).toMatchObject({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    expect(r.headers['Content-Security-Policy']).toMatch(/default-src 'none'/)
    expect(r.body).not.toMatch(/https?:\/\//)
    expect((await cb({ __ow_method: 'get', result: 'ok' }, fakeState())).body).toMatch(/return to InDesign/)
  })

  test('State unavailable → no crash, nothing exposed', async () => {
    State.init.mockRejectedValueOnce(new Error('down'))
    expect((await callback.main({ __ow_method: 'post', action: 'poll' }, { settings: S })).statusCode).toBe(503)
    const broken = { get: async () => { throw new Error('down') }, put: async () => { throw new Error('down') } }
    expect((await cb({ __ow_method: 'get', code: 'c', state: 'x' }, broken)).statusCode).toBe(200)
  })
})
