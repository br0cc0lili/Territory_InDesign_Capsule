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
const imsv = require('../actions/capsule-auth/imsverify.js')
const allowlist = require('../actions/capsule-auth/allowlist.js')
const users = require('../scripts/capsule-users.js')
const { OPS } = require('../actions/capsule-auth/ops.js')
const W = require('../actions/capsule-auth/workflow-config.json')
const realSettings = require('../actions/capsule-auth/settings.js')

const ORG = 'TERRITORYORG0000000000000@AdobeOrg'
const SPA = 'capsule-spa-client'
const S = { ...realSettings, ORG_ID: ORG, SPA_CLIENT_ID: SPA }
const NOW = 1795000000000
const CRED = { client_id: 's2s-client', client_secret: 'never-shown', org_id: ORG, scopes: ['firefly_api', 'ff_apis'] }

// A fake Adobe IMS: RS256 key pair published as a JWKS, a userinfo endpoint, a revocation list.
const USER1 = 'AAAA1111BBBB2222CCCC3333@AdobeID'
const KID = 'ims_na1-key-at-1'
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
function sign (header, claims, key = privateKey) {
  const data = `${b64(header)}.${b64(claims)}`
  return `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')}`
}
function token (over = {}, hdr = {}) {
  const c = { type: 'access_token', as: 'ims-na1', client_id: SPA, user_id: USER1, scope: 'openid,AdobeID', created_at: String(NOW - 3600e3), expires_in: '86400000', ...over }
  return sign({ alg: 'RS256', kid: KID, x5u: `${KID}.cer`, ...hdr }, c)
}
const headers = (tok = token(), org = ORG) => ({ authorization: `Bearer ${tok}`, 'x-gw-ims-org-id': org })
const ims = { revoked: new Set(), calls: [], jwks: [JWK], down: false, userinfoSub: null }
async function imsFetch (url, init = {}) {
  ims.calls.push(String(url).replace(/\?.*$/, ''))
  if (ims.down) throw new Error('network')
  const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
  if (url === S.IMS_JWKS_URL) return res(200, { keys: ims.jwks })
  if (String(url).startsWith(S.IMS_HOST + '/ims/userinfo/v2')) {
    const t = String((init.headers || {}).Authorization || '').replace(/^Bearer /, '')
    if (ims.revoked.has(t)) return res(401, { error: 'invalid_token' })
    const claims = JSON.parse(Buffer.from(t.split('.')[1], 'base64url'))
    return res(200, { sub: ims.userinfoSub || claims.user_id })
  }
  throw new Error('unexpected fetch ' + url)
}
const allowKey = (userId) => `capsule-user.${crypto.createHash('sha256').update(userId).digest('hex')}`

function fakeState (opts = {}) {
  const m = new Map(); const puts = []
  if (opts.allow !== false) m.set(allowKey(USER1), JSON.stringify({ userId: USER1, label: 'Test Designer', enabled: true }))
  return {
    m,
    puts,
    async get (k) { return m.has(k) ? { value: m.get(k) } : undefined },
    async put (k, v, o = {}) { puts.push([k, o]); if (o.ifNotExists && m.has(k)) return null; if (o.ifExists && !m.has(k)) return null; m.set(k, v); return k },
    async delete (k) { return m.delete(k) ? k : null },
    async * list ({ match } = {}) { const re = new RegExp('^' + String(match || '*').replace(/[.]/g, '\\.').replace(/\*/g, '.*') + '$'); yield { keys: [...m.keys()].filter((k) => re.test(k)) } }
  }
}

beforeEach(() => {
  Core.Logger.mockReturnValue(logger); jest.clearAllMocks(); Core.Logger.mockReturnValue(logger)
  ims.revoked.clear(); ims.calls.length = 0; ims.jwks = [JWK]; ims.down = false; ims.userinfoSub = null
  ims._ = ims._ || null
  require('../actions/capsule-auth/imsverify.js')._cache.tokens.clear()
  Object.assign(require('../actions/capsule-auth/imsverify.js')._cache, { jwks: null, jwksAt: 0, lastRefetch: 0 })
})

