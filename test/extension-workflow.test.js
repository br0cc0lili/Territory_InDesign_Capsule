/*
* Image Extension through the Creative Workflow — mocked tests (no network, no
* real credentials, synthetic images only). expand-image / expand-status keep the
* plugin contract; all generation is simulated as the workflow's canvas output.
*/

jest.mock('@adobe/aio-sdk', () => ({
  Core: {
    Logger: jest.fn(),
    AuthClient: { resolveCredentials: jest.fn(), generateAccessToken: jest.fn() }
  },
  Files: { init: jest.fn() }
}))

const fs = require('fs')
const path = require('path')
const Jimp = require('jimp')
const { Core } = require('@adobe/aio-sdk')
const logger = { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() }
Core.Logger.mockReturnValue(logger)

const xw = require('../actions/image-extension/workflow-extension')
const canvasMath = require('../actions/image-extension/canvas')
// the Creative Workflow versions — deployed in the separate package territory-app-extension
const expandImage = require('../actions/extension-workflow/expand-image.js')
const expandStatus = require('../actions/extension-workflow/expand-status.js')

const KEY = 'stage-prototype-key'
const WF = '11111111-2222-4333-8444-555555555555'
const NODES = { EXTENSION_BASE_NODE_ID: 'node-base-1', EXTENSION_MASK_NODE_ID: 'node-mask-2', EXTENSION_PROMPT_NODE_ID: 'node-prompt-3', EXTENSION_OUTPUT_NODE_ID: 'node-expand-4' }
const CFG = { EXTENSION_WORKFLOW_ID: WF, ...NODES, EXTENSION_CANVAS_WIDTH: 256, EXTENSION_CANVAS_HEIGHT: 256 }
const base = { PLUGIN_SHARED_KEY: KEY, __ow_headers: { 'x-plugin-key': KEY }, ...CFG }
const working = { source: { width: 120, height: 80 }, size: { width: 120, height: 120 }, inset: { top: 0, right: 0, bottom: 40, left: 0 } }
const UPLOAD = 'image-extension/uploads/EXT_0123abcd-1.jpg'
const req = { ...base, planId: 'EXT_0123abcd', storagePath: UPLOAD, contentType: 'image/jpeg', working }
const BATCH = 'batch-abcdef1234567890'
const RESULT_HREF = `https://run-workflow.adobe.io/batches/${BATCH}?format=preview`
const OUT_URL = 'https://ffestorageprod.blob.core.windows.net/out/expanded.png?sig=OUTSIG'
const ims = { client_id: 'cid', client_secret: 'SECRET-VALUE', org_id: 'org@AdobeOrg', scopes: ['openid', 'firefly_api', 'ff_apis'] }
const jwt = (payload) => ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.')
const TOKEN = jwt({ user_id: 'tech@techacct.adobe.com', marker: 'TOKEN-VALUE' })

// App Builder Files fake (in memory)
function fakeFiles () {
  const store = new Map()
  const times = new Map()
  return {
    store,
    times,
    read: jest.fn(async (p) => { if (!store.has(p)) throw new Error('not found'); return store.get(p) }),
    write: jest.fn(async (p, data) => { store.set(p, Buffer.isBuffer(data) ? data : Buffer.from(String(data))); times.set(p, new Date().toISOString()) }),
    delete: jest.fn(async (p) => { store.delete(p); times.delete(p) }),
    list: jest.fn(async (prefix) => [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, lastModified: times.get(name) || new Date().toISOString() }))),
    generatePresignURL: jest.fn(async (p, o) => `https://acct.blob.core.windows.net/c/${p}?sig=SIGNED&perm=${o.permissions}`)
  }
}

function fakeWorkflow (over) {
  return Object.assign({
    submitBody: jest.fn(async () => ({ batchId: BATCH, resultHref: RESULT_HREF, status: 'pending' })),
    status: jest.fn(async () => ({ status: 'running', assets: { total: 1, processing: 1 } })),
    result: jest.fn(),
    cancel: jest.fn(async () => ({}))
  }, over || {})
}

// synthetic source: a horizontal red→yellow gradient (no real assets)
async function syntheticSource (w, h, mime) {
  const img = new Jimp(w, h)
  img.scan(0, 0, w, h, function (x, y, i) { this.bitmap.data[i] = 220; this.bitmap.data[i + 1] = Math.round(200 * x / w); this.bitmap.data[i + 2] = 30; this.bitmap.data[i + 3] = 255 })
  return img.getBufferAsync(mime || Jimp.MIME_PNG)
}

// what the workflow's Expand Image node would return for the CURRENT tile: its base image
// with every mask-white pixel replaced by a generated colour (default green); optional rescale
const tilePath = (files, jobId, kind) => { const r = JSON.parse(String(files.store.get(xw.jobPath(jobId)))); return xw.workPath(jobId, `tile${r.tileIndex + 1}-${kind}`) }
async function simulatedOutput (files, jobId, outW, outH, colour) {
  const c = colour || [40, 170, 60]
  const b = await Jimp.read(files.store.get(tilePath(files, jobId, 'base.jpg')))
  const m = await Jimp.read(files.store.get(tilePath(files, jobId, 'mask.png')))
  b.scan(0, 0, b.bitmap.width, b.bitmap.height, function (x, y, i) {
    if (m.bitmap.data[i] > 127) { this.bitmap.data[i] = c[0]; this.bitmap.data[i + 1] = c[1]; this.bitmap.data[i + 2] = c[2] }
  })
  if (outW) b.resize(outW, outH, Jimp.RESIZE_BICUBIC)
  return b.getBufferAsync(Jimp.MIME_PNG)
}

const view = (content) => ({ outputs: [{ asset_index: 0, status: 'completed', outputs: [{ node_id: 'node-mask-2', status: 'completed', content: [] }, { node_id: 'node-expand-4', status: 'completed', content }] }] })

async function startJob (over, deps) {
  const files = (deps && deps.files) || fakeFiles()
  files.store.set(UPLOAD, await syntheticSource(120, 80, Jimp.MIME_JPEG))
  const workflow = (deps && deps.workflow) || fakeWorkflow()
  const r = await expandImage.main({ ...req, ...(over || {}) }, Object.assign({ files, workflow }, deps || {}))
  return { r, files, workflow }
}

