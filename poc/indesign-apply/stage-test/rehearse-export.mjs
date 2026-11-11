// Local PoC rehearsal: apply + save NEW INDD + JPG/PNG export in ONE capability
// execution, using the EXACT bundle code (footer replaced by runWithArgs with
// the same 'parameters={…}' JSON the InDesign API passes).
//
//   node rehearse-export.mjs <bundle.zip> <tcd-stage-test.indd> <work> <synthetic decision PNG>
//   run in order:  measure.idjs → ps-1/2.psjs → edit.idjs → apply-*.idjs → verify.idjs
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const [zip, indd, work, synthetic] = process.argv.slice(2).map((p) => p && resolve(p))
if (!zip || !indd || !work || !synthetic) { console.error('usage: rehearse-export.mjs <bundle.zip> <indd> <work> <synthetic decision png>'); process.exit(2) }
const J = JSON.stringify
const manifest = JSON.parse(execFileSync('unzip', ['-p', zip, 'manifest.json']).toString())
const code = execFileSync('unzip', ['-p', zip, manifest.apiEntryPoints[0].path]).toString()
const cut = code.lastIndexOf('\ntry {\n  const out = await __applyColorDecision.main();')
if (cut < 0) throw new Error('unexpected bundle footer')
const body = code.slice(0, cut)
mkdirSync(work, { recursive: true })
const report = (wf, name) => `
  const folder = await require('uxp').storage.localFileSystem.getEntryWithUrl(${J('file:' + wf)});
  const f = await folder.createFile(${J(name)}, { overwrite: true }); await f.write(JSON.stringify(report, null, 2));`
