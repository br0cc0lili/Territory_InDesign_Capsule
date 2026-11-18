/*
* Capsule subject detection (capsule-detect, capsule-detect-status, capsule/workflow.js)
* — mocked tests: no network, no real storage, no real credentials.
* The result view mirrors the structure recorded in the live Stage test
* (batch …-20261118-8cdccea7), with synthetic values.
*/

jest.mock('@adobe/aio-sdk', () => ({
  Core: { Logger: jest.fn(), AuthClient: { resolveCredentials: jest.fn(), generateAccessToken: jest.fn() } },
  Files: { init: jest.fn() }
}))

const { Core, Files } = require('@adobe/aio-sdk')
const logger = { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() }
const wf = require('../actions/capsule/workflow')
const detect = require('../actions/capsule-detect/index.js')
const status = require('../actions/capsule-detect-status/index.js')

const KEY = 'stage-prototype-key'
const CFG = {
  CAPSULE_WORKFLOW_ID: '2d69b6ea-70a5-4119-b930-3d5e15ceff4e',
  CAPSULE_INPUT_NODE_ID: 'node-input',
  CAPSULE_DETECT_NODE_ID: 'node-detect',
  CAPSULE_SCRIPT_NODE_ID: 'node-script'
}
const base = { PLUGIN_SHARED_KEY: KEY, __ow_headers: { 'x-plugin-key': KEY }, ...CFG }
const cfg = wf.workflowConfig(CFG)
const NOW = 1795000000000
const up = (hex, ext = 'png') => `subject/uploads/SUB_${hex.padEnd(12, '0')}-${NOW - 60000}.${ext}`
const P = [up('aaaa'), up('bbbb', 'jpg'), up('cccc')]
const BATCH = 'batch-2d69b6ea-70a5-4119-b930-3d5e15ceff4e-20261118-0000aaaa'
const RESULT = `https://run-workflow.adobe.io/batches/${BATCH}?format=preview`
const SIGNED = (p) => `https://firefly.azureedge.net/ns/${p}?sv=1&sp=r&sig=SECRET-${p.slice(-20)}`

const DET = (x) => ({ focalPoint: { x: x + 0.2, y: 0.6, normalized: true }, boundingBox: { x, y: 0.4, width: 0.5, height: 0.45, normalized: true } })
const run = (index, det, extra = {}) => ({
  status: 'completed',
  asset_index: index,
  outputs: [
    { node_id: 'node-input', status: 'completed', content: { id: 'x', name: 'as_2022_sample.jpeg', presignedUrl: 'https://firefly.azureedge.net/x?sig' } },
    { node_id: 'node-detect', status: 'completed', content: det },
    { node_id: 'node-script', status: 'completed', content: JSON.stringify({ ...det, metadata: { uncertaintyScore: 0.17, sourceName: 'as_2022_sample.jpeg' } }) }
  ],
  ...extra
})

function memFiles (initial) {
  const store = new Map(Object.entries(initial || {}))
  return {
    store,
    list: jest.fn(async (p) => (store.has(p) ? [{ name: p, contentLength: store.get(p).length }] : [])),
    read: jest.fn(async (p) => Buffer.from(store.get(p))),
    write: jest.fn(async (p, c) => { store.set(p, String(c)) }),
    delete: jest.fn(async (p) => { store.delete(p); return [p] }),
    generatePresignURL: jest.fn(async (p) => SIGNED(p))
  }
}
const uploads = () => Object.fromEntries(P.map((p) => [p, 'PNGDATA']))
function client (over) {
  return {
    submit: jest.fn(async () => ({ batchId: BATCH, resultHref: RESULT, status: 'pending' })),
    status: jest.fn(async () => ({ status: 'completed', assets: { total: 3, completed: 3, failed: 0, pending: 0, processing: 0 } })),
    result: jest.fn(async () => ({ outputs: [run(2, DET(0.3)), run(0, DET(0.1)), run(1, DET(0.2))] })),
    cancel: jest.fn(async () => ({ status: 200 })),
    ...over
  }
}
const allLogs = () => [logger.info, logger.debug, logger.error, logger.warn].flatMap((f) => f.mock.calls.flat()).join('\n')

beforeEach(() => {
  jest.clearAllMocks()
  Core.Logger.mockReturnValue(logger)
})

// ---------- workflow.js ----------

