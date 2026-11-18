/*
* Capsule subject detection — step 2: start ONE Workflow batch for the
* photos the plugin uploaded with subject-upload-url (one run per photo).
*
* Request (JSON): { storagePaths: ["subject/uploads/SUB_<12 hex>-<ms>.(jpg|png)", …] }   (1..100)
* Response:       { jobId, batchId, count, status }
*
* 1. every path: exact subject-upload-url format, uploaded < 60 min ago,
*    exists, not empty / oversized, not already used by another job (claim)
* 2. read-only presigned URLs (20 min) — created and used here only
* 3. POST /batch/execute on the published workflow (Stage OAuth S2S credential)
* 4. Adobe's links.result.href is kept only if it is this batch's result view
*    on run-workflow.adobe.io; else the batch is cancelled
* 5. a job record ties our random jobId to the batch (capsule-detect-status
*    accepts only these jobIds)
* On any failure after step 1 the uploads and claims are deleted.
*
* Header: x-plugin-key. Signed URLs, the credential and the token are never
* returned or logged.
*/

const { Core, Files } = require('@adobe/aio-sdk')
const { errorResponse } = require('../utils')
const { checkPluginKey, safeParams } = require('../image-extension/gate')
const { getFireflyAuth, describeCredential } = require('../image-extension/auth')
const wf = require('../capsule/workflow')

const clean = (m) => String(m || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 300)

async function removeAll (files, paths, logger) {
  for (const p of paths) {
    try { await files.delete(p) } catch (e) { logger.warn(`cleanup failed for ${p}`) }
  }
}

async function main (params, deps) {
  const logger = Core.Logger('capsule-detect', { level: params.LOG_LEVEL || 'info' })
  logger.debug(safeParams(params))
  const d = deps || {}

  const gate = checkPluginKey(params)
  if (gate) return errorResponse(401, gate, logger)
  let cfg
  try { cfg = wf.workflowConfig(params) } catch (e) { return errorResponse(500, e.message, logger) }
  const v = wf.validatePaths(params.storagePaths, d.now)
  if (v.error) return errorResponse(400, v.error, logger)
  const paths = v.paths

  let files
  try { files = d.files || await Files.init() } catch (e) { return errorResponse(500, 'storage unavailable', logger) }

  // existence, size and single use
  try {
    for (const p of paths) {
      const claim = await files.list(wf.claimPath(p))
      if (claim && claim.length) return errorResponse(409, `upload already used by another detection: ${p.split('/').pop()}`, logger)
      const found = await files.list(p)
      const info = found && found.length === 1 ? found[0] : null
      if (!info) return errorResponse(404, `upload not found: ${p.split('/').pop()}`, logger)
      const size = Number(info.contentLength || 0)
      if (!(size > 0) || size > wf.MAX_BYTES) return errorResponse(400, `upload is empty or too large: ${p.split('/').pop()}`, logger)
    }
  } catch (e) {
    logger.error(`capsule-detect storage check failed: ${clean(e && e.message)}`)
    return errorResponse(500, 'could not check the uploads', logger)
  }

  const claims = paths.map(wf.claimPath)
  const jobId = d.jobId || wf.newJobId()
  let client = d.workflow
  let batch = null
  try {
    for (const c of claims) await files.write(c, jobId)
    const readUrls = []
    for (const p of paths) readUrls.push(await files.generatePresignURL(p, { expiryInSeconds: wf.READ_URL_SECONDS, permissions: 'r' }))

    if (!client) {
      const auth = getFireflyAuth(params)
      const orgId = describeCredential(params).resolved.credentials.orgId
      client = wf.createWorkflowClient({ fetch, getAccessToken: auth.getAccessToken, clientId: auth.clientId, orgId })
    }
    batch = await client.submit(cfg, readUrls)
    const resultUrl = wf.trustedResultUrl(batch.resultHref, batch.batchId)
    if (!resultUrl) {
      logger.error(`capsule-detect: unexpected result link for batch ${batch.batchId} — cancelling`)
      try { await client.cancel(batch.batchId) } catch (e) { /* best effort: ignored */ }
      await removeAll(files, paths.concat(claims), logger)
      return errorResponse(502, 'the Workflow API returned an unexpected result link — detection cancelled', logger)
    }
    const record = { jobId, batchId: batch.batchId, resultUrl, storagePaths: paths, count: paths.length, createdAt: new Date(d.now || Date.now()).toISOString(), state: 'submitted' }
    await files.write(wf.jobPath(jobId), JSON.stringify(record))
    logger.info(`capsule-detect: job ${jobId} = batch ${batch.batchId}, ${paths.length} photo(s)`)
    return { statusCode: 200, body: { jobId, batchId: batch.batchId, count: paths.length, status: batch.status || 'submitted' } }
  } catch (e) {
    logger.error(`capsule-detect failed: ${clean(e && e.message)}`)
    if (batch && client) { try { await client.cancel(batch.batchId) } catch (x) { /* best effort: ignored */ } } // started but not recorded
    await removeAll(files, paths.concat(claims), logger)
    return errorResponse(502, clean(e && e.message) || 'detection could not be started', logger)
  }
}

exports.main = main
