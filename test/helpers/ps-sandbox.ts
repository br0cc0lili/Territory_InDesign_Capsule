// Simulated "Photoshop action V2" sandbox for the production script
// (dist/color-decision.psjs): only photoshop / uxp / fs can be required, no
// TextEncoder/TextDecoder, batchPlay limited to the XMP get/set it needs.
import vm from 'node:vm'

export const SAMPLE_XMP = '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">client caption</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'

export function runProduction(code: string, image: any, files: Record<string, Uint8Array>, opts: { failSet?: boolean; xmp?: string } = {}) {
  const calls: string[] = []
  let xmp = opts.xmp ?? SAMPLE_XMP
  const doc: any = { id: 3, width: image.width, height: image.height }
  const ps: any = {
    app: {
      activeDocument: doc,
      batchPlay: async (descs: any[]) => descs.map((d) => {
        calls.push(d._obj)
        if (d._obj === 'get' && d._target[0]._property === 'XMPMetadataAsUTF8') return { XMPMetadataAsUTF8: xmp }
        if (d._obj === 'set' && d._target[0]._property === 'XMPMetadataAsUTF8') { if (opts.failSet) throw new Error('set not supported'); xmp = d.to.XMPMetadataAsUTF8; return {} }
        throw new Error('unexpected batchPlay ' + d._obj)
      }),
    },
    core: {},
    imaging: { getPixels: async () => ({ imageData: { width: image.width, height: image.height, components: 4, getData: async () => image.data, dispose() {} } }) },
  }
  const uxp = { host: { name: 'Photoshop', version: '27.10.0' }, storage: { formats: { binary: 1 }, localFileSystem: {} } }
  const fs = { readFileSync: (p: string) => { if (!(p in files)) throw new Error('Route not found'); const v = files[p]; return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) } }
  const allowed: any = { photoshop: ps, uxp, fs }
  const ctx = vm.createContext({ // no TextEncoder/TextDecoder in Photoshop's script runtime
    require: (m: string) => { if (!(m in allowed)) throw new Error('Module not found: ' + m); return allowed[m] }, console: { log() {}, error() {} }, Promise, Date, JSON, Math, Uint8Array, ArrayBuffer, Float32Array, Array, Object, Error, String, Number, Set, Map, RegExp })
  const finished: Promise<void> = vm.runInContext(`(async () => {\n${code}\n})()`, ctx)
  return { finished, calls, xmp: () => xmp }
}