beforeEach(() => {
  jest.clearAllMocks()
  Core.Logger.mockReturnValue(logger)
  Core.AuthClient.resolveCredentials.mockReturnValue({ credentials: { clientId: 'cid', clientSecret: 'SECRET-VALUE', orgId: 'org@AdobeOrg', scopes: ims.scopes }, env: 'prod' })
  Core.AuthClient.generateAccessToken.mockResolvedValue({ access_token: TOKEN, expires_in: 86399 })
})

describe('configuration', () => {
  test('no workflow configured → 500 "not configured", nothing submitted, temp upload removed (no AI fallback)', async () => {
    const files = fakeFiles()
    files.store.set(UPLOAD, Buffer.from('x'))
    const workflow = fakeWorkflow()
    const r = await expandImage.main({ ...req, EXTENSION_WORKFLOW_ID: '' }, { files, workflow })
    expect(r.error.statusCode).toBe(500)
    expect(r.error.body.error).toMatch(/Image Extension workflow not configured/)
    expect(workflow.submitBody).not.toHaveBeenCalled()
    expect(files.store.has(UPLOAD)).toBe(false)
    const s = await expandStatus.main({ ...base, EXTENSION_CANVAS_WIDTH: '', jobId: 'EXJ_0123456789abcdef' }, { files, workflow })
    expect(s.error.statusCode).toBe(500)
  })
  test('config parsing: canvas, node ids, output hosts', () => {
    const c = xw.extensionConfig(base)
    expect(c).toMatchObject({ workflowId: WF, baseNodeId: 'node-base-1', maskNodeId: 'node-mask-2', promptNodeId: 'node-prompt-3', outputNodeId: 'node-expand-4', canvas: { width: 256, height: 256 } })
    expect(c.outputHosts).toEqual(xw.DEFAULT_OUTPUT_HOSTS)
    expect(() => xw.extensionConfig({ ...base, EXTENSION_MASK_NODE_ID: 'bad id!' })).toThrow(/not configured/)
    expect(() => xw.extensionConfig({ ...base, EXTENSION_CANVAS_WIDTH: 5000 })).toThrow(/CANVAS/)
    expect(xw.extensionConfig({ ...base, EXTENSION_OUTPUT_HOSTS: '.example.net, cdn.example.org' }).outputHosts).toEqual(['.example.net', 'cdn.example.org'])
  })
  test('the actions never reach a direct AI API (no Firefly / Photoshop client in the extension path)', () => {
    for (const f of ['actions/extension-workflow/expand-image.js', 'actions/extension-workflow/expand-status.js', 'actions/image-extension/workflow-extension.js', 'actions/image-extension/canvas.js']) {
      const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
      expect(src).not.toMatch(/require\(['"][^'"]*(firefly|photoshop)[^'"]*['"]\)|firefly-api\.adobe\.io|image\.adobe\.io|expand-async|\/v3\/images/i)
    }
  })
})

describe('expand-image', () => {
  test('400 on an invalid request, nothing touched', async () => {
    const files = fakeFiles()
    const r = await expandImage.main({ ...req, planId: 'bad' }, { files })
    expect(r.error.statusCode).toBe(400)
    expect(files.read).not.toHaveBeenCalled()
  })
  test('base + mask on the fixed canvas, ONE batch run, job record; plugin contract kept; no signed URL / token in the response', async () => {
    const { r, files, workflow } = await startJob({ prompt: '  wet asphalt, dusk  ' })
    expect(r.statusCode).toBe(200)
    expect(r.body).toMatchObject({ planId: 'EXT_0123abcd', statusUrl: null, uploadId: null, batchId: BATCH, workingSource: { width: 120, height: 80, contentType: 'image/jpeg' } })
    expect(r.body.jobId).toMatch(xw.JOB_ID)
    const fit = canvasMath.fitRegion(120, 120, { width: 256, height: 256 })
    expect(r.body.fireflyRequest).toMatchObject({ engine: 'creative-workflow', workflowId: WF, batchId: BATCH, canvas: { width: 256, height: 256 }, tiles: [{ x: 0, y: 0, width: 120, height: 120 }], runs: 1, prompt: 'wet asphalt, dusk', promptSent: true })

    // the batch: exactly one run, base / mask URLs + the trimmed prompt
    expect(workflow.submitBody).toHaveBeenCalledTimes(1)
    const body = workflow.submitBody.mock.calls[0][0]
    expect(body.workflow.workflowId).toBe(WF)
    expect(body.workflow.inputs).toHaveLength(1)
    const run = body.workflow.inputs[0]
    expect(run.map((n) => n.node_id)).toEqual(['node-base-1', 'node-mask-2', 'node-prompt-3'])
    expect(run[0].content[0]).toEqual({ presignedUrl: expect.stringContaining(xw.workPath(r.body.jobId, 'tile1-base.jpg')), storageType: 'external' })
    expect(run[1].content[0].presignedUrl).toContain(xw.workPath(r.body.jobId, 'tile1-mask.png'))
    expect(run[2].content).toBe('wet asphalt, dusk')
    expect(files.generatePresignURL).toHaveBeenCalledWith(xw.workPath(r.body.jobId, 'tile1-base.jpg'), { expiryInSeconds: xw.READ_URL_SECONDS, permissions: 'r' })

    // base / mask images
    const b = await Jimp.read(files.store.get(xw.workPath(r.body.jobId, 'tile1-base.jpg')))
    const m = await Jimp.read(files.store.get(xw.workPath(r.body.jobId, 'tile1-mask.png')))
    expect([b.bitmap.width, b.bitmap.height, m.bitmap.width, m.bitmap.height]).toEqual([256, 256, 256, 256])
    // known = the source rows 0..79 of the 120×120 region, mapped onto the canvas (nearest)
    let maskWrong = 0; let greyWrong = 0
    const s = { x: 0, y: 0, width: 256, height: Math.ceil(80 * fit.k.y - 0.5) }
    m.scan(0, 0, 256, 256, function (x, y, i) {
      const inside = Math.floor((y - fit.target.y + 0.5) / fit.k.y) < 80
      const v = this.bitmap.data[i]
      if (!((inside && v === 0) || (!inside && v === 255)) || this.bitmap.data[i + 1] !== v || this.bitmap.data[i + 2] !== v) maskWrong++
      const bx = (y * 256 + x) * 4
      if (!inside && (y < s.y - 6 || y > s.y + s.height + 6) && Math.abs(b.bitmap.data[bx] - 128) > 3) greyWrong++ // ±6: bicubic upscaling (×2.13) blends the edge rows
    })
    expect(maskWrong).toBe(0) // binary: black exactly over the source rectangle, white elsewhere
    expect(greyWrong).toBe(0) // neutral grey outside the source
    // the working-size source kept for the result step; temp upload removed
    const comp = await Jimp.read(files.store.get(xw.workPath(r.body.jobId, 'composite.png')))
    expect([comp.bitmap.width, comp.bitmap.height]).toEqual([120, 120])
    expect(files.store.has(UPLOAD)).toBe(false)
    // job record: our id ↔ batch, no signed URL
    const rec = JSON.parse(String(files.store.get(xw.jobPath(r.body.jobId))))
    expect(rec).toMatchObject({ jobId: r.body.jobId, planId: 'EXT_0123abcd', batchId: BATCH, resultUrl: RESULT_HREF, state: 'submitted', canvas: { width: 256, height: 256 } })
    const out = JSON.stringify(r) + JSON.stringify(rec)
    expect(out).not.toContain('SIGNED')
    expect(out).not.toContain('TOKEN-VALUE')
  })
  test('empty prompt: the prompt input is left out — or EXTENSION_EMPTY_PROMPT is sent when configured', async () => {
    let j = await startJob({ prompt: '   ' })
    let run = j.workflow.submitBody.mock.calls[0][0].workflow.inputs[0]
    expect(run.map((n) => n.node_id)).toEqual(['node-base-1', 'node-mask-2'])
    expect(j.r.body.fireflyRequest.promptSent).toBe(false)
    j = await startJob({ EXTENSION_EMPTY_PROMPT: 'continue the scene naturally' })
    run = j.workflow.submitBody.mock.calls[0][0].workflow.inputs[0]
    expect(run[2]).toEqual({ node_id: 'node-prompt-3', content: 'continue the scene naturally' })
  })
  test('an unexpected result link cancels the batch and removes every work file', async () => {
    const workflow = fakeWorkflow({ submitBody: jest.fn(async () => ({ batchId: BATCH, resultHref: 'https://evil.example/batches/x' })) })
    const { r, files } = await startJob({}, { workflow })
    expect(r.error.statusCode).toBe(502)
    expect(workflow.cancel).toHaveBeenCalledWith(BATCH)
    expect([...files.store.keys()].filter((k) => k.startsWith(xw.WORK_PREFIX) || k.startsWith(xw.JOB_PREFIX))).toEqual([])
  })
  test('a rejected batch → 502, work files and upload removed', async () => {
    const workflow = fakeWorkflow({ submitBody: jest.fn(async () => { throw new Error('Workflow API rejected the batch (HTTP 400)') }) })
    const { r, files } = await startJob({}, { workflow })
    expect(r.error.statusCode).toBe(502)
    expect(r.error.body.error).toMatch(/rejected/)
    expect([...files.store.keys()]).toEqual([])
  })
  test('real Workflow client against mocked fetch: only run-workflow.adobe.io is called (token from the S2S credential, never returned)', async () => {
    const hosts = []
    global.fetch = jest.fn(async (url) => {
      hosts.push(new URL(url).hostname)
      return { status: 202, ok: true, json: async () => ({ batchId: BATCH, status: 'pending', links: { result: { href: RESULT_HREF } } }) }
    })
    const files = fakeFiles()
    files.store.set(UPLOAD, await syntheticSource(120, 80, Jimp.MIME_JPEG))
    const r = await expandImage.main({ ...req, __ims_oauth_s2s: ims }, { files })
    expect(r.statusCode).toBe(200)
    expect([...new Set(hosts)]).toEqual(['run-workflow.adobe.io'])
    expect(JSON.stringify(r)).not.toContain('TOKEN-VALUE')
    expect(JSON.stringify(r)).not.toContain('SECRET-VALUE')
  })
  test('old jobs / results are cleaned up (best effort)', async () => {
    const files = fakeFiles()
    await files.write(xw.resultPath('EXJ_aaaaaaaaaaaaaaaa'), Buffer.from('old'))
    await files.write(xw.jobPath('EXJ_aaaaaaaaaaaaaaaa'), '{}')
    files.times.clear()
    files.times.set(xw.resultPath('EXJ_aaaaaaaaaaaaaaaa'), '2026-11-17T00:00:00Z')
    files.times.set(xw.jobPath('EXJ_aaaaaaaaaaaaaaaa'), '2026-11-17T00:00:00Z')
    const { r } = await startJob({}, { files, now: Date.parse('2026-11-19T12:00:00Z') })
    expect(r.statusCode).toBe(200)
    expect(files.store.has(xw.resultPath('EXJ_aaaaaaaaaaaaaaaa'))).toBe(false)
    expect(files.store.has(xw.jobPath(r.body.jobId))).toBe(true)
  })
})

describe('expand-status', () => {
  test('rejects anything but our own job ids (Firefly ids, batch ids, URLs) — no Workflow call', async () => {
    const workflow = fakeWorkflow()
    for (const jobId of [undefined, '', 'urn:ff:jobs:epo1:x', BATCH, RESULT_HREF, 'EXJ_123', 'EXJ_0123456789abcdeg', '../EXJ_0123456789abcdef']) {
      const r = await expandStatus.main({ ...base, jobId }, { files: fakeFiles(), workflow })
      expect(r.error.statusCode).toBe(400)
    }
    const r = await expandStatus.main({ ...base, jobId: 'EXJ_0123456789abcdef' }, { files: fakeFiles(), workflow })
    expect(r.error.statusCode).toBe(404)
    expect(workflow.status).not.toHaveBeenCalled()
  })
  test('running → { status: running }', async () => {
    const { r, files, workflow } = await startJob()
    const s = await expandStatus.main({ ...base, jobId: r.body.jobId, statusUrl: 'https://evil.example/x' }, { files, workflow })
    expect(s.body).toMatchObject({ status: 'running', jobId: r.body.jobId })
    expect(workflow.status).toHaveBeenCalledWith(BATCH)
  })
  test('completed → the canvas is mapped back to exactly working.size: source in place, generated area below; work files removed; repeated calls return the same result', async () => {
    const { r, files, workflow } = await startJob()
    const jobId = r.body.jobId
    const output = await simulatedOutput(files, jobId)
    workflow.status.mockResolvedValue({ status: 'completed', assets: { total: 1, completed: 1 } })
    workflow.result.mockResolvedValue(view([{ presignedUrl: OUT_URL, storageType: 'external' }]))
    const download = jest.fn(async () => output)
    const s = await expandStatus.main({ ...base, jobId }, { files, workflow, download })
    expect(s.body).toMatchObject({ status: 'succeeded', jobId, size: { width: 120, height: 120 }, outputSize: { width: 256, height: 256 }, outputScale: 1 })
    expect(s.body.outputUrl).toContain(xw.resultPath(jobId))
    expect(workflow.result).toHaveBeenCalledWith(RESULT_HREF)
    expect(download.mock.calls[0][1]).toBe(OUT_URL)
    expect(download.mock.calls[0][2]).toEqual(xw.DEFAULT_OUTPUT_HOSTS)
    const img = await Jimp.read(files.store.get(xw.resultPath(jobId)))
    expect([img.bitmap.width, img.bitmap.height]).toEqual([120, 120])
    const px = (x, y) => Jimp.intToRGBA(img.getPixelColor(x, y))
    // source region = the source (red→yellow), generated region = green
    const srcPx = px(60, 40); const genPx = px(60, 100); const firstGen = px(60, 81)
    expect(srcPx.r).toBeGreaterThan(190); expect(srcPx.b).toBeLessThan(70)
    expect(genPx.g).toBeGreaterThan(150); expect(genPx.r).toBeLessThan(80)
    expect(firstGen.g).toBeGreaterThan(firstGen.r) // alignment: no source bleeding into the generated rows
    expect(rec(files, jobId).workFiles.every((k) => !files.store.has(k))).toBe(true)
    expect(rec(files, jobId).state).toBe('done')
    workflow.status.mockClear()
    const again = await expandStatus.main({ ...base, jobId }, { files, workflow, download })
    expect(again.body).toMatchObject({ status: 'succeeded', size: { width: 120, height: 120 } })
    expect(workflow.status).not.toHaveBeenCalled()
    expect(JSON.stringify(s) + JSON.stringify(rec(files, jobId))).not.toContain('OUTSIG')
  })
  test('a uniformly rescaled canvas output is accepted; a different aspect is refused', async () => {
    let j = await startJob()
    j.workflow.status.mockResolvedValue({ status: 'completed' })
    j.workflow.result.mockResolvedValue(view([{ presignedUrl: OUT_URL }]))
    const big = await simulatedOutput(j.files, j.r.body.jobId, 512, 512)
    let s = await expandStatus.main({ ...base, jobId: j.r.body.jobId }, { files: j.files, workflow: j.workflow, download: async () => big })
    expect(s.body).toMatchObject({ status: 'succeeded', size: { width: 120, height: 120 }, outputScale: 2 })
    j = await startJob()
    j.workflow.status.mockResolvedValue({ status: 'completed' })
    j.workflow.result.mockResolvedValue(view([{ presignedUrl: OUT_URL }]))
    const wrong = await simulatedOutput(j.files, j.r.body.jobId, 300, 256)
    s = await expandStatus.main({ ...base, jobId: j.r.body.jobId }, { files: j.files, workflow: j.workflow, download: async () => wrong })
    expect(s.body.status).toBe('failed')
    expect(s.body.error).toMatch(/can't be aligned/)
  })
  test('output URLs: only allowed storage hosts; the configured output node; failed runs reported', async () => {
    const cfg = xw.extensionConfig(base)
    expect(xw.outputUrlFromView(view([{ presignedUrl: 'https://evil.example/x.png' }]), cfg).error).toMatch(/unexpected host/)
    expect(xw.outputUrlFromView(view([{ presignedUrl: 'http://ffestorageprod.blob.core.windows.net/x.png' }]), cfg).error).toBeTruthy()
    expect(xw.outputUrlFromView(view({ outputs: [{ image: { url: OUT_URL } }] }), cfg).url).toBe(OUT_URL)
    expect(xw.outputUrlFromView(view(OUT_URL), cfg).url).toBe(OUT_URL)
    expect(xw.outputUrlFromView({ outputs: [{ asset_index: 0, status: 'completed', outputs: [{ node_id: 'other', content: [{ presignedUrl: OUT_URL }] }] }] }, cfg).error).toMatch(/node-expand-4 missing/)
    expect(xw.outputUrlFromView({ outputs: [{ asset_index: 0, status: 'failed', error: 'quota' }] }, cfg).error).toMatch(/failed: quota/)
    const noNode = { ...cfg, outputNodeId: '' }
    const two = { outputs: [{ asset_index: 0, status: 'completed', outputs: [{ node_id: 'a', content: [{ presignedUrl: OUT_URL }] }, { node_id: 'b', content: [{ presignedUrl: OUT_URL }] }] }] }
    expect(xw.outputUrlFromView(two, noNode).error).toMatch(/EXTENSION_OUTPUT_NODE_ID/)
    expect(xw.outputUrlFromView({ outputs: [{ asset_index: 0, outputs: [{ node_id: 'a', content: [{ presignedUrl: OUT_URL }] }] }] }, noNode).url).toBe(OUT_URL)
  })
  test('failed batch → failed with the reason, work files removed', async () => {
    const { r, files, workflow } = await startJob()
    workflow.status.mockResolvedValue({ status: 'failed' })
    workflow.result.mockResolvedValue({ outputs: [{ asset_index: 0, status: 'failed', error: 'content policy' }] })
    const s = await expandStatus.main({ ...base, jobId: r.body.jobId }, { files, workflow })
    expect(s.body).toMatchObject({ status: 'failed' })
    expect(s.body.error).toMatch(/content policy/)
    expect([...files.store.keys()].filter((k) => k.startsWith(xw.WORK_PREFIX))).toEqual([])
  })
  test('transient download errors are retried on the next poll, then reported failed', async () => {
    const { r, files, workflow } = await startJob()
    workflow.status.mockResolvedValue({ status: 'completed' })
    workflow.result.mockResolvedValue(view([{ presignedUrl: OUT_URL }]))
    const download = jest.fn(async () => { throw new Error('download of the generated image failed (HTTP 503)') })
    const states = []
    for (let i = 0; i < xw.MAX_FINISH_ATTEMPTS; i++) states.push((await expandStatus.main({ ...base, jobId: r.body.jobId }, { files, workflow, download })).body.status)
    expect(states).toEqual(['running', 'running', 'failed'])
  })
  test('still running after MAX_JOB_MINUTES → cancelled, failed', async () => {
    const { r, files, workflow } = await startJob({}, { now: Date.parse('2026-11-19T10:00:00Z') })
    const s = await expandStatus.main({ ...base, jobId: r.body.jobId }, { files, workflow, now: Date.parse('2026-11-19T10:16:00Z') })
    expect(s.body.status).toBe('failed')
    expect(s.body.error).toMatch(/timed out/)
    expect(workflow.cancel).toHaveBeenCalledWith(BATCH)
  })
})

function rec (files, jobId) { return JSON.parse(String(files.store.get(xw.jobPath(jobId)))) }

describe('tiles: working targets larger than the canvas, generated at full resolution', () => {
  // a small canvas (256) and a 336×250 target = the 2688×2001 case scaled down by 8
  const tw = { source: { width: 336, height: 200 }, size: { width: 336, height: 250 }, inset: { top: 0, right: 0, bottom: 50, left: 0 } }
  const TB = { ...base, EXTENSION_CANVAS_WIDTH: 256, EXTENSION_CANVAS_HEIGHT: 256 }
  test('2 tiles = 2 sequential workflow runs; tile 2 protects what tile 1 generated; known pixels never change; result exactly working.size', async () => {
    const files = fakeFiles()
    files.store.set(UPLOAD, await syntheticSource(336, 200, Jimp.MIME_PNG))
    let n = 0
    const workflow = fakeWorkflow({ submitBody: jest.fn(async () => { n++; return { batchId: BATCH + n, resultHref: `https://run-workflow.adobe.io/batches/${BATCH + n}?format=preview`, status: 'pending' } }) })
    const r = await expandImage.main({ ...TB, planId: 'EXT_0123abcd', storagePath: UPLOAD, contentType: 'image/png', working: tw }, { files, workflow })
    expect(r.statusCode).toBe(200)
    expect(r.body.fireflyRequest).toMatchObject({ runs: 2, tiles: [{ x: 0, y: 0, width: 256, height: 250 }, { x: 80, y: 0, width: 256, height: 250 }] })
    const jobId = r.body.jobId
    workflow.status.mockResolvedValue({ status: 'completed' })
    workflow.result.mockResolvedValue(view([{ presignedUrl: OUT_URL }]))
    // tile 1 generates GREEN
    const out1 = await simulatedOutput(files, jobId, 0, 0, [40, 170, 60])
    let s = await expandStatus.main({ ...TB, jobId }, { files, workflow, download: async () => out1 })
    expect(s.body).toMatchObject({ status: 'running', tile: 2, tiles: 2 })
    expect(workflow.submitBody).toHaveBeenCalledTimes(2)
    expect(rec(files, jobId)).toMatchObject({ tileIndex: 1, appliedTiles: 1, batches: [BATCH + 1, BATCH + 2] })
    // tile 2's mask: black over the source AND over tile 1's generated area (region x 0..175), white only for x ≥ 176 in the bottom strip
    const m2 = await Jimp.read(files.store.get(xw.workPath(jobId, 'tile2-mask.png')))
    const fit = canvasMath.fitRegion(256, 250, { width: 256, height: 256 })
    const at = (rx, ry) => Jimp.intToRGBA(m2.getPixelColor(Math.round(fit.target.x + (rx + 0.5) * fit.k.x - 0.5), Math.round(fit.target.y + (ry + 0.5) * fit.k.y - 0.5))).r
    expect([at(10, 100), at(100, 225), at(170, 240), at(200, 225), at(250, 245)]).toEqual([0, 0, 0, 255, 255])
    // tile 2 generates BLUE
    const out2 = await simulatedOutput(files, jobId, 0, 0, [40, 60, 200])
    s = await expandStatus.main({ ...TB, jobId }, { files, workflow, download: async () => out2 })
    expect(s.body).toMatchObject({ status: 'succeeded', size: { width: 336, height: 250 }, runs: 2 })
    const img = await Jimp.read(files.store.get(xw.resultPath(jobId)))
    expect([img.bitmap.width, img.bitmap.height]).toEqual([336, 250])
    const px = (x, y) => Jimp.intToRGBA(img.getPixelColor(x, y))
    expect(px(168, 100).r).toBeGreaterThan(190) // source untouched
    expect(px(120, 230).g).toBeGreaterThan(150) // tile 1 (green), also inside tile 2's region: not overwritten
    expect(px(300, 230).b).toBeGreaterThan(150) // tile 2 (blue): only where nothing was known
    expect(rec(files, jobId).workFiles.every((k) => !files.store.has(k))).toBe(true)
  })
  test('production size: 2688×2001 on 2048² = 2 full-resolution tiles; one tile applied in reasonable time', async () => {
    const w = { source: { width: 2688, height: 1793 }, size: { width: 2688, height: 2001 }, inset: { top: 0, right: 0, bottom: 208, left: 0 } }
    const C = { width: 2048, height: 2048 }
    const tiles = canvasMath.planTiles(w, C)
    expect(tiles).toEqual([{ x: 0, y: 0, width: 2048, height: 2001 }, { x: 640, y: 0, width: 2048, height: 2001 }])
    expect(tiles.every((r) => canvasMath.fitRegion(r.width, r.height, C).scale >= 1)).toBe(true)
    const comp = await new Jimp(2688, 2001, 0x808080ff).getBufferAsync(Jimp.MIME_PNG)
    const out = await new Jimp(2048, 2048, 0x28aa3cff).getBufferAsync(Jimp.MIME_PNG)
    const t0 = Date.now()
    const a = await xw.applyTileOutput(comp, out, w, tiles, 0, C)
    const ms = Date.now() - t0
    const img = await Jimp.read(a.composite)
    expect([img.bitmap.width, img.bitmap.height]).toEqual([2688, 2001])
    console.log(`applyTileOutput 2048×2001 tile into 2688×2001 (under jest coverage): ${ms} ms`)
    expect(ms).toBeLessThan(90000)
  }, 180000)
})

describe('published workflow "Image Extension" ↔ Stage configuration', () => {
  const yaml = require('js-yaml')
  const def = require('./fixtures/extension/workflow-definition.json')
  const app = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'app.config.yaml'), 'utf8'))
  const actions = app.application.runtimeManifest.packages['territory-app-extension'].actions
  const ext = (a) => Object.fromEntries(Object.entries(actions[a].inputs).filter(([k]) => k.startsWith('EXTENSION_')))
  const node = (id) => def.actions.find((a) => a.actionId === id)
  const into = (id) => def.connections.filter((c) => c.connectionSource === id).map(({ connectionSource, sourcePort, connectionTarget, targetPort }) => ({ connectionSource, sourcePort, connectionTarget, targetPort }))

  test('expand-image and expand-status use the same EXTENSION_* settings', () => {
    expect(ext('expand-image')).toEqual(ext('expand-status'))
    expect(ext('expand-image').EXTENSION_WORKFLOW_ID).toBe(def.workflowId)
    expect(def.workflowSource).toBe('published')
  })
  test('node ids and connections: base → Expand input-images, mask → masks (PNG), text → prompt; output = Expand image 2048 × 2048', () => {
    const c = xw.extensionConfig({ ...ext('expand-image') })
    const expand = node(c.outputNodeId)
    expect(expand.actionType).toBe('gen-expand')
    expect(expand.parameters).toEqual({ width: c.canvas.width, height: c.canvas.height })
    expect(node(c.baseNodeId).actionType).toBe('input-images')
    expect(into(c.baseNodeId)).toEqual([{ connectionSource: c.baseNodeId, sourcePort: 'outputs', connectionTarget: c.outputNodeId, targetPort: 'input-images' }])
    expect(node(c.maskNodeId).actionType).toBe('input-images')
    expect(into(c.maskNodeId)).toEqual([{ connectionSource: c.maskNodeId, sourcePort: 'outputs', connectionTarget: c.outputNodeId, targetPort: 'masks' }])
    expect(node(c.promptNodeId).actionType).toBe('input-text')
    expect(into(c.promptNodeId)).toEqual([{ connectionSource: c.promptNodeId, sourcePort: 'outputs', connectionTarget: c.outputNodeId, targetPort: 'prompt' }])
    // port formats: the base is sent as JPEG, the mask as PNG
    const port = (n) => expand.inputs.find((i) => i.name === n)
    expect(port('input-images').mimeTypes).toContain('image/jpeg')
    expect(port('masks').mimeTypes).toEqual(['image/png'])
    expect(port('prompt').mimeTypes).toContain('text/plain')
  })
  test('every image input of the workflow is filled by the batch (its default sample images are never used); the prompt default is empty', () => {
    const c = xw.extensionConfig({ ...ext('expand-image') })
    const body = xw.buildExtensionBatch(c, { base: 'https://x.example/b', mask: 'https://x.example/m' }, '')
    const sent = new Set(body.workflow.inputs[0].map((n) => n.node_id))
    for (const a of def.actions.filter((x) => x.actionType === 'input-images')) expect(sent.has(a.actionId)).toBe(true)
    const text = node(c.promptNodeId)
    expect(text.parameters.content).toBe('') // left out when the designer gives no prompt → empty default
    expect(sent.has(c.promptNodeId)).toBe(false)
    expect(body.workflow.inputs[0]).toHaveLength(2)
  })
  test('republished graph: exactly base / mask / prompt → Expand image; no Write files; Expand image is the last executed step and the batch deliverable; Preview is UI-only', () => {
    const c = xw.extensionConfig({ ...ext('expand-image') })
    expect(def.actions.map((a) => a.actionType).sort()).toEqual(['gen-expand', 'input-images', 'input-images', 'input-text'])
    expect(def.actions.some((a) => a.actionType === 'write-files')).toBe(false)
    expect(def.connections).toHaveLength(3)
    expect(def.connections.every((x) => x.connectionTarget === c.outputNodeId)).toBe(true)
    expect(def.connections.some((x) => x.connectionSource === c.outputNodeId)).toBe(false)
    expect(def.batchZipEndpoints).toEqual([{ actionId: c.outputNodeId, sourcePort: 'output', targetPort: 'input-files' }])
    expect(def.uiOnlyNodes.map((n) => n.type)).toEqual(['preview-asset'])
    // no default sample images left in the workflow: the batch always supplies both
    for (const a of def.actions.filter((x) => x.actionType === 'input-images')) expect(a.parameters.images).toEqual([])
  })
  test('tolerance kept: if a run is ever reported failed only by a step AFTER Expand image, the completed Expand output is still used', () => {
    const c = xw.extensionConfig({ ...ext('expand-image') })
    const write = { actionId: 'node-later-step' }
    const v = {
      outputs: [{
        asset_index: 0,
        status: 'failed',
        outputs: [
          { node_id: c.baseNodeId, status: 'completed', content: { presignedUrl: 'https://firefly.azureedge.net/ns/image-extension/work/base.jpg?sig=1', mimeType: 'image/jpeg' } },
          { node_id: c.outputNodeId, status: 'completed', content: { id: 'x', presignedUrl: 'https://firefly.azureedge.net/gen/expanded.png?sig=2', mimeType: 'image/png', metadata: { current: { url: 'firefly.azureedge.net/gen/expanded.png', width: 2048, height: 2048 } } } },
          { node_id: write.actionId, status: 'failed', content: null }
        ]
      }]
    }
    const r = xw.outputUrlFromView(v, c)
    expect(r.url).toBe('https://firefly.azureedge.net/gen/expanded.png?sig=2')
    expect(r.warning).toMatch(new RegExp(write.actionId))
    // but a failed Expand step is never accepted
    v.outputs[0].outputs[1].status = 'failed'
    expect(xw.outputUrlFromView(v, c).error).toMatch(/workflow run failed/)
  })
  test('result view in the Workflow API shape (content object + metadata, as in the placement workflow): the Expand output, not the input echoes', () => {
    const c = xw.extensionConfig({ ...ext('expand-image') })
    const v = {
      outputs: [{
        asset_index: 0,
        status: 'completed',
        outputs: [
          { node_id: c.baseNodeId, status: 'completed', content: { presignedUrl: 'https://firefly.azureedge.net/ns/base.jpg?sig=1' } },
          { node_id: c.maskNodeId, status: 'completed', content: { presignedUrl: 'https://firefly.azureedge.net/ns/mask.png?sig=1' } },
          { node_id: c.outputNodeId, status: 'completed', content: { presignedUrl: 'https://firefly.azureedge.net/gen/out.jpg?sig=3', metadata: { current: { width: 2048, height: 2048 } } } }
        ]
      }]
    }
    expect(xw.outputUrlFromView(v, c)).toEqual({ url: 'https://firefly.azureedge.net/gen/out.jpg?sig=3' })
    expect(xw.allowedOutputUrl('https://evil.azureedge.net/x.png', c.outputHosts)).toBeNull() // exact host only
  })
})

describe('engine probe (plugin preflight) and job time limit', () => {
  test('probe: engine creative-workflow + canvas + time limit; no Workflow call, no files', async () => {
    const files = fakeFiles(); const workflow = fakeWorkflow()
    const r = await expandStatus.main({ ...base, probe: true }, { files, workflow })
    expect(r.body).toEqual({ engine: 'creative-workflow', configured: true, canvas: { width: 256, height: 256 }, maxJobMinutes: 15, tiling: true })
    expect(workflow.status).not.toHaveBeenCalled()
    expect(files.list).not.toHaveBeenCalled()
  })
  test('probe on an unconfigured (disabled) backend: configured false with the reason; still needs the plugin key', async () => {
    const r = await expandStatus.main({ ...base, EXTENSION_WORKFLOW_ID: '', probe: true }, { files: fakeFiles() })
    expect(r.body).toMatchObject({ engine: 'creative-workflow', configured: false })
    expect(r.body.reason).toMatch(/not configured/)
    const k = await expandStatus.main({ ...base, __ow_headers: {}, probe: true }, { files: fakeFiles() })
    expect(k.error.statusCode).toBe(401)
  })
  test('EXTENSION_MAX_JOB_MINUTES: the backend waits that long (clamped 3–30) before cancelling', async () => {
    expect(xw.extensionConfig({ ...base, EXTENSION_MAX_JOB_MINUTES: 20 }).maxJobMinutes).toBe(20)
    expect(xw.extensionConfig({ ...base, EXTENSION_MAX_JOB_MINUTES: 99 }).maxJobMinutes).toBe(30)
    expect(xw.extensionConfig({ ...base, EXTENSION_MAX_JOB_MINUTES: 1 }).maxJobMinutes).toBe(3)
    const { r, files, workflow } = await startJob({}, { now: Date.parse('2026-11-19T10:00:00Z') })
    const p = { ...base, EXTENSION_MAX_JOB_MINUTES: 20, jobId: r.body.jobId }
    let s = await expandStatus.main(p, { files, workflow, now: Date.parse('2026-11-19T10:19:00Z') })
    expect(s.body.status).toBe('running')
    s = await expandStatus.main(p, { files, workflow, now: Date.parse('2026-11-19T10:21:00Z') })
    expect(s.body.status).toBe('failed')
    expect(s.body.error).toMatch(/after 20 minutes/)
  })
})

describe('isolation: the Creative Workflow version is a separate Runtime package', () => {
  const yaml = require('js-yaml')
  const app = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'app.config.yaml'), 'utf8'))
  const pk = app.application.runtimeManifest.packages
  test('territory-app (used by the existing plugin builds) keeps its expand-image / expand-status unchanged — no Workflow settings', () => {
    const a = pk['territory-app'].actions
    expect(a['expand-image'].function).toBe('actions/expand-image/index.js')
    expect(a['expand-status'].function).toBe('actions/expand-status/index.js')
    for (const k of ['expand-image', 'expand-status']) expect(Object.keys(a[k].inputs).some((x) => x.startsWith('EXTENSION_'))).toBe(false)
    // nothing in the existing package points at the Workflow implementation
    expect(Object.values(a).some((x) => /extension-workflow/.test(x.function))).toBe(false)
  })
  test('territory-app-extension holds exactly get-upload-url + the two Workflow actions (same names, so the plugin contract is unchanged)', () => {
    const a = pk['territory-app-extension'].actions
    expect(Object.keys(a).sort()).toEqual(['expand-image', 'expand-status', 'get-upload-url'])
    expect(a['expand-image'].function).toBe('actions/extension-workflow/expand-image.js')
    expect(a['expand-status'].function).toBe('actions/extension-workflow/expand-status.js')
    expect(a['get-upload-url'].function).toBe(pk['territory-app'].actions['get-upload-url'].function)
    for (const k of ['expand-image', 'expand-status']) {
      expect(a[k].annotations).toMatchObject({ 'require-adobe-auth': false, 'include-ims-credentials': true, final: true })
      expect(a[k].inputs.PLUGIN_SHARED_KEY).toBe('$PLUGIN_SHARED_KEY')
    }
  })
  test('the Workflow actions never load the legacy direct-Firefly action code', () => {
    for (const f of ['actions/extension-workflow/expand-image.js', 'actions/extension-workflow/expand-status.js', 'actions/image-extension/workflow-extension.js']) {
      expect(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).not.toMatch(/require\(['"][^'"]*(expand-image\/index|expand-status\/index)/)
    }
  })
})

describe('3999 × 3999 canvas (Stage configuration) and the upload-size guard', () => {
  const yaml = require('js-yaml')
  const app = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'app.config.yaml'), 'utf8'))
  const ext = app.application.runtimeManifest.packages['territory-app-extension'].actions
  test('canvas 3999 × 3999 (Firefly maximum) and 2048 MB memory on both Workflow actions; territory-app unchanged', () => {
    for (const a of ['expand-image', 'expand-status']) {
      expect([ext[a].inputs.EXTENSION_CANVAS_WIDTH, ext[a].inputs.EXTENSION_CANVAS_HEIGHT]).toEqual([3999, 3999])
      expect(ext[a].limits).toEqual({ timeout: 120000, memory: 2048 })
    }
    expect(canvasMath.validCanvas({ width: 3999, height: 3999 })).toEqual({ width: 3999, height: 3999 })
    expect(canvasMath.validCanvas({ width: 4000, height: 3999 })).toBeNull()
    expect(app.application.runtimeManifest.packages['territory-app'].actions['expand-image'].limits.memory).toBe(1024)
  })
  test('every working target the planner can produce (≤ 2688 px per side) is ONE run on 3999² — no tiling, fit scale ≥ 1', () => {
    const C = { width: 3999, height: 3999 }
    let multi = 0; let minScale = Infinity
    for (let W = 64; W <= 2688; W += 52) {
      for (let H = 64; H <= 2688; H += 61) {
        const w = { source: { width: W, height: H - Math.min(H - 1, 40) }, size: { width: W, height: H }, inset: { top: 0, right: 0, bottom: Math.min(H - 1, 40), left: 0 } }
        const tiles = canvasMath.planTiles(w, C)
        if (tiles.length !== 1) multi++
        minScale = Math.min(minScale, canvasMath.fitRegion(tiles[0].width, tiles[0].height, C).scale)
      }
    }
    expect(multi).toBe(0)
    expect(minScale).toBeGreaterThanOrEqual(1.48)
    // the page refused on 2048 and the shared Aerowischer master: one run each
    expect(canvasMath.planTiles({ source: { width: 2688, height: 1793 }, size: { width: 2688, height: 2001 }, inset: { top: 0, right: 0, bottom: 208, left: 0 } }, C)).toHaveLength(1)
    expect(canvasMath.planTiles({ source: { width: 2687, height: 1957 }, size: { width: 2687, height: 2688 }, inset: { top: 0, right: 0, bottom: 731, left: 0 } }, C)).toHaveLength(1)
  })
  test('upload-size guard: the base JPEG steps down in quality only when needed, and is refused (not sent) if it cannot fit', async () => {
    const noise = new Jimp(500, 500)
    noise.scan(0, 0, 500, 500, function (x, y, i) { this.bitmap.data[i] = (x * 7919 + y * 104729) % 256; this.bitmap.data[i + 1] = (x * 31 + y * 17) % 256; this.bitmap.data[i + 2] = (x ^ y) % 256; this.bitmap.data[i + 3] = 255 })
    const q95 = (await noise.clone().quality(95).getBufferAsync(Jimp.MIME_JPEG)).length
    const q85 = (await noise.clone().quality(85).getBufferAsync(Jimp.MIME_JPEG)).length
    expect(await xw.encodeInputJpeg(noise.clone(), q95 + 1)).toMatchObject({ quality: 95 })
    const stepped = await xw.encodeInputJpeg(noise.clone(), q85 + 1)
    expect(stepped.quality).toBeLessThanOrEqual(85)
    expect(stepped.bytes.length).toBeLessThanOrEqual(q85 + 1)
    await expect(xw.encodeInputJpeg(noise.clone(), 1000)).rejects.toThrow(/not sent/)
    expect(xw.MAX_INPUT_BYTES).toBeLessThan(15 * 1024 * 1024)
  })
})

