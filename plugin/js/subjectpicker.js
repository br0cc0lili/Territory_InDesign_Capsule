// subjectpicker.js — PHOTO PREVIEW for the Capsule Editor (capsuleeditor.js).
//
// photoDataUrl(imagePath) → { url: "data:…" | "", size, reason } — the product photo as
// a data: URL for the editor window, with its pixel size (imageextension.js header).
// (The "Choose Subject" object-picker window that used to live here was removed with
// the backend API detection; the file name is kept for the editor's loader.)

/* global require */

const PICKER = {
    maxPreviewBytes: 15 * 1024 * 1024,
};

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// Uint8Array / ArrayBuffer → base64 (UXP has no reliable btoa for binary).
function toBase64(data) {
    const b = data instanceof Uint8Array ? data : new Uint8Array(data);
    const parts = [];
    let chunk = "";
    for (let i = 0; i < b.length; i += 3) {
        const n = (b[i] << 16) | ((i + 1 < b.length ? b[i + 1] : 0) << 8) | (i + 2 < b.length ? b[i + 2] : 0);
        chunk += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] +
            (i + 1 < b.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < b.length ? B64[n & 63] : "=");
        if (chunk.length >= 32768) { parts.push(chunk); chunk = ""; }
    }
    parts.push(chunk);
    return parts.join("");
}

async function photoDataUrl(imagePath) {
    const storage = require("uxp").storage;
    const entry = await storage.localFileSystem.getEntryWithUrl("file:" + imagePath);
    const bytes = new Uint8Array(await entry.read({ format: storage.formats.binary }));
    let size = null;
    try {
        let ext = null;
        for (const p of ["./imageextension.js", "./js/imageextension.js"]) {
            try { ext = require(p); if (ext && ext.parseImageHeader) break; } catch (e) {}
        }
        if (ext && ext.parseImageHeader) size = ext.parseImageHeader(bytes.length > 262144 ? bytes.subarray(0, 262144) : bytes);
    } catch (e) {}
    // A very large file would make a huge data: URL — show the boxes only.
    if (bytes.length > PICKER.maxPreviewBytes) return { url: "", size, reason: "photo too large to preview — the boxes are to scale" };
    const type = /\.png$/i.test(imagePath) ? "image/png" : "image/jpeg";
    return { url: `data:${type};base64,${toBase64(bytes)}`, size };
}

module.exports = { PICKER, toBase64, photoDataUrl };
