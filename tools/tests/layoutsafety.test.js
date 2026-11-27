// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Layout data for Edit Subject Placement with ARBITRARY templates — the real
// render.readPlacementGeometry → planPages → describePage → red-frame detection,
// on synthetic in-memory documents (no hard-coded template sizes or names):
//   unseen sizes / variants / page counts, two pages with the same layout id and
//   different red frames, a page without a red frame, a footer variant, a template
//   modified after the INDD was generated, a different template, a changed image
//   frame, a product that uses only some template pages. Plus the editor's
//   Current layout dropdown built from that geometry.
const path = require("path"), Module = require("module");
const P = path.resolve(__dirname, "../../plugin/js");
let f = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;
class TextFrame { constructor(n, b) { this.name = n; this.geometricBounds = b; this.itemLayer = { name: "text" }; } }
class Rectangle { constructor(n, b) { this.name = n; this.geometricBounds = b; this.itemLayer = { name: "image" }; } }
const page = (w, h, items) => ({ bounds: [0, 0, h, w], name: "1", label: "", allPageItems: items });
const std = (w, h, top, zone, footer, frame) => [new Rectangle("<<MainImage>>", frame || (footer ? [0, 0, h - 140, w] : [0, 0, h, w])),
    new TextFrame("<<Headline>>", top ? [40, 40, 200, w - 40] : [h - 200, 40, h - 40, w - 40])]
    .concat(zone ? [new Rectangle("<<SubjectZone>>", zone)] : []).concat(footer ? [new TextFrame("<<Footer>>", [h - 120, 40, h - 20, w - 40])] : []);
const docOf = (pages) => ({ pages: { length: pages.length, item: (i) => pages[i] }, viewPreferences: {}, close() {}, isValid: true });
const ACME = () => [page(900, 1600, std(900, 1600, true, [700, 150, 1450, 750])), page(1500, 500, std(1500, 500, false, null)),
    page(1000, 1000, std(1000, 1000, true, [400, 100, 950, 500])), page(1000, 1000, std(1000, 1000, true, [400, 500, 950, 900])), page(700, 700, std(700, 700, false, [80, 150, 500, 550], true))];
