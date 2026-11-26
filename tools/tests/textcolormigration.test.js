// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Auto Text Color — backward compatibility with INDDs generated earlier:
// the designer's ORIGINAL template colour is never confused with a colour an
// earlier run applied, a known template colour is never overwritten, and an
// unrecoverable one is UNKNOWN with the reason (no preference) instead of
// being guessed from the current text colour.
const PLUGIN_JS = require("path").resolve(__dirname, "../../plugin/js");
const Module = require("module");
const files = new Set(["/T/Service_DataMerge.indd"]);
const uxp = { storage: { types: { file: "file", folder: "folder" }, formats: { utf8: "utf8" }, localFileSystem: {
    getEntryWithUrl: async (url) => { const p = String(url).replace(/^file:/, ""); if (files.has(p)) return { nativePath: p }; throw new Error("not found"); },
} } };
const o = Module._load; Module._load = function (r) { return r === "uxp" ? uxp : o.apply(this, arguments); };
const render = require(PLUGIN_JS + "/render.js");
const tc = require(PLUGIN_JS + "/textcolor.js");
let f = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const WHITE = [255, 255, 255], BLACK = [0, 0, 0], RED = [187, 10, 48];
const ROLES = ["headline", "subline"];
// What the text looks like NOW — in a re-opened INDD this may be a colour applied by an earlier run.
const current = (map) => (role) => map[role] ? { rgb: map[role] } : { rgb: null, note: "fill None" };
let calls = 0;
const counting = (map) => (role) => { calls++; return current(map)(role); };

// ---------- 1. labels written by earlier plugin versions (no template colour) ----------
// a) the label the current dev branches write (v2, no template / templateSource)
const legacyV2 = { v: 2, headline: { swatch: "u1", name: "Audi Black RGB", score: 80, threshold: 45, readable: true },
    subline: { swatch: "u1", name: "Audi Black RGB", score: 78, threshold: 75, readable: true } };
// b) an even older label (no version)
const legacyV1 = { swatch: "u1", score: 7 };
for (const [name, label] of [["v2 without template", legacyV2], ["unversioned", legacyV1]]) {
    calls = 0;
    const r = render.resolveTemplateColors(label, ROLES, counting({ headline: BLACK, subline: BLACK }), null);
    ok(same(r.template, {}) && calls === 0, `legacy label (${name}): the CURRENT text colour (black, applied by an earlier run) is NOT taken as the template colour`);
    ok(r.source.headline === "unknown" && r.source.subline === "unknown", `legacy label (${name}): template colour marked unknown`);
    ok(/original template colour unknown — coloured by an earlier plugin version \(no template colour in the label\); template lookup: template not available/.test(r.notes.headline),
        `legacy label (${name}): reason logged — ${r.notes.headline}`);
}
// c) the label from the PR's first version (template recorded) → kept as is
const prLabel = { v: 2, method: "apca", template: { headline: WHITE, subline: WHITE }, headline: { swatch: "u1", name: "Audi Black RGB", score: 80, threshold: 45, readable: true } };
calls = 0;
const fromPr = render.resolveTemplateColors(prLabel, ROLES, counting({ headline: BLACK, subline: BLACK }), { headline: RED, subline: RED });
ok(same(fromPr.template, { headline: WHITE, subline: WHITE }) && calls === 0, "label WITH template colours: kept — never replaced by the current colour or the template file");
ok(fromPr.source.headline === "label" && same(fromPr.notes, {}), "…source 'label', no notes");

// ---------- 2. recovery from the corresponding template ----------
const rec = render.resolveTemplateColors(legacyV2, ROLES, current({ headline: BLACK, subline: BLACK }), { headline: WHITE, subline: RED, notes: {} });
ok(same(rec.template, { headline: WHITE, subline: RED }) && rec.source.headline === "template file" && rec.source.subline === "template file",
    "legacy label + template page found: original colours recovered from the template file");