describe('IMS token verification (replaces Adobe\'s require-adobe-auth validator)', () => {
  const v = (tok, extra = {}) => imsv.verifyImsToken(tok, S, { fetch: imsFetch, now: NOW, ...extra })
  test('valid token: verified user id + stable sha256 key; signature checked against the published JWKS', async () => {
    const r = await v(token())
    expect(r).toMatchObject({ userId: USER1 })
    expect(r.userKey).toMatch(/^[0-9a-f]{64}$/)
    expect(ims.calls).toEqual([S.IMS_JWKS_URL, S.IMS_HOST + '/ims/userinfo/v2'])
  })
  test('refuses everything while the SPA client id is not configured', async () => {
    expect((await imsv.verifyImsToken(token(), { ...S, SPA_CLIENT_ID: '' }, { fetch: imsFetch, now: NOW })).status).toBe(503)
  })
  test('tampered payload or signature → 401', async () => {
    const t = token(); const [h, p, sg] = t.split('.')
    const forgedClaims = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), user_id: 'ZZZZ9999YYYY8888XXXX7777@AdobeID' })).toString('base64url')
    expect((await v(`${h}.${forgedClaims}.${sg}`)).status).toBe(401)
    expect((await v(`${h}.${p}.${sg.slice(0, -4)}AAAA`)).status).toBe(401)
  })
  test('token signed with an attacker key under the same kid → 401', async () => {
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    const c = JSON.parse(Buffer.from(token().split('.')[1], 'base64url'))
    expect((await v(sign({ alg: 'RS256', kid: KID }, c, other))).status).toBe(401)
  })
  test('alg none / HS256 / RS512 are refused', async () => {
    const c = JSON.parse(Buffer.from(token().split('.')[1], 'base64url'))
    expect((await v(`${b64({ alg: 'none', kid: KID })}.${b64(c)}.`)).status).toBe(401)
    const hs = `${b64({ alg: 'HS256', kid: KID })}.${b64(c)}`
    expect((await v(`${hs}.${crypto.createHmac('sha256', JSON.stringify(JWK)).update(hs).digest('base64url')}`)).status).toBe(401)
    expect((await v(sign({ alg: 'RS512', kid: KID }, c))).status).toBe(401)
  })
  test('only the access-token key family is accepted (an id-token key from the same JWKS is not)', async () => {
    ims.jwks = [JWK, { ...JWK, kid: 'ims_na1-key-1' }]
    const c = JSON.parse(Buffer.from(token().split('.')[1], 'base64url'))
    expect((await v(sign({ alg: 'RS256', kid: 'ims_na1-key-1' }, c))).status).toBe(401)
  })
  test('x5u / jku in the header are never followed; unknown kid → one JWKS refresh, then refused', async () => {
    const c = JSON.parse(Buffer.from(token().split('.')[1], 'base64url'))
    expect((await v(sign({ alg: 'RS256', kid: 'ims_na1-key-at-9', x5u: 'https://evil.example/k.cer', jku: 'https://evil.example/jwks' }, c))).status).toBe(401)
    expect(ims.calls.every((u) => u === S.IMS_JWKS_URL)).toBe(true)
    expect(ims.calls.length).toBe(1) // keys just loaded: no immediate extra fetch
    await v(sign({ alg: 'RS256', kid: 'ims_na1-key-at-8' }, c))
    expect(ims.calls.length).toBe(1) // unknown kids cannot force JWKS fetches (DoS guard)
    // Adobe rotates keys: a NEW kid is picked up once the refresh interval has passed
    ims.jwks = [JWK, { ...JWK, kid: 'ims_na1-key-at-2' }]
    const later = NOW + (S.JWKS_REFETCH_MIN_S + 1) * 1000
    const rotated = sign({ alg: 'RS256', kid: 'ims_na1-key-at-2' }, { ...c, created_at: String(later - 3600e3) })
    expect((await v(rotated, { now: later })).userId).toBe(USER1)
    expect(ims.calls.filter((u) => u === S.IMS_JWKS_URL).length).toBe(2)
  })
  test('claims: issuer cluster, token type, audience (our client id), lifetime, scope, user id', async () => {
    expect((await v(token({ as: 'ims-eu1' }))).status).toBe(401)
    expect((await v(token({ type: 'id_token' }))).status).toBe(401)
    expect((await v(token({ client_id: 'aio-cli-console-auth' }))).status).toBe(403)
    expect((await v(token({ created_at: String(NOW - 90000e3) }))).status).toBe(401)
    expect((await v(token({ created_at: String(NOW + 3600e3) }))).status).toBe(401)
    expect((await v(token({ expires_in: String(30 * 86400e3) }))).status).toBe(401)
    expect((await v(token({ scope: 'AdobeID' }))).status).toBe(401)
    expect((await v(token({ user_id: 'x@y' }))).status).toBe(401)
  })
  test('online IMS check: revoked / subject mismatch → 401; IMS or JWKS unreachable → 503 (fail closed)', async () => {
    const t = token(); ims.revoked.add(t)
    expect((await v(t)).status).toBe(401)
    ims.userinfoSub = 'ZZZZ9999YYYY8888XXXX7777@AdobeID'
    expect((await v(token({ sid: 'x' }))).status).toBe(401)
    ims.userinfoSub = null; ims.down = true
    expect((await v(token({ sid: 'y' }))).status).toBe(503)
  })
  test('IMS confirmation cached per token for USERINFO_CACHE_S, then re-checked', async () => {
    const t = token()
    await v(t); await v(t)
    expect(ims.calls.filter((u) => u.endsWith('/userinfo/v2')).length).toBe(1)
    ims.revoked.add(t)
    expect((await v(t, { now: NOW + (S.USERINFO_CACHE_S + 1) * 1000 })).status).toBe(401)
  })
})

