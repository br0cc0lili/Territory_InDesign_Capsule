/*
* Image Extension through the Creative Workflow — helpers for expand-image and
* expand-status. ALL AI generation happens inside the published Creative
* Production workflow (its Expand Image node); this backend only prepares the
* inputs, starts / polls the batch and maps the result back. No Firefly or
* Photoshop API is called from here.
*
* The Expand Image node has FIXED Width / Height (the canvas, e.g. 2048 x 2048)
* and takes a Base Image, a Mask and a Prompt. For one plan:
*   1. fit the plan's working target (source + inset = size, computed by the
*      plugin's planner) uniformly into the canvas, centred (canvas.js, the SAME
*      file as the plugin's extensioncanvas.js)
*   2. base image: the source scaled into the source rectangle, neutral grey
*      #808080 elsewhere; mask: black over the source rectangle (keep), white
*      elsewhere (generate) — binary, same size as the canvas
*   3. one batch run: base node <- base URL, mask node <- mask URL, prompt node <- prompt
*   4. result: the canvas output is resampled to exactly working.size, the
*      source rectangle landing exactly on working.inset, and the working-size
*      source is put back into its rectangle — the plugin receives the same
*      kind of image the previous Firefly path returned (same size, source in
*      place), so its size check and apply math stay unchanged.
*
* Job records (App Builder Files, image-extension/jobs/<EXJ_…>.json) tie our
* own random job id to the Adobe batch: expand-status never accepts an Adobe
* batch id or URL from the client. Never log or return a credential, a token
* or a signed URL.
*/

const crypto = require('crypto')
const canvasMath = require('./canvas')

const JOB_ID = /^EXJ_[0-9a-f]{16}$/
const JOB_PREFIX = 'image-extension/jobs/'
const WORK_PREFIX = 'image-extension/work/'
const RESULT_PREFIX = 'image-extension/results/'
const READ_URL_SECONDS = 20 * 60 // the workflow fetches base + mask when its run starts
const RESULT_URL_SECONDS = 30 * 60 // the plugin downloads the result right after succeeded
const KEEP_HOURS = 24 // jobs / results older than this are removed (best effort)
// A run still going after this is cancelled (EXTENSION_MAX_JOB_MINUTES, 3–30). The plugin
// learns it from the probe and waits this long + a margin, so it never gives up on a run
// the backend is still waiting for.
const MAX_JOB_MINUTES = 15
const ENGINE = 'creative-workflow'
const MAX_FINISH_ATTEMPTS = 3 // result view / download / mapping failures before giving up
const MAX_OUTPUT_BYTES = 60 * 1024 * 1024
const ASPECT_TOLERANCE = 0.005 // = the plugin's CONFIG.extension.aspectTolerance
const GREY = 0x808080ff
const WHITE = 0xffffffff
const JPEG_QUALITY = 95
const NODE_ID = /^[A-Za-z0-9_.-]{1,120}$/
// Where the workflow's generated images may be downloaded from (Adobe / Firefly
// storage). Overridable with EXTENSION_OUTPUT_HOSTS (comma-separated; ".suffix" or an exact host).
// firefly.azureedge.net: the host the Workflow API uses for image assets in result views
// (seen in the placement workflow's result view) — exact host only, not *.azureedge.net.
const DEFAULT_OUTPUT_HOSTS = ['.blob.core.windows.net', '.amazonaws.com', '.adobe.io', '.adobe.com', '.adobe.net', 'firefly.azureedge.net']

const newJobId = () => 'EXJ_' + crypto.randomBytes(8).toString('hex')
const jobPath = (jobId) => `${JOB_PREFIX}${jobId}.json`
const workPath = (jobId, name) => `${WORK_PREFIX}${jobId}/${name}`
const resultPath = (jobId) => `${RESULT_PREFIX}${jobId}.jpg`

/**
 * The Image Extension workflow from the action inputs (app.config.yaml).
 * Throws when it isn't configured — there is NO fallback to a direct AI API.
 */
