/*
* Workflow placement (shadow) — step 2: start ONE batch on the published placement
* workflow (SubjectPlacement-Test) for photos the plugin uploaded with
* subject-upload-url, each with its placement request.
*
* Request (JSON): { runs: [{ storagePath, request }] }   (1..50; a storagePath may repeat — one run per Template Set)
* Response:       { jobId, batchId, runs, status }
*
* 1. every run: upload path (exact subject-upload-url format, < 60 min) and request structure
*    (posterbatch.placement-request v1, pixel size, products, ≤ 64 KB)
* 2. every upload: exists, not empty / oversized, not claimed by another placement job
* 3. read-only presigned URLs (20 min), created and used here only
* 4. POST /batch/execute: per run the image node gets the URL, the text node the request JSON text
* 5. Adobe's links.result.href kept only if it is this batch's result view on run-workflow.adobe.io;
*    else the batch is cancelled
* 6. a job record ties our random jobId (CPJ_…) to the batch
* On any failure after step 2 the uploads and claims are deleted.
* The existing detection actions (capsule-detect, capsule-detect-status) are not involved.
*/

const { Core, Files } = require('@adobe/aio-sdk')
const { errorResponse } = require('../utils')
const { checkPluginKey, safeParams } = require('../image-extension/gate')
const { getFireflyAuth, describeCredential } = require('../image-extension/auth')
const wf = require('../capsule/workflow')
const pl = require('../capsule/placement')

const clean = (m) => String(m || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 300)

async function removeAll (files, paths, logger) {
  for (const p of paths) {
    try { await files.delete(p) } catch (e) { logger.warn(`cleanup failed for ${p}`) }
  }
}

async function main (params, deps) {
  const logger = Core.Logger('capsule-place', { level: params.LOG_LEVEL || 'info' })
  logger.debug(safeParams(Object.assign({}, params, { runs: Array.isArray(params.runs) ? `${params.runs.length} run(s)` : params.runs })))
  const d = deps || {}

  const gate = checkPluginKey(params)
  if (gate) return errorResponse(401, gate, logger)
  let cfg
  try { cfg = pl.placementConfig(params) } catch (e) { return errorResponse(500, e.message, logger) }
  const v = pl.validateRuns(params.runs, d.now)
  if (v.error) return errorResponse(400, v.error, logger)

  let files
  try { files = d.files || await Files.init() } catch (e) { return errorResponse(500, 'storage unavailable', logger) }
  try {
    for (const p of v.paths) {
      const claim = await files.list(pl.claimPath(p))
      if (claim && claim.length) return errorResponse(409, `upload already used by another placement job: ${p.split('/').pop()}`, logger)
      const found = await files.list(p)
      const info = found && found.length === 1 ? found[0] : null
      if (!info) return errorResponse(404, `upload not found: ${p.split('/').pop()}`, logger)
      const size = Number(info.contentLength || 0)
      if (!(size > 0) || size > wf.MAX_BYTES) return errorResponse(400, `upload is empty or too large: ${p.split('/').pop()}`, logger)
    }
  } catch (e) {
    logger.error(`capsule-place storage check failed: ${clean(e && e.message)}`)
    return errorResponse(500, 'could not check the uploads', logger)
  }

  const claims = v.paths.map(pl.claimPath)
  const jobId = d.jobId || pl.newJobId()
  let client = d.workflow
  let batch = null
  try {
    for (const c of claims) await files.write(c, jobId)
    const urls = {}
    for (const p of v.paths) urls[p] = await files.generatePresignURL(p, { expiryInSeconds: wf.READ_URL_SECONDS, permissions: 'r' })
    if (!client) {
      const auth = getFireflyAuth(params)
      const orgId = describeCredential(params).resolved.credentials.orgId
      client = wf.createWorkflowClient({ fetch, getAccessToken: auth.getAccessToken, clientId: auth.clientId, orgId })
    }
    batch = await client.submitBody(pl.buildPlacementBatch(cfg, v.runs, (p) => urls[p]))
    const resultUrl = wf.trustedResultUrl(batch.resultHref, batch.batchId)
    if (!resultUrl) {
      logger.error(`capsule-place: unexpected result link for batch ${batch.batchId} — cancelling`)
      try { await client.cancel(batch.batchId) } catch (e) { /* best effort: ignored */ }
      await removeAll(files, v.paths.concat(claims), logger)
      return errorResponse(502, 'the Workflow API returned an unexpected result link — placement cancelled', logger)
    }
    const record = { jobId, batchId: batch.batchId, resultUrl, runs: v.runs, storagePaths: v.paths, count: v.runs.length,
      createdAt: new Date(d.now || Date.now()).toISOString(), state: 'submitted' }
    await files.write(pl.jobPath(jobId), JSON.stringify(record))
    logger.info(`capsule-place: job ${jobId} = batch ${batch.batchId}, ${v.runs.length} run(s) on ${v.paths.length} photo(s)`)
    return { statusCode: 200, body: { jobId, batchId: batch.batchId, runs: v.runs.length, status: batch.status || 'submitted' } }
  } catch (e) {
    logger.error(`capsule-place failed: ${clean(e && e.message)}`)
    if (batch && client) { try { await client.cancel(batch.batchId) } catch (x) { /* best effort: ignored */ } }
    await removeAll(files, v.paths.concat(claims), logger)
    return errorResponse(502, clean(e && e.message) || 'placement could not be started', logger)
  }
}

exports.main = main
