/*
* Image Extension through the Creative Workflow — helpers for expand-image and
* expand-status. ALL AI generation happens inside the published Creative
* Production workflow (its Expand Image node); this backend only prepares the
* inputs, starts / polls the batch and maps the result back. No Firefly or
* Photoshop API is called from here.
*
* The Expand Image node has FIXED Width / Height (the canvas, e.g. 2048 x 2048)
* and takes a Base Image, a Mask and a Prompt. For one plan:
*   1. composite at working size (plan.working, computed by the plugin's planner):
*      the source on its inset, neutral grey #808080 elsewhere
*   2. tiles (canvas.js planTiles — the SAME file as the plugin's extensioncanvas.js):
*      the whole target when it fits the canvas; else canvas-sized overlapping tiles,
*      so every pixel is generated at fit scale >= 1 (no quality loss, any template size)
*   3. per tile, in order — ONE batch run each: base = the tile's region of the
*      composite fitted into the canvas (grey around it); mask = black where already
*      known (the source and earlier tiles: protected), white elsewhere (generate)
*   4. the run's output is resampled back into the composite — only pixels that were
*      unknown; known pixels are never changed, so the source stays exact and each
*      tile continues the ones before it
*   5. result: the composite, exactly working.size, source in place — the same kind
*      of image the previous Firefly path returned, so the plugin's size check and
*      apply math stay unchanged.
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
// Workflow inputs must stay well below Firefly's 15 MB image upload limit: the base JPEG
// steps down in quality until it fits; the mask (binary PNG) is always tiny.
const MAX_INPUT_BYTES = Math.round(9.5 * 1024 * 1024)
const BASE_QUALITIES = [95, 90, 85, 80, 75]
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

const MAX_TILES = 6 // a working target never needs more than 4 tiles on a 2048 canvas (2688 px max)

/** Rects (working px) already known before tile `index`: the source and the tiles before it. */
function knownRects (working, tiles, index) {
  return [canvasMath.sourceRectOf(working)].concat(tiles.slice(0, index))
}

const inRects = (rects, x, y) => rects.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)

/**
 * The starting composite at working size: the source at working.source size on its inset,
 * neutral grey everywhere else. Returns { composite (PNG), sourceSize }.
 */
async function initialComposite (sourceBytes, working) {
  const Jimp = jimp()
  const original = await Jimp.read(Buffer.from(sourceBytes))
  const src = original.bitmap.width === working.source.width && original.bitmap.height === working.source.height
    ? original
    : original.clone().resize(working.source.width, working.source.height, Jimp.RESIZE_BICUBIC)
  const comp = new Jimp(working.size.width, working.size.height, GREY).composite(src, working.inset.left, working.inset.top)
  return { composite: await comp.deflateLevel(1).getBufferAsync(Jimp.MIME_PNG), sourceSize: { width: original.bitmap.width, height: original.bitmap.height } }
}

/**
 * Encodes a workflow input JPEG under maxBytes (default MAX_INPUT_BYTES = 9.5 MB, well
 * below Firefly's 15 MB upload limit): quality 95, then 90 / 85 / 80 / 75 only if needed.
 * Throws (clearly) if even quality 75 is too large — nothing is sent then.
 * Returns { bytes, quality }.
 */
async function encodeInputJpeg (img, maxBytes) {
  const Jimp = jimp()
  const limit = maxBytes || MAX_INPUT_BYTES
  let bytes = null
  for (const q of BASE_QUALITIES) {
    bytes = await img.quality(q).getBufferAsync(Jimp.MIME_JPEG)
    if (bytes.length <= limit) return { bytes, quality: q }
  }
  throw new Error(`workflow base image is ${(bytes.length / 1048576).toFixed(1)} MB even at JPEG quality ${BASE_QUALITIES[BASE_QUALITIES.length - 1]} (limit ${(limit / 1048576).toFixed(1)} MB) — not sent`)
}

/**
 * Base image + mask for tile `index` on the fixed canvas.
 *   base: the tile's region of the composite (source + tiles generated so far), fitted
 *         into the canvas (scale >= 1), neutral grey around it
 *   mask: black where the region is already known (protected), white elsewhere (generate)
 * The base JPEG is kept under the upload-size limit (encodeInputJpeg).
 * Returns { base (JPEG), baseQuality, mask (PNG), fit }.
 */
