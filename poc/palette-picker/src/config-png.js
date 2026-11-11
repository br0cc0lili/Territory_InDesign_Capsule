// Config PNG for the Photoshop action V2 "Assets" port — the same format as
// make-config-png.mjs (verified in Workflow Builder): JSON in an uncompressed
// iTXt chunk "territory-color-detection" right after IHDR. Pure byte assembly,
// so it runs in the browser (PNG pixels from a canvas) and in Node tests.
const { utf8Encode } = require('../../photoshop-action-v2/src/payload.js')
const { CONFIG_CHUNK } = require('../../photoshop-action-v2/src/config-input.js')

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }

function iTXtChunk(key, text) {
  const k = Array.from(key, (ch) => ch.charCodeAt(0))
  const t = utf8Encode(text)
  const data = new Uint8Array(k.length + 5 + t.length)
  data.set(k, 0) // keyword, NUL, compression flag 0, method 0, empty language, empty translated keyword
  data.set(t, k.length + 5)
  const chunk = new Uint8Array(12 + data.length)
  const dv = new DataView(chunk.buffer)
  dv.setUint32(0, data.length)
  chunk.set([0x69, 0x54, 0x58, 0x74], 4) // "iTXt"
  chunk.set(data, 8)
  dv.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)))
  return chunk
}

// pngBytes: any valid PNG (IHDR first) → same PNG with the config chunk after IHDR
function withConfigChunk(pngBytes, configJson) {
  const png = new Uint8Array(pngBytes)
  if (png[0] !== 0x89 || png[1] !== 0x50 || String.fromCharCode(png[12], png[13], png[14], png[15]) !== 'IHDR') throw new Error('not a PNG with IHDR first')
  const ihdrEnd = 8 + 12 + new DataView(png.buffer, png.byteOffset).getUint32(8)
  const chunk = iTXtChunk(CONFIG_CHUNK, JSON.stringify(JSON.parse(configJson)))
  const out = new Uint8Array(png.length + chunk.length)
  out.set(png.subarray(0, ihdrEnd), 0)
  out.set(chunk, ihdrEnd)
  out.set(png.subarray(ihdrEnd), ihdrEnd + chunk.length)
  return out
}

module.exports = { crc32, iTXtChunk, withConfigChunk }