const DOCS = {
    "/t/ACME_PG_DataMerge.indd": () => docOf(ACME()),
    "/o/ACME_Felgen.indd": () => docOf([page(900, 1600, std(900, 1600, true)), page(1500, 500, std(1500, 500, false)), page(1000, 1000, std(1000, 1000, true)), page(1000, 1000, std(1000, 1000, true)), page(700, 700, std(700, 700, false, null, true))]),
    "/t2/ACME_PG_DataMerge.indd": () => docOf([page(900, 1600, std(900, 1600, true, [700, 150, 1450, 750])), page(1500, 600, std(1500, 600, false, null)),
        page(1000, 1000, std(1000, 1000, true, [100, 100, 600, 500])), page(1000, 1000, std(1000, 1000, true, [400, 500, 950, 900])), page(700, 700, std(700, 700, false, [80, 150, 500, 550], true))]),
    "/t/BETA_PG_DataMerge.indd": () => docOf([page(1080, 1350, std(1080, 1350, true, [500, 140, 1200, 940])), page(1920, 1080, std(1920, 1080, false, [150, 600, 800, 1320]))]),
    // product whose 1000x1000 image frame was made with an older template (frame inset)
    "/o/ACME_OldFrame.indd": () => docOf([page(1000, 1000, std(1000, 1000, true, null, false, [50, 50, 950, 950]))]),
    // product with only 2 of the template's pages (normal: not every page is generated for every product)
    "/o/ACME_Subset.indd": () => docOf([page(900, 1600, std(900, 1600, true)), page(700, 700, std(700, 700, false, null, true))]),
    // template with a single 1000x1000 page; product has two of them
    "/t3/ACME_PG_DataMerge.indd": () => docOf([page(1000, 1000, std(1000, 1000, true, [400, 100, 950, 500]))]),
    "/o/ACME_TwoSquares.indd": () => docOf([page(1000, 1000, std(1000, 1000, true)), page(1000, 1000, std(1000, 1000, true))]),
};
const MTIME = { "/t/ACME_PG_DataMerge.indd": 1000, "/o/ACME_Felgen.indd": 50000, "/t2/ACME_PG_DataMerge.indd": 90000 };
const o = Module._load;
Module._load = function (r) {
    if (r === "uxp") return { storage: { localFileSystem: { getEntryWithUrl: async (u) => { const p = String(u).replace(/^file:/, ""); if (!DOCS[p]) throw new Error("nf");
        return { nativePath: p, getMetadata: async () => ({ dateModified: new Date(MTIME[p] || 1000) }) }; } } }, shell: {} };
    if (r === "indesign") return { app: { open: (p) => { if (!DOCS[p]) throw new Error("no doc " + p); return DOCS[p](); } }, OpenOptions: { OPEN_COPY: "copy" }, SaveOptions: { NO: "no" }, MeasurementUnits: { POINTS: "pt" },
        FitOptions: { PROPORTIONALLY: "p", CONTENT_AWARE_FIT: "c", FILL_PROPORTIONALLY: "f", CENTER_CONTENT: "cc" } };
    return o.apply(this, arguments);
};
const render = require(P + "/render.js"), cap = require(P + "/capsule.js"), ed = require(P + "/capsuleeditor.js");
const zones = (g) => g.pages.map((p) => (p.zone ? J(p.zone.bounds) : "—"));
(async () => {
    // 1. template only: everything read from the document itself
    const g1 = await render.readPlacementGeometry("", "/t/ACME_PG_DataMerge.indd");
    ok(g1.source === "template" && g1.pages.length === 5, "unseen template type ACME: 5 layouts read from the document (no code change)");
    ok(g1.pages.map((p) => p.layoutId).join() === "ACME/900x1600/up,ACME/1500x500/bottom,ACME/1000x1000/up,ACME/1000x1000/up,ACME/700x700/footer".toLowerCase(),
        "sizes from page bounds, variant from headline position / footer frame: " + g1.pages.map((p) => p.layoutId).join(" "));
    ok(zones(g1).join(" ") === "[700,150,1450,750] — [400,100,950,500] [400,500,950,900] [80,150,500,550]", "red frames per page — none on the banner, OWN frame on each 1000x1000 page");
    ok(g1.mismatches.length === 0 && g1.templateNewer === false, "template only → nothing to compare");

    // 2. product + its template: red frame of the CORRESPONDING page (k-th ↔ k-th)
    const g2 = await render.readPlacementGeometry("/o/ACME_Felgen.indd", "/t/ACME_PG_DataMerge.indd");
    ok(g2.source === "product" && zones(g2).join(" ") === zones(g1).join(" "), "product INDD: page 4 keeps ITS red frame (was page 3's before the fix)");
    ok(g2.pages.map((p) => p.templatePage).join() === "1,2,3,4,5" && g2.mismatches.length === 0 && g2.templateNewer === false, "product pages ↔ template pages 1–5, no mismatch, template not newer");

    // 3. template modified after Generate (page 2 resized, page 3 red frame moved, file saved later)
    const g3 = await render.readPlacementGeometry("/o/ACME_Felgen.indd", "/t2/ACME_PG_DataMerge.indd");
    ok(g3.mismatches.map((m) => m.page + ":" + m.reasons[0]).join(" | ") === "2:this layout is not in the current template", "resized layout → reported for page 2 (not silently dropped)");
    ok(g3.templateNewer === true && g3.templateName === "ACME_PG_DataMerge.indd", "template saved after the INDD was generated → reported (covers a moved red frame, which the INDD itself can't show)");

    // 4. a different template (all layouts unknown to it)
    const g4 = await render.readPlacementGeometry("/o/ACME_Felgen.indd", "/t/BETA_PG_DataMerge.indd");
    ok(g4.mismatches.length === 5 && g4.mismatches.every((m) => /not in the current template/.test(m.reasons[0])) && g4.pages.every((p) => !p.zone),
        "different template → every page reported, no red frame borrowed from it");

    // 5. image frame changed / fewer pages of a layout / product uses only some pages
    const g5 = await render.readPlacementGeometry("/o/ACME_OldFrame.indd", "/t/ACME_PG_DataMerge.indd");
    ok(g5.mismatches.length === 1 && /image frame differs/.test(g5.mismatches[0].reasons[0]), "image frame different from the template's → reported");
    const g6 = await render.readPlacementGeometry("/o/ACME_TwoSquares.indd", "/t3/ACME_PG_DataMerge.indd");
    ok(g6.mismatches.map((m) => m.page).join() === "2" && /only 1 page with this layout/.test(g6.mismatches[0].reasons[0]) && !g6.pages[1].zone && !!g6.pages[0].zone,
        "2 pages of a layout in the INDD, 1 in the template → the 2nd is reported, no red frame borrowed");
    const g7 = await render.readPlacementGeometry("/o/ACME_Subset.indd", "/t/ACME_PG_DataMerge.indd");
    ok(g7.mismatches.length === 0 && g7.pages.map((p) => p.templatePage).join() === "1,5", "product with only some template pages → matched by layout (pages 1, 5), nothing reported");

    // 6. pure matcher on its own
    const pp = [{ page: 1, layoutId: "x/1/up", pageBounds: [0, 0, 100, 100], frameBounds: [0, 0, 100, 100] }, { page: 2, layoutId: "x/1/up", pageBounds: [0, 200, 100, 300], frameBounds: [0, 200, 100, 300] }];
    const tp = [{ page: 7, layoutId: "x/1/up", pageBounds: [0, 0, 100, 100], frameBounds: [0, 0, 100, 100], zone: { bounds: [1, 1, 2, 2] } }, { page: 9, layoutId: "x/1/up", pageBounds: [500, 0, 600, 100], frameBounds: [500, 0, 600, 100], zone: { bounds: [3, 3, 4, 4] } }];
    const m = render.matchProductToTemplate(pp, tp);
    ok(m.mismatches.length === 0 && pp[0].zone.bounds[0] === 1 && pp[1].zone.bounds[0] === 3 && pp[1].templatePage === 9, "matcher: occurrence order + page-relative frame comparison (pages at different spread positions)");

    // 7. the editor's Current layout dropdown from arbitrary geometry (as index.js editSubjectRow builds it)
    const all = []; const mk = (tag) => { const n = { tagName: tag, children: [], style: {}, attrs: {}, listeners: {}, className: "", textContent: "", value: "",
        classList: { add(c) { n.className += " " + c; }, remove() {} }, appendChild(c) { n.children.push(c); c.parent = n; if (c.tagName === "option" && (c.attrs.selected || n.value === "")) n.value = c.attrs.value; return c; },
        setAttribute(k, v) { n.attrs[k] = v; }, addEventListener(t, fn) { (n.listeners[t] = n.listeners[t] || []).push(fn); }, fire(t, e) { for (const fn of n.listeners[t] || []) fn(e || {}); },
        getBoundingClientRect() { return { left: 0, top: 0 }; }, remove() {}, set innerHTML(v) { n.children = []; }, get innerHTML() { return ""; }, close() { n.fire("close"); }, showModal() {} }; all.push(n); return n; };
    global.document = { createElement: mk, body: mk("body") }; global.window = {};
    const FP = { size: 1, modified: 1 };
    const subject = cap.subjectFromEntry(cap.importDetection({ items: {} }, "/p.png", { boundingBox: { x: 0.25, y: 0.4, width: 0.45, height: 0.3 }, focalPoint: { x: 0.47, y: 0.55 } }, { fingerprint: FP }).entry, FP);
    const layouts = g2.pages.map((pg) => ({ layoutId: pg.layoutId, page: pg.page, label: `${pg.layout.size} ${pg.layout.position} (page ${pg.page})` }));
    const auto = { boundingBox: { x: 0.25, y: 0.4, width: 0.45, height: 0.3 }, focalPoint: { x: 0.47, y: 0.55 } };
    const p = ed.showCapsuleEditor({ title: "t", imagePath: "/p.png", pixelSize: { width: 3000, height: 2000 }, auto, current: auto, layouts, currentLayoutId: layouts[0].layoutId,
        preview: (v) => g2.pages.map((pg) => Object.assign({ layoutId: pg.layoutId, page: pg.page }, render.previewPlacementForPage(pg, subject, { width: 3000, height: 2000 }, true))),
        geometryCheck: { source: g2.source, mismatches: g2.mismatches, templateNewer: g2.templateNewer, templateName: g2.templateName } });
    await new Promise((r) => setTimeout(r, 20));
    const sel = all.find((n) => n.tagName === "select");
    ok(sel.children.map((x) => x.textContent).join(" | ") === "900x1600 up (page 1) | 1500x500 bottom (page 2) | 1000x1000 up (page 3) | 1000x1000 up (page 4) | 700x700 footer (page 5)",
        "Current layout dropdown: every page of the new template, new sizes included");
    const zoneBox = all.find((n) => n.className === "ce-zone-box");
    sel.value = "acme/1500x500/bottom#2"; sel.fire("change");
    ok(zoneBox.style.display === "none", "layout without a red frame → no red overlay");
    sel.value = "acme/1000x1000/up#4"; sel.fire("change");
    ok(zoneBox.style.display === "", "layout with a red frame → red overlay from that page's geometry");
    ok(!all.some((n) => /ce-banner/.test(n.className)), "matching INDD + template → no warning banner");
    all.find((n) => n.tagName === "button" && n.textContent === "Cancel").fire("click");
    ok((await p) === null, "Cancel → nothing saved");
    console.log(f ? `${f} FAIL` : "all passed");
    process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
