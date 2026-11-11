// Palette picker (poc/palette-picker): designer loads a brand palette, picks the
// allowed colours, the page writes the Assets config. Checked end to end with
// the UNCHANGED production script (dist/color-decision.psjs).
// Browser run (2026-11-11): both Audi ASE files loaded (14 / 16 swatches,
// original RGB / CMYK values shown), selection by clicking chips, config PNG
// self-check OK, processed image decision read back.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import raster from '../../src/shared/raster.js'
import { makePng } from '../helpers/mock-assets'
import { runProduction } from '../helpers/ps-sandbox'
// @ts-ignore — .mjs build script
import { buildAll } from '../../poc/photoshop-action-v2/build.mjs'
// @ts-ignore — .mjs build script
import { buildPicker } from '../../poc/palette-picker/build.mjs'
import M from '../../poc/palette-picker/src/palette-model.js'
import cpng from '../../poc/palette-picker/src/config-png.js'
import cfgIn from '../../poc/photoshop-action-v2/src/config-input.js'
import X from '../../poc/photoshop-action-v2/src/decision-xmp.js'

const LAYOUT = JSON.parse(readFileSync(join(__dirname, '../../poc/photoshop-action-v2/test-data/config.marderabwehr.json'), 'utf8')).textLayout

// minimal ASE writer (same block layout palette.js parses)
function makeAse(group: string, swatches: { name: string; model: 'RGB ' | 'CMYK'; values: number[]; type?: number }[]) {
  const blocks: Buffer[] = []
  const name16 = (s: string) => { const b = Buffer.alloc(2 + (s.length + 1) * 2); b.writeUInt16BE(s.length + 1, 0); for (let i = 0; i < s.length; i++) b.writeUInt16BE(s.charCodeAt(i), 2 + i * 2); return b }
  const block = (type: number, body: Buffer) => { const h = Buffer.alloc(6); h.writeUInt16BE(type, 0); h.writeUInt32BE(body.length, 2); return Buffer.concat([h, body]) }
  blocks.push(block(0xc001, name16(group)))
  for (const s of swatches) {
    const vals = Buffer.alloc(4 * s.values.length); s.values.forEach((v, i) => vals.writeFloatBE(v, i * 4))
    const t = Buffer.alloc(2); t.writeUInt16BE(s.type ?? 0)
    blocks.push(block(0x0001, Buffer.concat([name16(s.name), Buffer.from(s.model, 'latin1'), vals, t])))
  }
  blocks.push(block(0xc002, Buffer.alloc(0)))
  const head = Buffer.alloc(12); head.write('ASEF', 0, 'latin1'); head.writeUInt16BE(1, 4); head.writeUInt32BE(blocks.length, 8)
  return new Uint8Array(Buffer.concat([head, ...blocks]))
}
const ASE = makeAse('Brand_print', [
  { name: 'Brand Black', model: 'CMYK', values: [0.4, 0, 0, 1] },
  { name: 'Brand White', model: 'CMYK', values: [0, 0, 0, 0] },
  { name: 'Brand Red', model: 'RGB ', values: [0.96, 0.02, 0.22], type: 1 },
])

let script: string
beforeAll(async () => {
  await buildAll()
  await buildPicker()
  script = readFileSync(join(__dirname, '../../poc/photoshop-action-v2/dist/color-decision.psjs'), 'utf8')
})