describe('result link', () => {
  test("only this batch's result view on run-workflow.adobe.io", () => {
    expect(wf.trustedResultUrl(RESULT, BATCH)).toBe(RESULT)
    expect(wf.trustedResultUrl(`https://run-workflow.adobe.io/batch/${BATCH}/status?format=preview`, BATCH)).toBeTruthy()
    for (const bad of [
      `http://run-workflow.adobe.io/batches/${BATCH}?format=preview`,
      `https://run-workflow.adobe.io.evil.com/batches/${BATCH}?format=preview`,
      `https://evil.example.com/batches/${BATCH}?format=preview`,
      `https://run-workflow.adobe.io/batches/batch-other-0000000000?format=preview`,
      `https://run-workflow.adobe.io/batches/${BATCH}?format=preview&redirect=https://x`,
      `https://user:pw@run-workflow.adobe.io/batches/${BATCH}`,
      `https://run-workflow.adobe.io:444/batches/${BATCH}`,
      `https://run-workflow.adobe.io/batches/${BATCH}/../../workflows`,
      '', null, 'not a url'
    ]) expect(wf.trustedResultUrl(bad, BATCH)).toBe(null)
  })
})

describe('workflow client', () => {
  const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ user_id: 'TECH@techacct.adobe.com' })).toString('base64url') + '.sig'
  test('one run per photo, storageType external, the four headers, user id from the token', async () => {
    const fetch = jest.fn(async () => ({ status: 202, ok: true, json: async () => ({ batchId: BATCH, status: 'pending', links: { result: { href: RESULT } } }) }))
    const c = wf.createWorkflowClient({ fetch, getAccessToken: async () => token, clientId: 'CID', orgId: 'ORG@AdobeOrg' })
    const r = await c.submit(cfg, ['https://u1?sig', 'https://u2?sig'])
    expect(r).toEqual({ batchId: BATCH, resultHref: RESULT, status: 'pending' })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://run-workflow.adobe.io/batch/execute')
    expect(JSON.parse(init.body)).toEqual({ workflow: { workflowId: CFG.CAPSULE_WORKFLOW_ID, inputs: [
      [{ node_id: 'node-input', content: [{ presignedUrl: 'https://u1?sig', storageType: 'external' }] }],
      [{ node_id: 'node-input', content: [{ presignedUrl: 'https://u2?sig', storageType: 'external' }] }]] } })
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${token}`, 'x-api-key': 'CID', 'x-gw-ims-org-id': 'ORG@AdobeOrg', 'x-gw-ims-user-id': 'TECH@techacct.adobe.com', 'api-version': '1.0' })
  })
  test('rejected batch → error without the request body', async () => {
    const fetch = jest.fn(async () => ({ status: 400, ok: false, json: async () => ({ message: 'invalid node' }) }))
    const c = wf.createWorkflowClient({ fetch, getAccessToken: async () => token, clientId: 'CID', orgId: 'ORG' })
    await expect(c.submit(cfg, ['https://u1?sig'])).rejects.toThrow('Workflow API rejected the batch (HTTP 400: invalid node)')
  })
})

describe('extractResults', () => {
  test('several photos, out of order → matched by asset_index; Detect node preferred', () => {
    const res = wf.extractResults({ outputs: [run(2, DET(0.3)), run(0, DET(0.1)), run(1, DET(0.2))] }, 3, cfg)
    expect(res.map((r) => [r.index, r.ok, r.boundingBox.x, r.source])).toEqual([[0, true, 0.1, 'detect-focal-point'], [1, true, 0.2, 'detect-focal-point'], [2, true, 0.3, 'detect-focal-point']])
    expect(res[0].uncertaintyScore).toBe(0.17)
    expect(res[0].focalPoint).toEqual({ x: 0.30000000000000004, y: 0.6, normalized: true })
  })
  test('the Detect node wins over a different Execute Script text', () => {
    const r = run(0, DET(0.1))
    r.outputs[2].content = JSON.stringify(DET(0.4))
    expect(wf.extractResults({ outputs: [r] }, 1, cfg)[0].boundingBox.x).toBe(0.1)
  })
  test('Execute Script text is used only when the Detect node has no structured JSON', () => {
    const r = run(0, DET(0.1))
    r.outputs[1].content = null
    const res = wf.extractResults({ outputs: [r] }, 1, cfg)[0]
    expect(res).toMatchObject({ ok: true, source: 'execute-script' })
    expect(res.boundingBox.x).toBe(0.1)
  })
  test('partial failure, missing bounding box, invalid values, missing run', () => {
    const noBox = run(1, { focalPoint: { x: 0.5, y: 0.5, normalized: true } })
    noBox.outputs[2].content = 'not json'
    const bad = run(2, { focalPoint: { x: 0.5, y: 0.5, normalized: true }, boundingBox: { x: 0.6, y: 0.1, width: 0.6, height: 0.2, normalized: true } })
    const failed = { status: 'failed', asset_index: 3, error: 'could not download the input asset (link expired)', outputs: [] }
    const res = wf.extractResults({ outputs: [run(0, DET(0.1)), noBox, bad, failed] }, 5, cfg)
    expect(res[0].ok).toBe(true)
    expect(res[1]).toEqual({ index: 1, ok: false, error: 'no focal point detected in this photo' })
    expect(res[2]).toEqual({ index: 2, ok: false, error: 'invalid detection: boundingBox x + width exceeds 1' })
    expect(res[3]).toEqual({ index: 3, ok: false, error: 'workflow run failed: could not download the input asset (link expired)' })
    expect(res[4]).toEqual({ index: 4, ok: false, error: 'no result for this photo' })
  })
  test('not normalized / out of range / non-numbers rejected', () => {
    const d = DET(0.1)
    expect(wf.validateDetection({ ...d, focalPoint: { x: 0.5, y: 0.5 } }).errors).toContain('coordinates must be normalized')
    expect(wf.validateDetection({ ...d, boundingBox: { ...d.boundingBox, y: 1.2 } }).errors).toContain('boundingBox.y must be a number from 0 to 1')
    expect(wf.validateDetection({ ...d, boundingBox: { ...d.boundingBox, width: '0.5' } }).errors).toContain('boundingBox.width must be a number from 0 to 1')
    expect(wf.validateDetection({ ...d, boundingBox: { ...d.boundingBox, width: 0 } }).errors).toContain('boundingBox width and height must be above 0')
    expect(wf.validateDetection({ ...d, extra: 1, metadata: { uncertaintyScore: 0.2 } }).detection).toEqual(d)
  })
  test('unexpected Adobe structures never throw', () => {
    for (const view of [null, {}, { outputs: 'x' }, { outputs: [null, 1, 'a', { asset_index: 'zero' }, { asset_index: 9 }, { asset_index: -1 }] }]) {
      const res = wf.extractResults(view, 2, cfg)
      expect(res).toHaveLength(2)
      expect(res.every((r) => !r.ok && r.error)).toBe(true)
    }
    const dup = wf.extractResults({ outputs: [run(0, DET(0.1)), run(0, DET(0.4))] }, 1, cfg)
    expect(dup[0].boundingBox.x).toBe(0.1) // first entry for an index wins
    const weird = wf.extractResults({ outputs: [{ status: 'completed', asset_index: 0, outputs: 'nope' }] }, 1, cfg)
    expect(weird[0]).toEqual({ index: 0, ok: false, error: 'no focal point detected in this photo' })
  })
})

// ---------- capsule-detect ----------

describe('capsule-detect', () => {
  test('wrong key 401; bad, duplicate, expired or too many paths 400', async () => {
    const files = memFiles(uploads())
    expect((await detect.main({ ...base, __ow_headers: {}, storagePaths: P }, { files, now: NOW })).error.statusCode).toBe(401)
    expect((await detect.main({ ...base, storagePaths: ['image-extension/uploads/EXT_1.png'] }, { files, now: NOW })).error.statusCode).toBe(400)
    expect((await detect.main({ ...base, storagePaths: [P[0], P[0]] }, { files, now: NOW })).error.body.error).toBe('duplicate storagePath')
    expect((await detect.main({ ...base, storagePaths: [`subject/uploads/SUB_aaaa00000000-${NOW - 2 * 3600000}.png`] }, { files, now: NOW })).error.body.error).toMatch(/upload expired/)
    expect((await detect.main({ ...base, storagePaths: [] }, { files, now: NOW })).error.statusCode).toBe(400)
    expect((await detect.main({ ...base, storagePaths: Array.from({ length: 101 }, (_, i) => up(i.toString(16))) }, { files, now: NOW })).error.body.error).toMatch(/at most 100/)
    expect(files.write).not.toHaveBeenCalled()
  })
  test('missing upload 404; upload already used by another job 409', async () => {
    let files = memFiles({ [P[0]]: 'x' })
    expect((await detect.main({ ...base, storagePaths: [P[0], P[1]] }, { files, now: NOW, workflow: client() })).error.statusCode).toBe(404)
    files = memFiles({ ...uploads(), [wf.claimPath(P[1])]: 'CDJ_other' })
    const r = await detect.main({ ...base, storagePaths: P }, { files, now: NOW, workflow: client() })
    expect(r.error.statusCode).toBe(409)
    expect(files.store.has(P[0])).toBe(true) // nothing deleted: the other job owns it
  })
  test('submits one batch (one run per photo); no signed URL, token or credential returned or logged', async () => {
    const files = memFiles(uploads())
    const w = client()
    const r = await detect.main({ ...base, storagePaths: P }, { files, now: NOW, workflow: w, jobId: 'CDJ_00000000000000aa' })
    expect(r).toEqual({ statusCode: 200, body: { jobId: 'CDJ_00000000000000aa', batchId: BATCH, count: 3, status: 'pending' } })
    expect(w.submit).toHaveBeenCalledTimes(1)
    expect(w.submit.mock.calls[0][1]).toEqual(P.map(SIGNED))
    expect(files.generatePresignURL.mock.calls.map((c) => c[1])).toEqual(P.map(() => ({ expiryInSeconds: 1200, permissions: 'r' })))
    const job = JSON.parse(files.store.get(wf.jobPath('CDJ_00000000000000aa')))
    expect(job).toMatchObject({ batchId: BATCH, resultUrl: RESULT, storagePaths: P, count: 3, state: 'submitted' })
    expect(P.every((p) => files.store.get(wf.claimPath(p)) === 'CDJ_00000000000000aa')).toBe(true)
    expect(JSON.stringify(r)).not.toMatch(/SECRET|sig=|azureedge/)
    expect(allLogs()).not.toMatch(/SECRET|sig=|azureedge/)
    expect(allLogs()).not.toContain(KEY)
    expect(Files.init).not.toHaveBeenCalled()
  })
  test('unexpected result link → batch cancelled, uploads and claims deleted', async () => {
    const files = memFiles(uploads())
    const w = client({ submit: jest.fn(async () => ({ batchId: BATCH, resultHref: 'https://evil.example.com/steal', status: 'pending' })) })
    const r = await detect.main({ ...base, storagePaths: P }, { files, now: NOW, workflow: w })
    expect(r.error.statusCode).toBe(502)
    expect(w.cancel).toHaveBeenCalledWith(BATCH)
    expect([...files.store.keys()]).toEqual([])
  })
  test('Workflow API error → uploads and claims deleted, message without URLs', async () => {
    const files = memFiles(uploads())
    const w = client({ submit: jest.fn(async () => { throw new Error('Workflow API rejected the batch (HTTP 403: see https://x.example/doc)') }) })
    const r = await detect.main({ ...base, storagePaths: P }, { files, now: NOW, workflow: w })
    expect(r.error).toEqual({ statusCode: 502, body: { error: 'Workflow API rejected the batch (HTTP 403: see <url>' } })
    expect([...files.store.keys()]).toEqual([])
    expect(w.cancel).not.toHaveBeenCalled()
  })
  test('job record not saved after the batch started → batch cancelled, cleanup', async () => {
    const files = memFiles(uploads())
    const w = client()
    files.write.mockImplementation(async (p, c) => { if (p.startsWith('capsule-detect/jobs/')) throw new Error('disk'); files.store.set(p, String(c)) })
    const r = await detect.main({ ...base, storagePaths: P }, { files, now: NOW, workflow: w })
    expect(r.error.statusCode).toBe(502)
    expect(w.cancel).toHaveBeenCalledWith(BATCH)
    expect([...files.store.keys()]).toEqual([])
  })
})

// ---------- capsule-detect-status ----------

async function startedJob (w) {
  const files = memFiles(uploads())
  await detect.main({ ...base, storagePaths: P }, { files, now: NOW, workflow: w || client(), jobId: 'CDJ_00000000000000aa' })
  return files
}

describe('capsule-detect-status', () => {
  test('only our own job ids: bad format 400, unknown 404, Adobe batch id refused', async () => {
    const files = await startedJob()
    const w = client()
    expect((await status.main({ ...base, jobId: BATCH }, { files, workflow: w })).error.statusCode).toBe(400)
    expect((await status.main({ ...base, jobId: '../jobs/x' }, { files, workflow: w })).error.statusCode).toBe(400)
    expect((await status.main({ ...base, jobId: 'CDJ_ffffffffffffffff' }, { files, workflow: w })).error.statusCode).toBe(404)
    expect((await status.main({ ...base, __ow_headers: {}, jobId: 'CDJ_00000000000000aa' }, { files, workflow: w })).error.statusCode).toBe(401)
    expect(w.status).not.toHaveBeenCalled()
  })
  test('running → progress, nothing deleted', async () => {
    const files = await startedJob()
    const w = client({ status: jest.fn(async () => ({ status: 'running', assets: { total: 3, completed: 1, pending: 1, processing: 1, failed: 0 } })) })
    const r = await status.main({ ...base, jobId: 'CDJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(r.body).toEqual({ jobId: 'CDJ_00000000000000aa', batchId: BATCH, state: 'running', status: 'running', progress: { total: 3, completed: 1, failed: 0, pending: 1, processing: 1 } })
    expect(files.store.has(P[0])).toBe(true)
    expect(w.result).not.toHaveBeenCalled()
  })
  test("completed → results by asset_index from Adobe's stored result link, cleanup, repeat returns the same", async () => {
    const files = await startedJob()
    const w = client()
    const r = await status.main({ ...base, jobId: 'CDJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(r.body.state).toBe('done')
    expect(w.result).toHaveBeenCalledWith(RESULT)
    expect(r.body.results.map((x) => [x.index, x.ok, x.boundingBox.x])).toEqual([[0, true, 0.1], [1, true, 0.2], [2, true, 0.3]])
    expect(P.some((p) => files.store.has(p) || files.store.has(wf.claimPath(p)))).toBe(false)
    const again = await status.main({ ...base, jobId: 'CDJ_00000000000000aa' }, { files, workflow: client(), now: NOW + 120000 })
    expect(again.body.results).toEqual(r.body.results)
    expect(JSON.stringify(r.body)).not.toMatch(/sig=|azureedge|presignedUrl/)
  })
  test('failed batch with partial results → per-photo errors, cleanup', async () => {
    const files = await startedJob()
    const w = client({
      status: jest.fn(async () => ({ status: 'failed', assets: { total: 3, completed: 1, failed: 2 } })),
      result: jest.fn(async () => ({ outputs: [run(1, DET(0.2)), { status: 'failed', asset_index: 2, error: 'input asset not reachable (403)', outputs: [] }] }))
    })
    const r = await status.main({ ...base, jobId: 'CDJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(r.body.status).toBe('failed')
    expect(r.body.results.map((x) => x.ok ? 'ok' : x.error)).toEqual(['workflow batch failed', 'ok', 'workflow run failed: input asset not reachable (403)'])
    expect(files.store.has(P[1])).toBe(false)
  })
  test('result view temporarily unavailable → 502, nothing deleted; later closed with errors', async () => {
    const files = await startedJob()
    const w = client({ result: jest.fn(async () => { throw new Error('Workflow API result failed (HTTP 503)') }) })
    const r = await status.main({ ...base, jobId: 'CDJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(r.error.statusCode).toBe(502)
    expect(files.store.has(P[0])).toBe(true)
    const late = await status.main({ ...base, jobId: 'CDJ_00000000000000aa' }, { files, workflow: w, now: NOW + 45 * 60000 })
    expect(late.body.results.every((x) => x.error === 'Workflow result unavailable')).toBe(true)
    expect(files.store.has(P[0])).toBe(false)
  })
  test('still running after 30 minutes → cancelled, errors, cleanup', async () => {
    const files = await startedJob()
    const w = client({ status: jest.fn(async () => ({ status: 'running', assets: {} })) })
    const r = await status.main({ ...base, jobId: 'CDJ_00000000000000aa' }, { files, workflow: w, now: NOW + 31 * 60000 })
    expect(w.cancel).toHaveBeenCalledWith(BATCH)
    expect(r.body.status).toBe('cancelled')
    expect(r.body.results[0].error).toMatch(/timed out/)
    expect(files.store.has(P[2])).toBe(false)
  })
  test('a tampered result link in the job record is not followed', async () => {
    const files = await startedJob()
    const job = JSON.parse(files.store.get(wf.jobPath('CDJ_00000000000000aa')))
    files.store.set(wf.jobPath('CDJ_00000000000000aa'), JSON.stringify({ ...job, resultUrl: 'https://evil.example.com/x' }))
    const w = client()
    const r = await status.main({ ...base, jobId: 'CDJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(w.result).not.toHaveBeenCalled()
    expect(r.body.results.every((x) => x.error === 'unexpected result link')).toBe(true)
  })
})
