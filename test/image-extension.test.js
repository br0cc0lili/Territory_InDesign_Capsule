/*
* Image Extension actions — mocked tests (no network, no real credentials).
*/

jest.mock('@adobe/aio-sdk', () => ({
  Core: {
    Logger: jest.fn(),
    AuthClient: { resolveCredentials: jest.fn(), generateAccessToken: jest.fn() }
  },
  Files: { init: jest.fn() }
}))

const { Core, Files } = require('@adobe/aio-sdk')
const logger = { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() }
Core.Logger.mockReturnValue(logger)

const gate = require('../actions/image-extension/gate')
const auth = require('../actions/image-extension/auth')
const getUploadUrl = require('../actions/get-upload-url/index.js')
const authCheck = require('../actions/firefly-auth-check/index.js')

const KEY = 'stage-prototype-key'
const base = { PLUGIN_SHARED_KEY: KEY, __ow_headers: { 'x-plugin-key': KEY } }
const ims = { client_id: 'cid', client_secret: 'SECRET-VALUE', org_id: 'org@AdobeOrg', scopes: ['openid', 'firefly_api', 'ff_apis'] }
const working = { source: { width: 100, height: 80 }, size: { width: 100, height: 120 }, inset: { top: 0, right: 0, bottom: 40, left: 0 } }
const expandReq = { ...base, planId: 'EXT_0123abcd', storagePath: 'image-extension/uploads/EXT_0123abcd-1.jpg', contentType: 'image/jpeg', working }

function mockCredential (scopes) {
  Core.AuthClient.resolveCredentials.mockReturnValue({
    credentials: { clientId: 'cid', clientSecret: 'SECRET-VALUE', orgId: 'org@AdobeOrg', scopes }, env: 'prod'
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  Core.Logger.mockReturnValue(logger)
  mockCredential(ims.scopes)
  Core.AuthClient.generateAccessToken.mockResolvedValue({ access_token: 'TOKEN-VALUE', expires_in: 86399 })
})

describe('gate', () => {
  test('rejects missing / wrong key, accepts the right one', () => {
    expect(gate.checkPluginKey({ PLUGIN_SHARED_KEY: KEY })).toBe('invalid plugin key')
    expect(gate.checkPluginKey({ PLUGIN_SHARED_KEY: KEY, __ow_headers: { 'x-plugin-key': 'nope' } })).toBe('invalid plugin key')
    expect(gate.checkPluginKey({ __ow_headers: { 'x-plugin-key': KEY } })).toMatch(/missing PLUGIN_SHARED_KEY/)
    expect(gate.checkPluginKey(base)).toBe('')
  })
  test('validates the working request', () => {
    expect(gate.validateExpandRequest(expandReq)).toBe('')
    expect(gate.validateExpandRequest({ ...expandReq, planId: 'x' })).toBe('invalid planId')
    expect(gate.validateExpandRequest({ ...expandReq, storagePath: 'image-extension/uploads/../x' })).toBe('invalid storagePath')
    expect(gate.validateExpandRequest({ ...expandReq, contentType: 'image/gif' })).toBe('unsupported contentType')
    expect(gate.validateExpandRequest({ ...expandReq, working: { ...working, size: { width: 100, height: 121 } } })).toMatch(/doesn't match/)
    expect(gate.validateExpandRequest({ ...expandReq, working: { source: { width: 2000, height: 2000 }, size: { width: 2000, height: 2800 }, inset: { top: 0, right: 0, bottom: 800, left: 0 } } })).toMatch(/exceeds 2688/)
  })
  test('safeParams hides key and credential', () => {
    const s = gate.safeParams({ ...base, __ims_oauth_s2s: ims })
    expect(s).not.toContain(KEY)
    expect(s).not.toContain('SECRET-VALUE')
  })
})

describe('auth', () => {
  test('token comes from Core.AuthClient with the injected credential', async () => {
    const a = auth.getFireflyAuth({ __ims_oauth_s2s: ims })
    expect(a.clientId).toBe('cid')
    expect(await a.getAccessToken()).toBe('TOKEN-VALUE')
    expect(Core.AuthClient.generateAccessToken).toHaveBeenCalledWith(expect.objectContaining({ env: 'prod' }))
  })
  test('refuses a credential that lists scopes but not Firefly\'s', () => {
    mockCredential(['openid', 'AdobeID'])
    expect(() => auth.getFireflyAuth({})).toThrow(/firefly_api, ff_apis/)
  })
  test('empty scope list is allowed (checked by the first token call)', () => {
    mockCredential([])
    expect(auth.describeCredential({}).scopesListed).toBe(false)
    expect(() => auth.getFireflyAuth({})).not.toThrow()
  })
})

describe('get-upload-url', () => {
  test('401 without key', async () => {
    const r = await getUploadUrl.main({ PLUGIN_SHARED_KEY: KEY, planId: 'EXT_0123abcd', contentType: 'image/jpeg' })
    expect(r.error.statusCode).toBe(401)
  })
  test('returns presigned write URL + BlockBlob headers', async () => {
    const files = { generatePresignURL: jest.fn().mockResolvedValue('https://storage.example/presigned') }
    const r = await getUploadUrl.main({ ...base, planId: 'EXT_0123abcd', contentType: 'image/png' }, { files })
    expect(r.statusCode).toBe(200)
    expect(r.body.storagePath).toMatch(/^image-extension\/uploads\/EXT_0123abcd-\d+\.png$/)
    expect(r.body.uploadHeaders).toEqual({ 'x-ms-blob-type': 'BlockBlob', 'Content-Type': 'image/png' })
    expect(files.generatePresignURL).toHaveBeenCalledWith(r.body.storagePath, { expiryInSeconds: 600, permissions: 'w' })
  })
  test('uses Files.init() from aio-sdk by default', async () => {
    Files.init.mockResolvedValue({ generatePresignURL: jest.fn().mockResolvedValue('u') })
    const r = await getUploadUrl.main({ ...base, planId: 'EXT_0123abcd', contentType: 'image/jpeg' })
    expect(Files.init).toHaveBeenCalled()
    expect(r.statusCode).toBe(200)
  })
})

// expand-image / expand-status now run the Creative Workflow: see test/extension-workflow.test.js
describe('expand-image prompt', () => {
  test('validates prompt type and length', () => {
    expect(gate.validateExpandRequest({ ...expandReq, prompt: 'wet asphalt, dusk' })).toBe('')
    expect(gate.validateExpandRequest({ ...expandReq, prompt: 'x'.repeat(1025) })).toMatch(/1024/)
    expect(gate.validateExpandRequest({ ...expandReq, prompt: 42 })).toMatch(/prompt/)
  })
})

describe('firefly-auth-check', () => {
  test('reports scopes and token result without secrets', async () => {
    const r = await authCheck.main({ ...base, __ims_oauth_s2s: ims })
    expect(r.body).toMatchObject({ clientIdPresent: true, missingScopes: [], tokenOk: true, scopesListed: true })
    const out = JSON.stringify(r)
    expect(out).not.toContain('TOKEN-VALUE')
    expect(out).not.toContain('SECRET-VALUE')
  })
  test('reports missing scopes', async () => {
    mockCredential(['openid'])
    const r = await authCheck.main(base)
    expect(r.body.missingScopes).toEqual(['firefly_api', 'ff_apis'])
  })
})
