/*
* Workflow placement (shadow): capsule-place, capsule-place-status, capsule/placement.js
* — mocked tests (no network, no real storage, no real credentials). The result view
* and request fixtures are the REAL ones from the live SubjectPlacement-Test API run
* (batch …-20261118-c74e4836, signed URLs removed).
*/

jest.mock('@adobe/aio-sdk', () => ({
  Core: { Logger: jest.fn(), AuthClient: { resolveCredentials: jest.fn(), generateAccessToken: jest.fn() } },
  Files: { init: jest.fn() }
}))

const { Core, Files } = require('@adobe/aio-sdk')
const logger = { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() }
const pl = require('../actions/capsule/placement')
const wf = require('../actions/capsule/workflow')
const place = require('../actions/capsule-place/index.js')
const status = require('../actions/capsule-place-status/index.js')
const VIEW = require('./fixtures/placement/result-view.json')
const REQUEST = require('./fixtures/placement/request.json')

const KEY = 'stage-prototype-key'
const CFG = {
  PLACEMENT_WORKFLOW_ID: 'a1b8998f-fbc5-424e-b365-062b3d1a2d0b',
  PLACEMENT_IMAGE_NODE_ID: 'node-1795008514939-97bisl1g3',
  PLACEMENT_TEXT_NODE_ID: 'node_1795009651737_0khw1xex0_5_3zk703',
  PLACEMENT_SCRIPT_NODE_ID: 'node_1795008530656_2iwunx017_2_64eb9u'
}
const base = { PLUGIN_SHARED_KEY: KEY, __ow_headers: { 'x-plugin-key': KEY }, ...CFG }
const cfg = pl.placementConfig(CFG)
const NOW = 1795011000000
const up = (hex) => `subject/uploads/SUB_${hex.padEnd(12, '0')}-${NOW - 60000}.png`
const P = [up('aaaa'), up('bbbb')]
const BATCH = 'batch-a1b8998f-fbc5-424e-b365-062b3d1a2d0b-20261118-0000aaaa'
const RESULT = `https://run-workflow.adobe.io/batches/${BATCH}?format=preview`
const SIGNED = (p) => `https://firefly.azureedge.net/ns/${p}?sv=1&sp=r&sig=SECRET-${p.slice(-20)}`
const scriptOut = (run) => run.outputs.find((o) => o.node_id === CFG.PLACEMENT_SCRIPT_NODE_ID)
const REAL_PLAN = JSON.parse(scriptOut(VIEW.outputs[0]).content)
const clone = (o) => JSON.parse(JSON.stringify(o))
// a second request: the same photo for a second "Template Set" (different id → its own run)
const REQUEST_B = Object.assign(clone(REQUEST), { templateGeometryHash: 'fnv1a32:0000beef' })
const PLAN_B = Object.assign(clone(REAL_PLAN), { templateGeometryHash: 'fnv1a32:0000beef' })
const viewWith = (runs) => ({ outputs: runs.map((r, i) => Object.assign(clone(VIEW.outputs[0]), { asset_index: i },
  r === null ? {} : { outputs: VIEW.outputs[0].outputs.map((o) => o.node_id === CFG.PLACEMENT_SCRIPT_NODE_ID ? Object.assign({}, o, { content: typeof r === 'string' ? r : JSON.stringify(r) }) : o) })) })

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
const RUNS = [{ storagePath: P[0], request: REQUEST }, { storagePath: P[0], request: REQUEST_B }, { storagePath: P[1], request: REQUEST }]
function client (over) {
  return {
    submitBody: jest.fn(async () => ({ batchId: BATCH, resultHref: RESULT, status: 'pending' })),
    status: jest.fn(async () => ({ status: 'completed', assets: { total: 3, completed: 3, failed: 0 } })),
    result: jest.fn(async () => viewWith([REAL_PLAN, PLAN_B, REAL_PLAN])),
    cancel: jest.fn(async () => ({ status: 200 })),
    ...over
  }
}
const allLogs = () => [logger.info, logger.debug, logger.error, logger.warn].flatMap((f) => f.mock.calls.flat()).join('\n')

