// Layout measurement (poc/indesign-apply/src/measure-core.js): text geometry of
// the FINAL layout → Color Detection config (default Audi Black/White) → the
// UNCHANGED production script → decision bound to that geometry (configId) →
// apply refuses it once the layout changes. DOM test doubles here; the same
// chain ran on desktop InDesign 21.6 + Photoshop 27.10 (2026-11-11):
// page 2 headline White / subline Audi Black, edited page refused.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import raster from '../../src/shared/raster.js'
import { makePng } from '../helpers/mock-assets'
import { runProduction } from '../helpers/ps-sandbox'
// @ts-ignore — .mjs build script
import { buildAll } from '../../poc/photoshop-action-v2/build.mjs'
import measure from '../../poc/indesign-apply/src/measure-core.js'
import core from '../../poc/indesign-apply/src/apply-core.js'
import cpng from '../../poc/palette-picker/src/config-png.js'
import X from '../../poc/photoshop-action-v2/src/decision-xmp.js'

class TextFrame { constructor(public name: string, public parentStory: any, public lines: any) {} labels: Record<string, string> = {}; insertLabel(k: string, v: string) { this.labels[k] = v } }
// paragraphs: [text, pointSize, [[baseline, x0, x1], …] per line]
function fakePage(paragraphs: [string, number, number[][]][], bounds = [0, 0, 1080, 1080]) {
  let index = 0
  const paras: any[] = []
  const lines: any[] = []
  for (const [text, size, lineSpecs] of paragraphs) {
    const start = index
    paras.push({ contents: text + '\r', fillColor: { name: 'Black' }, characters: { length: text.length + 1, item: () => ({ index: start, pointSize: size }) } })
    let at = start
    const words = text.split(' ')
    lineSpecs.forEach(([base, x0, x1], i) => {
      const contents = i === lineSpecs.length - 1 ? words.slice(i).join(' ') : words[i]
      const first = at
      lines.push({ contents, baseline: base, ascent: size * 0.75, descent: size * 0.25, horizontalOffset: x0, endHorizontalOffset: x1, characters: { item: () => ({ index: first }) } })
      at += contents.length + 1
    })
    index += text.length + 1
  }
  const story = { paragraphs: { length: paras.length, item: (i: number) => paras[i] } }
  const frame = new TextFrame('<<Headline>>', story, { length: lines.length, item: (i: number) => lines[i] })
  return { page: { name: '1', bounds, allPageItems: [frame] }, frame, paras, lines }
}
const idm = { ColorModel: { PROCESS: 'process' }, ColorSpace: { RGB: 'rgb', CMYK: 'cmyk', LAB: 'lab' } }
const fakeDoc = () => { const colors: any[] = []; return { colors: { itemByName: (n: string) => colors.find((c) => c.name === n) || { isValid: false }, add: (p: any) => { const c = { ...p, isValid: true }; colors.push(c); return c } } } }

let script: string
beforeAll(async () => {
  await buildAll()
  script = readFileSync(join(__dirname, '../../poc/photoshop-action-v2/dist/color-decision.psjs'), 'utf8')
})

describe('measure-core', () => {
  it('glyph line boxes per role from the real lines (plugin logic), font size, page bounds', () => {
    const { page } = fakePage([['Marderabwehr jetzt', 80, [[130, 60, 700], [210, 60, 400]]], ['Schutz vor Marderschäden', 34, [[900, 60, 520]]]])
    const m = measure.measurePage(page)
    expect(m.textLayout).toEqual({ coordinateSpace: { unit: 'pt', pageBounds: [0, 0, 1080, 1080] }, roles: [
      { role: 'headline', fontSizePt: 80, lines: [[70, 60, 150, 700], [150, 60, 230, 400]] },
      { role: 'subline', fontSizePt: 34, lines: [[874.5, 60, 908.5, 520]] }] })
    expect(m.warnings).toEqual([])
  })
  it('missing subline / frame are reported, not guessed', () => {
    expect(measure.measurePage(fakePage([['Only headline', 80, [[130, 60, 600]]]]).page).warnings).toEqual(['subline: no paragraph #2'])
    expect(measure.measurePage({ allPageItems: [] }).error).toBe('no text frame <<Headline>>')
  })
  it('layout id follows the geometry; default palette = original Audi Black/White (digital RGB or print CMYK)', () => {
    const a = measure.measurePage(fakePage([['A', 80, [[130, 60, 700]]], ['B', 34, [[900, 60, 520]]]]).page).textLayout
    const b = measure.measurePage(fakePage([['A', 80, [[130, 60, 701]]], ['B', 34, [[900, 60, 520]]]]).page).textLayout
    expect(measure.layoutId('1', a)).toBe(measure.layoutId('1', JSON.parse(JSON.stringify(a))))
    expect(measure.layoutId('1', a)).not.toBe(measure.layoutId('1', b))
    expect(measure.configFor('1', a).palette.swatches.map((s: any) => [s.name, s.model, s.values])).toEqual([['Audi Black RGB', 'RGB', [0, 0, 0]], ['White RGB', 'RGB', [1, 1, 1]]])
    expect(measure.configFor('1', a, 'print').palette.swatches[0]).toMatchObject({ name: 'Audi Black CMYK', model: 'CMYK', values: [expect.closeTo(0.4, 6), 0, 0, 1] })
    const custom = { swatches: [{ id: 'x', name: 'X', model: 'RGB', values: [1, 0, 0] }], selectedIds: ['x'] }
    expect(measure.configFor('1', a, custom).palette).toBe(custom) // dynamic selection stays possible
    expect(() => measure.configFor('1', a, 'neon')).toThrow(/unknown palette/)
  })
})

