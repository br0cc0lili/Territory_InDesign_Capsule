// Content digest of a PNG rendered by InDesign: IHDR (size, bit depth, colour
// type) + the compressed image data (IDAT). Ancillary chunks (time stamps,
// text, ICC, our own config chunk) are ignored, so the digest changes only when
// the rendered pixels change — page size, background image content, image
// placement/crop, Image Extension results, any other visible non-text item.
// (Same renderer + settings → same encoder output; verified across separate
// InDesign sessions on desktop, see e2e-local.mjs.) Not a security hash.
const { crc32 } = require('../../palette-picker/src/config-png.js')

function fnv1a(bytes, h) {
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}

function pngPixelDigest(pngBytes) {
  const b = pngBytes instanceof Uint8Array ? pngBytes : new Uint8Array(pngBytes)
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) throw new Error('not a PNG')
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let h = 0x811c9dc5
  const crcs = []
  let i = 8, idat = 0
  while (i + 12 <= b.length) {
    const len = dv.getUint32(i)
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
    if (type === 'IHDR' || type === 'IDAT') {
      const data = b.subarray(i + 8, i + 8 + len)
      h = fnv1a(data, h)
      crcs.push(dv.getUint32(i + 8 + len)) // the chunk's own CRC32 (type + data)
      if (type === 'IDAT') idat++
    }
    if (type === 'IEND') break
    i += 12 + len
  }
  if (!idat) throw new Error('PNG has no image data')
  const c = crc32(Uint8Array.from(crcs.flatMap((x) => [x >>> 24, (x >>> 16) & 255, (x >>> 8) & 255, x & 255])))
  return (h.toString(36) + c.toString(36)).slice(0, 14)
}

module.exports = { pngPixelDigest }
