// ONE shared text colour for headline AND subline (requirements 2026-11-11).
//
// Zone sampling and contrast scoring are unchanged (textcolor.js: per role,
// every visible line, zones, WCAG contrast, P10; a role is readable when its
// weakest-zone P10 ≥ its threshold). Decision priority:
//
//   1. readable in BOTH roles?  (per candidate, unchanged per-role scoring)
//   2. exactly one candidate readable in both → that colour
//   3. several readable in both → dark/light dominance of the combined text area
//      (sampled pixels of all zones of both roles; a pixel is "dark" when the
//      lightest candidate contrasts better with it than the darkest):
//        mostly dark → the lighter of them (Audi White), mostly light → the darker
//        (Audi Black); exactly even → higher P10 over the whole combined area
//   4. none readable in both → best weakest-region contrast (worst role's weakest-zone
//      P10 ÷ its threshold = normalised weakest-role score), tiebreak: P10 over the
//      whole combined text area — EXCEPT a near tie: candidates within NEAR_TIE of the
//      best normalised score are visually equivalent, so dark/light dominance picks
//      among them (mostly dark → lighter colour, mostly light → darker colour)
//      NEAR_TIE = 0.05  (= 0.15:1 at the 3:1 large-text threshold, 0.225:1 at 4.5:1)
//
// LOW / REVIEW only when the FINAL colour misses a role's threshold.
// detect.js / textcolor.js (also used by the Custom Node) are not modified.
//
// v1.1 (shared-color-v1.1; v1 = tag shared-color-v1, b09eb13):
//   • darkShare and the combined-area P10 are AREA-weighted: textcolor.js samples at most
//     40 000 pixels per zone, so in v1 a large zone (big type, high-resolution render)
//     counted for fewer pixels than it covers. Each sample now stands for the pixel area
//     of its zone ÷ the zone's sample count → the same layout at 1× and 2× gets the same
//     dominance. When no zone is sub-sampled every weight is exactly 1 and the result is
//     identical to v1 (same rounding, same percentile).
//   • basis names roles that could not be evaluated (NO_DATA, e.g. text outside the image)
//     instead of claiming "both roles".
//   Per-role scoring, readability-first priority, shared colour and NEAR_TIE: unchanged.
const detect = require('../../../src/nodes/color-detection/detect.js')
const tc = require('../../../src/core/textcolor.js')

const ALGORITHM = 'shared-color-v1.1'
const r2 = (n) => Math.round(n * 100) / 100
const NEAR_TIE = 0.05 // normalised weakest-role score (contrast ÷ threshold)
const lumOf = (s) => tc.relativeLuminance(s.rgb[0], s.rgb[1], s.rgb[2])

// The zones textcolor.js scores (same split, same samples), each with the pixel area it
// covers (clipped to the image, integer bounds as in tc.sampleLuminances) → weight per
// sample = area ÷ samples (1 when the zone was not sub-sampled).
function weightedZones(image, roles) {
  const out = []
  for (const r of roles) for (const b of r.boxes) {
    if (!b || !(b.width > 0) || !(b.height > 0)) continue
    const zs = tc.sampleZones(image, [b])
    if (!zs.length) continue
    let n = Math.max(1, Math.min(tc.ZONES.maxPerLine, Math.round(b.width / (tc.ZONES.widthPerHeight * b.height))))
    while (n > 1 && (b.width / n) * b.height < tc.ZONES.minPixels) n--
    for (const z of zs) {
      const x = b.x + (z.zone * b.width) / n, w = b.width / n
      const x0 = Math.max(0, Math.floor(x)), x1 = Math.min(image.width, Math.ceil(x + w))
      const y0 = Math.max(0, Math.floor(b.y)), y1 = Math.min(image.height, Math.ceil(b.y + b.height))
      const area = Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
      out.push({ line: z.line, zone: z.zone, lum: z.lum, weight: area > 0 ? area / z.lum.length : 1 })
    }
  }
  return out
}

// P10 of the contrast against `rgb` over all zones, each sample weighted by its pixel area.
// All weights 1 (nothing sub-sampled) → exactly tc.scoreZones(...).overall (v1).
function areaP10(zones, rgb) {
  if (!zones.length) return 0
  if (zones.every((z) => z.weight === 1)) return tc.scoreZones(zones, rgb).overall
  const lt = tc.relativeLuminance(rgb[0], rgb[1], rgb[2])
  const all = []
  let total = 0
  for (const z of zones) for (const l of z.lum) { all.push([tc.contrastRatio(lt, l), z.weight]); total += z.weight }
  all.sort((a, b) => a[0] - b[0])
  const target = tc.SCORE_PERCENTILE * total
  let acc = 0
  for (const [c, w] of all) { acc += w; if (acc > target) return r2(c) }
  return r2(all[all.length - 1][0])
}