async function composeTile (compositeBytes, working, tiles, index, canvas) {
  const Jimp = jimp()
  const comp = await Jimp.read(Buffer.from(compositeBytes))
  const r = tiles[index]
  const fit = canvasMath.fitRegion(r.width, r.height, canvas)
  const t = fit.target
  const region = comp.clone().crop(r.x, r.y, r.width, r.height)
  if (t.width !== r.width || t.height !== r.height) region.resize(t.width, t.height, Jimp.RESIZE_BICUBIC)
  const base = new Jimp(fit.canvas.width, fit.canvas.height, GREY).composite(region, t.x, t.y)
  const known = knownRects(working, tiles, index)
  const mask = new Jimp(fit.canvas.width, fit.canvas.height, WHITE)
  const d = mask.bitmap.data
  for (let cy = t.y; cy < t.y + t.height; cy++) {
    const ry = r.y + Math.min(r.height - 1, Math.floor((cy - t.y + 0.5) / fit.k.y))
    for (let cx = t.x; cx < t.x + t.width; cx++) {
      const rx = r.x + Math.min(r.width - 1, Math.floor((cx - t.x + 0.5) / fit.k.x))
      if (!inRects(known, rx, ry)) continue
      const i = (cy * fit.canvas.width + cx) * 4
      d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 255
    }
  }
  const enc = await encodeInputJpeg(base)
  return {
    base: enc.bytes,
    baseQuality: enc.quality,
    mask: await mask.getBufferAsync(Jimp.MIME_PNG),
    fit
  }
}

/**
 * The workflow output of tile `index` written into the composite: every pixel of the
 * tile's region that was NOT known before is sampled from the canvas (bilinear,
 * supersampled when the canvas is larger); known pixels (the source, earlier tiles)
 * are never touched. Any uniform rescale of the canvas is accepted.
 * Returns { composite (PNG), outputSize, outputScale }.
 */
async function applyTileOutput (compositeBytes, outputBytes, working, tiles, index, canvas) {
  const Jimp = jimp()
  const out = await Jimp.read(Buffer.from(outputBytes))
  const comp = await Jimp.read(Buffer.from(compositeBytes))
  const r = tiles[index]
  const fit = canvasMath.fitRegion(r.width, r.height, canvas)
  const W = out.bitmap.width; const H = out.bitmap.height
  const sx = W / fit.canvas.width; const sy = H / fit.canvas.height
  if (Math.abs(sx - sy) / Math.max(sx, sy) > ASPECT_TOLERANCE) {
    throw new Error(`the workflow returned ${W}×${H}, the canvas is ${fit.canvas.width}×${fit.canvas.height} — can't be aligned`)
  }
  const kx = fit.k.x * sx; const ky = fit.k.y * sy // output px per working px
  const ox = fit.target.x * sx; const oy = fit.target.y * sy // output position of the region's corner
  const nx = Math.max(1, Math.ceil(kx)); const ny = Math.max(1, Math.ceil(ky)); const n = nx * ny
  const src = out.bitmap.data; const d = comp.bitmap.data; const CW = comp.bitmap.width
  const known = knownRects(working, tiles, index)
  const clampX = (v) => (v < 0 ? 0 : v > W - 1 ? W - 1 : v)
  const clampY = (v) => (v < 0 ? 0 : v > H - 1 ? H - 1 : v)
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      if (inRects(known, r.x + x, r.y + y)) continue
      let R = 0; let G = 0; let B = 0
      for (let j = 0; j < ny; j++) {
        const cy = clampY(oy + (y + (j + 0.5) / ny) * ky - 0.5)
        const y0 = Math.floor(cy); const y1 = Math.min(H - 1, y0 + 1); const fy = cy - y0
        for (let i = 0; i < nx; i++) {
          const cx = clampX(ox + (x + (i + 0.5) / nx) * kx - 0.5)
          const x0 = Math.floor(cx); const x1 = Math.min(W - 1, x0 + 1); const fx = cx - x0
          const a = (y0 * W + x0) * 4; const b = (y0 * W + x1) * 4; const c = (y1 * W + x0) * 4; const e = (y1 * W + x1) * 4
          const w00 = (1 - fx) * (1 - fy); const w10 = fx * (1 - fy); const w01 = (1 - fx) * fy; const w11 = fx * fy
          R += src[a] * w00 + src[b] * w10 + src[c] * w01 + src[e] * w11
          G += src[a + 1] * w00 + src[b + 1] * w10 + src[c + 1] * w01 + src[e + 1] * w11
          B += src[a + 2] * w00 + src[b + 2] * w10 + src[c + 2] * w01 + src[e + 2] * w11
        }
      }
      const o = ((r.y + y) * CW + r.x + x) * 4
      d[o] = Math.round(R / n); d[o + 1] = Math.round(G / n); d[o + 2] = Math.round(B / n); d[o + 3] = 255
    }
  }
  return { composite: await comp.deflateLevel(1).getBufferAsync(Jimp.MIME_PNG), outputSize: { width: W, height: H }, outputScale: Math.round(sx * 10000) / 10000 }
}

