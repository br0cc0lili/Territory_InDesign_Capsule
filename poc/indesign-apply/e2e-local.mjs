// Local end-to-end chain on desktop apps (scratch files only):
//   1. InDesign  measure  — NEW scratch document, 2 pages with real text (the
//                           layout as fitted), saved as <work>/e2e.indd →
//                           color-input-<page>.png + layout-report.json
//   2. Photoshop          — the UNCHANGED dist/color-decision.psjs per page,
//                           Input Image = Assets = color-input-<page>.png →
//                           processed-<page>.png (+ status json)
//   3. InDesign  apply    — opens e2e.indd, applies processed-<page>.png per
//                           page; then one tamper scenario per fresh reopen
//                           (text, image move/replace/extension, page size) —
//                           each must be refused for the pages it affects
// Each script touches only the documents it creates/opens itself.
//
//   node poc/indesign-apply/e2e-local.mjs <work dir> <page-1 background.png> <page-2 background.png>
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const [work, bg1, bg2] = process.argv.slice(2).map((p) => p && resolve(p))
if (!work || !bg1 || !bg2) { console.error('usage: e2e-local.mjs <work dir> <bg page 1> <bg page 2>'); process.exit(2) }

const bundle = async () => (await build({ entryPoints: [join(HERE, 'src/capability.js')], bundle: true, write: false, format: 'iife', globalName: '__cap', platform: 'neutral', target: 'es2019', external: ['indesign', 'uxp'], mainFields: ['main'], legalComments: 'none' })).outputFiles[0].text
const lib = await bundle()
const J = JSON.stringify

const writeReport = (name) => `
  const folder = await require('uxp').storage.localFileSystem.getEntryWithUrl(${J('file:' + work)});
  const f = await folder.createFile(${J(name)}, { overwrite: true });
  await f.write(JSON.stringify(report, null, 2));`

// 1. measure
writeFileSync(join(work, '1-measure.idjs'), `${lib}
await (async function measureStep() {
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
      { bg: ${J(bg1)}, text: 'Marderabwehr\\rSchutz vor Marderschäden', head: 80, sub: 34, gap: 0 },
      { bg: ${J(bg2)}, text: 'Service Termin\\rJetzt online buchen', head: 90, sub: 40, gap: 560 },
    ];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]; const page = doc.pages.item(i);
      const rect = page.rectangles.add(); rect.geometricBounds = [0, 0, 1080, 1080]; rect.name = '<<MainImage>>';
      rect.place(p.bg);
      const tf = page.textFrames.add(); tf.geometricBounds = [70, 60, 1040, 760]; tf.name = '<<Headline>>';
      tf.contents = p.text;
      const paras = tf.parentStory.paragraphs;
      paras.item(0).pointSize = p.head; paras.item(1).pointSize = p.sub; paras.item(1).spaceBefore = p.gap;
    }
    doc.save(${J(join(work, 'e2e.indd'))});
    report.result = await __cap.measureDocument(doc, idm, {}, ${J(work)});
  } catch (e) { report.error = String((e && e.stack) || e); }
  finally { if (doc && doc.isValid) { doc.close(idm.SaveOptions.NO); report.closed = true; } report.after = app.documents.length; }
  ${writeReport('1-measure.report.json')}
})();
`)

// 3. apply — baseline, then one tamper scenario per fresh reopen (never saved)
writeFileSync(join(work, '3-apply.idjs'), `${lib}
await (async function applyStep() {
  const idm = require('indesign'); const app = idm.app;
  const report = { before: app.documents.length, scenarios: {} };
  const params = { decisionImages: { '1': 'processed-1.png', '2': 'processed-2.png' } };
  const rect = (doc, i) => __cap.findNamed(doc.pages.item(i), '<<MainImage>>', false);
  const scenarios = {
    baseline: () => {},
    unchangedReopen: () => {},
    textEdited_p1: (doc) => { __cap.findNamed(doc.pages.item(0), '<<Headline>>', true).parentStory.paragraphs.item(0).contents = 'Marderabwehr jetzt aktivieren\\r'; },
    imageMoved_p2: (doc) => { const r = rect(doc, 1); const g = r.allGraphics[0]; const b = Array.from(g.geometricBounds, Number); g.geometricBounds = [b[0] + 40, b[1], b[2] + 40, b[3]]; },
    imageReplaced_p2: (doc) => { rect(doc, 1).place(${J(bg1)}); },
    imageExtended_p1: (doc) => { const r = rect(doc, 0); const g = r.allGraphics[0]; const b = Array.from(g.geometricBounds, Number); g.geometricBounds = [b[0], b[1] - 60, b[2], b[3] + 60]; },
    pageResized: (doc) => { doc.documentPreferences.pageHeight = 1000; },
  };
  for (const [name, tamper] of Object.entries(scenarios)) {
    let doc = null;
    const out = {};
    try {
      doc = await app.open(${J(join(work, 'e2e.indd'))});
      tamper(doc);
      const res = await __cap.applyToDocument(doc, idm, params, ${J(work)});
      for (const p of res.pages) out[p.page] = p.status + (p.applied && p.applied.length ? ' ' + p.applied.map((a) => a.role + '=' + a.name).join(', ') : '') + (p.reason ? ' — ' + p.reason : '');
    } catch (e) { out.error = String((e && e.stack) || e); }
    finally { if (doc && doc.isValid) doc.close(idm.SaveOptions.NO); }
    report.scenarios[name] = out;
  }
  report.after = app.documents.length;
  ${writeReport('3-apply.report.json')}
})();
`)

// 2. Photoshop: unchanged production script, one harness per page
const prod = readFileSync(join(HERE, '../photoshop-action-v2/dist/color-decision.psjs'), 'utf8')
if (!/\nawait __colorDetection\.run\(\);\n$/.test(prod)) throw new Error('unexpected color-decision.psjs footer — rebuild photoshop-action-v2')
for (const page of ['1', '2']) {
  const input = join(work, `color-input-${page}.png`)
  const body = prod.replace(/\nawait __colorDetection\.run\(\);\n$/, '\n').split('__ADDITIONAL_CONTENTS_PATH_0__').join(input) // Assets = the same PNG
  writeFileSync(join(work, `2-photoshop-${page}.psjs`), `${body}
await (async function psStep() {
  const ps = require('photoshop'); const lfs = require('uxp').storage.localFileSystem;
  const folder = await lfs.getEntryWithUrl(${J('file:' + work)});
  const status = {};
  try {
    await ps.core.executeAsModal(async () => {
      const doc = await ps.app.open(await lfs.getEntryWithUrl(${J('file:' + input)})); // Input Image = the same PNG
      try {
        try { status.decision = await __colorDetection.run(); } catch (e) { status.runError = String(e && e.message || e); }
        const f = await folder.createFile(${J(`processed-${page}.png`)}, { overwrite: true });
        await ps.app.batchPlay([{ _obj: 'save', as: { _obj: 'PNGFormat', method: { _enum: 'PNGMethod', _value: 'quick' } }, in: { _path: lfs.createSessionToken(f), _kind: 'local' }, documentID: doc.id, copy: true, lowerCase: true }], {});
      } finally { await doc.closeWithoutSaving(); }
    }, { commandName: 'Territory e2e Color Detection' });
  } catch (e) { status.harnessError = String(e && e.message || e); }
  const out = await folder.createFile(${J(`2-photoshop-${page}.status.json`)}, { overwrite: true });
  await out.write(JSON.stringify(status, null, 2));
})();
`)
}
console.log(`wrote 1-measure.idjs, 2-photoshop-{1,2}.psjs, 3-apply.idjs to ${work}`)
