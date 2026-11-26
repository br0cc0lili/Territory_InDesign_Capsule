// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Auto Text Color —
//  A. strict shared colour: Headline and Subline ALWAYS get the same colour
//     (no fallback to different colours; unreadable → best shared + Review;
//     unmeasured line → same colour, logged)
//  B. legacy INDDs: the original template colour comes from the label only
//     (recorded at Generate from the fresh template copy). No label / partial
//     label / a selected template that merely matches → UNKNOWN with the
//     reason, never guessed; a known colour is never overwritten.
const fs = require("fs");
const PLUGIN_JS = require("path").resolve(__dirname, "../../plugin/js");
const Module = require("module");
const uxp = { storage: { types: {}, formats: {}, localFileSystem: { getEntryWithUrl: async () => { throw new Error("no file access in this test"); } } } };
const o = Module._load; Module._load = function (r) { return r === "uxp" ? uxp : o.apply(this, arguments); };
const render = require(PLUGIN_JS + "/render.js");
const tc = require(PLUGIN_JS + "/textcolor.js");
const src = fs.readFileSync(PLUGIN_JS + "/render.js", "utf8");
let f = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fnBody = (name) => { const i = src.indexOf(name); return src.slice(i, src.indexOf("\n}\n", i)); };

const WHITE = [255, 255, 255], BLACK = [0, 0, 0], RED = [187, 10, 48];
const SW = [{ id: "w", name: "White RGB", rgb: WHITE }, { id: "b", name: "Audi Black RGB", rgb: BLACK }];
const flat = (g) => [{ lum: Array(50).fill(Math.pow(g / 255, 2.2)), ys: Array(50).fill(tc.apcaY(g, g, g)) }]; // flat grey background
const ROLES = ["headline", "subline"];

