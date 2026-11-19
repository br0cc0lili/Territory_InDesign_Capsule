/*
* Image Extension — step 2: start the Creative Workflow extension for ONE plan.
*
* ALL AI generation happens inside the published Creative Production workflow
* (its Expand Image node). This action never calls a Firefly / Photoshop API:
* it prepares the workflow inputs, starts ONE batch run and records the job.
*
* Request (JSON) — unchanged plugin contract:
*   { planId, storagePath, contentType, prompt?,
*     working: { source: {width, height}, size: {width, height}, inset: {top, right, bottom, left} } }
* prompt: optional text the designer typed to guide the generated area.
* (`working` is the plan's working request, computed in the plugin from the
* final InDesign geometry — source + inset add up to size exactly.)
*
* 1. read the uploaded source from App Builder Files
* 2. fit the working target into the workflow's fixed canvas (canvas.js) and
*    compose the base image (source + neutral grey) and the binary mask
*    (black = keep, white = generate); keep the working-size source for
*    expand-status
* 3. write base / mask to Files, read-only presigned URLs (20 min, used here only)
* 4. POST /batch/execute: base node <- base URL, mask node <- mask URL, prompt node <- prompt
* 5. Adobe's result link kept only if it is this batch's own result view; else cancelled
* 6. job record image-extension/jobs/<EXJ_…>.json ties our random jobId to the batch
* The temporary source upload is always deleted; on failure the work files too.
*
* Response: { planId, jobId, statusUrl: null, batchId, uploadId: null, fireflyRequest, workingSource }
*   fireflyRequest = what was requested (engine creative-workflow, workflowId, batchId,
*   canvas, sourceRect, fit scale, prompt) — no URLs, no credentials. The plugin
*   stores it in the generation metadata and polls expand-status with jobId.
*/

const { Core, Files } = require('@adobe/aio-sdk')
const { errorResponse } = require('../utils')
const { checkPluginKey, validateExpandRequest, safeParams } = require('../image-extension/gate')
const { getFireflyAuth, describeCredential } = require('../image-extension/auth')
const wf = require('../capsule/workflow')
const xw = require('../image-extension/workflow-extension')

const clean = (m) => String(m || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 300)
const MAX_SOURCE_BYTES = 50 * 1024 * 1024

async function removeAll (files, paths, logger) {
  for (const p of paths) {
    try { await files.delete(p) } catch (e) { logger.warn(`cleanup failed for ${p}`) }
  }
}

async function main (params, deps) {
  const logger = Core.Logger('expand-image', { level: params.LOG_LEVEL || 'info' })
  logger.debug(safeParams(params))
  const d = deps || {}
  const now = d.now || Date.now()

  const gate = checkPluginKey(params)
  if (gate) return errorResponse(401, gate, logger)
  const invalid = validateExpandRequest(params)
  if (invalid) return errorResponse(400, invalid, logger)

  let files = d.files
  const work = []
  let client = d.workflow
  let batch = null
  try {
    if (!files) files = await Files.init()
    let cfg
    try { cfg = xw.extensionConfig(params) } catch (e) { return errorResponse(500, e.message, logger) }

    const original = await files.read(params.storagePath)
    if (!original || !original.length) return errorResponse(400, 'uploaded source not found or empty', logger)
    if (original.length > MAX_SOURCE_BYTES) return errorResponse(400, 'uploaded source too large', logger)

    const w = params.working
    const fit = xw.canvasMath.fitCanvas(w, cfg.canvas)
    const inputs = await (d.compose || xw.composeInputs)(original, w, fit)
    const jobId = d.jobId || xw.newJobId()
    const paths = { base: xw.workPath(jobId, 'base.jpg'), mask: xw.workPath(jobId, 'mask.png'), source: xw.workPath(jobId, 'source.jpg') }
    for (const k of ['base', 'mask', 'source']) {
      work.push(paths[k])
      await files.write(paths[k], k === 'source' ? inputs.workingSource : inputs[k])
    }
    const urls = {
      base: await files.generatePresignURL(paths.base, { expiryInSeconds: xw.READ_URL_SECONDS, permissions: 'r' }),
      mask: await files.generatePresignURL(paths.mask, { expiryInSeconds: xw.READ_URL_SECONDS, permissions: 'r' })
    }
    if (!client) {
      const auth = getFireflyAuth(params)
      const orgId = describeCredential(params).resolved.credentials.orgId
      client = wf.createWorkflowClient({ fetch, getAccessToken: auth.getAccessToken, clientId: auth.clientId, orgId })
    }
    const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
    const body = xw.buildExtensionBatch(cfg, urls, prompt)
    batch = await client.submitBody(body)
    const resultUrl = wf.trustedResultUrl(batch.resultHref, batch.batchId)
    if (!resultUrl) {
      logger.error(`expand-image: unexpected result link for batch ${batch.batchId} — cancelling`)
      try { await client.cancel(batch.batchId) } catch (e) { /* best effort: ignored */ }
      batch = null
      await removeAll(files, work, logger)
      return errorResponse(502, 'the Workflow API returned an unexpected result link — extension cancelled', logger)
    }
    const promptSent = !!cfg.promptNodeId && body.workflow.inputs[0].some((n) => n.node_id === cfg.promptNodeId)
    const request = {
      engine: 'creative-workflow',
      workflowId: cfg.workflowId,
      batchId: batch.batchId,
      canvas: fit.canvas,
      targetArea: fit.target,
      sourceRect: fit.sourceRect,
      fitScale: Math.round(fit.scale * 10000) / 10000,
      working: { source: w.source, size: w.size, inset: w.inset },
      prompt,
      promptSent
    }
    const record = {
      jobId,
      planId: params.planId,
      batchId: batch.batchId,
      resultUrl,
      working: request.working,
      canvas: fit.canvas,
      fit: { scale: fit.scale, target: fit.target, sourceRect: fit.sourceRect, k: fit.k },
      work: paths,
      createdAt: new Date(now).toISOString(),
      state: 'submitted',
      finishAttempts: 0
    }
    await files.write(xw.jobPath(jobId), JSON.stringify(record))
    // Logged so the job can be traced from Runtime logs (ids only, never URLs).
    logger.info(`expand-image: ${params.planId} job ${jobId} = batch ${batch.batchId}, canvas ${fit.canvas.width}x${fit.canvas.height}, fit ${request.fitScale}, prompt ${promptSent ? 'yes' : 'no'}`)
    try { await xw.cleanupOld(files, now, logger) } catch (e) { /* best effort: ignored */ }
    return {
      statusCode: 200,
      body: {
        planId: params.planId,
        jobId,
        statusUrl: null,
        batchId: batch.batchId,
        uploadId: null,
        fireflyRequest: request,
        workingSource: { width: w.source.width, height: w.source.height, contentType: 'image/jpeg' }
      }
    }
  } catch (error) {
    logger.error(`expand-image failed: ${clean(error && error.message)}`)
    if (batch && client) { try { await client.cancel(batch.batchId) } catch (x) { /* best effort: ignored */ } }
    if (files) await removeAll(files, work, logger)
    return errorResponse(502, clean(error && error.message) || 'extension could not be started', logger)
  } finally {
    // The temporary upload is only needed until the workflow inputs exist.
    try { if (files) await files.delete(params.storagePath) } catch (e) { /* best effort */ }
  }
}

exports.main = main
