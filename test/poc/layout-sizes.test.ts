// Color Detection v1.1 (shared-color-v1.1) regression tests, through the Workflow
// Builder production script (dist/color-decision.psjs) in the simulated Photoshop
// sandbox: ONE script for any layout size and any Headline/Subline regions, and the
// same decision for the same layout at 1× and 2× (area-weighted dominance).
// v1 = tag shared-color-v1 (b09eb13): darkShare / area P10 were sample-weighted, so a
// zone above textcolor.js's 40 000-sample cap was under-weighted (near tie flipped at 2×).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import raster from '../../src/shared/raster.js'
import tc from '../../src/core/textcolor.js'
import detect from '../../src/nodes/color-detection/detect.js'
import { makePng } from '../helpers/mock-assets'
// @ts-ignore — .mjs build script
import { buildAll } from '../../poc/photoshop-action-v2/build.mjs'
// @ts-ignore — .mjs
import { makeConfigPng } from '../../poc/photoshop-action-v2/make-config-png.mjs'
import X from '../../poc/photoshop-action-v2/src/decision-xmp.js'
import shared from '../../poc/photoshop-action-v2/src/shared-color.js'
import { runProduction } from '../helpers/ps-sandbox'

const POC = join(__dirname, '../../poc/photoshop-action-v2')
const PALETTE = JSON.parse(readFileSync(join(__dirname, '../../poc/palettes/audi-black-white.json'), 'utf8'))
const BW = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white.json'), 'utf8')).palette
const CFG_PATH = '/job/assets/config.png'
const DARK: RGB = [28, 30, 36]
const LIGHT: RGB = [234, 233, 228]

type RGB = [number, number, number]
type Box = [number, number, number, number] // [top, left, bottom, right]
type Paint = (x: number, y: number) => RGB

let script: string
beforeAll(async () => {
  await buildAll()
  script = readFileSync(join(POC, 'dist/color-decision.psjs'), 'utf8').split('__ADDITIONAL_CONTENTS_PATH_0__').join(CFG_PATH)
})

const ptLayout = (page: [number, number], head: Box[], sub: Box[], headPt = 80) => ({
  coordinateSpace: { unit: 'pt', pageBounds: [0, 0, page[1], page[0]] },
  roles: [{ role: 'headline', fontSizePt: headPt, lines: head }, { role: 'subline', fontSizePt: 34, lines: sub }],
})
// the same layout in background pixels at scale s (what an Image Extension stage would send)
const pxLayout = (page: [number, number], head: Box[], sub: Box[], s: number, headPt = 80) => {
  const k = (b: Box) => b.map((v) => v * s) as Box
  return { coordinateSpace: { unit: 'px' }, roles: [{ role: 'headline', fontSizePt: headPt, lines: head.map(k) }, { role: 'subline', fontSizePt: 34, lines: sub.map(k) }] }
}
async function decide(id: string, textLayout: any, w: number, h: number, paint: Paint) {
  const png = new Uint8Array(await makeConfigPng(JSON.stringify({ id, textLayout, palette: BW, options: {} })))
  const img = await raster.decodeImage(await makePng(w, h, paint))
  const run = runProduction(script, img, { [CFG_PATH]: png })
  await run.finished
  return { d: X.extractFromXmp(run.xmp()), calls: run.calls, img }
}
const summary = (d: any) => ({ status: d.status, shared: d.shared.name, basis: d.shared.basis, roles: d.roles.map((r: any) => `${r.role} ${r.swatch && r.swatch.name} ${r.readability}`) })
const contrasts = (d: any) => d.roles.map((r: any) => Object.fromEntries(r.ranking))
function sameDecision(a: any, b: any) {
  expect(summary(b)).toEqual(summary(a))
  expect(Math.abs(b.shared.darkShare - a.shared.darkShare)).toBeLessThanOrEqual(0.01 + 1e-9) // rounded to 2 decimals
  const ca = contrasts(a), cb = contrasts(b)
  ca.forEach((role: any, i: number) => Object.keys(role).forEach((id) => expect(Math.abs(cb[i][id] - role[id])).toBeLessThanOrEqual(0.05)))
}