describe('measured layout → unchanged production script → apply with layout check', () => {
  it('ONE shared colour for headline + subline (split background → best shared colour, REVIEW), bound to the geometry; a changed layout is refused', async () => {
    const pg = fakePage([['Service Termin', 90, [[137.5, 60, 627]]], ['Jetzt online buchen', 40, [[744.35, 60, 368]]]])
    const m = measure.measurePage(pg.page)
    const config = measure.configFor('1', m.textLayout)
    // the color-input PNG: page render (dark top, light bottom) + config chunk — Input Image and Assets
    const render = await makePng(540, 540, (x, y) => (y < 270 ? [30, 30, 35] : [232, 232, 226]))
    const colorInput = cpng.withConfigChunk(render, JSON.stringify(config))
    const img = await raster.decodeImage(colorInput)
    const run = runProduction(script.split('__ADDITIONAL_CONTENTS_PATH_0__').join('/job/color-input.png'), img, { '/job/color-input.png': colorInput })
    await run.finished
    const d = X.extractFromXmp(run.xmp())
    expect(d.configId).toBe(config.id)
    expect(new Set(d.roles.map((r: any) => r.swatch.id)).size).toBe(1) // no longer White / Black
    expect(d.status).toBe('review') // neither colour reaches 3:1 on both halves
    expect(d.roles.filter((r: any) => r.readability === 'LOW')).toHaveLength(1)
    const shared = d.shared.name
    // apply: re-measure → same id → applied
    const ok = await core.applyToPage(fakeDoc(), pg.page, idm, { expectConfigId: measure.layoutId('1', measure.measurePage(pg.page).textLayout) }, { decision: d, source: 'test' })
    expect(ok.status).toBe('review') // applied, flagged
    expect(pg.paras.map((p) => p.fillColor.name)).toEqual([shared, shared])
    // text refitted after detection → different geometry → refused
    pg.lines[0].endHorizontalOffset = 800
    const stale = await core.applyToPage(fakeDoc(), pg.page, idm, { expectConfigId: measure.layoutId('1', measure.measurePage(pg.page).textLayout) }, { decision: d, source: 'test' })
    expect(stale).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/^decision is for config layout\/1\//) })
  })
})

describe('layout fingerprint: render digest (png-digest.js)', () => {
  it('same rendered pixels → same digest, regardless of ancillary chunks (our config chunk, time, text)', async () => {
    const { pngPixelDigest } = await import('../../poc/indesign-apply/src/png-digest.js')
    const png = await makePng(64, 64, (x, y) => (y < 32 ? [30, 30, 35] : [232, 232, 226]))
    const withConfig = cpng.withConfigChunk(png, JSON.stringify({ id: 'x', textLayout: {}, palette: {} }))
    expect(pngPixelDigest(withConfig)).toBe(pngPixelDigest(png))
  })
  it('changes with pixel content, image placement and size (what page size / extension changes produce)', async () => {
    const { pngPixelDigest } = await import('../../poc/indesign-apply/src/png-digest.js')
    const base = (shift: number, w = 64) => makePng(w, 64, (x, y) => (y < 32 + shift ? [30, 30, 35] : [232, 232, 226]))
    const d0 = pngPixelDigest(await base(0))
    expect(pngPixelDigest(await base(1))).not.toBe(d0) // image moved by one pixel row
    expect(pngPixelDigest(await base(0, 66))).not.toBe(d0) // page / render size changed
    expect(() => pngPixelDigest(new Uint8Array([1, 2, 3]))).toThrow(/not a PNG/)
  })
  it('layout id = geometry hash + render digest; either change invalidates it', () => {
    const tl = measure.measurePage(fakePage([['A', 80, [[130, 60, 700]]], ['B', 34, [[900, 60, 520]]]]).page).textLayout
    const id = measure.layoutId('1', tl, 'abc123')
    expect(id).toMatch(/^layout\/1\/[0-9a-z]+\.abc123$/)
    expect(measure.layoutId('1', tl, 'abc124')).not.toBe(id)
    expect(measure.configFor('1', tl, 'digital', 'abc123').id).toBe(id)
  })
})

describe('Stage runner request bodies (stage-run.mjs)', () => {
  it('measure / apply / swapped apply bodies follow the InDesign API execute contract', async () => {
    // @ts-ignore — .mjs
    const run = await import('../../poc/indesign-apply/stage-test/stage-run.mjs')
    expect(run.measureBody('https://s/indd')).toEqual({ assets: [{ source: { url: 'https://s/indd' }, destination: 'tcd-stage-test.indd' }], params: { operation: 'measure', targetDocument: 'tcd-stage-test.indd' } })
    const a = run.applyBody('https://s/indd', { 1: 'https://s/p1', 2: 'https://s/p2' })
    expect(a.assets.map((x: any) => x.destination)).toEqual(['tcd-stage-test.indd', 'processed-1.png', 'processed-2.png'])
    expect(a.params).toEqual({ targetDocument: 'tcd-stage-test.indd', outputDocument: 'tcd-stage-test.colored.indd', decisionImages: { 1: 'processed-1.png', 2: 'processed-2.png' } })
    expect(run.applyBody('u', { 1: 'a', 2: 'b' }, true).params.decisionImages).toEqual({ 1: 'processed-2.png', 2: 'processed-1.png' })
    expect(JSON.stringify(a).length).toBeLessThan(1024 * 1024) // payload limit 1 MB
  })
})
