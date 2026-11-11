// The InDesign apply step's layout check (capability.js applyToDocument,
// verifyLayout default ON) can't be bypassed: every decision path — per-page
// decision images, one decision image, the placed image's XMP — must carry a
// measured layout id ("layout/<page>/<geometry>[.<render digest>]") that still
// matches the page. File/render I/O is injected; the frozen algorithm is untouched.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import cap from '../../poc/indesign-apply/src/capability.js'
import measure from '../../poc/indesign-apply/src/measure-core.js'
import X from '../../poc/photoshop-action-v2/src/decision-xmp.js'

const POC = join(__dirname, '../../poc/photoshop-action-v2/test-data')
const idm = { ColorModel: { PROCESS: 'process' }, ColorSpace: { RGB: 'rgb', CMYK: 'cmyk', LAB: 'lab' } }

class TextFrame { constructor(public name: string, public parentStory: any, public lines: any) {} insertLabel() {} }
class Rectangle { constructor(public name: string, public allGraphics: any[]) {} }
// page with "<<Headline>>" (headline + subline, measurable lines) and "<<MainImage>>" whose link XMP is `xmp`
function fakePage(name: string, headlineRight: number, xmp: string | null) {
  const specs: [string, number, number[]][] = [['Headline text', 80, [130, 60, headlineRight]], ['Subline text', 34, [900, 60, 520]]]
  let index = 0
  const paras: any[] = []
  const lines: any[] = []
  for (const [text, size, [base, x0, x1]] of specs) {
    const start = index
    paras.push({ contents: text + '\r', fillColor: { name: 'Black' }, characters: { length: text.length + 1, item: () => ({ index: start, pointSize: size }) } })
    lines.push({ contents: text, baseline: base, ascent: size * 0.75, descent: size * 0.25, horizontalOffset: x0, endHorizontalOffset: x1, characters: { item: () => ({ index: start }) } })
    index += text.length + 1
  }
  const frame = new TextFrame('<<Headline>>', { paragraphs: { length: paras.length, item: (i: number) => paras[i] } }, { length: lines.length, item: (i: number) => lines[i] })
  const link = { filePath: `/wf/${name}.png`, linkXmp: { getProperty: (ns: string, p: string) => (xmp && ns === X.NS && p === 'tcd:ColorDecision' ? xmp : '') } }
  return { page: { name, label: '', bounds: [0, 0, 1080, 1080], allPageItems: [new Rectangle('<<MainImage>>', [{ itemLink: link }]), frame] }, paras }
}
function fakeDoc(pages: any[]) {
  const colors: any[] = []
  return { pages: { length: pages.length, item: (i: number) => pages[i].page }, colors: { itemByName: (n: string) => colors.find((c) => c.name === n) || { isValid: false }, add: (p: any) => { const c = { ...p, isValid: true }; colors.push(c); return c } } }
}
// a v2 shared decision (White for both roles) bound to `configId`
const decisionFor = (configId?: string) => {
  const d = JSON.parse(readFileSync(join(POC, 'expected-decision.black-white.json'), 'utf8'))
  if (configId !== undefined) d.configId = configId
  return d
}
const xmpOf = (d: any) => X.insertIntoXmp('', d)
const layoutIdOf = (p: any, digest?: string) => measure.layoutId(p.page.name, measure.measurePage(p.page).textLayout, digest)
// io: decision files by working-folder path + a render digest per page name
const io = (files: Record<string, string>, digests: Record<string, string> = {}) => ({
  readFileText: async (path: string) => { if (!(path in files)) throw new Error('missing ' + path); return files[path] },
  renderDigest: async (_doc: any, page: any) => digests[page.name] ?? 'nodigest',
})
const run = (pages: any[], params: any, files: Record<string, string> = {}, digests: Record<string, string> = {}) =>
  cap.applyToDocument(fakeDoc(pages), idm, params, '/wf', io(files, digests)).then((r: any) => r.pages)

