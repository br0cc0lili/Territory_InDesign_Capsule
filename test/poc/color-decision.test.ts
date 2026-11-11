// Production carrier: dist/color-decision.psjs (Photoshop action V2 node) writes
// the Color Decision ONLY as XMP in our namespace — verified here in a simulated
// sandbox (the same detect.js as the Custom Node), plus the codec on its own.
// Desktop Photoshop 27.10 run (2026-11-11): all 3 configs × PNG/JPEG/PSD/TIFF
// carried the expected decision, PNG/TIFF pixels bit-identical to the input.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import raster from '../../src/shared/raster.js'
import detect from '../../src/nodes/color-detection/detect.js'
import { makePng } from '../helpers/mock-assets'
// @ts-ignore — .mjs build script
import { buildAll } from '../../poc/photoshop-action-v2/build.mjs'
// @ts-ignore — .mjs
import { makeConfigPng } from '../../poc/photoshop-action-v2/make-config-png.mjs'
import X from '../../poc/photoshop-action-v2/src/decision-xmp.js'
import shared from '../../poc/photoshop-action-v2/src/shared-color.js'
import { SAMPLE_XMP, runProduction } from '../helpers/ps-sandbox'

const POC = join(__dirname, '../../poc/photoshop-action-v2')
const BG = join(POC, 'test-data/marderabwehr_background_1080.png')
const VARIANTS = ['audi-core', 'light-greys', 'mid-greys', 'black-white', 'black-white-print']
const fixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/color-detection/mock-submission.json'), 'utf8'))
const synthConfig = { id: 'synthetic', textLayout: fixture.inputs[1].json, palette: fixture.inputs[2].json, options: {} }

let script: string
let synth: any
beforeAll(async () => {
  await buildAll()
  script = readFileSync(join(POC, 'dist/color-decision.psjs'), 'utf8')
  synth = await raster.decodeImage(await makePng(540, 540, (x, y) => (y * 2 < 540 ? (y * 2 >= 80 && y * 2 < 170 && x * 2 >= 600 ? [238, 238, 238] : [20, 20, 30]) : [235, 235, 235])))
})

const withPath = (code: string) => code.split('__ADDITIONAL_CONTENTS_PATH_0__').join('/job/assets/config.png')
const withoutEngine = (d: any) => { const { engine, configId, ...rest } = d; return rest }

describe('decision-xmp codec', () => {
  const decision = { schema: X.SCHEMA, status: 'ok', roles: [{ role: 'headline', swatch: { id: 'g/Ä "x" <y> & z', name: 'Grüner Ton' } }], warnings: [] }
  it('round-trips through an existing packet, keeps other metadata, replaces an earlier decision', () => {
    const once = X.insertIntoXmp(SAMPLE_XMP, decision)
    expect(X.extractFromXmp(once)).toEqual(decision)
    expect(once).toContain('client caption')
    const twice = X.insertIntoXmp(once, { ...decision, status: 'review' })
    expect(twice.match(/ColorDecision>/g)).toHaveLength(2) // one open + one close tag
    expect(X.extractFromXmp(twice).status).toBe('review')
  })
  it('reads the attribute form the XMP toolkit writes into PNG/JPEG, and an empty packet', () => {
    const attr = `<x:xmpmeta><rdf:RDF><rdf:Description rdf:about="" xmlns:foo="${X.NS}" foo:ColorDecision="${X.esc(JSON.stringify(decision))}"/></rdf:RDF></x:xmpmeta>`
    expect(X.extractFromXmp(attr)).toEqual(decision)
    expect(X.extractFromXmp(X.insertIntoXmp('', decision))).toEqual(decision)
    expect(X.extractFromXmp(SAMPLE_XMP)).toBeNull()
  })
  it('finds the packet in raw file bytes and keeps UTF-8 intact', () => {
    const packet = Buffer.from(X.insertIntoXmp(SAMPLE_XMP, decision), 'utf8')
    const file = new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), packet, Buffer.alloc(64, 7)]))
    expect(X.extractFromXmp(X.xmpTextFromBytes(file))).toEqual(decision)
  })
})

