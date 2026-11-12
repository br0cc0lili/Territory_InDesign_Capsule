// Layout independence of the Workflow Builder Color Detection script
// (dist/color-decision.psjs, frozen algorithm shared-color-v1): the SAME script
// handles any page size / aspect ratio and any Headline/Subline regions, as long
// as the Assets config describes that layout. Simulated Photoshop sandbox only.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import raster from '../../src/shared/raster.js'
import { makePng } from '../helpers/mock-assets'
// @ts-ignore — .mjs build script
import { buildAll } from '../../poc/photoshop-action-v2/build.mjs'
// @ts-ignore — .mjs
import { makeConfigPng } from '../../poc/photoshop-action-v2/make-config-png.mjs'
import X from '../../poc/photoshop-action-v2/src/decision-xmp.js'
import { runProduction } from '../helpers/ps-sandbox'

const POC = join(__dirname, '../../poc/photoshop-action-v2')
const PALETTE = JSON.parse(readFileSync(join(__dirname, '../../poc/palettes/audi-black-white.json'), 'utf8'))
const BW = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white.json'), 'utf8')).palette
const CFG_PATH = '/job/assets/config.png'

let script: string
beforeAll(async () => {
  await buildAll()
  script = readFileSync(join(POC, 'dist/color-decision.psjs'), 'utf8').split('__ADDITIONAL_CONTENTS_PATH_0__').join(CFG_PATH)
})

type Box = [number, number, number, number] // [top, left, bottom, right]
const layout = (unit: 'pt' | 'px', page: [number, number] | null, head: Box[], sub: Box[]) => ({
  coordinateSpace: unit === 'pt' ? { unit, pageBounds: [0, 0, page![1], page![0]] } : { unit },
  roles: [{ role: 'headline', fontSizePt: 80, lines: head }, { role: 'subline', fontSizePt: 34, lines: sub }],
})
async function decide(id: string, textLayout: any, w: number, h: number, paint: (x: number, y: number) => [number, number, number]) {
  const png = new Uint8Array(await makeConfigPng(JSON.stringify({ id, textLayout, palette: BW, options: {} })))
  const img = await raster.decodeImage(await makePng(w, h, paint))
  const run = runProduction(script, img, { [CFG_PATH]: png })
  await run.finished
  return { d: X.extractFromXmp(run.xmp()), calls: run.calls }
}
const summary = (d: any) => ({ status: d.status, shared: d.shared.name, roles: d.roles.map((r: any) => `${r.role} ${r.swatch.name} ${r.readability}`) })

