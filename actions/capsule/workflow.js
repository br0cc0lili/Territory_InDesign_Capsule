/*
* Capsule subject detection — shared helpers for capsule-detect and
* capsule-detect-status (InDesign plugin -> published Firefly Creative
* Production workflow "Territory-Adobe-SubjectPlacement").
*
* Workflow API (https://run-workflow.adobe.io, contract 1.0):
*   POST /batch/execute  { workflow: { workflowId, inputs: [[{ node_id, content: [{ presignedUrl, storageType }] }], …] } }
*                        -> 202 { batchId, status, assets, links: { result: { href }, status, cancel, executions } }
*   GET  /batch/{id}/status            -> { status: pending|running|completed|failed|cancelled, assets }
*   GET  <links.result.href>           -> the batch result view (format=preview):
*        { outputs: [ { asset_index, status, outputs: [ { node_id, status, content } ] } ] }
*        content of the Detect Focal Point node = { focalPoint, boundingBox } (object);
*        content of the Execute Script node     = the same as JSON text (+ metadata)
*   POST /batch/{id}/cancel
* Headers: Authorization Bearer, x-api-key, x-gw-ims-org-id, x-gw-ims-user-id, api-version 1.0
*
* One run per photo, so asset_index i <-> storagePaths[i]. Results are
* matched ONLY by asset_index (never by file names: the workflow reports its
* default sample image's name).
*
* Job records (App Builder Files, capsule-detect/jobs/<jobId>.json) tie our
* own random jobId to the Adobe batch: the status action never accepts an
* Adobe batch id or URL from the client. Each upload can be claimed by one
* job only (capsule-detect/claims/<upload file name>).
*
* Never log or return the credential, the token or a signed URL.
*/

const crypto = require('crypto')
const { checkStoragePath } = require('../workflow-image-url/index.js')

const WORKFLOW_HOST = 'run-workflow.adobe.io'
const API = `https://${WORKFLOW_HOST}`
const API_VERSION = '1.0'
const READ_URL_SECONDS = 20 * 60 // the workflow fetches each photo when its run starts
const MAX_PHOTOS = 100
const MAX_BYTES = 50 * 1024 * 1024
const MAX_JOB_MINUTES = 30 // a job still running after this is cancelled
const JOB_PREFIX = 'capsule-detect/jobs/'
const CLAIM_PREFIX = 'capsule-detect/claims/'
const JOB_ID = /^CDJ_[0-9a-f]{16}$/
const BATCH_ID = /^batch-[A-Za-z0-9_.-]{8,200}$/
const TERMINAL = ['completed', 'failed', 'cancelled']
const TOLERANCE = 1e-4

/** The workflow configuration from the action inputs (app.config.yaml). */
function workflowConfig (params) {
  const cfg = {
    workflowId: String(params.CAPSULE_WORKFLOW_ID || ''),
    inputNodeId: String(params.CAPSULE_INPUT_NODE_ID || ''),
    detectNodeId: String(params.CAPSULE_DETECT_NODE_ID || ''),
    scriptNodeId: String(params.CAPSULE_SCRIPT_NODE_ID || '')
  }
  if (!/^[0-9a-f-]{36}$/.test(cfg.workflowId) || !cfg.inputNodeId) throw new Error('action is missing CAPSULE_WORKFLOW_ID / CAPSULE_INPUT_NODE_ID')
  return cfg
}

/** { paths } or { error }: 1..MAX_PHOTOS distinct recent subject uploads. */
function validatePaths (storagePaths, now) {
  if (!Array.isArray(storagePaths) || !storagePaths.length) return { error: 'storagePaths must be a non-empty list' }
  if (storagePaths.length > MAX_PHOTOS) return { error: `at most ${MAX_PHOTOS} photos per detection` }
  const seen = new Set()
  for (const p of storagePaths) {
    const r = checkStoragePath(p, now)
    if (r.error) return { error: `${r.error}: ${String(p).slice(0, 80)}` }
    if (seen.has(p)) return { error: 'duplicate storagePath' }
    seen.add(p)
  }
  return { paths: storagePaths.map(String) }
}

const newJobId = () => 'CDJ_' + crypto.randomBytes(8).toString('hex')
const jobPath = (jobId) => `${JOB_PREFIX}${jobId}.json`
const claimPath = (storagePath) => `${CLAIM_PREFIX}${String(storagePath).split('/').pop()}`

