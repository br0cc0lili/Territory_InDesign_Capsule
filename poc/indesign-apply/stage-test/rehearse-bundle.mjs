// Pre-upgrade rehearsal of an EXACT capability bundle (the zip that would be
// submitted to Stage) on desktop InDesign: the bundle's own .idjs is used
// unchanged except for its footer (the API calls main() via script.args; here
// runWithArgs('parameters={…}') is called with the same JSON the API would pass).
//
//   node rehearse-bundle.mjs <bundle.zip> <tcd-stage-test.indd> <work dir> [<unbound decision PNG>]
//   → work/jobN/jobN.idjs (InDesign) + work/ps-N.psjs (Photoshop, unchanged color-decision.psjs)
// Jobs: 1 measure · 2 apply · 3 apply with swapped decisions · 4 apply with a decision
// that is not bound to a measured layout (must be refused)
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const [zip, indd, work, unbound] = process.argv.slice(2).map((p) => p && resolve(p))
if (!zip || !indd || !work) { console.error('usage: rehearse-bundle.mjs <bundle.zip> <indd> <work dir> [<unbound decision png>]'); process.exit(2) }
const J = JSON.stringify
const manifest = JSON.parse(execFileSync('unzip', ['-p', zip, 'manifest.json']).toString())
const code = execFileSync('unzip', ['-p', zip, manifest.apiEntryPoints[0].path]).toString()
const cut = code.lastIndexOf('\ntry {\n  const out = await __applyColorDecision.main();')
if (cut < 0) throw new Error('unexpected bundle footer')
const body = code.slice(0, cut) // bundle code without the API footer — otherwise byte-identical
const job = (name, wf, params) => `${body}
await (async function job() {
  const app = require('indesign').app; const report = { bundleVersion: ${J(manifest.version)}, before: app.documents.length };
  try { report.returned = JSON.parse(JSON.stringify(await __applyColorDecision.runWithArgs('parameters=' + JSON.stringify({ params: ${J(params)}, workingFolder: ${J(wf)}, jobID: 'rehearsal' })))); }
  catch (e) { report.error = String((e && e.stack) || e); }
  report.after = app.documents.length;
  const folder = await require('uxp').storage.localFileSystem.getEntryWithUrl(${J('file:' + wf)});
  const f = await folder.createFile(${J(name + '.result.json')}, { overwrite: true }); await f.write(JSON.stringify(report, null, 2));
})();
`
const jobs = {
  job1: { operation: 'measure', targetDocument: 'tcd-stage-test.indd' },
  job2: { targetDocument: 'tcd-stage-test.indd', outputDocument: 'tcd-stage-test.colored.indd', decisionImages: { 1: 'processed-1.png', 2: 'processed-2.png' } },
  job3: { targetDocument: 'tcd-stage-test.indd', outputDocument: 'tcd-stage-test.colored.indd', decisionImages: { 1: 'processed-2.png', 2: 'processed-1.png' } },
  job4: { targetDocument: 'tcd-stage-test.indd', outputDocument: 'tcd-stage-test.colored.indd', decisionImages: { 1: 'unbound.png', 2: 'processed-2.png' } },
}
for (const [name, params] of Object.entries(jobs)) {
  const wf = join(work, name)
  mkdirSync(wf, { recursive: true })
  copyFileSync(indd, join(wf, 'tcd-stage-test.indd'))
  writeFileSync(join(wf, `${name}.idjs`), job(name, wf, params))
}
if (unbound) copyFileSync(unbound, join(work, 'job4', 'unbound.png'))
const prod = readFileSync(join(HERE, '../../photoshop-action-v2/dist/color-decision.psjs'), 'utf8').replace(/\nawait __colorDetection\.run\(\);\n$/, '\n')
for (const p of ['1', '2']) {
  const input = join(work, 'job1', `color-input-${p}.png`)
  writeFileSync(join(work, `ps-${p}.psjs`), `${prod.split('__ADDITIONAL_CONTENTS_PATH_0__').join(input)}
await (async function ps() {
  const ps = require('photoshop'); const lfs = require('uxp').storage.localFileSystem; const st = {};
  try { await ps.core.executeAsModal(async () => { const doc = await ps.app.open(await lfs.getEntryWithUrl(${J('file:' + input)}));
    try { st.decision = await __colorDetection.run(); const folder = await lfs.getEntryWithUrl(${J('file:' + work)}); const f = await folder.createFile(${J(`processed-${p}.png`)}, { overwrite: true });
      await ps.app.batchPlay([{ _obj: 'save', as: { _obj: 'PNGFormat', method: { _enum: 'PNGMethod', _value: 'quick' } }, in: { _path: lfs.createSessionToken(f), _kind: 'local' }, documentID: doc.id, copy: true, lowerCase: true }], {});
    } finally { await doc.closeWithoutSaving(); } }, { commandName: 'Territory bundle rehearsal' }); } catch (e) { st.error = String(e && e.message || e); }
  const folder = await lfs.getEntryWithUrl(${J('file:' + work)}); const o = await folder.createFile(${J(`ps-${p}.status.json`)}, { overwrite: true }); await o.write(JSON.stringify(st));
})();
`)
}
console.log(`bundle ${manifest.name} ${manifest.version}: wrote job1..4 + ps-1/2 under ${work}`)