const half = render.resolveTemplateColors(legacyV2, ROLES, current({}), { headline: WHITE, notes: { subline: "no such paragraph on the template page" } });
ok(same(half.template, { headline: WHITE }) && half.source.subline === "unknown" && /template lookup: no such paragraph on the template page/.test(half.notes.subline),
    "partly recoverable: headline recovered, subline unknown with the template's reason");
const recErr = render.resolveTemplateColors(legacyV2, ROLES, current({}), { error: "template file not found" });
ok(same(recErr.template, {}) && /template lookup: template file not found/.test(recErr.notes.headline), "template missing: unknown, reason = template file not found");
const notMapped = render.resolveTemplateColors(legacyV2, ROLES, current({}), { notes: { all: "layout not found in the template" } });
ok(/template lookup: layout not found in the template/.test(notMapped.notes.subline), "layout not in the template: unknown, reason given");
// a template colour that couldn't be read the first time (gradient) → recovered later, but never the current colour
const gradLabel = { v: 2, template: { headline: WHITE }, templateNotes: { subline: "gradient fill" } };
const grad = render.resolveTemplateColors(gradLabel, ROLES, current({ headline: BLACK, subline: BLACK }), { error: "template file not found" });
ok(same(grad.template, { headline: WHITE }) && /not readable when first coloured \(gradient fill\)/.test(grad.notes.subline),
    "role unreadable at first run: known headline kept, subline stays unknown (the earlier reason is repeated)");
// recovered colour is never applied over a known one
const keep = render.resolveTemplateColors({ v: 2, template: { headline: WHITE } }, ROLES, current({}), { headline: RED, subline: RED });
ok(same(keep.template, { headline: WHITE, subline: RED }) && keep.source.headline === "label" && keep.source.subline === "template file",
    "known headline NOT overwritten by the template file; only the missing subline is recovered");
// templateSource carried over between runs
const second = render.resolveTemplateColors({ v: 2, template: { headline: WHITE, subline: RED }, templateSource: { headline: "paragraph", subline: "template file" } }, ROLES, current({}), null);
ok(second.source.headline === "paragraph" && second.source.subline === "template file", "next run: source of each colour kept from the label");
// invalid values in a label are not trusted
const bad = render.resolveTemplateColors({ v: 2, template: { headline: "white", subline: [1, 2] } }, ROLES, current({}), null);
ok(same(bad.template, {}) && bad.source.headline === "unknown", "malformed template values in a label → unknown, not used");

// ---------- 3. INDDs coloured for the first time (no label) ----------
const fresh = render.resolveTemplateColors(null, ROLES, current({ headline: WHITE, subline: RED }), { headline: BLACK });
ok(same(fresh.template, { headline: WHITE, subline: RED }) && fresh.source.headline === "paragraph", "no label (never coloured): the paragraph colour IS the template colour; the template file is not used");
const freshNone = render.resolveTemplateColors(null, ROLES, current({ headline: WHITE }), null);
ok(freshNone.source.subline === "unknown" && /template colour not readable: fill None/.test(freshNone.notes.subline), "no label, unreadable fill: unknown with the reason");
const onlyHeadline = render.resolveTemplateColors(legacyV2, ["headline"], current({}), null);
ok(Object.keys(onlyHeadline.source).join() === "headline", "page with only a headline: only that role is resolved");

// ---------- 4. when the template file is opened ----------
ok(render.needsTemplateLookup(null, ROLES) === false, "never coloured → template file NOT opened");
ok(render.needsTemplateLookup(prLabel, ROLES) === false, "template colours known → template file NOT opened");
ok(render.needsTemplateLookup(legacyV2, ROLES) === true && render.needsTemplateLookup(legacyV1, ["headline"]) === true, "legacy label → template file opened (once per document)");
ok(render.needsTemplateLookup({ v: 2, template: { headline: WHITE } }, ["headline"]) === false && render.needsTemplateLookup({ v: 2, template: { headline: WHITE } }, ROLES) === true,
    "only roles present on the page count");