describe('access list (allowlist)', () => {
  const call = (params, deps) => api.main({ __ow_headers: headers(), __ims_oauth_s2s: CRED, __ims_env: 'prod', ...params }, { settings: S, now: NOW, fetch: imsFetch, ...deps })
  const okRun = () => jest.fn(async () => ({ statusCode: 200, body: { ok: true } }))
  test('default deny: a verified Adobe user not on the list gets 403 with their Capsule ID; nothing runs', async () => {
    const run = okRun()
    for (const action of ['whoami', 'capsule-detect']) {
      const r = await call({ action, input: { storagePaths: ['a'] } }, { state: fakeState({ allow: false }), run: () => run })
      expect(r.statusCode).toBe(403)
      expect(r.body).toMatchObject({ notAllowed: true, userId: USER1 })
    }
    expect(run).not.toHaveBeenCalled()
  })
  test('disabled entry → 403; corrupt entry or unreadable State → 503 (fail closed)', async () => {
    const st = fakeState(); st.m.set(allowKey(USER1), JSON.stringify({ userId: USER1, enabled: false }))
    expect((await call({ action: 'whoami' }, { state: st })).statusCode).toBe(403)
    st.m.set(allowKey(USER1), '{broken')
    expect((await call({ action: 'whoami' }, { state: st })).statusCode).toBe(503)
    State.init.mockRejectedValueOnce(new Error('down'))
    const r = await call({ action: 'capsule-detect-status', input: { jobId: 'J' } }, { state: undefined, run: () => okRun() })
    expect(r.statusCode).toBe(503)
    expect(r.body.error).toMatch(/access list/)
  })
  test('removal takes effect on the very next request (no cache), even with a cached IMS check', async () => {
    const st = fakeState(); const run = okRun()
    expect((await call({ action: 'capsule-detect', input: { storagePaths: ['a'] } }, { state: st, run: () => run })).statusCode).toBe(200)
    await allowlist.remove(st, USER1, 'admin')
    expect((await call({ action: 'capsule-detect', input: { storagePaths: ['a'] } }, { state: st, run: () => run })).statusCode).toBe(403)
    expect(run).toHaveBeenCalledTimes(1)
  })
  test('no administrative web route: the gateway exposes no user/allow/admin action, and writes nothing to the list', async () => {
    expect(Object.keys(OPS).some((n) => /user|allow|admin|audit/i.test(n))).toBe(false)
    const st = fakeState()
    for (const action of ['add', 'remove', 'capsule-users', 'allowlist']) expect((await call({ action, input: { userId: USER1 } }, { state: st })).statusCode).toBe(400)
    expect(st.puts.filter(([k]) => /^capsule-(user|audit)\./.test(k))).toHaveLength(0)
    const manifest = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'app.config.yaml'), 'utf8')).application.runtimeManifest.packages['territory-capsule'].actions
    expect(Object.keys(manifest).sort()).toEqual(['api', 'auth-callback'])
  })
  test('admin CLI: add / check / list / remove / audit; bad ids refused; audit holds no ids in clear', async () => {
    const st = fakeState({ allow: false }); const out = []; const print = (l) => out.push(l)
    expect(await users.run(['add', 'not-an-id', '--label', 'X'], st, print).catch((e) => e.message)).toMatch(/not an Adobe user id/)
    expect(await users.run(['add', USER1], st, print)).toBe(2) // label required
    expect(await users.run(['add', USER1, '--label', 'Jane <script>Designer', '--by', 'Admin'], st, print)).toBe(0)
    expect(await allowlist.check(st, allowlist.userKeyOf(USER1))).toBe('allowed')
    await users.run(['list'], st, print)
    expect(out.join('\n')).toMatch(/1 user\(s\)[\s\S]*allowed {2}Jane scriptDesigner/)
    expect(out.join('\n')).not.toMatch(/<script>/)
    await users.run(['remove', USER1, '--by', 'Admin'], st, print)
    expect(await allowlist.check(st, allowlist.userKeyOf(USER1))).toBe('denied')
    out.length = 0; await users.run(['audit'], st, print)
    expect(out.length).toBe(2)
    const auditVals = [...st.m.entries()].filter(([k]) => k.startsWith('capsule-audit.')).map(([, v]) => v).join(' ')
    expect(auditVals).not.toContain(USER1)
    expect(auditVals).toMatch(/"op":"add"/)
    expect(auditVals).toMatch(/"op":"remove"/)
  })
})

