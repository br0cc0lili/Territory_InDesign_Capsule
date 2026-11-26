/*
* Image Extension — step 3: status / result of a Creative Workflow extension
* started by expand-image (Runtime package territory-app-extension). The plugin
* polls this; the Adobe token never leaves the backend.
*
* Request (JSON):  { jobId }  — only ids created by expand-image (EXJ_…); never an
*                  Adobe batch id or URL (any statusUrl in the request is ignored)
* Response (unchanged plugin contract):
*   running:   { status: "running", jobId, progress, tile, tiles }
*   succeeded: { status: "succeeded", jobId, outputUrl, size: working.size, outputSize, outputScale, runs }
*   failed:    { status: "failed", jobId, error }
*
* Probe (JSON): { probe: true } → { engine: "creative-workflow", configured, canvas, maxJobMinutes, tiling, reason? }
*   No Workflow call, no generation. The plugin asks this before every new generation:
*   it starts one only if the backend answers engine "creative-workflow", is configured
*   and uses the same canvas — a backend that would generate any other way (e.g. an older
*   direct-Firefly deployment) is never used. maxJobMinutes sets the plugin's wait time;
*   tiling: true = targets larger than the canvas are generated tile by tile at full
*   resolution (no quality loss), one workflow run per tile.
*
* Each poll: status of the CURRENT tile's batch. When it completes: its result view
* (Adobe's link stored with the job, re-checked) gives the generated canvas; it is
* downloaded (allowed storage hosts only) and its new pixels are written into the
* composite (known pixels — the source, earlier tiles — are never touched). Then the
* next tile's run is started from the updated composite, or — after the last tile —
* the composite (exactly working.size) becomes the result: App Builder Files, read-only
* presigned URL (30 min). Work files are deleted; repeated calls return the same image.
* A result that can't be read / applied yet is retried on the next poll
* (MAX_FINISH_ATTEMPTS), then reported failed. No generation happens in this action
* itself — only the workflow runs it starts.
*/

const { Core, Files } = require('@adobe/aio-sdk')
const { errorResponse } = require('../utils')
const { checkPluginKey, safeParams } = require('../image-extension/gate')
const { getFireflyAuth, describeCredential } = require('../image-extension/auth')
const wf = require('../capsule/workflow')
const xw = require('../image-extension/workflow-extension')

const clean = (m) => String(m || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 300)

async function removeAll (files, paths, logger) {
  for (const p of paths) {
    try { await files.delete(p) } catch (e) { logger.warn(`cleanup failed for ${p}`) }
  }
}