// ---------- 5. product page ↔ template page ----------
const L = (index, key, size, position) => ({ index, layout: { key, size, position } });
const tpl = [L(0, "service_up", "1200x1200", "up"), L(1, "service_bottom", "1080x1920", "bottom"), L(2, "service_up", "1200x1200", "up")];
const prod = [L(0, "service_bottom", "1080x1920", "bottom"), L(1, "service_up", "1200x1200", "up"), L(2, "service_up", "1200x1200", "up"), L(3, "service_up", "800x600", "up")];
const map = render.matchTemplatePages(prod, tpl);
ok(map.get(0) === 1 && map.get(1) === 0 && map.get(2) === 2 && !map.has(3), "pages matched by layout + occurrence (2nd 1200x1200 → 2nd), an unknown layout is not guessed");

// ---------- 6. reading the template (copy only, closed without saving) ----------
class TextFrame { constructor(paras) { this.name = "<<Headline>>"; this.parentStory = { paragraphs: { length: paras.length, item: (i) => paras[i] } }; } }
const para = (text, rgb) => ({ contents: text, rgb });
const tplDoc = { pages: { item: (i) => ({ allPageItems: [
    i === 0 ? new TextFrame([para("<<HEADLINE>>", WHITE), para("", null), para("<<SUBLINE>>", RED)]) :
    i === 1 ? new TextFrame([para("<<HEADLINE>>", BLACK)]) : { name: "x" }] }) } };
const io = (over) => Object.assign({ canOpenCopy: () => true, exists: async (p) => files.has(p), open: async () => { io.opened++; return tplDoc; },
    plan: () => ({ pages: tpl }), close: (d) => { io.closed.push(d); }, color: (p) => p.rgb ? { rgb: p.rgb } : { rgb: null, note: "fill None" } }, over || {});