describe('palette picker model', () => {
  it('loads an ASE with the original definitions and shows them as written (CMYK %, RGB 0–255)', () => {
    const p = M.loadPaletteFile('brand.ase', ASE)
    expect(p.format).toBe('ase')
    expect(p.swatches.map((s: any) => [s.id, s.model, s.type])).toEqual([['Brand_print/Brand Black', 'CMYK', 'global'], ['Brand_print/Brand White', 'CMYK', 'global'], ['Brand_print/Brand Red', 'RGB', 'spot']])
    expect(p.swatches.map(M.describeValues)).toEqual(['CMYK 40 · 0 · 0 · 100 %', 'CMYK 0 · 0 · 0 · 0 %', 'RGB 245 · 5 · 56'])
  })
  it('JSON palettes are accepted; ACO / CSV say they are planned', () => {
    const p = M.loadPaletteFile('p.json', new TextEncoder().encode(JSON.stringify({ swatches: [{ name: 'Navy', model: 'RGB', values: [0, 0, 0.3] }] })))
    expect(p.swatches[0]).toMatchObject({ id: 'Navy', hex: '#00004d' })
    expect(() => M.loadPaletteFile('p.aco', new Uint8Array([0, 1]))).toThrow(/ACO palettes are planned/)
    expect(() => M.loadPaletteFile('p.csv', new Uint8Array([0x61]))).toThrow(/CSV palettes are planned/)
  })
  it('config = whole palette (original definitions) + the selection in palette order; no selection → error', () => {
    const { swatches } = M.loadPaletteFile('brand.ase', ASE)
    const cfg = M.buildConfig({ paletteName: 'brand.ase', swatches, selectedIds: ['Brand_print/Brand White', 'Brand_print/Brand Black'], textLayout: LAYOUT })
    expect(cfg.palette.swatches).toHaveLength(3)
    expect(cfg.palette.swatches[0]).toEqual({ id: 'Brand_print/Brand Black', name: 'Brand Black', group: 'Brand_print', model: 'CMYK', values: [expect.closeTo(0.4, 6), 0, 0, 1], type: 'global' })
    expect(cfg.palette.selectedIds).toEqual(['Brand_print/Brand Black', 'Brand_print/Brand White'])
    expect(cfg.id).toMatch(/^brand\/2-of-3-[0-9a-z]+$/)
    expect(() => M.buildConfig({ paletteName: 'b', swatches, selectedIds: [], textLayout: LAYOUT })).toThrow(/select at least one/)
    expect(() => M.buildConfig({ paletteName: 'b', swatches, selectedIds: ['x/Gold'], textLayout: LAYOUT })).toThrow(/not in the palette: x\/Gold/)
  })
})

describe('picker config → unchanged production script', () => {
  it('only the selected colours compete, ONE shared colour for both roles, CMYK kept', async () => {
    const { swatches } = M.loadPaletteFile('brand.ase', ASE)
    const cfg = M.buildConfig({ paletteName: 'brand.ase', swatches, selectedIds: ['Brand_print/Brand Black', 'Brand_print/Brand White'], textLayout: LAYOUT })
    const png = cpng.withConfigChunk(await makePng(8, 8, () => [0, 0, 0]), JSON.stringify(cfg))
    expect(cfgIn.readConfigFile({ readFileSync: () => png }, '/x').config).toEqual(cfg) // what the script reads
    const img = await raster.decodeImage(await makePng(540, 540, (x, y) => (y * 2 < 500 ? [235, 235, 230] : [215, 215, 210]))) // light background
    const run = runProduction(script.split('__ADDITIONAL_CONTENTS_PATH_0__').join('/job/assets/config.png'), img, { '/job/assets/config.png': png })
    await run.finished
    const d = X.extractFromXmp(run.xmp())
    expect(d.configId).toBe(cfg.id)
    expect(d.roles.map((r: any) => [r.role, r.swatch.name, r.swatch.model, r.readability])).toEqual([['headline', 'Brand Black', 'CMYK', 'OK'], ['subline', 'Brand Black', 'CMYK', 'OK']])
    expect(d.shared.ranking.map((x: any) => x[0])).not.toContain('Brand_print/Brand Red')
    expect(d.roles.flatMap((r: any) => r.ranking.map((x: any) => x[0]))).not.toContain('Brand_print/Brand Red') // not selected
    expect(d.roles[1].swatch.values[0]).toBeCloseTo(0.4, 6)
  })
})