describe('api gateway', () => {
  const call = (params, deps) => api.main({ __ow_headers: headers(), __ims_oauth_s2s: CRED, __ims_env: 'prod', ...params }, { settings: S, now: NOW, fetch: imsFetch, ...deps })
  const okRun = () => jest.fn(async () => ({ statusCode: 200, body: { ok: true } }))

  test('rejected identity never reaches State or the action', async () => {
    const state = fakeState(); const run = okRun()
    const r = await api.main({ __ow_headers: headers(token({ client_id: 'other' })), action: 'capsule-detect' }, { settings: S, now: NOW, fetch: imsFetch, state, run: () => run })
    expect(r.statusCode).toBe(403)
    expect(run).not.toHaveBeenCalled()
  })

  test('unknown or removed action → 400 (only what the plugin uses is exposed)', async () => {
    for (const action of ['generate-asset', 'expand-image', 'subject-mask', 'firefly-auth-check', 'workflow-image-url', '__proto__', 'constructor']) {
      expect((await call({ action }, { state: fakeState() })).statusCode).toBe(400)
    }
  })

  test('whoami: masked identity + serverReady, no secrets', async () => {
    const r = await call({ action: 'whoami' }, { state: fakeState() })
    expect(r.statusCode).toBe(200)
    expect(r.body).toMatchObject({ signedIn: true, enabled: true, serverReady: true })
    expect(JSON.stringify(r.body)).not.toMatch(/never-shown|s2s-client|AAAA1111/)
    expect((await call({ action: 'whoami', __ims_oauth_s2s: { ...CRED, org_id: 'X@AdobeOrg' } }, { state: fakeState() })).body.serverReady).toBe(false)
  })

  describe('kill switch (fail-closed)', () => {
    const ALL = Object.keys(OPS)
    const READ_ONLY = ['capsule-detect-status', 'capsule-place-status']
    const withValue = (v) => { const st = fakeState(); if (v !== undefined) st.m.set('capsule-cfg', v); return st }
    const runAll = async (state) => {
      const run = okRun(); const out = {}
      for (const action of ALL) out[action] = await call({ action, input: { storagePaths: ['a'], runs: [1], jobId: 'J' } }, { state, run: () => run })
      return { out, run }
    }

    test('normal operation: key never set, {"enabled":true} or {} → every action runs', async () => {
      for (const v of [undefined, '{"enabled":true}', '{}']) {
        const { out, run } = await runAll(withValue(v))
        for (const action of ALL) expect(out[action].statusCode).toBe(200)
        expect(run).toHaveBeenCalledTimes(ALL.length)
        expect((await call({ action: 'whoami' }, { state: withValue(v) })).body.enabled).toBe(true)
      }
    })

    test('disabled: {"enabled":false} → every action refused with 503, nothing runs; whoami reports it', async () => {
      const { out, run } = await runAll(withValue('{"enabled":false}'))
      for (const action of ALL) {
        expect(out[action].statusCode).toBe(503)
        expect(out[action].body.error).toMatch(/paused by the administrator/)
      }
      expect(run).not.toHaveBeenCalled()
      const w = await call({ action: 'whoami' }, { state: withValue('{"enabled":false}') })
      expect(w.statusCode).toBe(200)
      expect(w.body.enabled).toBe(false)
    })

    const unverifiable = {
      'value not JSON': () => withValue('not json'),
      'value is an array': () => withValue('[]'),
      'value is null': () => withValue('null'),
      'enabled is a string': () => withValue('{"enabled":"false"}'),
      'enabled is a number': () => withValue('{"enabled":0}')
    }
    for (const [label, make] of Object.entries(unverifiable)) {
      test(`cannot be verified (${label}) → 503 for anything that can start work; read-only status still answers`, async () => {
        const run = okRun()
        const got = {}; const want = {}
        for (const action of ALL) {
          const state = make()
          const r = await call({ action, input: { storagePaths: ['a'], runs: [1], jobId: 'J' } }, { state, run: () => run })
          got[action] = r.statusCode === 503 ? `503 ${/pause switch can't be checked right now — nothing was started/.test(r.body.error)}` : String(r.statusCode)
          want[action] = READ_ONLY.includes(action) ? '200' : '503 true'
        }
        expect(got).toEqual(want)
        expect(run).toHaveBeenCalledTimes(READ_ONLY.length)
        expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/kill switch could not be verified/))
      })
    }

    test('State store unreachable → EVERYTHING refused (the access list cannot be checked), incl. result polls', async () => {
      const run = okRun()
      for (const make of [() => { State.init.mockRejectedValueOnce(new Error('down')); return undefined }, () => ({ get: async () => { throw new Error('timeout') } })]) {
        for (const action of ALL.concat(['whoami'])) {
          const r = await call({ action, input: { storagePaths: ['a'], runs: [1], jobId: 'J' } }, { state: make(), run: () => run })
          expect([r.statusCode, /access list/.test(r.body.error)]).toEqual([503, true])
        }
      }
      expect(run).not.toHaveBeenCalled()
    })

    test('kill switch value unreadable → whoami still answers (enabled: null), sign-in status unaffected', async () => {
      const w = await call({ action: 'whoami' }, { state: withValue('not json') })
      expect(w.statusCode).toBe(200)
      expect(w.body).toMatchObject({ signedIn: true, enabled: null, serverReady: true })
    })

    test('authentication is checked before the kill switch is read', async () => {
      const get = jest.fn(async () => undefined)
      const r = await api.main({ __ow_headers: headers(token({ client_id: 'other' })), action: 'capsule-detect' }, { settings: S, now: NOW, fetch: imsFetch, state: { get } })
      expect(r.statusCode).toBe(403)
      expect(get).not.toHaveBeenCalled()
    })

    test('read-only = exactly the two result polls (extension-expand-status starts tiles, so it is not)', () => {
      expect(Object.keys(OPS).filter((n) => OPS[n].readOnly).sort()).toEqual(READ_ONLY)
    })
  })

  test('no daily limits: repeated paid calls are not counted or refused', async () => {
    const state = fakeState(); const run = okRun()
    for (let i = 0; i < 5; i++) expect((await call({ action: 'capsule-place', input: { runs: new Array(50).fill(1) } }, { state, run: () => run })).statusCode).toBe(200)
    expect(run).toHaveBeenCalledTimes(5)
    expect(state.puts).toHaveLength(0)
  })

  test('missing, incomplete or foreign workspace credential → 503 before the action', async () => {
    const run = okRun()
    for (const c of [undefined, 'x', [], { ...CRED, org_id: 'ATTACKER@AdobeOrg' }, { ...CRED, client_secret: '' }, { org_id: ORG }]) {
      expect((await call({ action: 'capsule-detect', __ims_oauth_s2s: c }, { state: fakeState(), run: () => run })).statusCode).toBe(503)
    }
    expect(run).not.toHaveBeenCalled()
  })

  test('parameter overrides cannot reach the existing action', async () => {
    const run = jest.fn(async () => ({ statusCode: 200, body: {} }))
    const evil = {
      CAPSULE_WORKFLOW_ID: 'evil-wf', PLUGIN_SHARED_KEY: 'guess', LOG_LEVEL: 'debug', client_id: 'x', clientSecret: 'y', org_id: 'z', scopes: ['a'], __ims_env: 'stage', storagePaths: ['top-level-ignored']
    }
    await call({ action: 'capsule-detect', ...evil, input: { storagePaths: ['p1'], CAPSULE_WORKFLOW_ID: 'evil2', __ims_oauth_s2s: { x: 1 }, __ims_env: 'stage', __ow_headers: { 'x-plugin-key': 'k' }, PLUGIN_SHARED_KEY: 'k', clientId: 'c', client_secret: 's', scopes: ['x'] } }, { state: fakeState(), run: () => run })
    const p = run.mock.calls[0][0]
    expect(Object.keys(p).sort()).toEqual(['LOG_LEVEL', ...Object.keys(W.capsuleDetect), 'PLUGIN_SHARED_KEY', '__ims_env', '__ims_oauth_s2s', '__ow_headers', '__ow_method', 'storagePaths'].sort())
    expect(p).toMatchObject({ ...W.capsuleDetect, LOG_LEVEL: 'info', storagePaths: ['p1'], __ims_env: 'prod' })
    expect(p.__ims_oauth_s2s).toBe(CRED)
    expect(p.PLUGIN_SHARED_KEY).toMatch(/^[0-9a-f]{64}$/)
    expect(p.__ow_headers).toEqual({ 'x-plugin-key': p.PLUGIN_SHARED_KEY })
    await call({ action: 'capsule-detect', input: { storagePaths: ['p1'] } }, { state: fakeState(), run: () => run })
    expect(run.mock.calls[1][0].PLUGIN_SHARED_KEY).not.toBe(p.PLUGIN_SHARED_KEY)
  })

  test('the credential reaches Adobe only as the injected object, with the pinned IMS environment', async () => {
    const run = jest.fn(async () => ({ statusCode: 200, body: {} }))
    await call({ action: 'capsule-detect', __ims_env: 'stage', input: { storagePaths: ['p1'] } }, { state: fakeState(), run: () => run })
    const real = jest.requireActual('@adobe/aio-lib-core-auth')
    const resolved = real.resolveCredentials(run.mock.calls[0][0])
    expect(resolved.env).toBe('prod')
    expect(resolved.credentials).toMatchObject({ clientId: 's2s-client', orgId: ORG })
  })

  test('one-time key cannot be influenced by the client (forged header, body or input)', async () => {
    const run = jest.fn(async () => ({ statusCode: 200, body: {} }))
    const forged = { ...headers(), 'x-plugin-key': 'g'.repeat(64) }
    await call({ action: 'capsule-detect', __ow_headers: forged, PLUGIN_SHARED_KEY: 'g'.repeat(64), 'x-plugin-key': 'g'.repeat(64), input: { storagePaths: ['p'], 'x-plugin-key': 'g'.repeat(64), PLUGIN_SHARED_KEY: 'g'.repeat(64) } }, { state: fakeState(), run: () => run })
    const p = run.mock.calls[0][0]
    expect(p.PLUGIN_SHARED_KEY).not.toBe('g'.repeat(64))
    expect(p.__ow_headers).toEqual({ 'x-plugin-key': p.PLUGIN_SHARED_KEY })
    expect(p['x-plugin-key']).toBeUndefined()
  })

  test('no secret or token in responses or logs, even when the action throws with one', async () => {
    const tok = token()
    const run = jest.fn(async () => { throw new Error(`boom ${CRED.client_secret} ${tok}`) })
    const r = await api.main({ __ow_headers: headers(tok), __ims_oauth_s2s: CRED, action: 'capsule-detect', input: { storagePaths: ['p'] } }, { settings: S, now: NOW, fetch: imsFetch, state: fakeState(), run: () => run })
    expect(r.statusCode).toBe(500)
    expect(r.body).toEqual({ error: 'server error' })
    const w = await api.main({ __ow_headers: headers(tok), __ims_oauth_s2s: CRED, action: 'whoami' }, { settings: S, now: NOW, fetch: imsFetch, state: fakeState() })
    const seen = JSON.stringify([r, w, logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls, logger.debug.mock.calls])
    for (const secret of [CRED.client_secret, CRED.client_id, tok, USER1]) expect(seen).not.toContain(secret)
  })

  test('no outcome leaves the gateway as a failed activation ({ error } or a throw)', async () => {
    const cases = [
      async () => ({ error: { statusCode: 409, body: { error: 'upload already used' } } }),
      async () => ({ error: { statusCode: 502 } }),
      async () => { throw new Error('crash') },
      async () => undefined,
      async () => ({ statusCode: 200, body: { jobId: 'J' } })
    ]
    const got = []
    for (const run of cases) got.push(await call({ action: 'capsule-detect', input: { storagePaths: ['p'] } }, { state: fakeState(), run: () => run }))
    expect(got.map((r) => [r.statusCode, r.error === undefined])).toEqual([[409, true], [502, true], [500, true], [500, true], [200, true]])
    expect(got[0].body).toEqual({ error: 'upload already used' })
    expect(got[0].headers['Cache-Control']).toBe('no-store')
    const broken = await api.main(null, { settings: S, fetch: imsFetch })
    expect(broken.statusCode).toBeGreaterThanOrEqual(400)
    expect(broken.error).toBeUndefined()
  })

  test('REAL extension-expand-status probe: config only — no storage, no Workflow client, no IMS token, no tile', async () => {
    Files.init.mockImplementation(async () => { throw new Error('storage must not be touched') })
    Core.AuthClient.generateAccessToken.mockImplementation(async () => { throw new Error('no token may be requested') })
    const xw = require('../actions/image-extension/workflow-extension')
    const startTile = jest.spyOn(xw, 'startTile')
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async () => { throw new Error('no network') })
    const r = await call({ action: 'extension-expand-status', input: { probe: true, jobId: 'EXJ_ignored' } }, { state: fakeState() })
    expect(r.statusCode).toBe(200)
    expect(r.body).toMatchObject({ engine: 'creative-workflow', configured: true, tiling: true })
    expect(Files.init).not.toHaveBeenCalled()
    expect(Core.AuthClient.generateAccessToken).not.toHaveBeenCalled()
    expect(startTile).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
    startTile.mockRestore(); fetchSpy.mockRestore(); Files.init.mockReset(); Core.AuthClient.generateAccessToken.mockReset()
  })

  test('free actions get no credential', async () => {
    const run = jest.fn(async () => ({ statusCode: 200, body: {} }))
    await call({ action: 'get-upload-url', input: { planId: 'EXT_00000000', contentType: 'image/png' } }, { state: fakeState(), run: () => run })
    expect(run.mock.calls[0][0].__ims_oauth_s2s).toBeUndefined()
    expect(run.mock.calls[0][0].__ims_env).toBeUndefined()
  })

  test('the REAL existing capsule-detect runs unchanged behind the gateway (its key check passes)', async () => {
    Files.init.mockResolvedValue({ list: jest.fn(async () => []) })
    const r = await call({ action: 'capsule-detect', input: { storagePaths: [`subject/uploads/SUB_aaaa00000000-${Date.now() - 60000}.png`] } }, { state: fakeState() })
    expect(r.statusCode).toBe(404) // got past checkPluginKey (would be 401) and found no upload
    expect(r.body.error).toMatch(/upload not found/)
    expect(r.error).toBeUndefined() // returned as a normal web response (no failed activation record)
  })

  test('the REAL existing action still refuses a wrong key (the check itself is unchanged)', async () => {
    const detect = require('../actions/capsule-detect/index.js')
    const r = await detect.main({ PLUGIN_SHARED_KEY: 'a'.repeat(64), __ow_headers: { 'x-plugin-key': 'b'.repeat(64) }, storagePaths: [] })
    expect(r.error.statusCode).toBe(401)
  })
})