/** IMS user id from the token payload (the technical account for S2S). Not verified, not logged. */
function tokenUserId (token) {
  try {
    const p = String(token).split('.')[1]
    return JSON.parse(Buffer.from(p.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')).user_id || ''
  } catch (e) { return '' }
}

function buildBatchRequest (cfg, readUrls) {
  return {
    workflow: {
      workflowId: cfg.workflowId,
      inputs: readUrls.map((u) => [{ node_id: cfg.inputNodeId, content: [{ presignedUrl: u, storageType: 'external' }] }])
    }
  }
}

/**
 * Adobe's result link, only if it is the Workflow API host and this batch's
 * own result view; else null. Query: at most format=preview.
 */
function trustedResultUrl (href, batchId) {
  let url
  try { url = new URL(String(href)) } catch (e) { return null }
  if (url.protocol !== 'https:' || url.hostname !== WORKFLOW_HOST || url.username || url.password || url.port || url.hash) return null
  const id = encodeURIComponent(batchId)
  if (url.pathname !== `/batches/${id}` && url.pathname !== `/batch/${id}/status`) return null
  for (const [k, v] of url.searchParams) if (k !== 'format' || v !== 'preview') return null
  return url.toString()
}

/**
 * Workflow API client. deps: { fetch, getAccessToken, clientId, orgId }.
 * The user id header is taken from the token (technical account).
 */
function createWorkflowClient (deps) {
  const fetchFn = deps.fetch
  async function headers () {
    const token = await deps.getAccessToken()
    const userId = deps.userId || tokenUserId(token)
    if (!userId) throw new Error('could not determine the technical account user id')
    return {
      Authorization: `Bearer ${token}`,
      'x-api-key': deps.clientId,
      'x-gw-ims-org-id': deps.orgId,
      'x-gw-ims-user-id': userId,
      'api-version': API_VERSION,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    }
  }
  async function call (method, url, body) {
    const res = await fetchFn(url, { method, headers: await headers(), body: body ? JSON.stringify(body) : undefined })
    let json = null
    try { json = await res.json() } catch (e) { /* best effort: ignored */ }
    return { status: res.status, ok: res.ok, json }
  }
  return {
    async submit (cfg, readUrls) {
      const r = await call('POST', `${API}/batch/execute`, buildBatchRequest(cfg, readUrls))
      if (r.status !== 202 || !r.json || !BATCH_ID.test(String(r.json.batchId || ''))) {
        throw new Error(`Workflow API rejected the batch (HTTP ${r.status}${r.json && r.json.message ? ': ' + String(r.json.message).slice(0, 200) : ''})`)
      }
      const links = r.json.links || {}
      return { batchId: r.json.batchId, resultHref: links.result && links.result.href, status: r.json.status }
    },
    // Any batch body (e.g. image + text inputs per run) — same checks as submit().
    async submitBody (body) {
      const r = await call('POST', `${API}/batch/execute`, body)
      if (r.status !== 202 || !r.json || !BATCH_ID.test(String(r.json.batchId || ''))) {
        throw new Error(`Workflow API rejected the batch (HTTP ${r.status}${r.json && r.json.message ? ': ' + String(r.json.message).slice(0, 200) : ''})`)
      }
      const links = r.json.links || {}
      return { batchId: r.json.batchId, resultHref: links.result && links.result.href, status: r.json.status }
    },
    async status (batchId) {
      const r = await call('GET', `${API}/batch/${encodeURIComponent(batchId)}/status`)
      if (!r.ok || !r.json) throw new Error(`Workflow API status failed (HTTP ${r.status})`)
      return r.json
    },
    async result (resultUrl) {
      const r = await call('GET', resultUrl)
      if (!r.ok || !r.json) throw new Error(`Workflow API result failed (HTTP ${r.status})`)
      return r.json
    },
    async cancel (batchId) {
      return call('POST', `${API}/batch/${encodeURIComponent(batchId)}/cancel`)
    }
  }
}

// ---------- results ----------

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const looksLikeDetection = (v) => isObj(v) && isObj(v.focalPoint) && isObj(v.boundingBox)
const share = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1

/** Same rules as the plugin's capsule.js parseCapsuleJson. → { detection } | { errors } */
function validateDetection (d) {
  const errors = []
  if (!looksLikeDetection(d)) return { errors: ['focalPoint and boundingBox are required'] }
  const b = d.boundingBox; const f = d.focalPoint
  if (b.normalized !== true || f.normalized !== true) errors.push('coordinates must be normalized')
  for (const k of ['x', 'y', 'width', 'height']) if (!share(b[k])) errors.push(`boundingBox.${k} must be a number from 0 to 1`)
  for (const k of ['x', 'y']) if (!share(f[k])) errors.push(`focalPoint.${k} must be a number from 0 to 1`)
  if (!errors.length) {
    if (!(b.width > 0) || !(b.height > 0)) errors.push('boundingBox width and height must be above 0')
    if (b.x + b.width > 1 + TOLERANCE) errors.push('boundingBox x + width exceeds 1')
    if (b.y + b.height > 1 + TOLERANCE) errors.push('boundingBox y + height exceeds 1')
  }
  if (errors.length) return { errors }
  return {
    detection: {
      focalPoint: { x: f.x, y: f.y, normalized: true },
      boundingBox: { x: b.x, y: b.y, width: b.width, height: b.height, normalized: true }
    }
  }
}

/** One run's node outputs → { detection, source, uncertaintyScore? } | { error } */
function detectionFromRun (nodes, cfg) {
  const list = Array.isArray(nodes) ? nodes.filter(isObj) : []
  // 1. the Detect Focal Point node's structured JSON (preferred)
  const detectNode = list.find((n) => cfg.detectNodeId && n.node_id === cfg.detectNodeId) || list.find((n) => looksLikeDetection(n.content))
  let candidate = null; let source = ''; let extra = {}
  if (detectNode && looksLikeDetection(detectNode.content)) {
    candidate = detectNode.content; source = 'detect-focal-point'
  } else {
    // 2. fallback: the Execute Script text (same JSON as text)
    const scriptNode = list.find((n) => cfg.scriptNodeId && n.node_id === cfg.scriptNodeId) ||
      list.find((n) => typeof n.content === 'string' && n.content.indexOf('focalPoint') !== -1)
    if (scriptNode && typeof scriptNode.content === 'string') {
      try {
        const j = JSON.parse(scriptNode.content)
        if (looksLikeDetection(j)) { candidate = j; source = 'execute-script' }
      } catch (e) { /* best effort: ignored */ }
    }
  }
  if (!candidate) {
    const failed = list.find((n) => n.status && !['completed', 'success'].includes(String(n.status)))
    return { error: failed ? `workflow step ${failed.node_id || '?'} ${failed.status}` : 'no focal point detected in this photo' }
  }
  const v = validateDetection(candidate)
  if (v.errors) return { error: 'invalid detection: ' + v.errors.join('; ') }
  // uncertaintyScore: optional, from the script text's metadata when present
  const scriptNode = list.find((n) => typeof n.content === 'string' && n.content.indexOf('uncertaintyScore') !== -1)
  if (scriptNode) {
    try { const m = JSON.parse(scriptNode.content).metadata; if (m && typeof m.uncertaintyScore === 'number') extra = { uncertaintyScore: m.uncertaintyScore } } catch (e) { /* best effort: ignored */ }
  }
  return Object.assign({ detection: v.detection, source }, extra)
}

/**
 * The result view → one entry per photo, by asset_index:
 *   { index, ok: true, boundingBox, focalPoint, source, uncertaintyScore? } | { index, ok: false, error }
 */
function extractResults (view, count, cfg) {
  const out = []
  for (let i = 0; i < count; i++) out.push({ index: i, ok: false, error: 'no result for this photo' })
  const runs = view && Array.isArray(view.outputs) ? view.outputs : null
  if (!runs) {
    for (const r of out) r.error = 'unexpected Workflow API result (no outputs)'
    return out
  }
  const seen = new Set()
  for (const run of runs) {
    if (!isObj(run)) continue
    const idx = Number(run.asset_index)
    if (!Number.isInteger(idx) || idx < 0 || idx >= count || seen.has(idx)) continue
    seen.add(idx)
    const status = String(run.status || '')
    if (status && !['completed', 'success'].includes(status)) {
      out[idx] = { index: idx, ok: false, error: `workflow run ${status}${run.error ? ': ' + String(run.error).slice(0, 200) : ''}` }
      continue
    }
    const d = detectionFromRun(run.outputs, cfg)
    out[idx] = d.error
      ? { index: idx, ok: false, error: d.error }
      : Object.assign({ index: idx, ok: true, boundingBox: d.detection.boundingBox, focalPoint: d.detection.focalPoint, source: d.source },
        d.uncertaintyScore !== undefined ? { uncertaintyScore: d.uncertaintyScore } : {})
  }
  return out
}

/** Progress counts from a batch status. */
function progressOf (st) {
  const a = (st && st.assets) || {}
  const n = (k) => (Number.isFinite(Number(a[k])) ? Number(a[k]) : 0)
  return { total: n('total'), completed: n('completed'), failed: n('failed'), pending: n('pending'), processing: n('processing') }
}

module.exports = {
  WORKFLOW_HOST, API, READ_URL_SECONDS, MAX_PHOTOS, MAX_BYTES, MAX_JOB_MINUTES, JOB_ID, BATCH_ID, TERMINAL,
  workflowConfig, validatePaths, newJobId, jobPath, claimPath, tokenUserId, buildBatchRequest, trustedResultUrl,
  createWorkflowClient, validateDetection, detectionFromRun, extractResults, progressOf
}