describe('one script, any layout size (Assets config describes the layout)', () => {
  it('default palette file = the Black/White candidates in every test config', () => {
    expect(PALETTE.digital?.swatches?.map((s: any) => s.id) ?? BW.swatches.map((s: any) => s.id)).toEqual(BW.swatches.map((s: any) => s.id))
  })

  it('landscape 1920×1080 and portrait 1080×1920: regions anywhere on the page, decided from those regions only', async () => {
    // landscape: left half dark, right half light; text sits on the RIGHT → Audi Black
    const land = await decide('land', layout('pt', [1920, 1080], [[120, 1100, 220, 1820]], [[250, 1100, 290, 1700]]), 1920, 1080, (x) => (x < 960 ? [25, 25, 30] : [235, 235, 230]))
    expect(summary(land.d)).toEqual({ status: 'ok', shared: 'Audi Black RGB', roles: ['headline Audi Black RGB OK', 'subline Audi Black RGB OK'] })
    expect(land.d.image).toEqual({ width: 1920, height: 1080 })
    // portrait 9:16: top light, bottom dark; text at the BOTTOM → White
    const port = await decide('port', layout('pt', [1080, 1920], [[1500, 80, 1600, 1000]], [[1640, 80, 1680, 900]]), 1080, 1920, (x, y) => (y < 960 ? [235, 235, 230] : [25, 25, 30]))
    expect(summary(port.d)).toEqual({ status: 'ok', shared: 'White RGB', roles: ['headline White RGB OK', 'subline White RGB OK'] })
    expect(port.d.image).toEqual({ width: 1080, height: 1920 })
    // the script only reads and writes XMP — no pixel or canvas operations, whatever the size
    expect(new Set([...land.calls, ...port.calls])).toEqual(new Set(['get', 'set']))
  })

  it('same layout rendered at 2×: per-role contrast identical; clear cases decide the same', async () => {
    const lay = layout('pt', [1080, 1080], [[70, 60, 160, 700]], [[714, 60, 754, 440]])
    // clear case: both regions dark → White at any resolution
    const dark = (): [number, number, number] => [28, 30, 36]
    const c1 = await decide('c1', lay, 1080, 1080, dark)
    const c2 = await decide('c2', lay, 2160, 2160, dark)
    expect(summary(c2.d)).toEqual(summary(c1.d))
    expect(c2.d.shared.basis).toBe(c1.d.shared.basis)
    c2.d.roles.forEach((r: any, i: number) => expect(Math.abs(r.weakestZone - c1.d.roles[i].weakestZone)).toBeLessThanOrEqual(0.05))
  })

  // KNOWN LIMITATION of the frozen algorithm (shared-color-v1), recorded, NOT fixed:
  // darkShare pools the SAMPLED pixels of every zone, and textcolor.js caps each zone at
  // MAX_SAMPLES = 40 000 samples. When a zone is larger than that (big type and/or a
  // high-resolution render), it is under-weighted against small zones, so darkShare is not
  // area-weighted. Per-role P10 scores are unaffected; only dominance (both readable) and
  // the near-tie rule can flip. Below: the same layout at 1× and 2×.
  it('KNOWN LIMITATION: darkShare depends on render resolution (near-tie can flip at 2×)', async () => {
    const lay = layout('pt', [1080, 1080], [[70, 60, 160, 700]], [[714, 60, 754, 440]])
    const split = (s: number) => (x: number, y: number): [number, number, number] => (y < 540 * s ? [28, 30, 36] : [234, 233, 228])
    const one = await decide('x1', lay, 1080, 1080, split(1))
    const two = await decide('x2', lay, 2160, 2160, split(2))
    // per-role contrast: identical
    const byId = (d: any) => d.roles.map((r: any) => Object.fromEntries(r.ranking))
    expect(byId(two.d)).toEqual(byId(one.d))
    // dark share: 0.79 (area-weighted) at 1×, 0.49 at 2× → near tie resolves differently
    expect([one.d.shared.darkShare, one.d.shared.name, one.d.status]).toEqual([0.79, 'White RGB', 'review'])
    expect([two.d.shared.darkShare, two.d.shared.name, two.d.status]).toEqual([0.49, 'Audi Black RGB', 'review'])
  })

  it('px coordinates (e.g. from an Image Extension stage) = pt coordinates mapped onto the image', async () => {
    const paint = (x: number, y: number): [number, number, number] => (y < 400 ? [20, 20, 25] : [240, 240, 236])
    const pt = await decide('pt', layout('pt', [600, 600], [[50, 40, 120, 560]], [[450, 40, 480, 400]]), 1200, 1200, paint)
    const px = await decide('px', layout('px', null, [[100, 80, 240, 1120]], [[900, 80, 960, 800]]), 1200, 1200, paint)
    expect(summary(px.d)).toEqual(summary(pt.d))
    expect(px.d.roles.map((r: any) => r.weakestZone)).toEqual(pt.d.roles.map((r: any) => r.weakestZone))
    expect(pt.d.status).toBe('review') // headline on dark, subline on light → one shared colour, one role LOW
  })

  it('the configId names the layout the decision belongs to (no built-in template)', async () => {
    const a = await decide('campaign-7/square-1080', layout('px', null, [[80, 60, 180, 1000]], [[200, 60, 240, 900]]), 1080, 1080, () => [30, 30, 30])
    const b = await decide('campaign-7/story-1080x1920', layout('px', null, [[1500, 60, 1600, 1000]], [[1640, 60, 1680, 900]]), 1080, 1920, () => [230, 230, 230])
    expect([a.d.configId, a.d.shared.name]).toEqual(['campaign-7/square-1080', 'White RGB'])
    expect([b.d.configId, b.d.shared.name]).toEqual(['campaign-7/story-1080x1920', 'Audi Black RGB'])
  })

  it('a text box outside the image → that role NO_DATA, status review with a warning (never silently ok)', async () => {
    const r = await decide('bad', layout('px', null, [[2000, 60, 2100, 1000]], [[200, 60, 240, 900]]), 1080, 1080, () => [30, 30, 30])
    expect(r.d.status).toBe('review')
    expect(r.d.roles[0]).toMatchObject({ role: 'headline', readability: 'NO_DATA', swatch: null })
    expect(r.d.warnings[0]).toMatch(/outside the background image/)
    // recorded wording issue: basis still reads "both roles" although only one role had data
    expect(r.d.shared.basis).toBe('only candidate readable in both roles')
  })
})