// ---------- seam matching ----------
//
// The Expand Image node re-renders the protected photo area with a small tonal
// drift (measured −5 … +14 levels per edge, varying per image), and the generated
// pixels continue THAT version. The composite deliberately keeps the exact original
// photo, so the drift shows as a straight line at the photo edge. matchSeams()
// removes it deterministically, without a new generation:
//   per photo edge, per position along the edge: offset = mean(photo band) − mean(generated band)
//   (SEAM.sample px on each side), smoothed along the edge (SEAM.smooth px), clamped
//   (SEAM.maxOffset levels); added to the GENERATED pixels only, fading out with a cosine
//   over SEAM.fade px (half the extension depth, within [minFade, maxFade]).
// Photo pixels are never changed (so nothing changes under the original Image layer's
// edge either); where two edges meet the corrections are averaged by weight.
const SEAM = { sample: 8, smooth: 48, maxOffset: 24, minFade: 24, maxFade: 160 }

/** In-place seam correction of an RGBA bitmap at working size. Returns per-edge stats. */
function matchSeams (bitmap, working) {
  const W = bitmap.width; const H = bitmap.height; const d = bitmap.data
  const i0 = working.inset; const sx = i0.left; const sy = i0.top; const sw = working.source.width; const sh = working.source.height
  const corr = new Float32Array(W * H * 3)
  const wsum = new Float32Array(W * H)
  const stats = []
  const px = (x, y) => (y * W + x) * 4
  // one edge: positions along it, photo / generated sample bands, then a fade into the generated side
  const edge = (side, len, at, depth) => {
    if (depth <= 0) return
    // each side's value AT the edge: the near and far halves of its band give the local
    // trend, extrapolated to the edge (so the image's own gradient is not mistaken for a step)
    const K = Math.max(2, Math.min(SEAM.sample, depth) & ~1); const h = K / 2
    const off = new Float32Array(len * 3)
    for (let p = 0; p < len; p++) {
      const pn = [0, 0, 0]; const pf = [0, 0, 0]; const gn = [0, 0, 0]; const gf = [0, 0, 0]
      for (let k = 0; k < K; k++) {
        const a = px(...at(p, -1 - k)); const b = px(...at(p, k))
        const P = k < h ? pn : pf; const G = k < h ? gn : gf
        for (let c = 0; c < 3; c++) { P[c] += d[a + c]; G[c] += d[b + c] }
      }
      for (let c = 0; c < 3; c++) {
        const p0 = (1.5 * pn[c] - 0.5 * pf[c]) / h; const g0 = (1.5 * gn[c] - 0.5 * gf[c]) / h
        off[p * 3 + c] = p0 - g0
      }
    }
    // smooth along the edge (box filter via prefix sums) and clamp
    const R = SEAM.smooth; const sm = new Float32Array(len * 3); const pre = new Float64Array((len + 1) * 3)
    for (let p = 0; p < len; p++) for (let c = 0; c < 3; c++) pre[(p + 1) * 3 + c] = pre[p * 3 + c] + off[p * 3 + c]
    const mean = [0, 0, 0]
    for (let p = 0; p < len; p++) {
      const a = Math.max(0, p - R); const b = Math.min(len, p + R + 1)
      for (let c = 0; c < 3; c++) {
        const v = Math.max(-SEAM.maxOffset, Math.min(SEAM.maxOffset, (pre[b * 3 + c] - pre[a * 3 + c]) / (b - a)))
        sm[p * 3 + c] = v; mean[c] += v / len
      }
    }
    const fade = Math.min(depth, Math.max(SEAM.minFade, Math.min(SEAM.maxFade, Math.round(depth / 2))))
    for (let t = 0; t < fade; t++) {
      const w = 0.5 * (1 + Math.cos(Math.PI * t / fade))
      for (const [x, y, p] of side(t)) {
        const q = y * W + x
        wsum[q] += w
        for (let c = 0; c < 3; c++) corr[q * 3 + c] += sm[p * 3 + c] * w
      }
    }
    stats.push({ edge: edgeName, meanOffset: mean.map((v) => Math.round(v * 10) / 10), fade })
  }
  let edgeName = ''
  const clampX = (x) => Math.max(sx, Math.min(sx + sw - 1, x))
  const clampY = (y) => Math.max(sy, Math.min(sy + sh - 1, y))
  // rows / columns of generated pixels at distance t from each photo edge (with the edge position they take their offset from)
  const row = (y, x0, x1, toP) => { const out = []; for (let x = x0; x < x1; x++) out.push([x, y, toP(x)]); return out }
  const col = (x, y0, y1, toP) => { const out = []; for (let y = y0; y < y1; y++) out.push([x, y, toP(y)]); return out }
  if (i0.bottom > 0) {
    edgeName = 'bottom'
    edge((t) => row(sy + sh + t, 0, W, (x) => clampX(x) - sx), sw, (p, k) => [sx + p, sy + sh + k], i0.bottom)
  }
  if (i0.top > 0) {
    edgeName = 'top'
    edge((t) => row(sy - 1 - t, 0, W, (x) => clampX(x) - sx), sw, (p, k) => [sx + p, sy - 1 - k], i0.top)
  }
  if (i0.right > 0) {
    edgeName = 'right'
    edge((t) => col(sx + sw + t, 0, H, (y) => clampY(y) - sy), sh, (p, k) => [sx + sw + k, sy + p], i0.right)
  }
  if (i0.left > 0) {
    edgeName = 'left'
    edge((t) => col(sx - 1 - t, 0, H, (y) => clampY(y) - sy), sh, (p, k) => [sx - 1 - k, sy + p], i0.left)
  }
  // apply to generated pixels only (the photo rectangle is never written)
  for (let y = 0; y < H; y++) {
    const inRows = y >= sy && y < sy + sh
    for (let x = 0; x < W; x++) {
      const q = y * W + x
      if (!wsum[q] || (inRows && x >= sx && x < sx + sw)) continue
      const n = Math.max(1, wsum[q]); const o = q * 4
      for (let c = 0; c < 3; c++) d[o + c] = Math.max(0, Math.min(255, Math.round(d[o + c] + corr[q * 3 + c] / n)))
    }
  }
  return stats
}