io.opened = 0; io.closed = [];
(async () => {
    const r = await render.recoverTemplateColors("/T/Service_DataMerge.indd", "SERVICE", prod, io());
    ok(same(r.pages[1], { notes: {}, headline: WHITE, subline: RED }), "template page 1 (up): headline white, subline red (empty paragraph skipped)");
    ok(same(r.pages[0], { notes: { subline: "no such paragraph on the template page" }, headline: BLACK }), "template page 2 (bottom): headline only, subline reason");
    ok(same(r.pages[2].notes, { all: "no headline frame on the template page" }) && same(r.pages[3].notes, { all: "layout not found in the template" }), "no frame / unknown layout → reasons");
    ok(io.opened === 1 && io.closed.length === 1 && io.closed[0] === tplDoc, "the template copy is opened once and closed (without saving)");
    io.opened = 0; io.closed = [];
    const thrown = await render.recoverTemplateColors("/T/Service_DataMerge.indd", "SERVICE", prod, io({ plan: () => { throw new Error("boom"); } }));
    ok(/template could not be read: boom/.test(thrown.error) && io.closed.length === 1, "error while reading → reason, the copy is still closed");
    io.opened = 0;
    ok(/no template of this type/.test((await render.recoverTemplateColors(undefined, "SERVICE", prod, io())).error) && io.opened === 0, "no template path → nothing opened");
    ok(/template file not found/.test((await render.recoverTemplateColors("/T/missing.indd", "SERVICE", prod, io())).error) && io.opened === 0, "template file missing → nothing opened");
    ok(/can't open a template copy safely/.test((await render.recoverTemplateColors("/T/Service_DataMerge.indd", "SERVICE", prod, io({ canOpenCopy: () => false }))).error) && io.opened === 0,
        "no OPEN_COPY → the original template is never opened");

    // ---------- 7. both template colours preferred; opt-in fallback ----------
    const swatches = [{ id: "w", name: "White RGB", rgb: WHITE }, { id: "b", name: "Audi Black RGB", rgb: BLACK }, { id: "r", name: "Red RGB", rgb: RED }];
    ok(tc.matchingSwatch(swatches, [null, RED]).id === "r" && tc.matchingSwatch(swatches, [WHITE, RED]).id === "w" && tc.matchingSwatch(swatches, [null, undefined]) === null,
        "preferred colours as a list: unknown headline → subline's template colour; first match wins");
    // headline on a dark area (white readable), subline on a light area (white not readable): no shared colour is readable on both
    const zonesOf = (g) => [{ lum: Array(50).fill(Math.pow(g / 255, 2.2)), ys: Array(50).fill(tc.apcaY(g, g, g)) }]; // flat grey background
    const roles = [{ role: "headline", zones: zonesOf(90), threshold: 45 }, { role: "subline", zones: zonesOf(200), threshold: 75 }];
    const def = tc.chooseTextColorForRoles(roles, swatches.slice(0, 2), { method: "apca", preferred: [WHITE, WHITE] });
    const fb = tc.chooseTextColorForRoles(roles, swatches.slice(0, 2), { method: "apca", preferred: [WHITE, WHITE], fallback: "template-headline" });
    ok(def && !def.readable && fb && !fb.readable, "test page: no shared colour readable on headline + subline");
    ok(fb.swatch.id === "w" && fb.keptTemplate && fb.fallback === "template-headline" && fb.roles.find((x) => x.role === "headline").readable === true,
        "fallback 'template-headline': white template kept — readable on the headline (subline gets the warning)");
    ok(def.swatch.id === "b" && !def.keptTemplate && def.fallback === undefined, "default 'none' unchanged: best margin wins → black (team rule, as in the PR)");
    ok(render.TEXT_COLOR_CONFIG.sharedFallback === "none" && render.TEXT_COLOR_CONFIG.sameColorForRoles === true, "defaults unchanged: one shared colour, no fallback");
    const unknownPref = tc.chooseTextColorForRoles(roles, swatches.slice(0, 2), { method: "apca", preferred: [undefined, undefined] });
    ok(unknownPref && !unknownPref.keptTemplate && unknownPref.swatch.id === def.ranking[0].swatch.id, "unknown template colour → no preference, best-scoring colour");

    // ---------- 8. warnings: only a MEASURED low contrast ----------
    const results = [{ layout: "p", roles: [
        { role: "headline", swatch: "Audi Black RGB", score: 80, overall: 85, threshold: 45, readable: true, method: "apca", shared: true, ranking: ["Audi Black RGB margin 5"], templateSource: "unknown",
            templateNote: "original template colour unknown — coloured by an earlier plugin version (no template colour in the label); template lookup: template file not found" },
        { role: "subline", swatch: "Audi Black RGB", readable: null, method: "apca", shared: true, notMeasured: "no visible text lines", ranking: ["Audi Black RGB margin 5"], templateSource: "label" }] }];
    ok(render.textColorWarnings(results).length === 0 && render.summarizeTextColors(results).lowContrast === 0, "not-measured role (readable null) is NOT reported as low contrast");
    const line = render.textColorLogLine(results[0]);
    ok(/headline Audi Black RGB \[same colour for headline \+ subline\] \{original template colour unknown — coloured by an earlier plugin version .*template file not found\}/.test(line),
        "log line names the unknown template colour and why");
    ok(/subline Audi Black RGB \[same colour for headline \+ subline\] \(readability not measured: no visible text lines\)/.test(line), "log line: unmeasured role gets the shared colour, says not measured");
    const recLine = render.textColorLogLine({ layout: "p", roles: [{ role: "headline", swatch: "White RGB", score: 90, overall: 95, threshold: 45, readable: true, keptTemplate: true, method: "apca", ranking: ["White RGB 90"], templateSource: "template file" }] });
    ok(/White RGB \(template colour, readable\) \{template colour recovered from the template file\}/.test(recLine), "log line: recovered template colour is marked");
    ok(render.textColorWarnings([{ layout: "x", roles: [{ role: "headline", swatch: "W", score: 30, threshold: 45, readable: false, method: "apca" }] }]).length === 1, "measured low contrast still warns");

    console.log(f ? `${f} FAIL` : "all passed");
    process.exit(f ? 1 : 0);
})();
