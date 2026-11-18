/*
* Capsule subject detection — step 3: progress and results of a job started
* by capsule-detect.
*
* Request (JSON): { jobId }    (only jobIds created by capsule-detect — never an Adobe batch id or URL)
* Response while running: { jobId, batchId, state: "running", status, progress }
* Response when done:     { jobId, batchId, state: "done", status, progress, results: [
*     { index, ok: true,  boundingBox, focalPoint, source, uncertaintyScore? }
*   | { index, ok: false, error } ] }        index = position in storagePaths (= Adobe asset_index)
*
* When the batch is completed / failed / cancelled (or still running after
* MAX_JOB_MINUTES, then it is cancelled):
*   - results are read from Adobe's result link stored with the job (re-checked:
*     run-workflow.adobe.io, this batch only), from the Detect Focal Point node
*     (Execute Script text only as a fallback), validated, matched by asset_index;
*   - the uploaded photos and their claims are deleted;
*   - the job record keeps the results, so a repeated call returns the same.
* If the result view can't be read yet, nothing is deleted and the call
* reports 502 (the plugin asks again); after MAX_JOB_MINUTES + 10 the job is
* closed with errors.
*/

const { Core, Files } = require('@adobe/aio-sdk')
const { errorResponse } = require('../utils')
const { checkPluginKey, safeParams } = require('../image-extension/gate')
const { getFireflyAuth, describeCredential } = require('../image-extension/auth')
const wf = require('../capsule/workflow')

const clean = (m) => String(m || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 300)
const allFailed = (count, error) => Array.from({ length: count }, (_, index) => ({ index, ok: false, error }))

async function main (params, deps) {
  const logger = Core.Logger('capsule-detect-status', { level: params.LOG_LEVEL || 'info' })
  logger.debug(safeParams(params))
  const d = deps || {}
  const now = d.now || Date.now()

  const gate = checkPluginKey(params)
  if (gate) return errorResponse(401, gate, logger)
  const jobId = String(params.jobId || '')
  if (!wf.JOB_ID.test(jobId)) return errorResponse(400, 'invalid jobId', logger)
  let cfg
  try { cfg = wf.workflowConfig(params) } catch (e) { return errorResponse(500, e.message, logger) }

  let files; let record
  try {
    files = d.files || await Files.init()
    const found = await files.list(wf.jobPath(jobId))
    if (!found || !found.length) return errorResponse(404, 'unknown detection job', logger)
    record = JSON.parse(String(await files.read(wf.jobPath(jobId))))
  } catch (e) {
    logger.error(`capsule-detect-status: job ${jobId} unreadable: ${clean(e && e.message)}`)
    return errorResponse(500, 'could not read the detection job', logger)
  }
  if (!record || record.jobId !== jobId || !wf.BATCH_ID.test(String(record.batchId || ''))) return errorResponse(500, 'corrupt detection job', logger)
  const base = { jobId, batchId: record.batchId }
  if (record.state === 'done') return { statusCode: 200, body: { ...base, state: 'done', status: record.status, progress: record.progress, results: record.results } }

  let client = d.workflow
  if (!client) {
    const auth = getFireflyAuth(params)
    const orgId = describeCredential(params).resolved.credentials.orgId
    client = wf.createWorkflowClient({ fetch, getAccessToken: auth.getAccessToken, clientId: auth.clientId, orgId })
  }
  const ageMin = (now - Date.parse(record.createdAt)) / 60000

  let st
  try { st = await client.status(record.batchId) } catch (e) {
    logger.warn(`capsule-detect-status: status of ${record.batchId} unavailable: ${clean(e && e.message)}`)
    if (ageMin <= wf.MAX_JOB_MINUTES + 10) return errorResponse(502, 'Workflow status unavailable — try again', logger)
    st = { status: 'failed', assets: {} }
  }
  let status = String(st.status || '').toLowerCase()
  const progress = wf.progressOf(st)

  let results
  if (!wf.TERMINAL.includes(status)) {
    if (ageMin <= wf.MAX_JOB_MINUTES) return { statusCode: 200, body: { ...base, state: 'running', status: status || 'pending', progress } }
    try { await client.cancel(record.batchId) } catch (e) { /* best effort: ignored */ }
    status = 'cancelled'
    results = allFailed(record.count, `detection timed out after ${wf.MAX_JOB_MINUTES} minutes`)
  } else {
    const resultUrl = wf.trustedResultUrl(record.resultUrl, record.batchId)
    if (!resultUrl) {
      results = allFailed(record.count, 'unexpected result link')
    } else {
      try {
        results = wf.extractResults(await client.result(resultUrl), record.count, cfg)
      } catch (e) {
        logger.warn(`capsule-detect-status: result of ${record.batchId} unavailable: ${clean(e && e.message)}`)
        if (ageMin <= wf.MAX_JOB_MINUTES + 10) return errorResponse(502, 'Workflow result unavailable — try again', logger)
        results = allFailed(record.count, 'Workflow result unavailable')
      }
    }
    if (status !== 'completed') for (const r of results) if (!r.ok && r.error === 'no result for this photo') r.error = `workflow batch ${status}`
  }

  // finish: delete the uploads and claims, keep the results with the job
  for (const p of (record.storagePaths || []).flatMap((p) => [p, wf.claimPath(p)])) {
    try { await files.delete(p) } catch (e) { logger.warn(`cleanup failed for ${p}`) }
  }
  const done = { ...record, state: 'done', status, progress, results, finishedAt: new Date(now).toISOString() }
  try { await files.write(wf.jobPath(jobId), JSON.stringify(done)) } catch (e) { logger.warn(`capsule-detect-status: could not save job ${jobId}`) }
  const okCount = results.filter((r) => r.ok).length
  logger.info(`capsule-detect-status: job ${jobId} ${status}: ${okCount}/${record.count} detected`)
  return { statusCode: 200, body: { ...base, state: 'done', status, progress, results } }
}

exports.main = main