beforeEach(() => {
  jest.clearAllMocks()
  Core.Logger.mockReturnValue(logger)
})

describe('placement helpers', () => {
  test('the real plan from the live run validates against its request', () => {
    expect(pl.planProblems(REAL_PLAN, REQUEST)).toEqual([])
    expect(REAL_PLAN.plans).toHaveLength(5)
  })
  test('invalid plans are refused with the reason', () => {
    const missing = clone(REAL_PLAN); missing.plans.pop()
    expect(pl.planProblems(missing, REQUEST).join()).toMatch(/missing plan/)
    const extra = clone(REAL_PLAN); extra.plans.push(Object.assign(clone(extra.plans[0]), { layoutId: 'danis/9x9/up' }))
    expect(pl.planProblems(extra, REQUEST).join()).toMatch(/unexpected plan/)
    const dup = clone(REAL_PLAN); dup.plans.push(clone(dup.plans[0]))
    expect(pl.planProblems(dup, REQUEST).join()).toMatch(/duplicate plan/)
    const fill = clone(REAL_PLAN); fill.plans.find((p) => p.decision === 'fill').hostDependent = null
    expect(pl.planProblems(fill, REQUEST).join()).toMatch(/Fill must be host-dependent/)
    const bounds = clone(REAL_PLAN); bounds.plans.find((p) => p.decision === 'extend').graphicBounds = [0, 0, 1]
    expect(pl.planProblems(bounds, REQUEST).join()).toMatch(/bounds invalid/)
    const img = clone(REAL_PLAN); img.image.id = 'other.png'
    expect(pl.planProblems(img, REQUEST).join()).toMatch(/image id differs/)
    const errs = clone(REAL_PLAN); errs.errors = ['detection: boundingBox missing']
    expect(pl.planProblems(errs, REQUEST).join()).toMatch(/plan errors: detection/)
    const eng = clone(REAL_PLAN); delete eng.engine
    expect(pl.planProblems(eng, REQUEST).join()).toMatch(/engine source hashes/)
    expect(pl.planProblems('text', REQUEST)).toEqual(['not a JSON object'])
  })
  test('requests: structure checked, size limited', () => {
    expect(pl.requestProblem(REQUEST)).toBe('')
    expect(pl.requestProblem(Object.assign(clone(REQUEST), { schema: 'x' }))).toMatch(/placement-request v1/)
    expect(pl.requestProblem(Object.assign(clone(REQUEST), { image: { id: 'x' } }))).toMatch(/pixelSize/)
    expect(pl.requestProblem(Object.assign(clone(REQUEST), { products: [] }))).toMatch(/no products/)
    expect(pl.requestProblem(Object.assign(clone(REQUEST), { pad: 'x'.repeat(70000) }))).toMatch(/too large/)
  })
  test('batch body: per run the image node gets the read URL (external), the text node the request JSON text', () => {
    const body = pl.buildPlacementBatch(cfg, RUNS, (p) => 'URL:' + p)
    expect(body.workflow.workflowId).toBe(CFG.PLACEMENT_WORKFLOW_ID)
    expect(body.workflow.inputs).toHaveLength(3)
    expect(body.workflow.inputs[1]).toEqual([
      { node_id: CFG.PLACEMENT_IMAGE_NODE_ID, content: [{ presignedUrl: 'URL:' + P[0], storageType: 'external' }] },
      { node_id: CFG.PLACEMENT_TEXT_NODE_ID, content: JSON.stringify(REQUEST_B) }])
    expect(JSON.parse(body.workflow.inputs[0][1].content)).toEqual(REQUEST)
  })
  test('the REAL result view: plan extracted by asset_index from the Execute Script node and validated', () => {
    const r = pl.extractPlans(VIEW, [{ storagePath: P[0], request: REQUEST }], cfg)
    expect(r).toHaveLength(1)
    expect(r[0].ok).toBe(true)
    expect(r[0].plan).toEqual(REAL_PLAN)
  })
  test('runs out of order, partial failure, missing run, non-JSON output, unexpected structures', () => {
    const v = viewWith([REAL_PLAN, '{ broken', REAL_PLAN])
    v.outputs.reverse()
    v.outputs.push({ asset_index: 7, status: 'completed', outputs: [] }, null, { asset_index: 'x' })
    const failedRun = { asset_index: 3, status: 'failed', error: 'input asset not reachable (403)', outputs: [] }
    v.outputs.push(failedRun)
    const runs = RUNS.concat([{ storagePath: P[1], request: REQUEST }, { storagePath: P[1], request: REQUEST }])
    const r = pl.extractPlans(v, runs, cfg)
    expect(r.map((x) => x.ok ? 'ok' : x.error)).toEqual(['ok', 'Execute Script output is not JSON', 'ok', 'workflow run failed: input asset not reachable (403)', 'no result for this run'])
    expect(r[2].plan.templateGeometryHash).toBe(REQUEST.templateGeometryHash)
    // a plan made for another request (other Template Set) on a run is refused
    const swapped = pl.extractPlans(viewWith([PLAN_B]), [{ storagePath: P[0], request: REQUEST }], cfg)
    expect(swapped[0]).toEqual({ index: 0, ok: false, error: 'invalid placement plan: templateGeometryHash differs from the request' })
    expect(pl.extractPlans(null, RUNS, cfg).every((x) => /no outputs/.test(x.error))).toBe(true)
  })
})