describe('apply: layout check cannot be bypassed (verifyLayout default ON)', () => {
  it('decision bound to the measured layout (geometry + render digest) → applied', async () => {
    const p1 = fakePage('1', 700, null)
    const [res] = await run([p1], { decisionImages: { 1: 'processed-1.png' } }, { '/wf/processed-1.png': xmpOf(decisionFor(layoutIdOf(p1, 'abc123'))) }, { 1: 'abc123' })
    expect(res).toMatchObject({ status: 'applied' })
    expect(p1.paras.map((x) => x.fillColor.name)).toEqual(['White RGB', 'White RGB'])
  })
  it('decision NOT bound to a measured layout (prefixed / missing configId) → refused, template colours stay', async () => {
    const p1 = fakePage('1', 700, null)
    const prefixed = await run([p1], { decisionImages: { 1: 'a.png' } }, { '/wf/a.png': xmpOf(decisionFor('both-white/' + layoutIdOf(p1))) })
    expect(prefixed[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/^decision is not bound to a measured layout \(configId "both-white\/layout\//) })
    const p2 = fakePage('1', 700, null)
    const missing = await run([p2], { decisionImages: { 1: 'b.png' } }, { '/wf/b.png': xmpOf(decisionFor(undefined)) })
    expect(missing[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/configId "none"/) })
    for (const p of [p1, p2]) expect(p.paras.map((x) => x.fillColor.name)).toEqual(['Black', 'Black'])
  })
  it('the placed-image (link XMP) path is checked too — previously it was never layout-checked', async () => {
    const good = fakePage('1', 700, null)
    const goodWithXmp = fakePage('1', 700, JSON.stringify(decisionFor(layoutIdOf(good))))
    expect((await run([goodWithXmp], {}))[0]).toMatchObject({ status: 'applied', source: 'linkXmp' })
    const unbound = fakePage('1', 700, JSON.stringify(decisionFor('marderabwehr/black-white')))
    expect((await run([unbound], {}))[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/not bound to a measured layout/) })
    expect(unbound.paras.map((x) => x.fillColor.name)).toEqual(['Black', 'Black'])
  })
  it('layout changed since measuring (geometry or render digest) → refused', async () => {
    const measured = fakePage('1', 700, null)
    const id = layoutIdOf(measured, 'abc123')
    const refitted = fakePage('1', 760, null) // headline line got longer
    const geometry = await run([refitted], { decisionImages: { 1: 'p.png' } }, { '/wf/p.png': xmpOf(decisionFor(id)) }, { 1: 'abc123' })
    expect(geometry[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/^layout changed since Color Detection — decision is for config/) })
    const sameText = fakePage('1', 700, null)
    const background = await run([sameText], { decisionImages: { 1: 'p.png' } }, { '/wf/p.png': xmpOf(decisionFor(id)) }, { 1: 'zzz999' }) // image moved/replaced
    expect(background[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/^layout changed since Color Detection/) })
  })
  it('one decisionImage for every page: only the page whose layout it was measured on accepts it', async () => {
    const p1 = fakePage('1', 700, null)
    const p2 = fakePage('2', 640, null)
    const res = await run([p1, p2], { decisionImage: 'one.png' }, { '/wf/one.png': xmpOf(decisionFor(layoutIdOf(p1))) })
    expect(res.map((r: any) => r.status)).toEqual(['applied', 'skipped'])
    expect(res[1].reason).toMatch(/layout changed since Color Detection/)
  })
  it('error decisions still report the Color Detection error (not a layout message)', async () => {
    const p1 = fakePage('1', 700, null)
    const [res] = await run([p1], { decisionImages: { 1: 'e.png' } }, { '/wf/e.png': xmpOf(X.errorDecision('no config')) })
    expect(res).toMatchObject({ status: 'skipped', reason: 'Color Detection failed: no config' })
  })
  it('explicit opt-out verifyLayout:false applies an unbound decision (shared-colour rules still enforced)', async () => {
    const p1 = fakePage('1', 700, null)
    const [res] = await run([p1], { decisionImages: { 1: 'a.png' }, verifyLayout: false }, { '/wf/a.png': xmpOf(decisionFor('both-white/whatever')) })
    expect(res.status).toBe('applied')
    const mixed = decisionFor('x'); mixed.roles[1].swatch = { ...mixed.roles[1].swatch, id: 'other', name: 'Other' }
    const p2 = fakePage('1', 700, null)
    const [res2] = await run([p2], { decisionImages: { 1: 'm.png' }, verifyLayout: false }, { '/wf/m.png': xmpOf(mixed) })
    expect(res2).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/one shared colour is required/) })
  })
})
