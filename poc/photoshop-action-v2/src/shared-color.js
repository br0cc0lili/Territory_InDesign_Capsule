// ONE shared text colour for headline AND subline (requirement 2026-11-11).
//
// Scoring is unchanged: detect.js / textcolor.js weakest-zone P10 per role
// (every visible line, every zone). It is run once per candidate colour; the
// shared colour is the candidate whose WORST role does best:
//
//   margin(c) = min over roles ( score_role(c) / threshold_role )      score = weakest-zone P10
//   pick      = max margin(c)   tie → higher min raw score → higher min overall P10
//
// The chosen colour is applied to both roles. If it misses a role's threshold
// (margin < 1) that role is LOW and the status is "review" — the best available
// shared colour is still returned, never a colour outside the palette.
// detect.js (also used by the Custom Node) is not modified.
const detect = require('../../../src/nodes/color-detection/detect.js')

const r2 = (n) => Math.round(n * 100) / 100

function detectSharedTextColor({ image, layout, palette, options }) {
  const candidates = detect.normalizePalette(palette) // validated, original definitions
  const runs = candidates.map((swatch) => ({ swatch, result: detect.detectTextColors({ image, layout, palette: [swatch], options }) }))
  const scored = runs.map(({ swatch, result }) => {
    const roles = result.roles.filter((r) => r.contrast) // NO_DATA roles can't discriminate
    const margins = roles.map((r) => r.contrast.weakestZone / r.threshold)
    const worst = roles.length ? roles.reduce((a, b) => (a.contrast.weakestZone / a.threshold <= b.contrast.weakestZone / b.threshold ? a : b)) : null
    return {
      swatch, result,
      margin: margins.length ? Math.min(...margins) : -Infinity,
      minScore: roles.length ? Math.min(...roles.map((r) => r.contrast.weakestZone)) : -Infinity,
      minOverall: roles.length ? Math.min(...roles.map((r) => r.contrast.overallP10)) : -Infinity,
      worstRole: worst ? worst.role : null,
    }
  })
  scored.sort((a, b) => b.margin - a.margin || b.minScore - a.minScore || b.minOverall - a.minOverall)
  const best = scored[0]
  const order = scored.map((s) => s.swatch.id)
  // per role: the chosen colour's full result + a ranking of every candidate on that role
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
    summary: `shared ${best.swatch.name}: ` + roles.map((r) => (r.contrast ? `${r.role} ${r.contrast.weakestZone}:1${r.readable ? '' : ` LOW (< ${r.threshold}:1)`}` : `${r.role} —`)).join(' | '),
    selection: {
      mode: 'shared',
      swatch: { id: best.swatch.id, name: best.swatch.name },
      margin: r2(best.margin),
      worstRole: best.worstRole,
      ranking: scored.map((s) => ({ id: s.swatch.id, name: s.swatch.name, margin: r2(s.margin), worstRole: s.worstRole, minScore: s.minScore })),
    },
    scoring: best.result.scoring,
    background: best.result.background,
    candidates: candidates.length,
  }
}

module.exports = { detectSharedTextColor }
