/*
* Workflow placement (shadow) — step 3: progress and validated placement plans of a
* job started by capsule-place.
*
* Request (JSON): { jobId, offset? }   (only jobIds created by capsule-place — never an Adobe batch id or URL)
* Response while running: { jobId, batchId, state: "running", status, progress }
* Response when done:     { jobId, batchId, state: "done", status, progress, total, offset, nextOffset,
*   results: [ { index, ok: true, plan } | { index, ok: false, error } ] }   // RESULTS_PAGE runs per call
*     index = position in the job's runs (= Adobe asset_index); plan = the Execute Script output,
*     validated against its request (actions/capsule/placement.js planProblems)
*
* When the batch is completed / failed / cancelled (or still running after MAX_JOB_MINUTES,
* then cancelled): the result view is read from Adobe's result link stored with the job
* (re-checked), the plans are extracted and validated, the uploads and claims are deleted,
* and the job record keeps the results (repeated calls return the same, page by page).
* If the result view can't be read yet, nothing is deleted and the call reports 502.
*/

const { Core, Files } = require('@adobe/aio-sdk')
const { errorResponse } = require('../utils')
const { checkPluginKey, safeParams } = require('../image-extension/gate')
const { getFireflyAuth, describeCredential } = require('../image-extension/auth')
const wf = require('../capsule/workflow')
const pl = require('../capsule/placement')

const clean = (m) => String(m || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 300)
const allFailed = (count, error) => Array.from({ length: count }, (_, index) => ({ index, ok: false, error }))

function page (base, record, offset) {
  const total = record.results.length
  const from = Math.max(0, Math.min(Number.isInteger(offset) ? offset : 0, total))
  const to = Math.min(total, from + pl.RESULTS_PAGE)
  return { statusCode: 200, body: Object.assign({}, base, { state: 'done', status: record.status, progress: record.progress, total, offset: from,
    nextOffset: to < total ? to : null, results: record.results.slice(from, to) }) }
}

async function main (params, deps) {
  const logger = Core.Logger('capsule-place-status', { level: params.LOG_LEVEL || 'info' })
  logger.debug(safeParams(params))
  const d = deps || {}
  const now = d.now || Date.now()

  const gate = checkPluginKey(params)
  if (gate) return errorResponse(401, gate, logger)
  const jobId = String(params.jobId || '')
  if (!pl.JOB_ID.test(jobId)) return errorResponse(400, 'invalid jobId', logger)
  const offset = params.offset === undefined ? 0 : Number(params.offset)
  if (!Number.isInteger(offset) || offset < 0) return errorResponse(400, 'invalid offset', logger)
  let cfg
  try { cfg = pl.placementConfig(params) } catch (e) { return errorResponse(500, e.message, logger) }

  let files; let record
  try {
    files = d.files || await Files.init()
    const found = await files.list(pl.jobPath(jobId))
    if (!found || !found.length) return errorResponse(404, 'unknown placement job', logger)
    record = JSON.parse(String(await files.read(pl.jobPath(jobId))))
  } catch (e) {
    logger.error(`capsule-place-status: job ${jobId} unreadable: ${clean(e && e.message)}`)
    return errorResponse(500, 'could not read the placement job', logger)
  }
  if (!record || record.jobId !== jobId || !wf.BATCH_ID.test(String(record.batchId || '')) || !Array.isArray(record.runs)) return errorResponse(500, 'corrupt placement job', logger)
  const base = { jobId, batchId: record.batchId }
  if (record.state === 'done') return page(base, record, offset)

  let client = d.workflow
  if (!client) {
    const auth = getFireflyAuth(params)
    const orgId = describeCredential(params).resolved.credentials.orgId
    client = wf.createWorkflowClient({ fetch, getAccessToken: auth.getAccessToken, clientId: auth.clientId, orgId })
  }
  const ageMin = (now - Date.parse(record.createdAt)) / 60000

  let st
  try { st = await client.status(record.batchId) } catch (e) {
    logger.warn(`capsule-place-status: status of ${record.batchId} unavailable: ${clean(e && e.message)}`)
    if (ageMin <= wf.MAX_JOB_MINUTES + 10) return errorResponse(502, 'Workflow status unavailable — try again', logger)
    st = { status: 'failed', assets: {} }
  }
  let status = String(st.status || '').toLowerCase()
  const progress = wf.progressOf(st)

  let results
  if (wf.TERMINAL.indexOf(status) === -1) {
    if (ageMin <= wf.MAX_JOB_MINUTES) return { statusCode: 200, body: Object.assign({}, base, { state: 'running', status: status || 'pending', progress }) }
    try { await client.cancel(record.batchId) } catch (e) { /* best effort: ignored */ }
    status = 'cancelled'
    results = allFailed(record.count, `placement timed out after ${wf.MAX_JOB_MINUTES} minutes`)
  } else {
    const resultUrl = wf.trustedResultUrl(record.resultUrl, record.batchId)
    if (!resultUrl) {
      results = allFailed(record.count, 'unexpected result link')
    } else {
      try {
        results = pl.extractPlans(await client.result(resultUrl), record.runs, cfg)
      } catch (e) {
        logger.warn(`capsule-place-status: result of ${record.batchId} unavailable: ${clean(e && e.message)}`)
        if (ageMin <= wf.MAX_JOB_MINUTES + 10) return errorResponse(502, 'Workflow result unavailable — try again', logger)
        results = allFailed(record.count, 'Workflow result unavailable')
      }
    }
    if (status !== 'completed') for (const r of results) if (!r.ok && r.error === 'no result for this run') r.error = `workflow batch ${status}`
  }

  for (const p of (record.storagePaths || []).flatMap((p) => [p, pl.claimPath(p)])) {
    try { await files.delete(p) } catch (e) { logger.warn(`cleanup failed for ${p}`) }
  }
  const done = Object.assign({}, record, { state: 'done', status, progress, results, finishedAt: new Date(now).toISOString() })
  try { await files.write(pl.jobPath(jobId), JSON.stringify(done)) } catch (e) { logger.warn(`capsule-place-status: could not save job ${jobId}`) }
  logger.info(`capsule-place-status: job ${jobId} ${status}: ${results.filter((r) => r.ok).length}/${record.count} plan(s) valid`)
  return page(base, done, offset)
}

exports.main = main
