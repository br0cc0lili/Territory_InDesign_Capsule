/*
* Image Extension — step 3: status / result of a Creative Workflow extension
* started by expand-image. The plugin polls this; the Adobe token never
* leaves the backend.
*
* Request (JSON):  { jobId }  — only ids created by expand-image (EXJ_…); never an
*                  Adobe batch id or URL (any statusUrl in the request is ignored)
* Response (unchanged plugin contract):
*   running:   { status: "running", jobId, progress }
*   succeeded: { status: "succeeded", jobId, outputUrl, size: working.size, outputSize, outputScale }
*   failed:    { status: "failed", jobId, error }
*
* Probe (JSON): { probe: true } → { engine: "creative-workflow", configured, canvas, maxJobMinutes, reason? }
*   No Workflow call, no generation. The plugin asks this before every new generation:
*   it starts one only if the backend answers engine "creative-workflow", is configured
*   and uses the same canvas — a backend that would generate any other way (e.g. an older
*   direct-Firefly deployment) is never used. maxJobMinutes sets the plugin's wait time.
*
* When the batch completes: the result view (Adobe's link stored with the job,
* re-checked) gives the generated canvas; it is downloaded (allowed storage
* hosts only), mapped back to exactly working.size with the source rectangle on
* working.inset and the working-size source put back (workflow-extension.js
* mapOutputToWorking), written to App Builder Files and returned as a
* read-only presigned URL (30 min). The work files are deleted; the job record
* keeps the result path, so repeated calls return the same image.
* A result that can't be read / mapped yet is retried on the next poll
* (MAX_FINISH_ATTEMPTS), then reported failed. No generation happens here.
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
      return { statusCode: 200, body: { engine: xw.ENGINE, configured: true, canvas: c.canvas, maxJobMinutes: c.maxJobMinutes } }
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
  if (!record || record.jobId !== jobId || !wf.BATCH_ID.test(String(record.batchId || '')) || !record.working || !record.canvas || !record.work) {
    return errorResponse(500, 'corrupt extension job', logger)
  }
  const save = async (r) => { try { await files.write(xw.jobPath(jobId), JSON.stringify(r)) } catch (e) { logger.warn(`expand-status: could not save job ${jobId}`) } }
  const succeeded = async (r) => ({
    statusCode: 200,
    body: {
      status: 'succeeded',
      jobId,
      outputUrl: await files.generatePresignURL(r.result, { expiryInSeconds: xw.RESULT_URL_SECONDS, permissions: 'r' }),
      size: r.working.size,
      outputSize: r.outputSize || null,
      outputScale: r.outputScale || null
    }
  })
  const fail = async (error, status) => {
    await removeAll(files, Object.values(record.work), logger)
    const done = Object.assign({}, record, { state: 'failed', status: status || 'failed', error, finishedAt: new Date(now).toISOString() })
    await save(done)
    logger.info(`expand-status: job ${jobId} (batch ${record.batchId}) failed: ${error}`)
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

  let st
  try { st = await client.status(record.batchId) } catch (e) {
    logger.warn(`expand-status: status of ${record.batchId} unavailable: ${clean(e && e.message)}`)
    if (ageMin <= cfg.maxJobMinutes) return { statusCode: 200, body: { status: 'running', jobId, note: 'Workflow status unavailable — retrying' } }
    return fail('Workflow status unavailable')
  }
  const status = String(st.status || '').toLowerCase()
  const progress = wf.progressOf(st)
  if (wf.TERMINAL.indexOf(status) === -1) {
    if (ageMin <= cfg.maxJobMinutes) return { statusCode: 200, body: { status: 'running', jobId, progress } }
    try { await client.cancel(record.batchId) } catch (e) { /* best effort: ignored */ }
    return fail(`extension timed out after ${cfg.maxJobMinutes} minutes`, 'cancelled')
  }

  // completed / failed / cancelled: read the result view
  const resultUrl = wf.trustedResultUrl(record.resultUrl, record.batchId)
  if (!resultUrl) return fail('unexpected result link')
  const retry = async (why) => {
    const attempts = (record.finishAttempts || 0) + 1
    logger.warn(`expand-status: job ${jobId} result not ready (${attempts}/${xw.MAX_FINISH_ATTEMPTS}): ${why}`)
    if (attempts >= xw.MAX_FINISH_ATTEMPTS) return fail(why)
    await save(Object.assign({}, record, { finishAttempts: attempts }))
    return { statusCode: 200, body: { status: 'running', jobId, progress, note: 'finishing' } }
  }
  let found
  try { found = xw.outputUrlFromView(await client.result(resultUrl), cfg) } catch (e) {
    return retry(`Workflow result unavailable: ${clean(e && e.message)}`)
  }
  if (found.warning) logger.warn(`expand-status: job ${jobId}: ${found.warning}`)
  if (found.error) {
    if (status !== 'completed') return fail(`workflow batch ${status}: ${found.error}`, status)
    return fail(found.error)
  }
  let mapped
  try {
    const output = await (d.download || xw.downloadOutput)(d.fetch || fetch, found.url, cfg.outputHosts)
    const source = await files.read(record.work.source)
    const fit = Object.assign({ canvas: record.canvas }, record.fit)
    mapped = await xw.mapOutputToWorking(output, source, record.working, fit)
  } catch (e) {
    const m = clean(e && e.message)
    if (/can't be aligned|wrong size/.test(m)) return fail(m)
    return retry(m)
  }
  const path = xw.resultPath(jobId)
  try {
    await files.write(path, mapped.bytes)
  } catch (e) {
    return retry('could not store the result')
  }
  await removeAll(files, Object.values(record.work), logger)
  const done = Object.assign({}, record, { state: 'done', status, result: path, outputSize: mapped.outputSize, outputScale: mapped.outputScale, finishedAt: new Date(now).toISOString() })
  await save(done)
  logger.info(`expand-status: job ${jobId} (batch ${record.batchId}) done: canvas output ${mapped.outputSize.width}x${mapped.outputSize.height} -> ${mapped.size.width}x${mapped.size.height}`)
  try { return await succeeded(done) } catch (e) { return errorResponse(502, 'result URL unavailable — try again', logger) }
}

exports.main = main