// ================= A. strict shared colour =================
const cfg = render.TEXT_COLOR_CONFIG;
try { cfg.sharedFallback = "separate"; cfg.sameColorForRoles = false; } catch (e) {}
ok(cfg.sharedFallback === "none" && cfg.sameColorForRoles === true && Object.isFrozen(cfg), "TEXT_COLOR_CONFIG fixed: sameColorForRoles true, sharedFallback \"none\" (cannot be changed)");
ok(!/chooseTextColorByZones\(/.test(src) && !/separate/i.test(fnBody("async function autoTextColorForDocument")),
    "render.js has no per-role colour choice left (no chooseTextColorByZones call, no 'separate' path)");

// headline on a dark area, subline (small, Lc 75) on a light one: no colour passes both
const hard = [{ role: "headline", pi: 0, zones: flat(90), threshold: 45 }, { role: "subline", pi: 1, zones: flat(200), threshold: 75 }];
const base = tc.chooseTextColorForRoles(hard, SW, { method: "apca", preferred: [WHITE, WHITE] });
for (const fb of ["separate", "template-headline"]) {
    const r = tc.chooseTextColorForRoles(hard, SW, { method: "apca", preferred: [WHITE, WHITE], fallback: fb });
    ok(r.swatch === base.swatch && r.fallback === undefined, `textcolor.js ignores a '${fb}' fallback option — same shared result`);
}
const p1 = render.planSharedTextColor(tc, hard, [], SW, "apca", { headline: WHITE, subline: WHITE });
ok(p1.swatch && p1.entries.length === 2 && p1.entries.every((e) => e.swatchId === p1.swatch.id && e.shared), "no colour passes both thresholds → ONE colour for headline AND subline");
ok(p1.swatch.id === base.ranking[0].swatch.id, `…the best shared colour (best margin: ${p1.swatch.name})`);
const res1 = [{ layout: "danis_up 1200x1200", roles: p1.entries }];
const w1 = render.textColorWarnings(res1);
ok(w1.length >= 1 && w1.every((w) => /low text contrast/.test(w)) && render.summarizeTextColors(res1).lowContrast >= 1, "…and a Review warning (low text contrast)");

// one line can't be measured
const p2 = render.planSharedTextColor(tc, [{ role: "headline", pi: 0, zones: flat(40), threshold: 45 }], [{ role: "subline", pi: 2, error: "no visible text lines" }], SW, "apca", {});
ok(p2.entries.map((e) => e.role).join() === "headline,subline" && p2.entries.every((e) => e.swatchId === p2.swatch.id),
    "subline not measurable → it still gets the SAME colour as the headline");
ok(p2.entries[1].readable === null && p2.entries[1].notMeasured === "no visible text lines", "…readability recorded as not measured");
const res2 = [{ layout: "p", roles: p2.entries }];
ok(render.textColorWarnings(res2).length === 0 && render.summarizeTextColors(res2).lowContrast === 0, "…not reported as low contrast");
ok(/subline White RGB \[same colour for headline \+ subline\] \(readability not measured: no visible text lines\)/.test(render.textColorLogLine(res2[0])), "…the limitation is logged");

// nothing measurable → no colour applied at all (both unchanged) + Review
const p3 = render.planSharedTextColor(tc, [], [{ role: "headline", pi: 0, error: "no visible text lines" }, { role: "subline", pi: 1, error: "no visible text lines" }], SW, "apca", {});
ok(p3.swatch === null && p3.entries.every((e) => e.error && !e.swatch), "no line measurable → no colour applied to either line");
ok(/text colour not checked — headline: no visible text lines; subline: no visible text lines; colours unchanged/.test(render.textColorWarnings([{ layout: "p", roles: p3.entries }])[0] || ""),
    "…Review warning 'text colour not checked'");
// applying failed on one line after the other was coloured
const mixed = [{ layout: "p", roles: [Object.assign({}, p2.entries[0]), { role: "subline", error: "locked" }] }];
ok(/headline and subline may not have the same colour — White RGB could not be applied to subline: locked/.test(render.textColorWarnings(mixed).join("\n")),
    "colour couldn't be applied to one line → Review warning (colours may differ)");

// ================= B. legacy INDDs =================
// 1. no label at all — NOT assumed to be never coloured
ok(render.resolveTemplateColors.length === 2, "resolveTemplateColors takes only the label (+ roles): no current colour, no template file");
const none = render.resolveTemplateColors(null, ROLES);
ok(same(none.template, {}) && none.source.headline === "unknown" && none.source.subline === "unknown", "legacy INDD without a label: template colour UNKNOWN (current colour not used)");
ok(/^original template colour unknown — no text-colour label \(INDD from an earlier plugin version\): its current colour may already be automatic and its source template is not recorded$/.test(none.notes.headline),
    "…reason logged: " + none.notes.headline);

// 2. labels from earlier versions without a template colour
for (const [name, label] of [["v2 without template", { v: 2, headline: { swatch: "u1", name: "Audi Black RGB", score: 80, threshold: 45, readable: true } }], ["unversioned", { swatch: "u1", score: 7 }]]) {
    const r = render.resolveTemplateColors(label, ROLES);
    ok(same(r.template, {}) && /label from an earlier plugin version has no template colour, and its source template is not recorded/.test(r.notes.subline),
        `legacy label (${name}): unknown, reason logged`);
}

// 3. partial labels
const partial = render.resolveTemplateColors({ v: 2, template: { headline: WHITE }, templateSource: { headline: "template" } }, ROLES);
ok(same(partial.template, { headline: WHITE }) && partial.source.headline === "template" && /not recorded for this line when the INDD was created/.test(partial.notes.subline),
    "partial label: known headline kept, subline unknown with the reason");
const grad = render.resolveTemplateColors({ v: 2, template: { headline: WHITE }, templateNotes: { subline: "gradient fill" } }, ROLES);
ok(/^original template colour unknown — not readable in the template \(gradient fill\)$/.test(grad.notes.subline), "template line unreadable at Generate (gradient) → unknown, reason kept");
const again = render.resolveTemplateColors({ v: 2, templateNotes: grad.notes }, ROLES);
ok(again.notes.subline === grad.notes.subline, "an unknown reason written by an earlier run is repeated as is (not nested)");
const offPage = render.resolveTemplateColors({ v: 2, template: { headline: WHITE, subline: RED } }, ["headline"]);
ok(same(offPage.template, { headline: WHITE, subline: RED }), "known colour of a line not on the page now (subline emptied) is kept — never dropped from the label");
const bad = render.resolveTemplateColors({ v: 2, template: { headline: "white", subline: [1, 2] } }, ROLES);
ok(same(bad.template, {}) && bad.source.headline === "unknown", "malformed template values in a label → unknown, not used");

// 4. a known colour is never overwritten
const known = { v: 2, method: "apca", template: { headline: WHITE, subline: WHITE }, templateSource: { headline: "template", subline: "template" },
    headline: { swatch: "b", name: "Audi Black RGB", score: 80, threshold: 45, readable: true } };
const k = render.resolveTemplateColors(known, ROLES);
ok(same(k.template, { headline: WHITE, subline: WHITE }) && same(k.notes, {}), "label with template colours: kept (the applied black never replaces the template white)");

// 5. mismatched / unverifiable template: a selected template that merely matches the layout is NOT used
ok(!/openTemplateCopy|app\.open|templatePaths/.test(fnBody("async function autoTextColorForDocument")) && render.recoverTemplateColors === undefined,
    "colouring never opens or consults a template file (no recovery from the panel's template)");
// scene: white and black both readable; the designer's template was white, but a legacy INDD can't prove it
const scene = [{ role: "headline", pi: 0, zones: flat(170), threshold: 45 }, { role: "subline", pi: 1, zones: flat(170), threshold: 45 }];
const withProvenance = render.planSharedTextColor(tc, scene, [], SW, "apca", render.resolveTemplateColors({ v: 2, template: { headline: WHITE, subline: WHITE } }, ROLES).template);
const legacy = render.planSharedTextColor(tc, scene, [], SW, "apca", render.resolveTemplateColors(null, ROLES).template);
ok(withProvenance.swatch.id === "w" && withProvenance.entries[0].keptTemplate === true, "recorded template white (provenance known) → white kept while readable");
ok(legacy.swatch.id === "b" && !legacy.entries[0].keptTemplate, "legacy INDD, same page, matching white template selected → NOT used: best-scoring shared colour (black)");

// 6. Generate records the template colours on the fresh template copy
class TextFrame {
    constructor(paras, label) { this.name = "<<Headline>>"; this.labels = { "posterBatch.textColor": label ? JSON.stringify(label) : "" };
        this.parentStory = { paragraphs: { length: paras.length, item: (i) => paras[i] } }; }
    insertLabel(k, v) { this.labels[k] = v; }
    extractLabel(k) { return this.labels[k] || ""; }
}
const para = (text, rgb, note) => ({ contents: text, rgb, note });
const read = (p) => p.rgb ? { rgb: p.rgb } : { rgb: null, note: p.note || "fill None" };
const fr = [
    new TextFrame([para("<<HEADLINE>>", WHITE), para("", null), para("<<SUBLINE>>", RED)]),
    new TextFrame([para("<<HEADLINE>>", null, "gradient fill"), para("<<SUBLINE>>", BLACK)]),
    new TextFrame([para("<<HEADLINE>>", WHITE), para("<<SUBLINE>>", WHITE)], { v: 2, template: { headline: RED }, templateSource: { headline: "template" }, templateFile: "Old.indd",
        headline: { swatch: "b", name: "Audi Black RGB", score: 20, threshold: 45, readable: false } }),
];
const doc = { pages: { length: 4, item: (i) => ({ allPageItems: i < 3 ? [fr[i]] : [{ name: "<<MainImage>>" }] }) } };
ok(render.recordTemplateColors(doc, "Service_DataMerge.indd", read) === 3, "Generate: template colours recorded on every headline frame (page without one skipped)");
const L = (i) => JSON.parse(fr[i].extractLabel("posterBatch.textColor"));
ok(same(L(0).template, { headline: WHITE, subline: RED }) && same(L(0).templateSource, { headline: "template", subline: "template" }) && L(0).templateFile === "Service_DataMerge.indd",
    "fresh copy: headline white, subline red (empty paragraph skipped), source 'template', template file named");
ok(same(L(1).template, { subline: BLACK }) && L(1).templateNotes.headline === "gradient fill", "unreadable template line → no colour, reason recorded");
ok(same(L(2).template, { headline: RED, subline: WHITE }) && L(2).headline === undefined && L(2).templateFile === "Service_DataMerge.indd",
    "label inherited from the template: known headline NOT overwritten, subline added, old per-line results dropped");
ok(render.lowContrastWarnings(L(0)).length === 0, "a recorded-only label raises no Review warning");
const afterGen = render.resolveTemplateColors(L(0), ROLES);
ok(same(afterGen.template, { headline: WHITE, subline: RED }) && afterGen.source.headline === "template", "Extend later: colours come from the label recorded at Generate");
ok(render.recordTemplateColors({ pages: { length: 1, item: () => { throw new Error("gone"); } } }, "x", read) === 0, "recordTemplateColors never throws");
const genBody = fnBody("async function generateIndds");
ok(genBody.indexOf("recordTemplateColors(doc") > genBody.indexOf("openTemplateCopy(t.path)") && genBody.indexOf("recordTemplateColors(doc") < genBody.indexOf("populateDocument(doc"),
    "Generate records them right after opening the template copy, BEFORE populateDocument (no text replaced or coloured yet)");

console.log(f ? `${f} FAIL` : "all passed");
process.exit(f ? 1 : 0);