describe('capsule-place', () => {
  test('key, runs and requests are checked before anything is touched', async () => {
    const files = memFiles(uploads())
    expect((await place.main({ ...base, __ow_headers: {}, runs: RUNS }, { files, now: NOW })).error.statusCode).toBe(401)
    expect((await place.main({ ...base, runs: [] }, { files, now: NOW })).error.statusCode).toBe(400)
    expect((await place.main({ ...base, runs: [{ storagePath: 'image-extension/uploads/x.png', request: REQUEST }] }, { files, now: NOW })).error.body.error).toMatch(/invalid storagePath/)
    expect((await place.main({ ...base, runs: [{ storagePath: P[0], request: { schema: 'x' } }] }, { files, now: NOW })).error.body.error).toMatch(/run 0: request must be/)
    expect((await place.main({ ...base, runs: Array.from({ length: 51 }, () => RUNS[0]) }, { files, now: NOW })).error.body.error).toMatch(/at most 50/)
    expect(files.write).not.toHaveBeenCalled()
    const r = await place.main({ ...CFG, PLUGIN_SHARED_KEY: KEY, __ow_headers: { 'x-plugin-key': KEY }, PLACEMENT_TEXT_NODE_ID: '', runs: RUNS }, { files, now: NOW })
    expect(r.error.statusCode).toBe(500)
  })
  test('one batch: 3 runs on 2 uploads (a photo with two Template Sets), each upload signed once; nothing secret returned or logged', async () => {
    const files = memFiles(uploads())
    const w = client()
    const r = await place.main({ ...base, runs: RUNS }, { files, now: NOW, workflow: w, jobId: 'CPJ_00000000000000aa' })
    expect(r).toEqual({ statusCode: 200, body: { jobId: 'CPJ_00000000000000aa', batchId: BATCH, runs: 3, status: 'pending' } })
    expect(files.generatePresignURL).toHaveBeenCalledTimes(2)
    const body = w.submitBody.mock.calls[0][0]
    expect(body.workflow.inputs.map((run) => run[0].content[0].presignedUrl)).toEqual([SIGNED(P[0]), SIGNED(P[0]), SIGNED(P[1])])
    const job = JSON.parse(files.store.get(pl.jobPath('CPJ_00000000000000aa')))
    expect(job).toMatchObject({ batchId: BATCH, resultUrl: RESULT, count: 3, storagePaths: P, state: 'submitted' })
    expect(JSON.stringify(r) + allLogs()).not.toMatch(/SECRET|sig=|azureedge/)
    expect(allLogs()).not.toContain(KEY)
    expect(Files.init).not.toHaveBeenCalled()
  })
  test('claimed by another placement job → 409; missing upload → 404', async () => {
    let files = memFiles({ ...uploads(), [pl.claimPath(P[1])]: 'CPJ_other' })
    expect((await place.main({ ...base, runs: RUNS }, { files, now: NOW, workflow: client() })).error.statusCode).toBe(409)
    expect(files.store.has(P[0])).toBe(true)
    files = memFiles({ [P[0]]: 'x' })
    expect((await place.main({ ...base, runs: RUNS }, { files, now: NOW, workflow: client() })).error.statusCode).toBe(404)
  })
  test('detection claims are separate: an upload claimed by capsule-detect is not blocked here', async () => {
    const files = memFiles({ ...uploads(), [wf.claimPath(P[0])]: 'CDJ_x' })
    expect((await place.main({ ...base, runs: RUNS }, { files, now: NOW, workflow: client() })).statusCode).toBe(200)
  })
  test('unexpected result link → cancelled + cleanup; API error → cleanup; unrecorded batch → cancelled', async () => {
    let files = memFiles(uploads())
    let w = client({ submitBody: jest.fn(async () => ({ batchId: BATCH, resultHref: 'https://evil.example.com/x', status: 'pending' })) })
    expect((await place.main({ ...base, runs: RUNS }, { files, now: NOW, workflow: w })).error.statusCode).toBe(502)
    expect(w.cancel).toHaveBeenCalledWith(BATCH)
    expect([...files.store.keys()]).toEqual([])
    files = memFiles(uploads())
    w = client({ submitBody: jest.fn(async () => { throw new Error('Workflow API rejected the batch (HTTP 400: invalid node)') }) })
    expect((await place.main({ ...base, runs: RUNS }, { files, now: NOW, workflow: w })).error.body.error).toBe('Workflow API rejected the batch (HTTP 400: invalid node)')
    expect([...files.store.keys()]).toEqual([])
    files = memFiles(uploads())
    w = client()
    files.write.mockImplementation(async (p, c) => { if (p.startsWith('capsule-place/jobs/')) throw new Error('disk'); files.store.set(p, String(c)) })
    expect((await place.main({ ...base, runs: RUNS }, { files, now: NOW, workflow: w })).error.statusCode).toBe(502)
    expect(w.cancel).toHaveBeenCalledWith(BATCH)
    expect([...files.store.keys()]).toEqual([])
  })
})