function detectSharedTextColor({ image, layout, palette, options }) {
  const candidates = detect.normalizePalette(palette) // validated, original definitions
  // one unchanged detect run per candidate → per-role score / readability / warnings
  const runs = candidates.map((swatch) => ({ swatch, result: detect.detectTextColors({ image, layout, palette: [swatch], options }) }))

  // combined text area: the same zones detect.js scores, pooled over both roles, area-weighted
  const { roles: measured } = detect.normalizeTextLayout(layout, image)
  const zones = weightedZones(image, measured)
  const lightest = candidates.reduce((a, b) => (lumOf(b) > lumOf(a) ? b : a))
  const darkest = candidates.reduce((a, b) => (lumOf(b) < lumOf(a) ? b : a))
  const lL = lumOf(lightest), lD = lumOf(darkest)
  let pixels = 0, dark = 0
  for (const z of zones) for (const l of z.lum) { pixels += z.weight; if (tc.contrastRatio(lL, l) > tc.contrastRatio(lD, l)) dark += z.weight }
  const darkShare = pixels ? dark / pixels : 0.5

  const scored = runs.map(({ swatch, result }) => {
    const roles = result.roles.filter((r) => r.contrast)
    const margins = roles.map((r) => r.contrast.weakestZone / r.threshold)
    const worst = roles.length ? roles[margins.indexOf(Math.min(...margins))] : null
    return {
      swatch, result,
      passing: roles.filter((r) => r.readable).length,
      allReadable: roles.length > 0 && roles.every((r) => r.readable),
      areaP10: areaP10(zones, swatch.rgb), // P10 over the whole combined text area (area-weighted)
      margin: margins.length ? Math.min(...margins) : -Infinity,
      worstRole: worst ? worst.role : null,
    }
  })
  // fallback order: best weakest-region contrast (relative to the threshold), then whole-area P10
  const byWeakest = (a, b) => b.margin - a.margin || b.areaP10 - a.areaP10
  const readableAll = scored.filter((x) => x.allReadable)
  const dominance = darkShare > 0.5 ? 'predominantly dark' : darkShare < 0.5 ? 'predominantly light' : 'even'

  let basis, best
  if (candidates.length === 1) { basis = 'single candidate'; best = scored[0] }
  else if (readableAll.length === 1) { basis = 'only candidate readable in both roles'; best = readableAll[0] }
  else if (readableAll.length > 1) {
    const lum = (x) => lumOf(x.swatch)
    if (dominance === 'predominantly dark') best = readableAll.reduce((a, b) => (lum(b) > lum(a) ? b : a)) // lighter text
    else if (dominance === 'predominantly light') best = readableAll.reduce((a, b) => (lum(b) < lum(a) ? b : a)) // darker text
    else best = readableAll.slice().sort((a, b) => b.areaP10 - a.areaP10)[0]
    basis = `several readable in both roles → ${dominance === 'even' ? 'even dark/light split → best area P10' : dominance}`
  } else {
    const top = scored.slice().sort(byWeakest)[0]
    const close = scored.filter((x) => top.margin - x.margin <= NEAR_TIE + 1e-9)
    if (close.length > 1 && dominance !== 'even') {
      const lum = (x) => lumOf(x.swatch)
      best = dominance === 'predominantly dark' ? close.reduce((a, b) => (lum(b) > lum(a) ? b : a)) : close.reduce((a, b) => (lum(b) < lum(a) ? b : a))
      basis = `none readable in both roles → near tie (Δ ${r2(top.margin - Math.min(...close.map((x) => x.margin)))} ≤ ${NEAR_TIE}) → ${dominance}`
    } else { best = top; basis = 'none readable in both roles → best weakest-region contrast' }
  }
  // v1.1: name the roles that could not be evaluated instead of claiming "both roles"
  const missing = (runs[0] ? runs[0].result.roles : []).filter((r) => !r.contrast).map((r) => r.role)
  if (missing.length) {
    const evaluated = (runs[0] ? runs[0].result.roles.length : 0) - missing.length
    basis = evaluated === 0
      ? `no role could be evaluated (NO_DATA: ${missing.join(', ')})`
      : `${basis.replace(/both roles/g, evaluated === 1 ? 'the only evaluated role' : 'every evaluated role')}; not evaluated: ${missing.join(', ')} (NO_DATA)`
  }
  const ranked = [best, ...scored.filter((x) => x !== best).sort((a, b) => Number(b.allReadable) - Number(a.allReadable) || byWeakest(a, b))]

  const order = ranked.map((s) => s.swatch.id)
  const roles = best.result.roles.map((role, i) => Object.assign({}, role, {
    ranking: order.map((id) => {
      const r = scored.find((s) => s.swatch.id === id).result.roles[i]
      return r.contrast ? { id, name: r.color.name, hex: r.color.hex, weakestZone: r.contrast.weakestZone, overallP10: r.contrast.overallP10, mean: r.contrast.mean } : { id, weakestZone: null }
    }),
  }))
  const review = roles.some((r) => r.readability !== 'OK')
  return {
    status: review ? 'review' : 'ok',
    roles,
    warnings: best.result.warnings,
    summary: `shared ${best.swatch.name} (${basis}): ` + roles.map((r) => (r.contrast ? `${r.role} ${r.contrast.weakestZone}:1${r.readable ? '' : ` LOW (< ${r.threshold}:1)`}` : `${r.role} —`)).join(' | '),
    selection: {
      mode: 'shared',
      basis,
      darkShare: r2(darkShare),
      swatch: { id: best.swatch.id, name: best.swatch.name },
      margin: r2(best.margin),
      worstRole: best.worstRole,
      ranking: order.map((id) => { const s = scored.find((x) => x.swatch.id === id); return { id, name: s.swatch.name, margin: r2(s.margin), passing: s.passing, areaP10: s.areaP10, worstRole: s.worstRole } }),
    },
    scoring: best.result.scoring,
    background: best.result.background,
    candidates: candidates.length,
  }
}

module.exports = { detectSharedTextColor, NEAR_TIE, ALGORITHM }