async function main (params, deps) {
  const logger = Core.Logger('expand-status', { level: params.LOG_LEVEL || 'info' })
  logger.debug(safeParams(params))
  const d = deps || {}
  const now = d.now || Date.now()

  const gate = checkPluginKey(params)
  if (gate) return errorResponse(401, gate, logger)
  if (params.probe === true) {
    try {
      const c = xw.extensionConfig(params)
      return { statusCode: 200, body: { engine: xw.ENGINE, configured: true, canvas: c.canvas, maxJobMinutes: c.maxJobMinutes, tiling: true } }
    } catch (e) {
      return { statusCode: 200, body: { engine: xw.ENGINE, configured: false, reason: e.message } }
    }
  }
  const jobId = String(params.jobId || '')
  if (!xw.JOB_ID.test(jobId)) return errorResponse(400, 'invalid jobId', logger)
  let cfg
  try { cfg = xw.extensionConfig(params) } catch (e) { return errorResponse(500, e.message, logger) }

  let files; let record
  try {
    files = d.files || await Files.init()
    const found = await files.list(xw.jobPath(jobId))
    if (!found || !found.length) return errorResponse(404, 'unknown extension job', logger)
    record = JSON.parse(String(await files.read(xw.jobPath(jobId))))
  } catch (e) {
    logger.error(`expand-status: job ${jobId} unreadable: ${clean(e && e.message)}`)
    return errorResponse(500, 'could not read the extension job', logger)
  }
  if (!record || record.jobId !== jobId || !wf.BATCH_ID.test(String(record.batchId || '')) || !record.working || !record.canvas ||
      !Array.isArray(record.tiles) || !record.tiles.length || !Array.isArray(record.workFiles) || !record.composite) {
    return errorResponse(500, 'corrupt extension job', logger)
  }
  const tiles = record.tiles
  const save = async (r) => { try { await files.write(xw.jobPath(jobId), JSON.stringify(r)) } catch (e) { logger.warn(`expand-status: could not save job ${jobId}`) } }
  const succeeded = async (r) => ({
    statusCode: 200,
    body: {
      status: 'succeeded',
      jobId,
      outputUrl: await files.generatePresignURL(r.result, { expiryInSeconds: xw.RESULT_URL_SECONDS, permissions: 'r' }),
      size: r.working.size,
      outputSize: r.outputSize || null,
      outputScale: r.outputScale || null,
      runs: (r.batches || []).length
    }
  })
  const fail = async (error, status) => {
    await removeAll(files, record.workFiles, logger)
    const done = Object.assign({}, record, { state: 'failed', status: status || 'failed', error, finishedAt: new Date(now).toISOString() })
    await save(done)
    logger.info(`expand-status: job ${jobId} (batch ${record.batchId}, tile ${record.tileIndex + 1}/${tiles.length}) failed: ${error}`)
    return { statusCode: 200, body: { status: 'failed', jobId, error } }
  }
  if (record.state === 'done' && record.result) {
    try { return await succeeded(record) } catch (e) { return errorResponse(502, 'result URL unavailable — try again', logger) }
  }
  if (record.state === 'failed') return { statusCode: 200, body: { status: 'failed', jobId, error: record.error || 'extension failed' } }

  let client = d.workflow
  if (!client) {
    const auth = getFireflyAuth(params)
    const orgId = describeCredential(params).resolved.credentials.orgId
    client = wf.createWorkflowClient({ fetch, getAccessToken: auth.getAccessToken, clientId: auth.clientId, orgId })
  }
  const ageMin = (now - Date.parse(record.createdAt)) / 60000
  const running = (extra) => ({ statusCode: 200, body: Object.assign({ status: 'running', jobId, tile: record.tileIndex + 1, tiles: tiles.length }, extra || {}) })

  const retry = async (why) => {
    const attempts = (record.finishAttempts || 0) + 1
    logger.warn(`expand-status: job ${jobId} tile ${record.tileIndex + 1} not finished (${attempts}/${xw.MAX_FINISH_ATTEMPTS}): ${why}`)
    if (attempts >= xw.MAX_FINISH_ATTEMPTS) return fail(why)
    record = Object.assign({}, record, { finishAttempts: attempts })
    await save(record)
    return running({ note: 'finishing' })
  }

  // 1. the current tile's run — unless its output is already in the composite
  if (record.appliedTiles <= record.tileIndex) {
    let st
    try { st = await client.status(record.batchId) } catch (e) {
      logger.warn(`expand-status: status of ${record.batchId} unavailable: ${clean(e && e.message)}`)
      if (ageMin <= cfg.maxJobMinutes) return running({ note: 'Workflow status unavailable — retrying' })
      return fail('Workflow status unavailable')
    }
    const status = String(st.status || '').toLowerCase()
    const progress = wf.progressOf(st)
    if (wf.TERMINAL.indexOf(status) === -1) {
      if (ageMin <= cfg.maxJobMinutes) return running({ progress })
      try { await client.cancel(record.batchId) } catch (e) { /* best effort: ignored */ }
      return fail(`extension timed out after ${cfg.maxJobMinutes} minutes`, 'cancelled')
    }
    const resultUrl = wf.trustedResultUrl(record.resultUrl, record.batchId)
    if (!resultUrl) return fail('unexpected result link')
    let found
    try { found = xw.outputUrlFromView(await client.result(resultUrl), cfg) } catch (e) {
      return retry(`Workflow result unavailable: ${clean(e && e.message)}`)
    }
    if (found.warning) logger.warn(`expand-status: job ${jobId}: ${found.warning}`)
    if (found.error) {
      if (status !== 'completed') return fail(`workflow batch ${status}: ${found.error}`, status)
      return fail(found.error)
    }
    try {
      const output = await (d.download || xw.downloadOutput)(d.fetch || fetch, found.url, cfg.outputHosts)
      const applied = await xw.applyTileOutput(await files.read(record.composite), output, record.working, tiles, record.tileIndex, record.canvas)
      await files.write(record.composite, applied.composite)
      record = Object.assign({}, record, { appliedTiles: record.tileIndex + 1, finishAttempts: 0, outputSize: applied.outputSize, outputScale: applied.outputScale })
      await save(record)
    } catch (e) {
      const m = clean(e && e.message)
      if (/can't be aligned|wrong size/.test(m)) return fail(m)
      return retry(m)
    }
  }

  // 2. the next tile, started from the updated composite
  if (record.tileIndex + 1 < tiles.length) {
    if (ageMin > cfg.maxJobMinutes) return fail(`extension timed out after ${cfg.maxJobMinutes} minutes`, 'cancelled')
    const index = record.tileIndex + 1
    const next = [xw.workPath(jobId, `tile${index + 1}-base.jpg`), xw.workPath(jobId, `tile${index + 1}-mask.png`)]
    record = Object.assign({}, record, { workFiles: record.workFiles.concat(next) })
    try {
      const ctx = { files, client, cfg, jobId, working: record.working, tiles, canvas: record.canvas, prompt: record.prompt || '', trustedResultUrl: wf.trustedResultUrl }
      const run = await xw.startTile(ctx, await files.read(record.composite), index)
      record = Object.assign({}, record, { tileIndex: index, batchId: run.batchId, resultUrl: run.resultUrl, batches: (record.batches || []).concat([run.batchId]), finishAttempts: 0 })
      await save(record)
      logger.info(`expand-status: job ${jobId} tile ${index + 1}/${tiles.length} = batch ${run.batchId}, base JPEG q${run.baseQuality}`)
      return running()
    } catch (e) {
      return retry(`next workflow run could not start: ${clean(e && e.message)}`)
    }
  }

  // 3. all tiles done: the composite is the result
  const path = xw.resultPath(jobId)
  const seams = []
  try {
    await files.write(path, await xw.finalImage(await files.read(record.composite), record.working, { stats: seams }))
  } catch (e) {
    return retry(`could not store the result: ${clean(e && e.message)}`)
  }
  await removeAll(files, record.workFiles, logger)
  const done = Object.assign({}, record, { state: 'done', status: 'completed', result: path, seams, finishedAt: new Date(now).toISOString() })
  await save(done)
  logger.info(`expand-status: job ${jobId} done: ${tiles.length} run(s) (${(done.batches || []).join(', ')}) -> ${record.working.size.width}x${record.working.size.height}, seams ${JSON.stringify(seams)}`)
  try { return await succeeded(done) } catch (e) { return errorResponse(502, 'result URL unavailable — try again', logger) }
}

exports.main = main
