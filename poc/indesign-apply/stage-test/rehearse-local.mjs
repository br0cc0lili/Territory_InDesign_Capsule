// Dress rehearsal of the Stage test on desktop apps, through the SAME entry the
// InDesign API calls (runWithArgs('parameters={…}')), with a working folder
// holding only what the cloud job would download:
//   job 1  { operation: 'measure', targetDocument: 'tcd-stage-test.indd' }
//   (Photoshop: the unchanged color-decision.psjs per color-input PNG)
//   job 2  { targetDocument, decisionImages, outputDocument }  (+ swapped-decision negative)
//   node poc/indesign-apply/stage-test/rehearse-local.mjs <work dir> <tcd-stage-test.indd>
import { build } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const [work, indd] = process.argv.slice(2).map((p) => p && resolve(p))
if (!work || !indd) { console.error('usage: rehearse-local.mjs <work dir> <tcd-stage-test.indd>'); process.exit(2) }
const J = JSON.stringify
const lib = (await build({ entryPoints: [join(HERE, '../src/capability.js')], bundle: true, write: false, format: 'iife', globalName: '__cap', platform: 'neutral', target: 'es2019', external: ['indesign', 'uxp'], mainFields: ['main'], legalComments: 'none' })).outputFiles[0].text
const job = (name, wf, params) => `${lib}
await (async function job() {
  const app = require('indesign').app; const report = { before: app.documents.length };
  try { report.returned = JSON.parse(JSON.stringify(await __cap.runWithArgs('parameters=' + JSON.stringify({ params: ${J(params)}, workingFolder: ${J(wf)}, jobID: 'local-rehearsal' })))); }
  catch (e) { report.error = String((e && e.stack) || e); }
  report.after = app.documents.length;
  const folder = await require('uxp').storage.localFileSystem.getEntryWithUrl(${J('file:' + wf)});
  const f = await folder.createFile(${J(name + '.result.json')}, { overwrite: true }); await f.write(JSON.stringify(report, null, 2));
})();
`
for (const d of ['job1', 'job2', 'job2-swapped']) { mkdirSync(join(work, d), { recursive: true }); copyFileSync(indd, join(work, d, 'tcd-stage-test.indd')) }
writeFileSync(join(work, 'job1/job1.idjs'), job('job1', join(work, 'job1'), { operation: 'measure', targetDocument: 'tcd-stage-test.indd' }))
writeFileSync(join(work, 'job2/job2.idjs'), job('job2', join(work, 'job2'), { targetDocument: 'tcd-stage-test.indd', outputDocument: 'tcd-stage-test.colored.indd', decisionImages: { 1: 'processed-1.png', 2: 'processed-2.png' } }))
writeFileSync(join(work, 'job2-swapped/job2.idjs'), job('job2', join(work, 'job2-swapped'), { targetDocument: 'tcd-stage-test.indd', outputDocument: 'tcd-stage-test.colored.indd', decisionImages: { 1: 'processed-2.png', 2: 'processed-1.png' } }))
// Photoshop: unchanged production script; Input Image = Assets = the color-input PNG
const prod = readFileSync(join(HERE, '../../photoshop-action-v2/dist/color-decision.psjs'), 'utf8').replace(/\nawait __colorDetection\.run\(\);\n$/, '\n')
for (const p of ['1', '2']) {
  const input = join(work, 'job1', `color-input-${p}.png`)
  writeFileSync(join(work, `ps-${p}.psjs`), `${prod.split('__ADDITIONAL_CONTENTS_PATH_0__').join(input)}
await (async function ps() {
  const ps = require('photoshop'); const lfs = require('uxp').storage.localFileSystem; const st = {};
  try { await ps.core.executeAsModal(async () => { const doc = await ps.app.open(await lfs.getEntryWithUrl(${J('file:' + input)}));
    try { st.decision = await __colorDetection.run(); const folder = await lfs.getEntryWithUrl(${J('file:' + work)}); const f = await folder.createFile(${J(`processed-${p}.png`)}, { overwrite: true });
      await ps.app.batchPlay([{ _obj: 'save', as: { _obj: 'PNGFormat', method: { _enum: 'PNGMethod', _value: 'quick' } }, in: { _path: lfs.createSessionToken(f), _kind: 'local' }, documentID: doc.id, copy: true, lowerCase: true }], {});
    } finally { await doc.closeWithoutSaving(); } }, { commandName: 'Territory rehearsal' }); } catch (e) { st.error = String(e && e.message || e); }
  const folder = await lfs.getEntryWithUrl(${J('file:' + work)}); const o = await folder.createFile(${J(`ps-${p}.status.json`)}, { overwrite: true }); await o.write(JSON.stringify(st));
})();
`)
}
console.log('wrote job1/job1.idjs, ps-{1,2}.psjs, job2/job2.idjs, job2-swapped/job2.idjs under ' + work)