const job = (name, wf, params) => `${body}
await (async function job() {
  const app = require('indesign').app; const report = { bundleVersion: ${J(manifest.version)}, before: app.documents.length };
  try { report.returned = JSON.parse(JSON.stringify(await __applyColorDecision.runWithArgs('parameters=' + JSON.stringify({ params: ${J(params)}, workingFolder: ${J(wf)}, jobID: 'rehearsal' })))); }
  catch (e) { report.error = String((e && e.message) || e); }
  report.after = app.documents.length;
  ${report(wf, name + '.result.json')}
})();
`
const EXPORT = { formats: ['jpg', 'png'], resolution: 72 }
const dec = (a, b) => ({ 1: a, 2: b })
const jobs = {
  'apply-ok-review': { doc: 'tcd-stage-test.indd', params: { targetDocument: 'tcd-stage-test.indd', outputDocument: 'tcd-stage-test.colored.indd', decisionImages: dec('processed-1.png', 'processed-2.png'), export: EXPORT } },
  'apply-stale': { doc: 'tcd-stage-test.edited.indd', params: { targetDocument: 'tcd-stage-test.edited.indd', outputDocument: 'tcd-stage-test.edited.colored.indd', decisionImages: dec('processed-1.png', 'processed-2.png'), export: EXPORT } },
  'apply-swapped': { doc: 'tcd-stage-test.indd', params: { targetDocument: 'tcd-stage-test.indd', outputDocument: 'out.indd', decisionImages: dec('processed-2.png', 'processed-1.png'), export: EXPORT } },
  'apply-synthetic': { doc: 'tcd-stage-test.indd', params: { targetDocument: 'tcd-stage-test.indd', outputDocument: 'out.indd', decisionImages: dec('synthetic.png', 'processed-2.png'), export: EXPORT } },
  'apply-overwrite': { doc: 'tcd-stage-test.indd', params: { targetDocument: 'tcd-stage-test.indd', outputDocument: 'tcd-stage-test.indd', decisionImages: dec('processed-1.png', 'processed-2.png'), export: EXPORT } },
}
// measure
mkdirSync(join(work, 'measure'), { recursive: true })
copyFileSync(indd, join(work, 'measure', 'tcd-stage-test.indd'))
writeFileSync(join(work, 'measure', 'measure.idjs'), job('measure', join(work, 'measure'), { operation: 'measure', targetDocument: 'tcd-stage-test.indd' }))
// Photoshop: unchanged production script per page
const prod = readFileSync(join(HERE, '../../photoshop-action-v2/dist/color-decision.psjs'), 'utf8').replace(/\nawait __colorDetection\.run\(\);\n$/, '\n')
for (const p of ['1', '2']) {
  const input = join(work, 'measure', `color-input-${p}.png`)
  writeFileSync(join(work, `ps-${p}.psjs`), `${prod.split('__ADDITIONAL_CONTENTS_PATH_0__').join(input)}
await (async function ps() {
  const ps = require('photoshop'); const lfs = require('uxp').storage.localFileSystem; const st = {};
  try { await ps.core.executeAsModal(async () => { const doc = await ps.app.open(await lfs.getEntryWithUrl(${J('file:' + input)}));
    try { st.decision = await __colorDetection.run(); const folder = await lfs.getEntryWithUrl(${J('file:' + work)}); const f = await folder.createFile(${J(`processed-${p}.png`)}, { overwrite: true });
      await ps.app.batchPlay([{ _obj: 'save', as: { _obj: 'PNGFormat', method: { _enum: 'PNGMethod', _value: 'quick' } }, in: { _path: lfs.createSessionToken(f), _kind: 'local' }, documentID: doc.id, copy: true, lowerCase: true }], {});
    } finally { await doc.closeWithoutSaving(); } }, { commandName: 'Territory export rehearsal' }); } catch (e) { st.error = String(e && e.message || e); }
  const folder = await lfs.getEntryWithUrl(${J('file:' + work)}); const o = await folder.createFile(${J(`ps-${p}.status.json`)}, { overwrite: true }); await o.write(JSON.stringify(st));
})();
`)
}
// edit: a copy whose page-1 headline was changed AFTER measuring (stale decision case)
writeFileSync(join(work, 'edit.idjs'), `
await (async function edit() {
  const idm = require('indesign'); const app = idm.app; const report = { before: app.documents.length }; let doc = null;
  try {
    doc = await app.open(${J(indd)});
    const items = doc.pages.item(0).allPageItems; let tf = null;
    for (let i = 0; i < items.length; i++) { const it = items[i]; if (it.name === '<<Headline>>' && it.constructor.name === 'TextFrame') tf = it; }
    tf.parentStory.paragraphs.item(0).contents = 'Edited headline after measuring\\r';
    doc.save(${J(join(work, 'tcd-stage-test.edited.indd'))}); report.saved = true;
  } catch (e) { report.error = String((e && e.stack) || e); }
  finally { if (doc && doc.isValid) doc.close(idm.SaveOptions.NO); report.after = app.documents.length; }
  ${report(work, 'edit.result.json')}
})();
`)
for (const [name, { doc, params }] of Object.entries(jobs)) {
  const wf = join(work, name)
  mkdirSync(wf, { recursive: true })
  writeFileSync(join(wf, `${name}.idjs`), job(name, wf, params))
  writeFileSync(join(wf, '.source-doc'), doc) // copied in by the runner after edit.idjs
}
copyFileSync(synthetic, join(work, 'synthetic.png'))
// verify: reopen each saved INDD, read the text colours, re-export PNG per page (compare with the job's PNG)
writeFileSync(join(work, 'verify.idjs'), `${body}
await (async function verify() {
  const idm = require('indesign'); const app = idm.app; const report = { before: app.documents.length, docs: {} };
  const targets = ${J([[join(work, 'apply-ok-review'), 'tcd-stage-test.colored.indd'], [join(work, 'apply-stale'), 'tcd-stage-test.edited.colored.indd']])};
  for (const [wf, file] of targets) {
    let doc = null; const r = { pages: {} };
    try {
      doc = await app.open(wf + '/' + file);
      for (let i = 0; i < doc.pages.length; i++) {
        const page = doc.pages.item(i); const f = __applyColorDecision.findNamed(page, '<<Headline>>', true); const ps = f.parentStory.paragraphs; const fills = [];
        for (let k = 0; k < ps.length; k++) fills.push(String(ps.item(k).fillColor.name));
        __applyColorDecision.exportPagePng(doc, page, [], wf + '/reexport-p' + page.name + '.png', idm, 72);
        r.pages[page.name] = { fills, label: f.extractLabel('posterBatch.textColor') };
      }
    } catch (e) { r.error = String((e && e.stack) || e); }
    finally { if (doc && doc.isValid) doc.close(idm.SaveOptions.NO); }
    report.docs[file] = r;
  }
  report.after = app.documents.length;
  ${report(work, 'verify.result.json')}
})();
`)
console.log(`bundle ${manifest.version}: wrote measure, ps-1/2, edit, ${Object.keys(jobs).join(', ')}, verify under ${work}`)
