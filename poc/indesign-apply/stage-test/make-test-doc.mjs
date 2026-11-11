// Disposable test document for the Stage InDesign API test — NO client assets:
// synthetic backgrounds only, embedded (unlinked) so the INDD is one
// self-contained asset. Two 1080 × 1080 pt pages, "<<MainImage>>" +
// "<<Headline>>" (headline + subline paragraphs), like the templates.
//   page 1: diagonal dark→mid gradient  → expect White / White
//   page 2: dark top, light bottom      → expect headline White, subline Audi Black
//
//   node poc/indesign-apply/stage-test/make-test-doc.mjs <out dir>
//   → <out>/bg-*.png, <out>/make-test-doc.idjs; run the .idjs in desktop InDesign
//     (it creates, saves and closes only its own document):
//     tcd-stage-test.indd, tcd-stage-test.idml, make-test-doc.report.json
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { Jimp } = require('jimp')
const out = resolve(process.argv[2] || '')
if (!process.argv[2]) { console.error('usage: make-test-doc.mjs <out dir>'); process.exit(2) }
mkdirSync(out, { recursive: true })

const W = 1080
const gradient = new Jimp({ width: W, height: W, color: 0x000000ff })
const split = new Jimp({ width: W, height: W, color: 0x000000ff })
for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
  const t = (x + y) / (2 * W) // 0 … 1
  const v = Math.round(25 + 90 * t + ((x * 7 + y * 13) % 9)) // dark → mid grey, light texture
  gradient.bitmap.data.set([v, v, Math.min(255, v + 6), 255], (y * W + x) * 4)
  split.bitmap.data.set(y < W / 2 ? [30, 30, 35, 255] : [232, 232, 226, 255], (y * W + x) * 4)
}
await gradient.write(join(out, 'bg-gradient.png'))
await split.write(join(out, 'bg-split.png'))

const J = JSON.stringify
writeFileSync(join(out, 'make-test-doc.idjs'), `
await (async function makeTestDoc() {
  const idm = require('indesign'); const app = idm.app;
  const report = { before: app.documents.length };
  let doc = null;
  try {
    doc = app.documents.add(false);
    doc.viewPreferences.horizontalMeasurementUnits = idm.MeasurementUnits.POINTS;
    doc.viewPreferences.verticalMeasurementUnits = idm.MeasurementUnits.POINTS;
    doc.documentPreferences.facingPages = false;
    doc.documentPreferences.pageWidth = 1080; doc.documentPreferences.pageHeight = 1080;
    while (doc.pages.length < 2) doc.pages.add();
    const pages = [
      { bg: ${J(join(out, 'bg-gradient.png'))}, text: 'Disposable test page one\\rSubline for the stage check', head: 72, sub: 32, gap: 0 },
      { bg: ${J(join(out, 'bg-split.png'))}, text: 'Stage test two\\rSubline on the light half', head: 90, sub: 40, gap: 560 },
    ];
    report.fonts = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]; const page = doc.pages.item(i);
      const rect = page.rectangles.add(); rect.geometricBounds = [0, 0, 1080, 1080]; rect.name = '<<MainImage>>';
      rect.place(p.bg);
      try { rect.allGraphics[0].itemLink.unlink(); } catch (e) { report.unlinkError = String(e); } // embed
      const tf = page.textFrames.add(); tf.geometricBounds = [70, 60, 1040, 760]; tf.name = '<<Headline>>';
      tf.contents = p.text;
      const paras = tf.parentStory.paragraphs;
      paras.item(0).pointSize = p.head; paras.item(1).pointSize = p.sub; paras.item(1).spaceBefore = p.gap;
      report.fonts.push(String(paras.item(0).appliedFont.name));
    }
    let embedded = 0; for (let i = 0; i < doc.links.length; i++) { if (String(doc.links.item(i).status).indexOf('EMBEDDED') >= 0) embedded++; }
    report.links = doc.links.length + ' links, ' + embedded + ' embedded';
    doc.save(${J(join(out, 'tcd-stage-test.indd'))});
    doc.exportFile(idm.ExportFormat.INDESIGN_MARKUP, ${J(join(out, 'tcd-stage-test.idml'))});
    report.saved = true;
  } catch (e) { report.error = String((e && e.stack) || e); }
  finally { if (doc && doc.isValid) { doc.close(idm.SaveOptions.NO); report.closed = true; } report.after = app.documents.length; }
  const folder = await require('uxp').storage.localFileSystem.getEntryWithUrl(${J('file:' + out)});
  const f = await folder.createFile('make-test-doc.report.json', { overwrite: true });
  await f.write(JSON.stringify(report, null, 2));
})();
`)
console.log(`wrote ${out}/make-test-doc.idjs (+ bg-gradient.png, bg-split.png)`)
