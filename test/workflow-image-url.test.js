/*
* workflow-image-url — mocked tests (no network, no real storage).
*/

jest.mock('@adobe/aio-sdk', () => ({
  Core: { Logger: jest.fn() },
  Files: { init: jest.fn() }
}))

const { Core, Files } = require('@adobe/aio-sdk')
const logger = { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() }
const action = require('../actions/workflow-image-url/index.js')

const KEY = 'stage-prototype-key'
const base = { PLUGIN_SHARED_KEY: KEY, __ow_headers: { 'x-plugin-key': KEY } }
const NOW = 1795000000000
const PATH = `subject/uploads/SUB_0123456789ab-${NOW - 60 * 1000}.png`
const SIGNED = 'https://acct.blob.core.windows.net/container/subject/uploads/x.png?sv=2024&sp=r&sig=SECRET-SIGNATURE'

function filesMock (info) {
  return {
    list: jest.fn().mockResolvedValue(info ? [info] : []),
    generatePresignURL: jest.fn().mockResolvedValue(SIGNED),
    delete: jest.fn().mockResolvedValue([PATH])
  }
}
const allLogs = () => [logger.info, logger.debug, logger.error, logger.warn].flatMap((f) => f.mock.calls.flat()).join('\n')

beforeEach(() => {
  jest.clearAllMocks()
  Core.Logger.mockReturnValue(logger)
})

describe('storage path restriction', () => {
  test('only recent subject uploads in the exact subject-upload-url format', () => {
    expect(action.checkStoragePath(PATH, NOW)).toEqual({ issuedAt: NOW - 60 * 1000 })
    expect(action.checkStoragePath(`subject/uploads/SUB_0123456789ab-${NOW}.jpg`, NOW).error).toBeUndefined()
    for (const bad of [
      '', undefined, 'subject/uploads/', 'image-extension/uploads/EXT_x.png',
      `subject/uploads/../secrets/SUB_0123456789ab-${NOW}.png`,
      `subject/uploads/SUB_0123456789ab-${NOW}.png?x=1`,
      `subject/uploads/SUB_0123456789AB-${NOW}.png`, // upper-case hex
      `subject/uploads/SUB_0123456789ab-${NOW}.webp`,
      `subject/uploads/sub/SUB_0123456789ab-${NOW}.png`,
      `/subject/uploads/SUB_0123456789ab-${NOW}.png`,
      `public/subject/uploads/SUB_0123456789ab-${NOW}.png`
    ]) expect(action.checkStoragePath(bad, NOW).error).toBe('invalid storagePath')
  })
  test('expired or future-dated uploads are refused', () => {
    expect(action.checkStoragePath(`subject/uploads/SUB_0123456789ab-${NOW - 61 * 60 * 1000}.png`, NOW).error).toBe('upload expired')
    expect(action.checkStoragePath(`subject/uploads/SUB_0123456789ab-${NOW + 10 * 60 * 1000}.png`, NOW).error).toBe('invalid storagePath')
  })
})

describe('workflow-image-url read-url', () => {
  test('wrong plugin key → 401, nothing touched', async () => {
    const files = filesMock({ contentLength: 1000 })
    const r = await action.main({ PLUGIN_SHARED_KEY: KEY, __ow_headers: { 'x-plugin-key': 'nope' }, storagePath: PATH }, { files, now: NOW })
    expect(r.error.statusCode).toBe(401)
    expect(files.list).not.toHaveBeenCalled()
    expect(files.generatePresignURL).not.toHaveBeenCalled()
  })
  test('other paths → 400, storage not touched', async () => {
    const files = filesMock({ contentLength: 1000 })
    const r = await action.main({ ...base, storagePath: 'image-extension/uploads/EXT_1.png' }, { files, now: NOW })
    expect(r.error.statusCode).toBe(400)
    expect(files.list).not.toHaveBeenCalled()
  })
  test('missing upload → 404; empty upload → 400', async () => {
    let r = await action.main({ ...base, storagePath: PATH }, { files: filesMock(null), now: NOW })
    expect(r.error.statusCode).toBe(404)
    r = await action.main({ ...base, storagePath: PATH }, { files: filesMock({ contentLength: 0 }), now: NOW })
    expect(r.error.statusCode).toBe(400)
  })
  test('issues a 15-minute read-only URL; the signed URL is never logged', async () => {
    const files = filesMock({ contentLength: 8276 })
    const r = await action.main({ ...base, storagePath: PATH }, { files, now: NOW })
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({ readUrl: SIGNED, storagePath: PATH, expiresInSeconds: 900, storageType: 'external', contentLength: 8276 })
    expect(files.generatePresignURL).toHaveBeenCalledWith(PATH, { expiryInSeconds: 900, permissions: 'r' })
    expect(action.READ_URL_SECONDS).toBeLessThanOrEqual(30 * 60)
    expect(allLogs()).not.toMatch(/SECRET-SIGNATURE|sig=|blob\.core\.windows\.net/)
    expect(allLogs()).not.toContain(KEY)
    expect(Files.init).not.toHaveBeenCalled()
  })
  test('storage error → 500 without details', async () => {
    const files = filesMock({ contentLength: 10 })
    files.generatePresignURL.mockRejectedValue(new Error('boom'))
    const r = await action.main({ ...base, storagePath: PATH }, { files, now: NOW })
    expect(r.error.statusCode).toBe(500)
    expect(JSON.stringify(r.error.body)).not.toMatch(/boom/)
  })
})

describe('workflow-image-url delete', () => {
  test('deletes only the given recent upload', async () => {
    const files = filesMock({ contentLength: 10 })
    const r = await action.main({ ...base, storagePath: PATH, op: 'delete' }, { files, now: NOW })
    expect(r).toEqual({ statusCode: 200, body: { storagePath: PATH, deleted: true } })
    expect(files.delete).toHaveBeenCalledWith(PATH)
    expect(files.generatePresignURL).not.toHaveBeenCalled()
  })
  test('already gone → deleted: false; bad op or path → 400', async () => {
    const files = filesMock(null)
    expect((await action.main({ ...base, storagePath: PATH, op: 'delete' }, { files, now: NOW })).body.deleted).toBe(false)
    expect(files.delete).not.toHaveBeenCalled()
    expect((await action.main({ ...base, storagePath: PATH, op: 'write' }, { files, now: NOW })).error.statusCode).toBe(400)
    expect((await action.main({ ...base, storagePath: 'subject/uploads/', op: 'delete' }, { files, now: NOW })).error.statusCode).toBe(400)
  })
})