// Split layouts: headline on the dark part, subline on the light part → neither colour is
// readable in both roles, near tie (Δ ≤ 0.05) → dark/light dominance decides. The headline
// covers more area than the subline (mostly dark → White). At 2× the headline zones exceed
// the 40 000-sample cap — exactly where v1 drifted.
const CASES: { name: string; page: [number, number]; head: Box[]; sub: Box[]; paint: (s: number) => Paint }[] = [
  { name: 'square 1080×1080', page: [1080, 1080], head: [[70, 60, 160, 700]], sub: [[714, 60, 754, 440]], paint: (s) => (x, y) => (y < 540 * s ? DARK : LIGHT) },
  { name: 'landscape 1920×1080', page: [1920, 1080], head: [[120, 1000, 220, 1840]], sub: [[700, 1000, 740, 1500]], paint: (s) => (x, y) => (y < 540 * s ? DARK : LIGHT) },
  { name: 'portrait 1080×1920', page: [1080, 1920], head: [[1300, 80, 1400, 1000], [1410, 80, 1510, 900]], sub: [[1700, 80, 1740, 700]], paint: (s) => (x, y) => (y < 1600 * s ? DARK : LIGHT) },
]

describe('Color Detection v1.1: one script, any layout size, resolution-independent', () => {
  it('decision records the algorithm version; default candidates are Audi Black + White', async () => {
    expect(shared.ALGORITHM).toBe('shared-color-v1.1')
    const { d, calls } = await decide('stamp', ptLayout([1080, 1080], [[70, 60, 160, 700]], [[714, 60, 754, 440]]), 1080, 1080, () => DARK)
    expect(d.engine.algorithm).toBe('shared-color-v1.1')
    expect(d.schema).toBe('territory.colorDecision/2') // decision format unchanged
    expect(new Set(calls)).toEqual(new Set(['get', 'set'])) // XMP only, pixels untouched
    expect(PALETTE.digital.swatches.map((s: any) => s.id)).toEqual(BW.swatches.map((s: any) => s.id))
  })

  for (const c of CASES) {
    it(`${c.name}: 1× (pt) = 2× (pt) = 2× (px) — same shared colour, basis, dark share and contrasts`, async () => {
      const [W, H] = c.page
      const one = await decide(`${c.name}@1x`, ptLayout(c.page, c.head, c.sub), W, H, c.paint(1))
      const two = await decide(`${c.name}@2x`, ptLayout(c.page, c.head, c.sub), W * 2, H * 2, c.paint(2))
      const twoPx = await decide(`${c.name}@2x-px`, pxLayout(c.page, c.head, c.sub, 2), W * 2, H * 2, c.paint(2))
      expect(one.d.image).toEqual({ width: W, height: H })
      expect(two.d.image).toEqual({ width: W * 2, height: H * 2 })
      // the near tie is resolved by dominance, and the text area is mostly dark → White, review (subline LOW)
      expect(one.d.shared.basis).toMatch(/^none readable in both roles → near tie \(Δ [0-9.]+ ≤ 0\.05\) → predominantly dark$/)
      expect([one.d.shared.name, one.d.status]).toEqual(['White RGB', 'review'])
      sameDecision(one.d, two.d)
      sameDecision(one.d, twoPx.d)
      // the 2× render really exercises the cap (v1 under-weighted these zones)
      const headBox = detect.normalizeTextLayout(ptLayout(c.page, c.head, c.sub), two.img).roles[0].boxes[0]
      const headZones = tc.sampleZones(two.img, [headBox])
      expect((headBox.width * headBox.height) / headZones.length).toBeGreaterThan(40000) // each zone covers more pixels than the cap
      expect(headZones.every((z: any) => z.lum.length <= 40000)).toBe(true) // … so it is sub-sampled
    })
  }

  it('px coordinates = pt coordinates mapped onto the image (landscape at 1×)', async () => {
    const c = CASES[1]
    const pt = await decide('pt', ptLayout(c.page, c.head, c.sub), 1920, 1080, c.paint(1))
    const px = await decide('px', pxLayout(c.page, c.head, c.sub, 1), 1920, 1080, c.paint(1))
    expect(summary(px.d)).toEqual(summary(pt.d))
    expect(contrasts(px.d)).toEqual(contrasts(pt.d))
    expect(px.d.shared.darkShare).toBe(pt.d.shared.darkShare)
  })

  it('pt page mapped onto a background of a different resolution (1080 pt page → 1620 px, 1.5×)', async () => {
    const c = CASES[0]
    const one = await decide('1x', ptLayout(c.page, c.head, c.sub), 1080, 1080, c.paint(1))
    const oneHalf = await decide('1.5x', ptLayout(c.page, c.head, c.sub), 1620, 1620, c.paint(1.5))
    sameDecision(one.d, oneHalf.d)
  })

  it('both colours readable → dominance is area-weighted at any resolution (big headline vs small subline)', async () => {
    // headline 200 pt tall on mid-dark grey (both colours ≥ 3:1), subline on mid-light grey;
    // even at 1× the headline zones exceed the cap. The headline dominates by area → White.
    const page: [number, number] = [1600, 1600]
    const head: Box[] = [[100, 100, 300, 1500]], sub: Box[] = [[1300, 100, 1340, 500]]
    const paint = (s: number): Paint => (x, y) => (y < 800 * s ? [92, 92, 92] : [137, 137, 137])
    const one = await decide('big@1x', ptLayout(page, head, sub, 200), 1600, 1600, paint(1))
    const two = await decide('big@2x', ptLayout(page, head, sub, 200), 3200, 3200, paint(2))
    expect(one.d.shared.basis).toBe('several readable in both roles → predominantly dark')
    expect([one.d.shared.name, one.d.status]).toEqual(['White RGB', 'ok'])
    expect(one.d.shared.darkShare).toBeGreaterThan(0.9) // headline area 280 000 px² vs subline 16 000
    sameDecision(one.d, two.d)
  })

  it('nothing sub-sampled → identical to v1 (sample-pooled dark share and area P10)', async () => {
    const c = CASES[0]
    const img = await raster.decodeImage(await makePng(1080, 1080, c.paint(1)))
    const lay = ptLayout(c.page, c.head, c.sub)
    const r = shared.detectSharedTextColor({ image: img, layout: lay, palette: BW, options: {} })
    // v1 formulas, recomputed here
    const zones = detect.normalizeTextLayout(lay, img).roles.flatMap((x: any) => tc.sampleZones(img, x.boxes))
    expect(zones.every((z: any) => z.lum.length < 40000)).toBe(true)
    const lum = (rgb: number[]) => tc.relativeLuminance(rgb[0], rgb[1], rgb[2])
    let n = 0, dark = 0
    for (const z of zones) for (const l of z.lum) { n++; if (tc.contrastRatio(lum([255, 255, 255]), l) > tc.contrastRatio(lum([0, 0, 0]), l)) dark++ }
    expect(r.selection.darkShare).toBe(Math.round((dark / n) * 100) / 100)
    for (const x of r.selection.ranking) {
      const sw = BW.swatches.find((s: any) => s.id === x.id)
      expect(x.areaP10).toBe(tc.scoreZones(zones, sw.values.map((v: number) => Math.round(v * 255))).overall)
    }
  })

  it('the configId names the layout the decision belongs to (no built-in template)', async () => {
    const a = await decide('campaign-7/square-1080', pxLayout([1080, 1080], [[80, 60, 180, 1000]], [[200, 60, 240, 900]], 1), 1080, 1080, () => DARK)
    const b = await decide('campaign-7/story-1080x1920', pxLayout([1080, 1920], [[1500, 60, 1600, 1000]], [[1640, 60, 1680, 900]], 1), 1080, 1920, () => LIGHT)
    expect([a.d.configId, a.d.shared.name, a.d.status]).toEqual(['campaign-7/square-1080', 'White RGB', 'ok'])
    expect([b.d.configId, b.d.shared.name, b.d.status]).toEqual(['campaign-7/story-1080x1920', 'Audi Black RGB', 'ok'])
  })

  it('NO_DATA: a role outside the image is named in the basis, status review (never ok)', async () => {
    const one = await decide('bad', pxLayout([1080, 1080], [[2000, 60, 2100, 1000]], [[200, 60, 240, 900]], 1), 1080, 1080, () => DARK)
    expect(one.d.status).toBe('review')
    expect(one.d.roles[0]).toMatchObject({ role: 'headline', readability: 'NO_DATA', swatch: null })
    expect(one.d.warnings[0]).toMatch(/outside the background image/)
    expect(one.d.shared.basis).toBe('only candidate readable in the only evaluated role; not evaluated: headline (NO_DATA)')
    const none = await decide('bad2', pxLayout([1080, 1080], [[2000, 60, 2100, 1000]], [[2200, 60, 2240, 900]], 1), 1080, 1080, () => DARK)
    expect(none.d.shared.basis).toBe('no role could be evaluated (NO_DATA: headline, subline)')
    expect(none.d.status).not.toBe('ok')
  })
})
