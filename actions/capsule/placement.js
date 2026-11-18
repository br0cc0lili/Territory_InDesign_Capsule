/*
* Workflow placement (shadow) — helpers for capsule-place / capsule-place-status
* (InDesign plugin -> published "SubjectPlacement-Test" workflow:
*  Input Images -> Detect Focal Point -> Execute Script (placement plan) <- Input Text).
*
* One RUN = one photo (a subject-upload-url upload) + one placement request
* (plugin: placementplan.js buildPlacementRequest — one Template Set, every product
* using the photo and its layouts). A photo used by two Template Sets is two runs
* on the same upload. Batch body per run (as tested live):
*   [{ node_id: <image node>, content: [{ presignedUrl, storageType: "external" }] },
*    { node_id: <text node>,  content: "<request JSON text>" }]
* Results: Adobe's result view (links.result.href, format=preview) -> per asset_index
* the Execute Script node's text output = the placement plan, validated here against
* its request before it is returned. Nothing here calculates a placement.
*
* Never log or return the credential, the token or a signed URL.
*/

const crypto = require('crypto')
const { checkStoragePath } = require('../workflow-image-url/index.js')

const MAX_RUNS = 50
const MAX_REQUEST_BYTES = 64 * 1024
const RESULTS_PAGE = 10 // runs per capsule-place-status response (plans are ~5-15 KB each)
const JOB_PREFIX = 'capsule-place/jobs/'
const CLAIM_PREFIX = 'capsule-place/claims/'
const JOB_ID = /^CPJ_[0-9a-f]{16}$/
const DECISIONS = ['zone', 'extend', 'fill']
const EXTENSION_STATUS = ['not_required', 'extension_required', 'needs_review', 'unknown', 'host-dependent']

function placementConfig (params) {
  const cfg = {
    workflowId: String(params.PLACEMENT_WORKFLOW_ID || ''),
    imageNodeId: String(params.PLACEMENT_IMAGE_NODE_ID || ''),
    textNodeId: String(params.PLACEMENT_TEXT_NODE_ID || ''),
    scriptNodeId: String(params.PLACEMENT_SCRIPT_NODE_ID || '')
  }
  if (!/^[0-9a-f-]{36}$/.test(cfg.workflowId) || !cfg.imageNodeId || !cfg.textNodeId || !cfg.scriptNodeId) {
    throw new Error('action is missing PLACEMENT_WORKFLOW_ID / PLACEMENT_IMAGE_NODE_ID / PLACEMENT_TEXT_NODE_ID / PLACEMENT_SCRIPT_NODE_ID')
  }
  return cfg
}

const newJobId = () => 'CPJ_' + crypto.randomBytes(8).toString('hex')
const jobPath = (jobId) => `${JOB_PREFIX}${jobId}.json`
const claimPath = (storagePath) => `${CLAIM_PREFIX}${String(storagePath).split('/').pop()}`

/** "" or why a placement request can't be sent (structure only — the workflow script checks the rest). */
function requestProblem (r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'request must be an object'
  if (r.schema !== 'posterbatch.placement-request' || r.schemaVersion !== 1) return 'request must be posterbatch.placement-request v1'
  if (r.units !== 'pt' || r.origin !== 'page-top-left') return 'request units must be pt, origin page-top-left'
  const px = r.image && r.image.pixelSize
  if (!px || !(px.width > 0) || !(px.height > 0)) return 'request.image.pixelSize is required'
  if (!Array.isArray(r.products) || !r.products.length) return 'request has no products'
  for (const p of r.products) {
    if (!p || !p.productId || !Array.isArray(p.layouts)) return 'every product needs productId and layouts'
    for (const l of p.layouts) if (!l || !l.layoutId) return 'every layout needs a layoutId'
  }
  const bytes = Buffer.byteLength(JSON.stringify(r))
  if (bytes > MAX_REQUEST_BYTES) return `request too large (${bytes} bytes > ${MAX_REQUEST_BYTES})`
  return ''
}

/** { runs: [{ storagePath, request }], paths: unique storage paths } or { error }. */
function validateRuns (runs, now) {
  if (!Array.isArray(runs) || !runs.length) return { error: 'runs must be a non-empty list' }
  if (runs.length > MAX_RUNS) return { error: `at most ${MAX_RUNS} runs per job` }
  const paths = []
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i] || {}
    const c = checkStoragePath(run.storagePath, now)
    if (c.error) return { error: `run ${i}: ${c.error}` }
    const p = requestProblem(run.request)
    if (p) return { error: `run ${i}: ${p}` }
    if (paths.indexOf(run.storagePath) === -1) paths.push(String(run.storagePath))
  }
  return { runs: runs.map((r) => ({ storagePath: String(r.storagePath), request: r.request })), paths }
}

