// Apply + save + export PoC (capability.js exportColouredPages, local bundle 0.4.0 — not
// registered): only coloured pages (applied / review) get campaign assets; JPG and PNG are
// exported from the same in-memory document that was just saved; export prefs are restored.
// Desktop InDesign 21.6 run (2026-11-11): job PNG == re-export of the saved INDD, template unchanged.
import { describe, expect, it } from 'vitest'
import cap from '../../poc/indesign-apply/src/capability.js'

function fakeIdm() {
  const calls: any[] = []
  const jpg: any = { exportResolution: 300, jpegQuality: 'HIGH', jpegColorSpace: 'CMYK', jpegExportRange: 'ALL', pageString: '' }
  const png: any = { exportResolution: 300, pngExportRange: 'ALL', pageString: '', transparentBackground: true, pngColorSpace: 'GRAY', pngQuality: 'LOW', antiAlias: false }
  const idm = {
    app: { jpegExportPreferences: jpg, pngExportPreferences: png },
    ExportFormat: { JPG: 'JPG', PNG_FORMAT: 'PNG' }, ExportRangeOrAllPages: { EXPORT_RANGE: 'RANGE' }, PNGExportRangeEnum: { EXPORT_RANGE: 'RANGE' },
    JPEGOptionsQuality: { MAXIMUM: 'MAX' }, JpegColorSpaceEnum: { RGB: 'RGB' }, PNGColorSpaceEnum: { RGB: 'RGB' }, PNGQualityEnum: { MAXIMUM: 'MAX' },
  }
  const pages = ['1', '2', '3'].map((name, i) => ({ name, documentOffset: i }))
  const doc = { pages: { length: 3, item: (i: number) => pages[i] }, exportFile: (fmt: string, path: string) => calls.push({ fmt, path, dpi: fmt === 'JPG' ? jpg.exportResolution : png.exportResolution, page: fmt === 'JPG' ? jpg.pageString : png.pageString, quality: fmt === 'JPG' ? jpg.jpegQuality : png.pngQuality }) }
  return { idm, doc, calls, jpg, png }
}
const result = () => ({ pages: [{ page: '1', status: 'applied' }, { page: '2', status: 'review' }, { page: '3', status: 'skipped', reason: 'layout changed' }] } as any)

describe('apply + export (local PoC 0.4.0)', () => {
  it('exports JPG + PNG only for coloured pages (applied / review), named after the new INDD', () => {
    const { idm, doc, calls } = fakeIdm()
    const r = result()
    const files = cap.exportColouredPages(doc, idm, r, { formats: ['jpg', 'png'], resolution: 150 }, '/wf', 'campaign.colored.indd')
    expect(files).toEqual(['campaign.colored-p1.jpg', 'campaign.colored-p1.png', 'campaign.colored-p2.jpg', 'campaign.colored-p2.png'])
    expect(calls.map((c) => [c.fmt, c.path, c.page, c.dpi, c.quality])).toEqual([
      ['JPG', '/wf/campaign.colored-p1.jpg', '+1', 150, 'MAX'], ['PNG', '/wf/campaign.colored-p1.png', '+1', 150, 'MAX'],
      ['JPG', '/wf/campaign.colored-p2.jpg', '+2', 150, 'MAX'], ['PNG', '/wf/campaign.colored-p2.png', '+2', 150, 'MAX']])
    expect(r.pages[2]).toMatchObject({ exports: [], notExported: 'text colour not applied — no campaign asset' })
  })
  it('restores the application export preferences afterwards', () => {
    const { idm, doc, jpg, png } = fakeIdm()
    cap.exportColouredPages(doc, idm, result(), { formats: ['jpg', 'png'] }, '/wf', 'x.indd')
    expect(jpg).toMatchObject({ exportResolution: 300, jpegQuality: 'HIGH', jpegColorSpace: 'CMYK', jpegExportRange: 'ALL', pageString: '' })
    expect(png).toMatchObject({ exportResolution: 300, pngExportRange: 'ALL', transparentBackground: true, pngColorSpace: 'GRAY', pngQuality: 'LOW', antiAlias: false })
  })
  it('only jpg / png formats; default both at 72 dpi', () => {
    const { idm, doc, calls } = fakeIdm()
    expect(() => cap.exportColouredPages(doc, idm, result(), { formats: ['tiff'] }, '/wf', 'x.indd')).toThrow(/only contain "jpg" and "png"/)
    cap.exportColouredPages(doc, idm, result(), {}, '/wf', 'x.indd')
    expect(calls.map((c) => [c.fmt, c.dpi])).toEqual([['JPG', 72], ['PNG', 72], ['JPG', 72], ['PNG', 72]])
  })
})