describe('op table and configuration', () => {
  test('exactly the actions the Capsule plugin calls; each runs an existing action main', () => {
    expect(Object.keys(OPS).sort()).toEqual(['capsule-detect', 'capsule-detect-status', 'capsule-place', 'capsule-place-status', 'extension-expand-image', 'extension-expand-status', 'get-upload-url', 'subject-upload-url'])
    for (const op of Object.values(OPS)) {
      expect(typeof op.run()).toBe('function')
      for (const f of op.fields) expect(api.isProtected(f)).toBe(false)
    }
    for (const f of ['__ow_headers', '__ims_env', '__ims_oauth_s2s', 'PLUGIN_SHARED_KEY', 'CAPSULE_WORKFLOW_ID', 'client_id', 'clientId', 'clientSecret', 'client_secret', 'orgId', 'org_id', 'scopes', 'SCOPES']) expect(api.isProtected(f)).toBe(true)
    expect(Object.prototype.hasOwnProperty.call(OPS, 'whoami')).toBe(false)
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
  test('settings: the Single-Page App client id is configured (public 32-hex id), org pinned, IMS env prod', () => {
    expect(realSettings.SPA_CLIENT_ID).toMatch(/^[0-9a-f]{32}$/)
    expect(realSettings.ORG_ID).toMatch(/^[0-9A-F]{24}@AdobeOrg$/)
    expect(realSettings.IMS_ENV).toBe('prod')
  })
  test('territory-capsule package: no inputs (no shared key, no IDs), Adobe auth on api only', () => {
    const p = manifest['territory-capsule'].actions
    expect(Object.keys(p).sort()).toEqual(['api', 'auth-callback'])
    expect(p.api.inputs).toBeUndefined()
    expect(p['auth-callback'].inputs).toBeUndefined()
    expect(p.api.annotations).toEqual({ 'require-adobe-auth': false, 'include-ims-credentials': true, final: true })
    expect(p['auth-callback'].annotations).toEqual({ 'require-adobe-auth': false, final: true })
    expect(fs.readFileSync(path.join(__dirname, '..', 'actions', 'capsule-auth', 'settings.js'), 'utf8')).not.toMatch(/SHARED_KEY|secret:/i)
  })
})

describe('auth-callback', () => {
  const rnd = () => crypto.randomBytes(32).toString('base64url')
  const sha = (s) => crypto.createHash('sha256').update(s).digest('base64url')
  const cb = (params, state, code) => callback.main(params, { settings: S, state, newConfirmCode: code ? () => code : undefined })
  function attempt () { const st = rnd(); const secret = rnd(); return { st, secret, id: sha(st), pollHash: sha(secret) } }
  const refOf = (r) => new URL(r.headers.Location, 'https://x/').searchParams.get('ref')
  const shownCode = async (redir, state) => { const pg = await cb({ __ow_method: 'get', result: 'confirm', ref: refOf(redir) }, state); const m = /font-weight:600[^>]*>(\d{3})&#8202;(\d{3})</.exec(pg.body); return m ? m[1] + m[2] : null }

  test('full flow: start → Adobe redirect → code shown in the browser → typed into the plugin → one pickup', async () => {
    const state = fakeState(); const a = attempt()
    expect((await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)).statusCode).toBe(201)
    expect(state.puts[0][1]).toMatchObject({ ttl: 600, ifNotExists: true })
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret }, state)).body.status).toBe('pending')

    const g = await cb({ __ow_method: 'get', code: 'eyJ.code-123', state: a.st }, state)
    expect(g.statusCode).toBe(303)
    expect(g.headers.Location).toMatch(/^auth-callback\?result=confirm&ref=[A-Za-z0-9_-]{43}$/)
    expect(JSON.stringify(g)).not.toContain('code-123')
    const k = await shownCode(g, state)
    expect(k).toMatch(/^\d{6}$/)
    const pg = await cb({ __ow_method: 'get', result: 'confirm', ref: refOf(g) }, state)
    expect(pg.body).toMatch(/Enter this code in InDesign/)
    expect(pg.body).toMatch(/Never share this code/)
    expect(pg.headers['Content-Security-Policy']).toMatch(/default-src 'none'/)

    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: rnd() }, state)).statusCode).toBe(403)
    const c = await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret }, state)
    expect(c.body).toEqual({ status: 'confirm', tries: 3 }) // no code without the confirmation
    const p = await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret, confirm: k }, state)
    expect(p.body).toEqual({ status: 'done', code: 'eyJ.code-123' })
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret, confirm: k }, state)).statusCode).toBe(404) // single use
    expect((await cb({ __ow_method: 'get', result: 'confirm', ref: refOf(g) }, state)).body).toMatch(/expired/) // code page gone
    expect((await cb({ __ow_method: 'get', code: 'other', state: a.st }, state)).headers.Location).toMatch(/expired/)
  })

  describe('attacker-initiated sign-in (regression for the demonstrated attack)', () => {
    async function phished (state, code) {
      const attacker = attempt()
      await cb({ __ow_method: 'post', action: 'start', id: attacker.id, pollHash: attacker.pollHash }, state) // anyone may start
      const victimBrowser = await cb({ __ow_method: 'get', code: 'VICTIM_CODE', state: attacker.st }, state, code) // victim opens the link
      return { attacker, victimBrowser }
    }
    test('the attacker who started the attempt never receives the victim\'s code without the browser-only confirmation', async () => {
      const state = fakeState()
      const { attacker } = await phished(state, '482913')
      const r = await cb({ __ow_method: 'post', action: 'poll', id: attacker.id, pollSecret: attacker.secret }, state)
      expect(r.body).toEqual({ status: 'confirm', tries: 3 })
      expect(JSON.stringify(r)).not.toContain('VICTIM_CODE')
      expect(JSON.stringify(r)).not.toContain('482913')
    })
    test('guessing: at most 3 tries, then the attempt (and the victim\'s code) is destroyed', async () => {
      const state = fakeState()
      const { attacker } = await phished(state, '482913')
      const res = []
      for (const g of ['000000', '111111', '222222', '482913']) res.push(await cb({ __ow_method: 'post', action: 'poll', id: attacker.id, pollSecret: attacker.secret, confirm: g }, state))
      expect(res.map((r) => [r.statusCode, r.body.status, r.body.tries])).toEqual([[403, 'wrong-code', 2], [403, 'wrong-code', 1], [403, 'locked', undefined], [404, 'expired', undefined]])
      expect(JSON.stringify(res)).not.toContain('VICTIM_CODE')
      expect([...state.m.keys()].some((k) => k === 'capsule-auth.' + attacker.id || k.startsWith('capsule-auth-show.'))).toBe(false)
    })
    test('parallel guessing cannot exceed the limit (atomic try slots)', async () => {
      const state = fakeState()
      const { attacker } = await phished(state, '999999')
      const guesses = Array.from({ length: 60 }, (_, i) => String(i).padStart(6, '0'))
      const res = await Promise.all(guesses.map((g) => cb({ __ow_method: 'post', action: 'poll', id: attacker.id, pollSecret: attacker.secret, confirm: g }, state)))
      const evaluated = res.filter((r) => r.body.status === 'wrong-code' || r.body.status === 'done').length
      expect(evaluated).toBeLessThanOrEqual(3)
      expect(res.some((r) => r.body.code)).toBe(false)
    })
    test('a browser click alone releases nothing: the confirmation page has no button or form, only the code', async () => {
      const state = fakeState()
      const { victimBrowser } = await phished(state, '482913')
      const pg = await cb({ __ow_method: 'get', result: 'confirm', ref: refOf(victimBrowser) }, state)
      expect(pg.body).not.toMatch(/<form|<button|<script|<input/i)
      expect(pg.body).toMatch(/If you did not just click/)
    })
    test('the confirmation code is random per sign-in and never derived from request data', async () => {
      const state = fakeState(); const codes = new Set()
      for (let i = 0; i < 20; i++) { const a = attempt(); await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state); codes.add(await shownCode(await cb({ __ow_method: 'get', code: 'C' + i, state: a.st }, state), state)) }
      expect(codes.size).toBeGreaterThan(15)
      for (const c of codes) expect(c).toMatch(/^\d{6}$/)
    })
    test('the legitimate plugin: one wrong code is tolerated, the right one then works', async () => {
      const state = fakeState(); const a = attempt()
      await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)
      await cb({ __ow_method: 'get', code: 'MY_CODE', state: a.st }, state, '135790')
      expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret, confirm: '135791' }, state)).body).toMatchObject({ status: 'wrong-code', tries: 2 })
      expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret, confirm: '135790' }, state)).body).toEqual({ status: 'done', code: 'MY_CODE' })
    })
    test('confirmation code format is enforced; the code page needs a valid reference', async () => {
      const state = fakeState(); const a = attempt()
      await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)
      await cb({ __ow_method: 'get', code: 'X', state: a.st }, state, '123456')
      for (const bad of ['12345', '1234567', 'abcdef', '12 456']) expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret, confirm: bad }, state)).statusCode).toBe(400)
      expect((await cb({ __ow_method: 'get', result: 'confirm', ref: 'nope' }, state)).body).toMatch(/expired/)
      expect((await cb({ __ow_method: 'get', result: 'confirm', ref: rnd() }, state)).body).toMatch(/expired/)
    })
  })

  test('callbacks for unknown attempts are not stored (no arbitrary writes)', async () => {
    const state = fakeState({ allow: false })
    const g = await cb({ __ow_method: 'get', code: 'abc', state: rnd() }, state)
    expect(g.headers.Location).toMatch(/expired/)
    expect(state.m.size).toBe(0)
  })

  test('a second redirect cannot replace the first code', async () => {
    const state = fakeState(); const a = attempt()
    await cb({ __ow_method: 'post', action: 'start', id: a.id, pollHash: a.pollHash }, state)
    await cb({ __ow_method: 'get', code: 'first', state: a.st }, state, '111111')
    expect((await cb({ __ow_method: 'get', code: 'second', state: a.st }, state, '222222')).headers.Location).toMatch(/used/)
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret, confirm: '222222' }, state)).body.status).toBe('wrong-code')
    expect((await cb({ __ow_method: 'post', action: 'poll', id: a.id, pollSecret: a.secret, confirm: '111111' }, state)).body.code).toBe('first')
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
    for (const k of ['constructor', '__proto__', 'toString']) expect((await cb({ __ow_method: 'get', result: k }, fakeState())).body).toMatch(/expired/)
  })

  test('never fails as an activation, even on unexpected input', async () => {
    const r = await callback.main(null, { settings: S, state: fakeState() })
    expect(r.error).toBeUndefined()
    expect(r.statusCode).toBeGreaterThanOrEqual(200)
  })

  test('State unavailable → no crash, nothing exposed', async () => {
    State.init.mockRejectedValueOnce(new Error('down'))
    expect((await callback.main({ __ow_method: 'post', action: 'poll' }, { settings: S })).statusCode).toBe(503)
    const broken = { get: async () => { throw new Error('down') }, put: async () => { throw new Error('down') } }
    expect((await cb({ __ow_method: 'get', code: 'c', state: 'x' }, broken)).statusCode).toBe(200)
  })
})
