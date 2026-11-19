/*
* Image Extension — step 2: start the Creative Workflow extension for ONE plan
* (Runtime package territory-app-extension).
*
* ALL AI generation happens inside the published Creative Production workflow
* (its Expand Image node). This action never calls a Firefly / Photoshop API:
* it prepares the workflow inputs, starts the FIRST workflow run and records the job.
*
* Request (JSON) — unchanged plugin contract:
*   { planId, storagePath, contentType, prompt?,
*     working: { source: {width, height}, size: {width, height}, inset: {top, right, bottom, left} } }
*
* 1. read the uploaded source from App Builder Files
* 2. tiles (canvas.js planTiles): one run when the working target fits the workflow's
*    fixed canvas; else canvas-sized overlapping tiles, each generated at full
*    resolution (fit scale >= 1) with everything already known protected in its mask
* 3. composite at working size: the source on its inset, neutral grey elsewhere
* 4. tile 1: base (its region of the composite) + mask (black = known, white = generate)
*    → Files → read-only presigned URLs (20 min) → ONE batch run (base, mask, prompt)
* 5. job record image-extension/jobs/<EXJ_…>.json ties our random jobId to the runs;
*    expand-status starts the next tiles and assembles the result
* The temporary source upload is always deleted; on failure the work files too.
*
* Response: { planId, jobId, statusUrl: null, batchId, uploadId: null, fireflyRequest, workingSource }
*   fireflyRequest = what was requested (engine creative-workflow, workflowId, first batchId,
*   canvas, tiles / runs, prompt) — no URLs, no credentials.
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
  const jobId = d.jobId || xw.newJobId()
  const work = []
  try {
    if (!files) files = await Files.init()
    let cfg
    try { cfg = xw.extensionConfig(params) } catch (e) { return errorResponse(500, e.message, logger) }

    const original = await files.read(params.storagePath)
    if (!original || !original.length) return errorResponse(400, 'uploaded source not found or empty', logger)
    if (original.length > MAX_SOURCE_BYTES) return errorResponse(400, 'uploaded source too large', logger)

    const w = params.working
    const tiles = xw.canvasMath.planTiles(w, cfg.canvas)
    if (!tiles.length || tiles.length > xw.MAX_TILES) return errorResponse(400, `working target needs ${tiles.length} workflow runs (max ${xw.MAX_TILES})`, logger)
    const { composite } = await xw.initialComposite(original, w)
    const compositePath = xw.workPath(jobId, 'composite.png')
    work.push(compositePath, xw.workPath(jobId, 'tile1-base.jpg'), xw.workPath(jobId, 'tile1-mask.png'))
    await files.write(compositePath, composite)

    let client = d.workflow
    if (!client) {
      const auth = getFireflyAuth(params)
      const orgId = describeCredential(params).resolved.credentials.orgId
      client = wf.createWorkflowClient({ fetch, getAccessToken: auth.getAccessToken, clientId: auth.clientId, orgId })
    }
    const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
    const ctx = { files, client, cfg, jobId, working: w, tiles, canvas: cfg.canvas, prompt, trustedResultUrl: wf.trustedResultUrl }
    const run = await xw.startTile(ctx, composite, 0)
    const request = {
      engine: xw.ENGINE,
      workflowId: cfg.workflowId,
      batchId: run.batchId,
      canvas: cfg.canvas,
      tiles,
      runs: tiles.length,
      working: { source: w.source, size: w.size, inset: w.inset },
      prompt,
      promptSent: run.promptSent,
      baseQuality: run.baseQuality
    }
    const record = {
      jobId,
      planId: params.planId,
      batchId: run.batchId,
      resultUrl: run.resultUrl,
      batches: [run.batchId],
      working: request.working,
      canvas: cfg.canvas,
      tiles,
      tileIndex: 0,
      appliedTiles: 0,
      prompt,
      composite: compositePath,
      workFiles: work.slice(),
      createdAt: new Date(now).toISOString(),
      state: 'submitted',
      finishAttempts: 0
    }
    await files.write(xw.jobPath(jobId), JSON.stringify(record))
    // Logged so the job can be traced from Runtime logs (ids only, never URLs).
    logger.info(`expand-image: ${params.planId} job ${jobId} = batch ${run.batchId} (tile 1/${tiles.length}), canvas ${cfg.canvas.width}x${cfg.canvas.height}, base JPEG q${run.baseQuality} ${(run.baseBytes / 1048576).toFixed(1)} MB, prompt ${run.promptSent ? "yes" : "no"}`)
    try { await xw.cleanupOld(files, now, logger) } catch (e) { /* best effort: ignored */ }
    return {
      statusCode: 200,
      body: {
        planId: params.planId,
        jobId,
        statusUrl: null,
        batchId: run.batchId,
        uploadId: null,
        fireflyRequest: request,
        workingSource: { width: w.source.width, height: w.source.height, contentType: 'image/jpeg' }
      }
    }
  } catch (error) {
    logger.error(`expand-image failed: ${clean(error && error.message)}`)
    if (files) await removeAll(files, work, logger)
    return errorResponse(502, clean(error && error.message) || 'extension could not be started', logger)
  } finally {
    // The temporary upload is only needed until the composite exists.
    try { if (files) await files.delete(params.storagePath) } catch (e) { /* best effort */ }
  }
}

exports.main = main