async function startedJob (w) {
  const files = memFiles(uploads())
  await place.main({ ...base, runs: RUNS }, { files, now: NOW, workflow: w || client(), jobId: 'CPJ_00000000000000aa' })
  return files
}

describe('capsule-place-status', () => {
  test('only our own placement job ids; detection job ids and Adobe batch ids refused', async () => {
    const files = await startedJob()
    const w = client()
    for (const bad of [BATCH, 'CDJ_00000000000000aa', '../x']) expect((await status.main({ ...base, jobId: bad }, { files, workflow: w })).error.statusCode).toBe(400)
    expect((await status.main({ ...base, jobId: 'CPJ_ffffffffffffffff' }, { files, workflow: w })).error.statusCode).toBe(404)
    expect((await status.main({ ...base, jobId: 'CPJ_00000000000000aa', offset: -1 }, { files, workflow: w })).error.statusCode).toBe(400)
    expect(w.status).not.toHaveBeenCalled()
  })
  test('running → progress only', async () => {
    const files = await startedJob()
    const w = client({ status: jest.fn(async () => ({ status: 'running', assets: { total: 3, completed: 1, processing: 2 } })) })
    const r = await status.main({ ...base, jobId: 'CPJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(r.body).toMatchObject({ state: 'running', status: 'running', progress: { total: 3, completed: 1, processing: 2 } })
    expect(files.store.has(P[0])).toBe(true)
  })
  test("completed → validated plans by run from Adobe's stored result link, cleanup, pages, repeat returns the same", async () => {
    const files = await startedJob()
    const w = client()
    const r = await status.main({ ...base, jobId: 'CPJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(w.result).toHaveBeenCalledWith(RESULT)
    expect(r.body).toMatchObject({ state: 'done', status: 'completed', total: 3, offset: 0, nextOffset: null })
    expect(r.body.results.map((x) => [x.index, x.ok, x.plan.templateGeometryHash])).toEqual([[0, true, REQUEST.templateGeometryHash], [1, true, 'fnv1a32:0000beef'], [2, true, REQUEST.templateGeometryHash]])
    expect(r.body.results[0].plan).toEqual(REAL_PLAN)
    expect(P.some((p) => files.store.has(p) || files.store.has(pl.claimPath(p)))).toBe(false)
    const again = await status.main({ ...base, jobId: 'CPJ_00000000000000aa' }, { files, workflow: client(), now: NOW + 120000 })
    expect(again.body.results).toEqual(r.body.results)
    expect(JSON.stringify(r.body)).not.toMatch(/sig=|sv=/)
  })
  test('pages of RESULTS_PAGE runs', async () => {
    const many = Array.from({ length: 23 }, (_, i) => ({ storagePath: P[i % 2], request: REQUEST }))
    const files = memFiles(uploads())
    const w = client({ result: jest.fn(async () => viewWith(many.map(() => REAL_PLAN))) })
    await place.main({ ...base, runs: many }, { files, now: NOW, workflow: w, jobId: 'CPJ_00000000000000bb' })
    const p1 = await status.main({ ...base, jobId: 'CPJ_00000000000000bb' }, { files, workflow: w, now: NOW + 60000 })
    const p3 = await status.main({ ...base, jobId: 'CPJ_00000000000000bb', offset: 20 }, { files, workflow: w, now: NOW + 60000 })
    expect([p1.body.total, p1.body.results.length, p1.body.nextOffset, p3.body.results.length, p3.body.nextOffset, p3.body.results[0].index]).toEqual([23, 10, 10, 3, null, 20])
  })
  test('failed batch with partial results; result unavailable → 502 then closed; timeout → cancelled; tampered link not followed', async () => {
    let files = await startedJob()
    let w = client({ status: jest.fn(async () => ({ status: 'failed', assets: {} })), result: jest.fn(async () => viewWith([REAL_PLAN])) })
    let r = await status.main({ ...base, jobId: 'CPJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(r.body.results.map((x) => x.ok ? 'ok' : x.error)).toEqual(['ok', 'workflow batch failed', 'workflow batch failed'])
    files = await startedJob()
    w = client({ result: jest.fn(async () => { throw new Error('HTTP 503') }) })
    expect((await status.main({ ...base, jobId: 'CPJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })).error.statusCode).toBe(502)
    expect(files.store.has(P[0])).toBe(true)
    r = await status.main({ ...base, jobId: 'CPJ_00000000000000aa' }, { files, workflow: w, now: NOW + 45 * 60000 })
    expect(r.body.results.every((x) => x.error === 'Workflow result unavailable')).toBe(true)
    expect(files.store.has(P[0])).toBe(false)
    files = await startedJob()
    w = client({ status: jest.fn(async () => ({ status: 'running' })) })
    r = await status.main({ ...base, jobId: 'CPJ_00000000000000aa' }, { files, workflow: w, now: NOW + 31 * 60000 })
    expect(w.cancel).toHaveBeenCalledWith(BATCH)
    expect(r.body.results[0].error).toMatch(/timed out/)
    files = await startedJob()
    const job = JSON.parse(files.store.get(pl.jobPath('CPJ_00000000000000aa')))
    files.store.set(pl.jobPath('CPJ_00000000000000aa'), JSON.stringify(Object.assign(job, { resultUrl: 'https://evil.example.com/x' })))
    w = client()
    r = await status.main({ ...base, jobId: 'CPJ_00000000000000aa' }, { files, workflow: w, now: NOW + 60000 })
    expect(w.result).not.toHaveBeenCalled()
    expect(r.body.results.every((x) => x.error === 'unexpected result link')).toBe(true)
  })
})
