// Builds dist/palette-picker.html — one self-contained page (no network, no
// server): open it from disk in any browser.
//   node poc/palette-picker/build.mjs
import { build } from 'esbuild'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

export async function buildPicker() {
  const r = await build({
    entryPoints: [join(HERE, 'src/app.js')], bundle: true, write: false, format: 'iife', platform: 'browser',
    target: 'es2020', legalComments: 'none', charset: 'utf8',
  })
  const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
  const html = readFileSync(join(HERE, 'index.html'), 'utf8').replace('<script>/*APP*/</script>', () => `<script>\n${js}\n</script>`)
  mkdirSync(join(HERE, 'dist'), { recursive: true })
  writeFileSync(join(HERE, 'dist/palette-picker.html'), html)
  return { bytes: Buffer.byteLength(html) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { bytes } = await buildPicker()
  console.log(`built dist/palette-picker.html (${Math.round(bytes / 1024)} KB)`)
}