/**
 * The finished composite as the result JPEG (exactly working.size), seams matched.
 * Returns the JPEG bytes; options.stats (an array) receives the per-edge corrections.
 */
async function finalImage (compositeBytes, working, options) {
  const Jimp = jimp()
  const comp = await Jimp.read(Buffer.from(compositeBytes))
  if (comp.bitmap.width !== working.size.width || comp.bitmap.height !== working.size.height) throw new Error('composite has the wrong size')
  const stats = matchSeams(comp.bitmap, working)
  if (options && Array.isArray(options.stats)) options.stats.push(...stats)
  return comp.quality(JPEG_QUALITY).getBufferAsync(Jimp.MIME_JPEG)
}

/**
 * Starts the workflow run of tile `index`: base / mask from the current composite,
 * written to Files, read-only presigned URLs, ONE batch. Never logs a URL.
 *   ctx: { files, client, cfg, jobId, working, tiles, canvas, prompt }
 * Returns { batchId, resultUrl, paths, fit } — or throws (the batch is cancelled if its
 * result link is unexpected).
 */
async function startTile (ctx, compositeBytes, index) {
  const { base, baseQuality, mask, fit } = await composeTile(compositeBytes, ctx.working, ctx.tiles, index, ctx.canvas)
  const paths = { base: workPath(ctx.jobId, `tile${index + 1}-base.jpg`), mask: workPath(ctx.jobId, `tile${index + 1}-mask.png`) }
  await ctx.files.write(paths.base, base)
  await ctx.files.write(paths.mask, mask)
  const urls = {
    base: await ctx.files.generatePresignURL(paths.base, { expiryInSeconds: READ_URL_SECONDS, permissions: 'r' }),
    mask: await ctx.files.generatePresignURL(paths.mask, { expiryInSeconds: READ_URL_SECONDS, permissions: 'r' })
  }
  const body = buildExtensionBatch(ctx.cfg, urls, ctx.prompt)
  const batch = await ctx.client.submitBody(body)
  const resultUrl = ctx.trustedResultUrl(batch.resultHref, batch.batchId)
  if (!resultUrl) {
    try { await ctx.client.cancel(batch.batchId) } catch (e) { /* best effort: ignored */ }
    throw new Error('the Workflow API returned an unexpected result link — extension cancelled')
  }
  const promptSent = !!ctx.cfg.promptNodeId && body.workflow.inputs[0].some((x) => x.node_id === ctx.cfg.promptNodeId)
  return { batchId: batch.batchId, resultUrl, paths, fit, promptSent, baseQuality, baseBytes: base.length }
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
  newJobId, jobPath, workPath, resultPath, extensionConfig, buildExtensionBatch, allowedOutputUrl, outputUrlFromView,
  MAX_TILES, MAX_INPUT_BYTES, SEAM, knownRects, initialComposite, encodeInputJpeg, composeTile, applyTileOutput, matchSeams, finalImage, startTile,
  downloadOutput, cleanupOld
}
