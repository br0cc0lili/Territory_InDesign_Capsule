// Removes local path metadata (user name, folder names) from the disposable test
// document before it leaves this machine: the IDML's link URIs of the embedded
// images are rewritten to bare file names, then the IDML is reopened in desktop
// InDesign and saved as the INDD that gets uploaded.
//   node sanitize-test-doc.mjs <dist dir>   → <dist>/clean/tcd-stage-test.idml + reopen-and-save.idjs
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const dist = resolve(process.argv[2] || '')
const tmp = join(dist, 'clean', 'idml')
rmSync(join(dist, 'clean'), { recursive: true, force: true })
mkdirSync(tmp, { recursive: true })
execFileSync('unzip', ['-q', join(dist, 'tcd-stage-test.idml'), '-d', tmp])
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]))
let changed = 0
for (const f of walk(tmp).filter((f) => /\.(xml|xmp)$/i.test(f))) {
  const s = readFileSync(f, 'utf8')
  const t = s.replace(/file:\/[^"<\s]*?\/(bg-[a-z]+\.png)/g, 'file:$1').replace(/\/Users\/[^"<\s]*\/(bg-[a-z]+\.png)/g, '$1')
  if (t !== s) { writeFileSync(f, t); changed++ }
}
const out = join(dist, 'clean', 'tcd-stage-test.idml')
execFileSync('zip', ['-q', '-X', '-0', out, 'mimetype'], { cwd: tmp }) // IDML: mimetype first, uncompressed
execFileSync('zip', ['-q', '-X', '-r', out, '.', '-x', 'mimetype'], { cwd: tmp })
const J = JSON.stringify
writeFileSync(join(dist, 'clean', 'reopen-and-save.idjs'), `
await (async function reopen() {
  const idm = require('indesign'); const app = idm.app; const report = { before: app.documents.length };
  let doc = null;
  try { doc = await app.open(${J(out)}); doc.save(${J(join(dist, 'clean', 'tcd-stage-test.indd'))}); report.saved = true;
        let embedded = 0; for (let i = 0; i < doc.links.length; i++) if (String(doc.links.item(i).status).indexOf('EMBEDDED') >= 0) embedded++; report.links = doc.links.length + ' links, ' + embedded + ' embedded'; }
  catch (e) { report.error = String((e && e.stack) || e); }
  finally { if (doc && doc.isValid) { doc.close(idm.SaveOptions.NO); report.closed = true; } report.after = app.documents.length; }
  const folder = await require('uxp').storage.localFileSystem.getEntryWithUrl(${J('file:' + join(dist, 'clean'))});
  const f = await folder.createFile('reopen.report.json', { overwrite: true }); await f.write(JSON.stringify(report));
})();
`)
console.log(`rewrote link paths in ${changed} file(s) → ${out}`)
