// ONE shared text colour for headline AND subline (requirements 2026-11-11).
//
// Zone sampling and contrast scoring are unchanged (textcolor.js: per role,
// every visible line, zones, WCAG contrast, P10; readable = weakest-zone P10 ≥
// threshold). The shared choice is intuitive first, scored second:
//
//   combined text area = the sampled pixels of ALL zones of BOTH roles
//   a pixel is "dark" when the lightest candidate contrasts better with it than
//   the darkest candidate (for Audi White/Black: relative luminance < ~0.179)
//
//   dark share ≥ 65 %  → predominantly dark  → lightest candidate (Audi White)
//   dark share ≤ 35 %  → predominantly light → darkest candidate  (Audi Black)
//   otherwise (mixed)  → P10 scoring across the text areas:
//                        1. more roles readable  2. higher overall P10 of the whole
//                        combined text area  3. higher worst-role margin (score ÷ threshold)
//   readability guard  → if the chosen colour fails a role but another candidate
//                        is readable in EVERY role, that candidate is used
//
// LOW / REVIEW only when the chosen shared colour misses a role's threshold —
// never merely because the background has both light and dark regions.
// detect.js / textcolor.js (also used by the Custom Node) are not modified.
const detect = require('../../../src/nodes/color-detection/detect.js')
const tc = require('../../../src/core/textcolor.js')

const DOMINANCE = 0.65
const r2 = (n) => Math.round(n * 100) / 100
const lumOf = (s) => tc.relativeLuminance(s.rgb[0], s.rgb[1], s.rgb[2])

function detectSharedTextColor({ image, layout, palette, options }) {
  const candidates = detect.normalizePalette(palette) // validated, original definitions
  // one unchanged detect run per candidate → per-role score / readability / warnings
  const runs = candidates.map((swatch) => ({ swatch, result: detect.detectTextColors({ image, layout, palette: [swatch], options }) }))

  // combined text area: the same zones detect.js scores, pooled over both roles
  const { roles: measured } = detect.normalizeTextLayout(layout, image)
  const zones = measured.flatMap((r) => tc.sampleZones(image, r.boxes))
  const lightest = candidates.reduce((a, b) => (lumOf(b) > lumOf(a) ? b : a))
  const darkest = candidates.reduce((a, b) => (lumOf(b) < lumOf(a) ? b : a))
  const lL = lumOf(lightest), lD = lumOf(darkest)
  let pixels = 0, dark = 0
  for (const z of zones) for (const l of z.lum) { pixels++; if (tc.contrastRatio(lL, l) > tc.contrastRatio(lD, l)) dark++ }
  const darkShare = pixels ? dark / pixels : 0.5

  const scored = runs.map(({ swatch, result }) => {
    const roles = result.roles.filter((r) => r.contrast)
    const margins = roles.map((r) => r.contrast.weakestZone / r.threshold)
    const worst = roles.length ? roles[margins.indexOf(Math.min(...margins))] : null
    return {
      swatch, result,
      passing: roles.filter((r) => r.readable).length,
      allReadable: roles.length > 0 && roles.every((r) => r.readable),
      areaP10: zones.length ? tc.scoreZones(zones, swatch.rgb).overall : 0, // P10 over the whole combined text area
      margin: margins.length ? Math.min(...margins) : -Infinity,
      worstRole: worst ? worst.role : null,
    }
  })
  const byReadability = (a, b) => b.passing - a.passing || b.areaP10 - a.areaP10 || b.margin - a.margin
  const ranked = scored.slice().sort(byReadability)
  const find = (s) => scored.find((x) => x.swatch.id === s.id)

  let basis, best
  if (candidates.length > 1 && darkShare >= DOMINANCE) { basis = 'predominantly dark'; best = find(lightest) }
  else if (candidates.length > 1 && darkShare <= 1 - DOMINANCE) { basis = 'predominantly light'; best = find(darkest) }
  else { basis = candidates.length > 1 ? 'mixed' : 'single candidate'; best = ranked[0] }
  if (!best.allReadable) {
    const readable = ranked.find((x) => x.allReadable)
    if (readable && readable !== best) { basis += ' → readability guard'; best = readable }
  }

  const order = [best, ...ranked.filter((x) => x !== best)].map((s) => s.swatch.id)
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

module.exports = { detectSharedTextColor, DOMINANCE }