/** The batch body: one run per photo + request (image node + text node). */
function buildPlacementBatch (cfg, runs, readUrlOf) {
  return {
    workflow: {
      workflowId: cfg.workflowId,
      inputs: runs.map((r) => [
        { node_id: cfg.imageNodeId, content: [{ presignedUrl: readUrlOf(r.storagePath), storageType: 'external' }] },
        { node_id: cfg.textNodeId, content: JSON.stringify(r.request) }
      ])
    }
  }
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const finite4 = (b) => Array.isArray(b) && b.length === 4 && b.every((v) => typeof v === 'number' && isFinite(v))

/** Problems of a returned plan against its request ([] = valid). */
function planProblems (plan, request) {
  const errs = []
  if (!isObj(plan)) return ['not a JSON object']
  if (plan.schema !== 'posterbatch.placement-plan' || plan.schemaVersion !== 1) errs.push('not a posterbatch.placement-plan v1')
  if (plan.units !== 'pt' || plan.origin !== 'page-top-left') errs.push('units / origin differ')
  if (!Array.isArray(plan.errors)) errs.push('errors missing')
  else if (plan.errors.length) errs.push('plan errors: ' + plan.errors.join('; ').slice(0, 300))
  if (!isObj(plan.engine) || !isObj(plan.engine.sources)) errs.push('engine source hashes missing')
  if (!plan.image || plan.image.id !== request.image.id) errs.push('image id differs from the request')
  if (plan.templateGeometryHash !== request.templateGeometryHash) errs.push('templateGeometryHash differs from the request')
  if (!Array.isArray(plan.plans)) return errs.concat(['plans missing'])
  const want = new Set()
  for (const p of request.products) for (const l of p.layouts) if (!l.error) want.add(p.productId + '|' + l.layoutId)
  const seen = new Set()
  for (const p of plan.plans) {
    const k = p && p.productId + '|' + p.layoutId
    if (!want.has(k)) { errs.push(`unexpected plan ${k}`); continue }
    if (seen.has(k)) { errs.push(`duplicate plan ${k}`); continue }
    seen.add(k)
    if (p.error) { errs.push(`${k}: ${String(p.error).slice(0, 200)}`); continue }
    if (DECISIONS.indexOf(p.decision) === -1) errs.push(`${k}: unknown decision ${p.decision}`)
    if (p.decision === 'fill') {
      if (p.graphicBounds !== null || !p.hostDependent || p.hostDependent.kind !== 'content-aware-fit') errs.push(`${k}: Fill must be host-dependent (Content-Aware Fit) without bounds`)
    } else if (!finite4(p.graphicBounds) || !finite4(p.frameBounds)) errs.push(`${k}: graphic / frame bounds invalid`)
    if (!p.extension || EXTENSION_STATUS.indexOf(p.extension.status) === -1) errs.push(`${k}: unknown extension status`)
  }
  for (const k of want) if (!seen.has(k)) errs.push(`missing plan ${k}`)
  return errs
}

/**
 * Result view -> per run: { index, ok: true, plan } | { index, ok: false, error }.
 * The plan is the Execute Script node's text output (scriptNodeId).
 */
function extractPlans (view, runs, cfg) {
  const out = runs.map((r, index) => ({ index, ok: false, error: 'no result for this run' }))
  const items = view && Array.isArray(view.outputs) ? view.outputs : null
  if (!items) return out.map((o) => Object.assign(o, { error: 'unexpected Workflow API result (no outputs)' }))
  const seen = new Set()
  for (const run of items) {
    if (!isObj(run)) continue
    const idx = Number(run.asset_index)
    if (!Number.isInteger(idx) || idx < 0 || idx >= runs.length || seen.has(idx)) continue
    seen.add(idx)
    const status = String(run.status || '')
    if (status && ['completed', 'success'].indexOf(status) === -1) {
      out[idx] = { index: idx, ok: false, error: `workflow run ${status}${run.error ? ': ' + String(run.error).slice(0, 200) : ''}` }
      continue
    }
    const nodes = Array.isArray(run.outputs) ? run.outputs.filter(isObj) : []
    const node = nodes.find((n) => n.node_id === cfg.scriptNodeId)
    if (!node) {
      const failed = nodes.find((n) => n.status && ['completed', 'success'].indexOf(String(n.status)) === -1)
      out[idx] = { index: idx, ok: false, error: failed ? `workflow step ${failed.node_id} ${failed.status}` : 'no Execute Script output' }
      continue
    }
    let plan = node.content
    if (typeof plan === 'string') {
      try { plan = JSON.parse(plan) } catch (e) { out[idx] = { index: idx, ok: false, error: 'Execute Script output is not JSON' }; continue }
    }
    const problems = planProblems(plan, runs[idx].request)
    out[idx] = problems.length ? { index: idx, ok: false, error: 'invalid placement plan: ' + problems.slice(0, 5).join('; ') } : { index: idx, ok: true, plan }
  }
  return out
}

module.exports = {
  MAX_RUNS, MAX_REQUEST_BYTES, RESULTS_PAGE, JOB_ID,
  placementConfig, newJobId, jobPath, claimPath, requestProblem, validateRuns, buildPlacementBatch, planProblems, extractPlans
}