describe('production script (Photoshop action V2, simulated sandbox)', () => {
  it('writes only the decision into XMP — no layers, fills, canvas changes or other files', async () => {
    const png = new Uint8Array(await makeConfigPng(JSON.stringify(synthConfig)))
    const run = runProduction(withPath(script), synth, { '/job/assets/config.png': png })
    await run.finished
    expect(new Set(run.calls)).toEqual(new Set(['get', 'set']))
    const d = X.extractFromXmp(run.xmp())
    const expected = X.compactDecision(shared.detectSharedTextColor({ image: synth, layout: synthConfig.textLayout, palette: synthConfig.palette, options: {} }), synth)
    expect(withoutEngine(d)).toEqual(JSON.parse(JSON.stringify(expected)))
    expect(d.configId).toBe('synthetic')
    expect(d.engine).toMatchObject({ pixels: 'imaging.getPixels', config: 'assets (png text chunk)', host: 'Photoshop 27.10.0' })
    expect(run.xmp()).toContain('client caption') // the image's own metadata stays
  })
  it('detection error → image passes through with status "error" (InDesign refuses it)', async () => {
    const bad = new Uint8Array(await makeConfigPng(JSON.stringify({ ...synthConfig, textLayout: { roles: [] } })))
    const run = runProduction(withPath(script), synth, { '/job/assets/config.png': bad })
    await run.finished
    expect(X.extractFromXmp(run.xmp())).toMatchObject({ status: 'error', error: '"textLayout.roles" must be a non-empty array', roles: [] })
    const unset = runProduction(script, synth, {})
    await unset.finished
    expect(X.extractFromXmp(unset.xmp()).error).toMatch(/connect the config PNG to the Assets port/)
  })
  it('decision cannot be written → the script throws (node run fails, no image without a decision)', async () => {
    const png = new Uint8Array(await makeConfigPng(JSON.stringify(synthConfig)))
    await expect(runProduction(withPath(script), synth, { '/job/assets/config.png': png }, { failSet: true }).finished).rejects.toThrow('set not supported')
  })
  it.runIf(existsSync(BG))('dynamic config: same script + image, the Assets config alone changes the decision', async () => {
    const img = await raster.decodeImage(readFileSync(BG))
    const got: Record<string, any> = {}
    for (const v of VARIANTS) {
      const png = new Uint8Array(await makeConfigPng(readFileSync(join(POC, `test-data/config.${v}.json`), 'utf8')))
      const run = runProduction(withPath(script), img, { '/job/assets/config.png': png })
      await run.finished
      got[v] = X.extractFromXmp(run.xmp())
      expect(withoutEngine(got[v])).toEqual(JSON.parse(readFileSync(join(POC, `test-data/expected-decision.${v}.json`), 'utf8')))
      expect(got[v].configId).toBe(`marderabwehr/${v}`)
    }
    const pick = (v: string) => got[v].roles.map((r: any) => `${r.role} ${r.swatch.name} ${r.readability}`)
    expect(pick('audi-core')).toEqual(['headline White RGB OK', 'subline White RGB OK'])
    expect(pick('light-greys')).toEqual(['headline Grey 10 RGB OK', 'subline Grey 10 RGB OK'])
    expect(pick('mid-greys')).toEqual(['headline Grey 5 RGB LOW', 'subline Grey 5 RGB LOW'])
    expect(got['mid-greys'].status).toBe('review')
    expect(pick('black-white')).toEqual(['headline White RGB OK', 'subline White RGB OK'])
    expect(got['black-white-print'].roles[0].swatch).toMatchObject({ name: 'White CMYK', model: 'CMYK', values: [0, 0, 0, 0] })
  })
  it('Audi Black + White (original ASE definitions): ONE shared colour; split background → best shared colour + REVIEW', async () => {
    const cfg = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white.json'), 'utf8'))
    expect(cfg.palette.swatches.map((s: any) => [s.id, s.model, s.values])).toEqual([
      ['Audi_Colour_Library_digital/Audi Black RGB', 'RGB', [0, 0, 0]], ['Audi_Colour_Library_digital/White RGB', 'RGB', [1, 1, 1]]])
    const print = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white-print.json'), 'utf8'))
    expect(print.palette.swatches.map((s: any) => [s.name, s.model, s.values.map((v: number) => +v.toFixed(3))])).toEqual([['Audi Black CMYK', 'CMYK', [0.4, 0, 0, 1]], ['White CMYK', 'CMYK', [0, 0, 0, 0]]])
    const png = new Uint8Array(await makeConfigPng(JSON.stringify(cfg)))
    const decide = async (img: any) => { const run = runProduction(withPath(script), img, { '/job/assets/config.png': png }); await run.finished; return X.extractFromXmp(run.xmp()) }
    // dark everywhere → White for both; light everywhere → Audi Black for both
    const dark = await decide(await raster.decodeImage(await makePng(540, 540, () => [25, 25, 30])))
    expect(dark.roles.map((r: any) => [r.role, r.swatch.name, r.readability])).toEqual([['headline', 'White RGB', 'OK'], ['subline', 'White RGB', 'OK']])
    expect(dark).toMatchObject({ schema: 'territory.colorDecision/2', colorMode: 'shared', status: 'ok', shared: { name: 'White RGB', worstRole: expect.any(String) } })
    const light = await decide(await raster.decodeImage(await makePng(540, 540, () => [235, 235, 230])))
    expect(new Set(light.roles.map((r: any) => r.swatch.name))).toEqual(new Set(['Audi Black RGB']))
    // dark behind the (larger) headline, light behind the subline: NEITHER colour is readable in both
    // roles and their weakest-role scores are a near tie (≤ NEAR_TIE) → dominance (mostly dark) → White,
    // still ONE colour, the subline genuinely fails → LOW + review
    const split = await decide(await raster.decodeImage(await makePng(540, 540, (x, y) => (y * 2 < 500 ? [25, 25, 30] : [235, 235, 230]))))
    expect(split.roles.map((r: any) => [r.role, r.swatch.name, r.readability])).toEqual([['headline', 'White RGB', 'OK'], ['subline', 'White RGB', 'LOW']])
    expect(split.shared.basis).toMatch(/^none readable in both roles → near tie \(Δ [0-9.]+ ≤ 0\.05\) → predominantly dark$/)
    expect(split.status).toBe('review')
    const margins = Object.fromEntries(split.shared.ranking) // [id, normalised weakest-role score]
    expect(Math.abs(margins['Audi_Colour_Library_digital/White RGB'] - margins['Audi_Colour_Library_digital/Audi Black RGB'])).toBeLessThanOrEqual(shared.NEAR_TIE)
    // the original swatch definition travels unchanged
    expect(split.shared.ranking.map((x: any) => x[0]).sort()).toEqual(['Audi_Colour_Library_digital/Audi Black RGB', 'Audi_Colour_Library_digital/White RGB'])
  })
  it('both readable in both roles → dominance picks the natural colour (mid-dark → White, mid-light → Audi Black), ok', async () => {
    const cfg = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white.json'), 'utf8'))
    const run = (v: number) => shared.detectSharedTextColor({ image: { width: 540, height: 540, data: new Uint8Array(540 * 540 * 4).map((_, i) => (i % 4 === 3 ? 255 : v)) }, layout: cfg.textLayout, palette: cfg.palette, options: {} })
    const darkish = run(90) // White ≈ 6.9:1, Black ≈ 3.0:1 — both ≥ 3:1
    expect(darkish.selection.ranking.every((x: any) => x.passing === 2)).toBe(true)
    expect([darkish.selection.swatch.name, darkish.selection.basis, darkish.status]).toEqual(['White RGB', 'several readable in both roles → predominantly dark', 'ok'])
    const lightish = run(137) // White ≈ 3.6:1, Black ≈ 5.9:1
    expect(lightish.selection.ranking.every((x: any) => x.passing === 2)).toBe(true)
    expect([lightish.selection.swatch.name, lightish.selection.basis, lightish.status]).toEqual(['Audi Black RGB', 'several readable in both roles → predominantly light', 'ok'])
  })
  it('mixed text area (light AND dark pixels) where the chosen colour passes both roles → ok, NO review', async () => {
    const layout = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white.json'), 'utf8')).textLayout
    const palette = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white.json'), 'utf8')).palette
    // fine texture of two mid greys either side of the White/Black crossover (relative luminance ~0.18):
    // two thirds of the pixels count as dark, one third as light — both candidates reach > 3:1 everywhere
    const img = await raster.decodeImage(await makePng(540, 540, (x, y) => ((x + y) % 3 ? [110, 110, 110] : [122, 122, 122])))
    const r = shared.detectSharedTextColor({ image: img, layout, palette, options: {} })
    expect(r.selection.basis).toMatch(/^several readable in both roles/)
    expect(r.selection.darkShare).toBeGreaterThan(0.5) // both dark and light pixels in the text area …
    expect(r.selection.darkShare).toBeLessThan(0.8) // … yet no REVIEW, because the chosen colour passes both roles
    expect(r.status).toBe('ok')
    expect(r.roles.every((x: any) => x.readability === 'OK' && x.color.id === r.selection.swatch.id)).toBe(true)
    // both readable in both roles → the majority decides: mostly dark → White
    expect(r.selection.ranking.every((x: any) => x.passing === 2)).toBe(true)
    expect([r.selection.swatch.name, r.selection.basis]).toEqual(['White RGB', 'several readable in both roles → predominantly dark'])
  })
  it('neither readable, MEANINGFUL difference (> NEAR_TIE) → readability-first, even against dominance', async () => {
    const cfg = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white.json'), 'utf8'))
    // headline (larger, mostly-dark area) on dark grey 70: White ≈ 9:1 OK, Audi Black ≈ 2.2:1 fails
    // subline on pure white: White 1:1 fails, Audi Black 21:1 OK
    // → White's worst role ≈ 1/3 = 0.33, Audi Black's ≈ 2.2/3 = 0.74: Black is meaningfully more readable
    const img = await raster.decodeImage(await makePng(540, 540, (x, y) => (y * 2 < 500 ? [70, 70, 70] : [255, 255, 255])))
    const r = shared.detectSharedTextColor({ image: img, layout: cfg.textLayout, palette: cfg.palette, options: {} })
    expect(r.selection.darkShare).toBeGreaterThan(0.5) // dominance alone would say White …
    const m = Object.fromEntries(r.selection.ranking.map((x: any) => [x.name, x.margin]))
    expect(m['Audi Black RGB'] - m['White RGB']).toBeGreaterThan(shared.NEAR_TIE)
    expect(r.selection.swatch.name).toBe('Audi Black RGB') // … but readability wins
    expect(r.selection.basis).toBe('none readable in both roles → best weakest-region contrast')
    expect(r.status).toBe('review')
    expect(r.roles.map((x: any) => [x.role, x.color.name, x.readability])).toEqual([['headline', 'Audi Black RGB', 'LOW'], ['subline', 'Audi Black RGB', 'OK']])
  })
  it('only one candidate readable in both roles → always that colour (even against dark/light dominance)', async () => {
    const layout = JSON.parse(readFileSync(join(POC, 'test-data/config.black-white.json'), 'utf8')).textLayout
    // headline on black, subline on white; a mid grey reaches ~4.6:1 on both, White fails the subline
    const palette = { swatches: [{ id: 'w', name: 'White', model: 'RGB', values: [1, 1, 1] }, { id: 'k', name: 'Black', model: 'RGB', values: [0, 0, 0] }, { id: 'g', name: 'Mid Grey', model: 'RGB', values: [118 / 255, 118 / 255, 118 / 255] }] }
    const img = await raster.decodeImage(await makePng(540, 540, (x, y) => (y * 2 < 500 ? [0, 0, 0] : [255, 255, 255])))
    const r = shared.detectSharedTextColor({ image: img, layout, palette, options: {} })
    expect(r.selection.basis).toBe('only candidate readable in both roles')
    expect(r.selection.swatch.name).toBe('Mid Grey')
    expect(r.status).toBe('ok')
  })
})