describe('seam matching (Firefly re-renders the protected photo with a small tonal drift)', () => {
  // working target: photo rows 0..99 (with a gentle gradient + texture), generated rows 100..159 drifted by `off`
  function synthetic (W, H, w, off) {
    const img = new Jimp(W, H)
    const s = w.inset; const sx = s.left; const sy = s.top; const sw = w.source.width; const sh = w.source.height
    img.scan(0, 0, W, H, function (x, y, i) {
      const inPhoto = x >= sx && x < sx + sw && y >= sy && y < sy + sh
      const base = [100 + y * 0.1, 140 - y * 0.05, 170 - y * 0.08]
      const tex = ((x * 37 + y * 91) % 7) - 3
      for (let c = 0; c < 3; c++) this.bitmap.data[i + c] = Math.round(base[c] + tex + (inPhoto ? 0 : off[c]))
      this.bitmap.data[i + 3] = 255
    })
    return img
  }
  const meanRows = (img, y0, y1, x0, x1) => { const r = [0, 0, 0]; let n = 0; img.scan(x0, y0, x1 - x0, y1 - y0, function (x, y, i) { r[0] += this.bitmap.data[i]; r[1] += this.bitmap.data[i + 1]; r[2] += this.bitmap.data[i + 2]; n++ }); return r.map((v) => v / n) }
  test('bottom edge: the step disappears, photo pixels stay byte-identical, generated pixels beyond the fade are untouched', () => {
    const w = { source: { width: 200, height: 100 }, size: { width: 200, height: 160 }, inset: { top: 0, right: 0, bottom: 60, left: 0 } }
    const img = synthetic(200, 160, w, [-6, -5, -7])
    const before = Buffer.from(img.bitmap.data)
    const stats = xw.matchSeams(img.bitmap, w)
    expect(stats).toEqual([{ edge: 'bottom', meanOffset: expect.any(Array), fade: 30 }])
    stats[0].meanOffset.forEach((v, i) => expect(Math.abs(v - [6, 5, 7][i])).toBeLessThanOrEqual(1)) // true drift 6 / 5 / 7 (±1: the synthetic gradient is rounded to whole levels)
    const p = meanRows(img, 94, 100, 20, 180); const g = meanRows(img, 100, 106, 20, 180)
    expect(Math.max(...g.map((v, i) => Math.abs(v - p[i])))).toBeLessThan(1.2) // was 6-7 levels
    expect(Buffer.compare(img.bitmap.data.subarray(0, 200 * 100 * 4), before.subarray(0, 200 * 100 * 4))).toBe(0) // photo untouched
    expect(Buffer.compare(img.bitmap.data.subarray(200 * 130 * 4), before.subarray(200 * 130 * 4))).toBe(0) // beyond the 30 px fade untouched
  })
  test('top + left edges: both seams matched, the corner averages both corrections; offsets are clamped', () => {
    const w = { source: { width: 150, height: 100 }, size: { width: 200, height: 160 }, inset: { top: 60, right: 0, bottom: 0, left: 50 } }
    const img = synthetic(200, 160, w, [9, 9, 9])
    const stats = xw.matchSeams(img.bitmap, w)
    expect(stats.map((e) => e.edge)).toEqual(['top', 'left'])
    const topStep = meanRows(img, 54, 60, 70, 190).map((v, i) => v - meanRows(img, 60, 66, 70, 190)[i])
    expect(Math.max(...topStep.map(Math.abs))).toBeLessThan(1.5)
    const huge = synthetic(200, 160, w, [80, 80, 80])
    const s2 = xw.matchSeams(huge.bitmap, w)
    expect(s2.every((e) => e.meanOffset.every((v) => v === -xw.SEAM.maxOffset))).toBe(true) // never more than 24 levels
  })
  test('production size: v11-like 2688×2001 bottom extension corrected in well under a second', () => {
    const w = { source: { width: 2688, height: 1793 }, size: { width: 2688, height: 2001 }, inset: { top: 0, right: 0, bottom: 208, left: 0 } }
    const img = new Jimp(2688, 2001, 0x6a8ba8ff)
    const t = Date.now()
    const stats = xw.matchSeams(img.bitmap, w)
    expect(stats[0]).toMatchObject({ edge: 'bottom', fade: 104 })
    expect(Date.now() - t).toBeLessThan(15000) // ~50 ms outside jest coverage
  })
  test('expand-status applies it to the result and records the per-edge correction in the job', async () => {
    const { r, files, workflow } = await startJob()
    const jobId = r.body.jobId
    const output = await simulatedOutput(files, jobId)
    workflow.status.mockResolvedValue({ status: 'completed' })
    workflow.result.mockResolvedValue(view([{ presignedUrl: OUT_URL }]))
    const s = await expandStatus.main({ ...base, jobId }, { files, workflow, download: async () => output })
    expect(s.body.status).toBe('succeeded')
    expect(rec(files, jobId).seams).toEqual([expect.objectContaining({ edge: 'bottom', fade: 24 })])
  })
})