function extensionConfig (params) {
  const cfg = {
    workflowId: String(params.EXTENSION_WORKFLOW_ID || ''),
    baseNodeId: String(params.EXTENSION_BASE_NODE_ID || ''),
    maskNodeId: String(params.EXTENSION_MASK_NODE_ID || ''),
    promptNodeId: String(params.EXTENSION_PROMPT_NODE_ID || ''),
    outputNodeId: String(params.EXTENSION_OUTPUT_NODE_ID || ''),
    canvas: canvasMath.validCanvas({ width: Number(params.EXTENSION_CANVAS_WIDTH), height: Number(params.EXTENSION_CANVAS_HEIGHT) }),
    // sent to the prompt node when the designer gave no prompt; empty = the prompt input is left out
    emptyPrompt: String(params.EXTENSION_EMPTY_PROMPT || '').trim().slice(0, 1024),
    outputHosts: String(params.EXTENSION_OUTPUT_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    maxJobMinutes: Math.min(30, Math.max(3, Math.round(Number(params.EXTENSION_MAX_JOB_MINUTES) || MAX_JOB_MINUTES)))
  }
  if (!cfg.outputHosts.length) cfg.outputHosts = DEFAULT_OUTPUT_HOSTS.slice()
  if (!/^[0-9a-f-]{36}$/.test(cfg.workflowId) || !NODE_ID.test(cfg.baseNodeId) || !NODE_ID.test(cfg.maskNodeId)) {
    throw new Error('Image Extension workflow not configured (EXTENSION_WORKFLOW_ID / EXTENSION_BASE_NODE_ID / EXTENSION_MASK_NODE_ID)')
  }
  if (!cfg.canvas) throw new Error('Image Extension workflow not configured (EXTENSION_CANVAS_WIDTH / EXTENSION_CANVAS_HEIGHT)')
  if (cfg.promptNodeId && !NODE_ID.test(cfg.promptNodeId)) throw new Error('invalid EXTENSION_PROMPT_NODE_ID')
  if (cfg.outputNodeId && !NODE_ID.test(cfg.outputNodeId)) throw new Error('invalid EXTENSION_OUTPUT_NODE_ID')
  return cfg
}

function jimp () { return require('jimp') }

/**
 * Base image, mask and the working-size source for one plan.
 *   sourceBytes: the original upload; working: plan.working; fit: canvas.fitCanvas()
 * Returns { base, mask, workingSource } (Buffers: base JPEG, mask PNG, source JPEG)
 * and the decoded source size.
 */
async function composeInputs (sourceBytes, working, fit) {
  const Jimp = jimp()
  const original = await Jimp.read(Buffer.from(sourceBytes))
  const r = fit.sourceRect
  const scaled = original.clone().resize(r.width, r.height, Jimp.RESIZE_BICUBIC)
  const base = new Jimp(fit.canvas.width, fit.canvas.height, GREY).composite(scaled, r.x, r.y)
  const mask = new Jimp(fit.canvas.width, fit.canvas.height, WHITE)
  const black = mask.bitmap.data
  for (let y = r.y; y < r.y + r.height; y++) {
    for (let x = r.x; x < r.x + r.width; x++) {
      const i = (y * fit.canvas.width + x) * 4
      black[i] = 0; black[i + 1] = 0; black[i + 2] = 0; black[i + 3] = 255
    }
  }
  const src = original.bitmap.width === working.source.width && original.bitmap.height === working.source.height
    ? original.clone()
    : original.clone().resize(working.source.width, working.source.height, Jimp.RESIZE_BICUBIC)
  return {
    base: await base.quality(JPEG_QUALITY).getBufferAsync(Jimp.MIME_JPEG),
    mask: await mask.getBufferAsync(Jimp.MIME_PNG),
    workingSource: await src.quality(JPEG_QUALITY).getBufferAsync(Jimp.MIME_JPEG),
    sourceSize: { width: original.bitmap.width, height: original.bitmap.height }
  }
}

/** The batch body: ONE run with the base, mask and (optional) prompt inputs. */
function buildExtensionBatch (cfg, urls, prompt) {
  const run = [
    { node_id: cfg.baseNodeId, content: [{ presignedUrl: urls.base, storageType: 'external' }] },
    { node_id: cfg.maskNodeId, content: [{ presignedUrl: urls.mask, storageType: 'external' }] }
  ]
  const text = String(prompt || '').trim().slice(0, 1024) || cfg.emptyPrompt
  if (cfg.promptNodeId && text) run.push({ node_id: cfg.promptNodeId, content: text })
  return { workflow: { workflowId: cfg.workflowId, inputs: [run] } }
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** https URL on an allowed storage host, no credentials / port; else null. */
function allowedOutputUrl (value, hosts) {
  let u
  try { u = new URL(String(value)) } catch (e) { return null }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null
  const h = u.hostname.toLowerCase()
  if (!hosts.some((s) => (s.startsWith('.') ? h.endsWith(s) : h === s))) return null
  return u.toString()
}

// Every URL-like string in a node's content (presignedUrl / url / href / … or bare strings).
function urlsIn (content, depth) {
  if (depth > 5 || content === null || content === undefined) return []
  if (typeof content === 'string') return /^https:\/\//i.test(content) ? [content] : []
  if (Array.isArray(content)) return content.flatMap((c) => urlsIn(c, depth + 1))
  if (!isObj(content)) return []
  const out = []
  for (const k of ['presignedUrl', 'url', 'href', 'downloadUrl', 'signedUrl', 'uri']) if (typeof content[k] === 'string') out.push(content[k])
  for (const [k, v] of Object.entries(content)) if (typeof v === 'object') out.push(...urlsIn(v, depth + 1)); else if (k === 'image' && typeof v === 'string') out.push(v)
  return out.filter((s) => /^https:\/\//i.test(s))
}

/**
 * The generated image's URL from the batch result view (format=preview):
 *   { outputs: [ { asset_index, status, outputs: [ { node_id, status, content } ] } ] }
 * Prefers the configured output node; otherwise the only node with an image URL.
 * A run reported failed only because of a step AFTER the configured output node
 * (e.g. a Write files step that needs end-user authorization) still delivers the
 * Expand Image output when that node itself completed — returned with a warning.
 * Returns { url, warning? } | { error }.
 */
function outputUrlFromView (view, cfg) {
  const runs = view && Array.isArray(view.outputs) ? view.outputs.filter(isObj) : null
  if (!runs) return { error: 'unexpected Workflow API result (no outputs)' }
  const run = runs.find((r) => Number(r.asset_index) === 0) || (runs.length === 1 ? runs[0] : null)
  if (!run) return { error: 'no result for this extension' }
  const status = String(run.status || '')
  const nodes = Array.isArray(run.outputs) ? run.outputs.filter(isObj) : []
  const allowed = (n) => urlsIn(n.content, 0).map((u) => allowedOutputUrl(u, cfg.outputHosts)).filter(Boolean)
  const done = (s) => ['completed', 'success'].includes(String(s || ''))
  if (status && !done(status)) {
    const out = cfg.outputNodeId && nodes.find((n) => n.node_id === cfg.outputNodeId)
    const urls = out && done(out.status) ? allowed(out) : []
    if (!urls.length) return { error: `workflow run ${status}${run.error ? ': ' + String(run.error).slice(0, 200) : ''}` }
    const failedSteps = nodes.filter((n) => n.status && !done(n.status)).map((n) => n.node_id).join(', ')
    return { url: urls[0], warning: `run ${status} after the Expand Image step completed (${failedSteps || 'no step named'})` }
  }
  let candidates
  if (cfg.outputNodeId) {
    const node = nodes.find((n) => n.node_id === cfg.outputNodeId)
    if (!node) return { error: `workflow output node ${cfg.outputNodeId} missing from the result` }
    if (node.status && !['completed', 'success'].includes(String(node.status))) return { error: `workflow step ${cfg.outputNodeId} ${node.status}` }
    candidates = allowed(node)
  } else {
    const withUrls = nodes.map(allowed).filter((l) => l.length)
    if (withUrls.length > 1) return { error: 'several workflow steps returned images — set EXTENSION_OUTPUT_NODE_ID' }
    candidates = withUrls[0] || []
  }
  if (!candidates.length) return { error: 'the workflow returned no generated image (or one from an unexpected host)' }
  return { url: candidates[0] }
}

/**
 * The canvas output mapped back to the plan's working size.
 *   outputBytes: the generated canvas (any uniform rescale of the canvas size is accepted)
 *   workingSourceBytes: the source at working.source size (put back into its rectangle)
 * Every working px is sampled from the canvas position workingToCanvas() gives
 * (bilinear, supersampled when the canvas is larger), so the source rectangle
 * lands exactly on working.inset. Returns { bytes (JPEG), size, outputSize, outputScale }.
 */
async function mapOutputToWorking (outputBytes, workingSourceBytes, working, fit) {
  const Jimp = jimp()
  const out = await Jimp.read(Buffer.from(outputBytes))
  const W = out.bitmap.width; const H = out.bitmap.height
  const sx = W / fit.canvas.width; const sy = H / fit.canvas.height
  if (Math.abs(sx - sy) / Math.max(sx, sy) > ASPECT_TOLERANCE) {
    throw new Error(`the workflow returned ${W}×${H}, the canvas is ${fit.canvas.width}×${fit.canvas.height} — can't be aligned`)
  }
  const kx = fit.k.x * sx; const ky = fit.k.y * sy // output px per working px
  const ox = fit.sourceRect.x * sx - working.inset.left * kx // output x of working x = 0
  const oy = fit.sourceRect.y * sy - working.inset.top * ky
  const nx = Math.max(1, Math.ceil(kx)); const ny = Math.max(1, Math.ceil(ky))
  const src = out.bitmap.data
  const w = working.size.width; const h = working.size.height
  const dst = new Jimp(w, h, 0x000000ff)
  const d = dst.bitmap.data
  const n = nx * ny
  const clampX = (v) => (v < 0 ? 0 : v > W - 1 ? W - 1 : v)
  const clampY = (v) => (v < 0 ? 0 : v > H - 1 ? H - 1 : v)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0; let g = 0; let b = 0
      for (let j = 0; j < ny; j++) {
        const cy = clampY(oy + (y + (j + 0.5) / ny) * ky - 0.5)
        const y0 = Math.floor(cy); const y1 = Math.min(H - 1, y0 + 1); const fy = cy - y0
        for (let i = 0; i < nx; i++) {
          const cx = clampX(ox + (x + (i + 0.5) / nx) * kx - 0.5)
          const x0 = Math.floor(cx); const x1 = Math.min(W - 1, x0 + 1); const fx = cx - x0
          const a = (y0 * W + x0) * 4; const bb = (y0 * W + x1) * 4; const c = (y1 * W + x0) * 4; const e = (y1 * W + x1) * 4
          const w00 = (1 - fx) * (1 - fy); const w10 = fx * (1 - fy); const w01 = (1 - fx) * fy; const w11 = fx * fy
          r += src[a] * w00 + src[bb] * w10 + src[c] * w01 + src[e] * w11
          g += src[a + 1] * w00 + src[bb + 1] * w10 + src[c + 1] * w01 + src[e + 1] * w11
          b += src[a + 2] * w00 + src[bb + 2] * w10 + src[c + 2] * w01 + src[e + 2] * w11
        }
      }
      const o = (y * w + x) * 4
      d[o] = Math.round(r / n); d[o + 1] = Math.round(g / n); d[o + 2] = Math.round(b / n); d[o + 3] = 255
    }
  }
  const source = await Jimp.read(Buffer.from(workingSourceBytes))
  if (source.bitmap.width !== working.source.width || source.bitmap.height !== working.source.height) {
    throw new Error('stored working source has the wrong size')
  }
  dst.composite(source, working.inset.left, working.inset.top)
  return {
    bytes: await dst.quality(JPEG_QUALITY).getBufferAsync(Jimp.MIME_JPEG),
    size: { width: w, height: h },
    outputSize: { width: W, height: H },
    outputScale: Math.round(sx * 10000) / 10000
  }
}

/** Downloads the generated image (allowed host only, size-limited). Never logs the URL. */
async function downloadOutput (fetchFn, url, hosts) {
  const safe = allowedOutputUrl(url, hosts)
  if (!safe) throw new Error('generated image URL is not on an allowed host')
  const res = await fetchFn(safe, { method: 'GET', redirect: 'error' })
  if (!res.ok) throw new Error(`download of the generated image failed (HTTP ${res.status})`)
  const len = Number(res.headers && res.headers.get ? res.headers.get('content-length') : 0)
  if (len > MAX_OUTPUT_BYTES) throw new Error('generated image too large')
  const bytes = Buffer.from(await res.arrayBuffer())
  if (!bytes.length || bytes.length > MAX_OUTPUT_BYTES) throw new Error('generated image empty or too large')
  return bytes
}

/** Removes old jobs / work files / results (best effort, bounded). */
async function cleanupOld (files, now, logger) {
  const limit = now - KEEP_HOURS * 3600 * 1000
  let removed = 0
  for (const prefix of [RESULT_PREFIX, WORK_PREFIX, JOB_PREFIX]) {
    let list = []
    try { list = await files.list(prefix) } catch (e) { continue }
    for (const f of list || []) {
      if (removed >= 60) return removed
      const t = Date.parse(f.lastModified || f.creationTime || '')
      if (!Number.isFinite(t) || t > limit || !f.name || !String(f.name).startsWith(prefix)) continue
      try { await files.delete(f.name); removed++ } catch (e) { if (logger) logger.warn('cleanup failed for an old extension file') }
    }
  }
  return removed
}

module.exports = {
  JOB_ID, JOB_PREFIX, WORK_PREFIX, RESULT_PREFIX, READ_URL_SECONDS, RESULT_URL_SECONDS, KEEP_HOURS, MAX_JOB_MINUTES, MAX_FINISH_ATTEMPTS, ENGINE,
  DEFAULT_OUTPUT_HOSTS, canvasMath,
  newJobId, jobPath, workPath, resultPath, extensionConfig, composeInputs, buildExtensionBatch, allowedOutputUrl, outputUrlFromView,
  mapOutputToWorking, downloadOutput, cleanupOld
}
