// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Auto Text Color — a READABLE original WHITE template colour is preserved on a
// dark background: recorded at Generate, kept by the shared choice for headline
// AND subline, never replaced by black, and still the label's template colour
// on the next run (e.g. after Extend). Uses textcolor.js's real sampling on a
// synthetic rendered page (RGBA) — the same path as autoTextColorForDocument.
const PLUGIN_JS = require("path").resolve(__dirname, "../../plugin/js");
const Module = require("module");
const uxp = { storage: { types: {}, formats: {}, localFileSystem: { getEntryWithUrl: async () => { throw new Error("no file access"); } } } };
const o = Module._load; Module._load = function (r) { return r === "uxp" ? uxp : o.apply(this, arguments); };
const render = require(PLUGIN_JS + "/render.js");
const tc = require(PLUGIN_JS + "/textcolor.js");
let f = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const WHITE = [255, 255, 255], BLACK = [0, 0, 0];
const SW = [{ id: "w", name: "White RGB", rgb: WHITE }, { id: "b", name: "Audi Black RGB", rgb: BLACK }];
// synthetic rendered page behind the text: 400×300, rows < 150 = `top` grey, below = `bottom` grey (+ a little noise)
function page(top, bottom) {
    const w = 400, h = 300, data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const g = Math.max(0, Math.min(255, (y < 150 ? top : bottom) + ((x * 7 + y * 13) % 9) - 4)), i = (y * w + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = g; data[i + 3] = 255;
    }
    return { width: w, height: h, data };
}
const HEADLINE_BOX = [{ x: 20, y: 30, width: 360, height: 40 }];   // big headline, 1 line
const SUBLINE_BOX = [{ x: 20, y: 90, width: 300, height: 18 }];    // small subline
const measure = (img, sublinePt) => [
    { role: "headline", pi: 0, zones: tc.sampleZones(img, HEADLINE_BOX), threshold: tc.readabilityThreshold(48, "apca") },
    { role: "subline", pi: 1, zones: tc.sampleZones(img, SUBLINE_BOX), threshold: tc.readabilityThreshold(sublinePt || 14, "apca") }];

// 1. Generate: the template's white (Paper) is recorded on the fresh template copy
class TextFrame {
    constructor(paras) { this.name = "<<Headline>>"; this.labels = {}; this.parentStory = { paragraphs: { length: paras.length, item: (i) => paras[i] } }; }
    insertLabel(k, v) { this.labels[k] = v; } extractLabel(k) { return this.labels[k] || ""; }
}
const frame = new TextFrame([{ contents: "<<HEADLINE>>", rgb: WHITE }, { contents: "<<SUBLINE>>", rgb: WHITE }]);
render.recordTemplateColors({ pages: { length: 1, item: () => ({ allPageItems: [frame] }) } }, "SERVICE_PG_DataMerge.indd", (p) => ({ rgb: p.rgb }));
const label = JSON.parse(frame.extractLabel("posterBatch.textColor"));
ok(same(label.template, { headline: WHITE, subline: WHITE }) && label.templateSource.headline === "template", "Generate records the template's white for headline and subline");

// 2. dark background (dark grey ~ 35): white is readable on both lines → kept, both lines white
const dark = measure(page(35, 35));
const resolved = render.resolveTemplateColors(label, ["headline", "subline"]);
const pick = render.planSharedTextColor(tc, dark, [], SW, "apca", resolved.template);
ok(pick.swatch.id === "w" && pick.entries.length === 2 && pick.entries.every((e) => e.swatchId === "w"), "dark background: WHITE applied to headline AND subline");
ok(pick.entries.every((e) => e.readable === true && e.score >= e.threshold),
    `…readable on both (headline Lc ${pick.entries[0].score} ≥ ${pick.entries[0].threshold}, subline Lc ${pick.entries[1].score} ≥ ${pick.entries[1].threshold})`);
ok(render.textColorWarnings([{ layout: "p", roles: pick.entries }]).length === 0, "…no Review warning");
ok(pick.entries[0].ranking[0].startsWith("White RGB"), "…black is not chosen over the readable white");

// 3. the label keeps the original white on the next run (e.g. Extend → re-colouring)
const next = render.resolveTemplateColors(Object.assign({}, label, { headline: { swatch: "w", name: "White RGB", score: pick.entries[0].score, readable: true } }), ["headline", "subline"]);
ok(same(next.template, { headline: WHITE, subline: WHITE }) && next.source.headline === "template", "next run: the label's template colour is still the original white");

// 4. dark headline area, mid-dark subline area: white still readable on both → still white (not switched)
const mixed = render.planSharedTextColor(tc, measure(page(25, 95)), [], SW, "apca", resolved.template);
ok(mixed.swatch.id === "w" && mixed.entries.every((e) => e.readable), "dark headline + mid-dark subline: white kept on both lines");

// 5. a mid-tone where black scores higher but white is STILL readable (large subline, 36 pt → Lc 45): the template white is preferred (kept)
const mid = measure(page(172, 172), 36);
const best = tc.chooseTextColorForRoles(mid, SW, { method: "apca" });
const kept = render.planSharedTextColor(tc, mid, [], SW, "apca", resolved.template);
ok(best.swatch.id === "b" && kept.swatch.id === "w" && kept.entries[0].keptTemplate === true && kept.entries.every((e) => e.readable),
    "mid-tone where black would score higher: readable template white is KEPT (keptTemplate), both lines");

// 6. contrast check: without a known template colour the same mid-tone page gets black (no guessing)
const unknown = render.planSharedTextColor(tc, mid, [], SW, "apca", render.resolveTemplateColors(null, ["headline", "subline"]).template);
ok(unknown.swatch.id === "b", "same page, template colour unknown (legacy INDD): best-scoring black — white is not assumed");

console.log(f ? `${f} FAIL` : "all passed");
process.exit(f ? 1 : 0);
