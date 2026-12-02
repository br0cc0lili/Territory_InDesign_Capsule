// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Document ownership for Commit / Preview / Export / Extend All — the REAL
// render.exportFromIndds / extendProductImage on a fake InDesign that behaves
// like the UXP host: document.fullName is a Promise (the synchronous lookup
// can't see paths), app.open() of an already-open INDD returns THAT document,
// doc.exportFile() marks the exported document modified (confirmed in the host
// probe, 2026-11-30), OPEN_COPY opens a separate untitled document; close / save /
// exportFile / copies are recorded. Faults can be injected (copy open fails,
// "copy" comes back as the original, export fails). Plus INDD naming for two rows with the
// same product name, and Generate-only warnings carried into the checks.
// RENDER=<path> runs the same checks against another render.js (regression proof).
const path = require("path"), Module = require("module");
const P = path.resolve(__dirname, "../../plugin/js");
let f = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };

// ---------- fake InDesign (host-like) ----------
class TextFrame { constructor(n, b) { this.name = n; this.geometricBounds = b; this.itemLayer = { name: "text" }; this.overflows = false; } extractLabel() { return ""; } }
class Rectangle { constructor(n, b, g) { this.name = n; this.geometricBounds = b; this.itemLayer = { name: "image" }; this.allGraphics = g ? { length: 1, item: () => ({ itemLink: { name: "p.png", filePath: "/p/p.png" }, geometricBounds: b }) } : { length: 0, item: () => null }; } }
const goodPage = (i) => ({ bounds: [0, 0, 1000, 1000], name: String(i + 1), label: "", documentOffset: i,
    allPageItems: [new Rectangle("<<MainImage>>", [0, 0, 1000, 1000], true), new TextFrame("<<Headline>>", [40, 40, 200, 960])] });
const FILES = {}; // path → () => pages
const opened = [];
const log = { open: [], close: [], save: [], exportFile: [], copies: [] };
const quirks = { fullNamePromise: true, fullNameRejects: false, idsReadable: true, countReadable: true, copyFails: false, copyReturnsOriginal: false, exportFails: false, alias: {} };
let untitled = 0;
let nextId = 1;
class Doc {
    constructor(p, pages) { this.path = p; this._id = nextId++; this.name = p.split("/").pop(); this.modified = false; this.isValid = true;
        this.pages = { length: pages.length, item: (i) => pages[i] }; this.viewPreferences = { horizontalMeasurementUnits: "pt", verticalMeasurementUnits: "pt" }; }
    get id() { if (!quirks.idsReadable) throw new Error("id not readable"); return this._id; }
    get fullName() {
        if (this.copy) return Promise.reject(new Error("untitled document has no path"));
        if (quirks.fullNameRejects) return Promise.reject(new Error("no path"));
        return quirks.fullNamePromise ? Promise.resolve({ nativePath: this.path }) : { nativePath: this.path };
    }
    close(opt) { log.close.push({ path: this.path, opt }); const i = opened.indexOf(this); if (i >= 0) opened.splice(i, 1); this.isValid = false; }
    save() { log.save.push(this.path); this.modified = false; }
    exportFile(fmt, out) {
        if (quirks.exportFails) throw new Error("export failed (injected)");
        log.exportFile.push({ path: this.path, copy: !!this.copy, out }); this.modified = true; // host behaviour
    }
}
const app = {
    get documents() {
        if (!quirks.countReadable) throw new Error("documents not readable");
        return { get length() { if (!quirks.countReadable) throw new Error("x"); return opened.length; }, item: (i) => opened[i] };
    },
    open(p, visible, opt) {
        log.open.push({ path: p, visible, opt });
        p = quirks.alias[p] || p; // a symlinked path resolves to the real file
        if (opt === "copy") {
            if (quirks.copyFails) throw new Error("couldn't open copy (injected)");
            if (quirks.copyReturnsOriginal) { const e = opened.find((d) => d.path === p); if (e) return e; }
            if (!FILES[p]) throw new Error("no such file " + p);
            const c = new Doc(p, FILES[p]()); c.copy = true; c.name = "Untitled-" + (++untitled); opened.push(c); log.copies.push(c); return c;
        }
        const existing = opened.find((d) => d.path === p);
        if (existing) return existing; // InDesign hands back the open document
        if (!FILES[p]) throw new Error("no such file " + p);
        const d = new Doc(p, FILES[p]()); opened.push(d); return d;
    },
    jpegExportPreferences: {},
    scriptPreferences: { userInteractionLevel: "all" },
};
const INDESIGN = { app, SaveOptions: { NO: "no", YES: "yes" }, UserInteractionLevels: { NEVER_INTERACT: "never", INTERACT_WITH_ALL: "all" }, MeasurementUnits: { POINTS: "pt" }, ExportFormat: { JPG: "jpg" }, ExportRangeOrAllPages: { EXPORT_RANGE: "r" },
    JpegColorSpaceEnum: { RGB: "rgb" }, JPEGOptionsQuality: { MAXIMUM: "max" }, OpenOptions: { OPEN_COPY: "copy" } };
const o = Module._load;
Module._load = function (r) {
    if (r === "indesign") return INDESIGN;
    if (r === "uxp") return { storage: { types: { folder: "folder", file: "file" }, formats: { binary: "binary", utf8: "utf8" }, localFileSystem: {
        getEntryWithUrl: async (u) => { const p = String(u).replace(/^file:(\/\/)?/, ""); if (/\.indd$/i.test(p) && !FILES[p]) throw new Error("nf " + p);
            return { nativePath: p, isFolder: !/\.\w+$/.test(p), getMetadata: async () => ({ size: 1, dateModified: new Date(1) }), async createFolder() {}, async getEntries() { return []; } }; },
        createEntryWithUrl: async (u) => ({ nativePath: String(u), async write() {} }) } }, shell: {} };
    return o.apply(this, arguments);
};
const render = require(process.env.RENDER || (P + "/render.js"));
const reset = () => { opened.length = 0; for (const k of Object.keys(log)) log[k].length = 0; Object.assign(quirks, { fullNamePromise: true, fullNameRejects: false, idsReadable: true, countReadable: true, copyFails: false, copyReturnsOriginal: false, exportFails: false, alias: {} }); app.scriptPreferences.userInteractionLevel = "all"; };
const copiesOpen = () => opened.filter((d) => d.copy).length;
const rec = (h) => ({ headline: h, year: "2026", status: "matched" });
const item = (p, h) => ({ rec: rec(h || "Felgen"), subType: "danis", inddPath: p });
const userOpen = (p, modified) => { const d = new Doc(p, FILES[p]()); d.modified = !!modified; opened.push(d); return d; };
const closedPaths = () => log.close.map((c) => c.path);
const run = (items, opts) => render.exportFromIndds(items, "/out", null, opts);

(async () => {
    FILES["/out/InDesign/DANIS/DANIS_2026_Felgen.indd"] = () => [goodPage(0)];
    FILES["/out/InDesign/DANIS/DANIS_2026_Dachbox.indd"] = () => [goodPage(0)];
    FILES["/x/P.indd"] = () => [goodPage(0)];
    FILES["/y/P.indd"] = () => [goodPage(0)];
    FILES["/out/InDesign/DANIS/Empty.indd"] = () => [];
    const A = "/out/InDesign/DANIS/DANIS_2026_Felgen.indd", B = "/out/InDesign/DANIS/DANIS_2026_Dachbox.indd";

    // 1. Preview, already open + unchanged
    reset(); let d = userOpen(A, false);
    let r = await run([item(A)], { preview: true });
    ok(opened.indexOf(d) !== -1 && d.modified === false && !log.save.length && log.exportFile.length === 1 && log.exportFile[0].copy && r.items[0].viaCopy === true
        && log.copies.length === 1 && copiesOpen() === 0 && app.scriptPreferences.userInteractionLevel === "all",
        "Preview, INDD open + unchanged: exported from a hidden working copy — original stays open AND unmodified; copy closed; dialogs setting restored");
    reset();
    r = await run([item(A)], { preview: true });
    ok(log.open.length === 1 && log.open[0].visible === false && !log.open[0].opt && closedPaths().join() === A && !opened.length && !log.save.length && !log.copies.length,
        "Preview, INDD not open: opened without a window, closed without saving, no working copy needed");
    // 2. Preview, already open with unsaved edits
    reset(); d = userOpen(A, true);
    r = await run([item(A)], { preview: true });
    ok(opened.indexOf(d) !== -1 && d.modified === true && !closedPaths().length && !log.save.length && log.exportFile.length === 1 && !log.exportFile[0].copy && !log.copies.length,
        "Preview, INDD open with unsaved edits: the current in-memory state is previewed (NOT an older saved copy); edits kept, not saved, not closed");
    // 3. Commit, already open
    reset(); d = userOpen(A, false);
    r = await run([item(A)], { checkOnly: true });
    ok(r.items[0].committed && opened.indexOf(d) !== -1 && !closedPaths().length && !log.save.length, "Commit, INDD open + unchanged: committed, left open, nothing saved");
    reset(); d = userOpen(A, true);
    r = await run([item(A)], { checkOnly: true });
    ok(!r.items[0].committed && r.items[0].unsavedEdits && /Commit asks before saving/.test(r.items[0].error) && d.modified && !log.save.length && !closedPaths().length,
        "Commit, INDD open with unsaved edits, not confirmed: refused — nothing saved, nothing closed");
    reset(); d = userOpen(A, true);
    r = await run([item(A)], { checkOnly: true, saveOpenEdits: [A] });
    ok(r.items[0].committed && log.save.join() === A && opened.indexOf(d) !== -1 && !closedPaths().length, "Commit, unsaved edits CONFIRMED (Save & Commit): saved once, committed, left open");
    // 4. Export, already open with unsaved edits
    reset(); d = userOpen(A, true);
    r = await run([item(A)], { acknowledged: { [A]: [] } });
    ok(!r.items[0].exported && r.items[0].unsavedEdits && !log.exportFile.length && !log.save.length && !closedPaths().length && d.modified,
        "Export, INDD open with unsaved edits: refused — no JPG, nothing saved, nothing closed, edits kept");
    reset(); d = userOpen(A, true);
    r = await run([item(A)], {});
    ok(!r.items[0].exported && r.items[0].unsavedEdits && !log.exportFile.length && !log.save.length, "Export without acknowledgement data: same refusal (never saves or exports unsaved changes)");
    // 5. Export, closed + valid → plugin-owned: opened hidden, exported, closed without saving
    reset();
    r = await run([item(A)], { acknowledged: { [A]: [] } });
    ok(r.items[0].exported && log.open.length === 1 && log.open[0].visible === false && closedPaths().join() === A && log.close[0].opt === "no" && !log.save.length && !opened.length,
        "Export, INDD not open: opened without a window, exported, closed WITHOUT saving (plugin-owned cleanup)");
    reset(); d = userOpen(A, false);
    r = await run([item(A)], { acknowledged: { [A]: [] } });
    ok(r.items[0].exported && r.items[0].viaCopy && d.modified === false && opened.indexOf(d) !== -1 && log.exportFile.every((x) => x.copy) && copiesOpen() === 0 && !log.save.length,
        "Export, committed INDD open + unchanged: exported from a working copy — the source document is not modified, stays open; copy closed");
    // 6. several documents open
    reset(); d = userOpen(A, false); const db = userOpen(B, true); const dx = userOpen("/x/P.indd", true);
    r = await run([item(A)], { acknowledged: { [A]: [] } });
    ok(r.items[0].exported && opened.length === 3 && !log.save.length && db.modified && dx.modified && d.modified === false && closedPaths().every((p) => p === A) && log.close.every((c) => log.copies.some((x) => x.path === c.path)) && copiesOpen() === 0,
        "several documents open: the right one exported (via its copy), only the copy closed, none saved, others keep their unsaved edits");
    // 7. different files with the same file name
    reset(); const ux = userOpen("/x/P.indd", true);
    r = await run([item("/y/P.indd")], { acknowledged: { "/y/P.indd": [] } });
    ok(r.items[0].exported && closedPaths().join() === "/y/P.indd" && opened.length === 1 && opened[0] === ux && ux.modified && !log.save.length,
        "same file name, other folder open with unsaved edits: only the plugin's own /y/P.indd is opened + closed; /x/P.indd untouched");
    // 8. lookup failure / ambiguity
    reset(); d = userOpen(A, true); quirks.fullNameRejects = true;
    r = await run([item(A)], { acknowledged: { [A]: [] } });
    ok(!r.items[0].exported && r.items[0].unsavedEdits && !closedPaths().length && !log.save.length && d.modified, "path lookup fails: app.open() returns the open document → recognised by its id → refused, NOT closed");
    reset(); d = userOpen(A, false); quirks.fullNameRejects = true; quirks.idsReadable = false;
    r = await run([item(A)], { preview: true });
    ok(opened.indexOf(d) !== -1 && d.modified === false && log.close.every((c) => log.copies.some((x) => x.path === c.path)) && copiesOpen() === 0,
        "path lookup + ids unavailable: open-document count didn't grow → treated as already open, NOT closed (only its working copy is)");
    reset(); d = userOpen(A, true); quirks.fullNameRejects = true; quirks.idsReadable = false;
    const realLen = Object.getOwnPropertyDescriptor(app, "documents");
    let calls = 0; Object.defineProperty(app, "documents", { configurable: true, get() { calls++; if (calls > 1) throw new Error("not readable"); return realLen.get.call(app); } });
    r = await run([item(A)], { preview: true });
    Object.defineProperty(app, "documents", realLen);
    ok(/can't tell whether .* was already open/.test(r.items[0].error) && !closedPaths().length && !log.save.length && !log.exportFile.length && d.modified,
        "ownership can't be determined: refused with a clear message — nothing closed, saved or exported");
    // symlinked path to an open, unchanged INDD: lookup misses, app.open resolves it → recognised (id) → working copy
    reset(); d = userOpen(A, false); quirks.alias["/link/F.indd"] = A; FILES["/link/F.indd"] = FILES[A];
    r = await run([item("/link/F.indd")], { preview: true });
    ok(opened.indexOf(d) !== -1 && d.modified === false && r.items[0].viaCopy && copiesOpen() === 0 && !log.save.length, "symlinked path to the open INDD: recognised as already open, previewed via a copy, original untouched");
    // errors during working-copy operations never close or save the designer's document
    reset(); d = userOpen(A, false); quirks.copyFails = true;
    r = await run([item(A)], { preview: true });
    ok(/couldn't open copy/.test(r.items[0].error) && opened.indexOf(d) !== -1 && !closedPaths().length && !log.save.length && !log.exportFile.length && d.modified === false && app.scriptPreferences.userInteractionLevel === "all",
        "working copy can't be opened → refused with the reason; original open, unmodified, nothing closed / saved / exported; dialogs setting restored");
    reset(); d = userOpen(A, false); quirks.copyReturnsOriginal = true;
    r = await run([item(A)], { preview: true });
    ok(/couldn't open a separate working copy/.test(r.items[0].error) && opened.indexOf(d) !== -1 && !closedPaths().length && !log.exportFile.length && d.modified === false,
        "'copy' comes back as the designer's own document → refused, that document NOT closed, nothing exported");
    reset(); d = userOpen(A, false); quirks.exportFails = true;
    r = await run([item(A)], { acknowledged: { [A]: [] } });
    ok(!r.items[0].exported && opened.indexOf(d) !== -1 && d.modified === false && copiesOpen() === 0 && log.copies.length === 1 && !log.save.length,
        "export fails mid-way on the working copy → copy closed, original open + unmodified, nothing saved");
    // 9. plugin-owned cleanup also on failure
    reset();
    r = await run([item("/out/InDesign/DANIS/Empty.indd")], { preview: true });
    ok(/structure problem/.test(r.items[0].error) && closedPaths().join() === "/out/InDesign/DANIS/Empty.indd" && !opened.length, "plugin-opened INDD is closed again when the check fails");
    reset(); const de = userOpen("/out/InDesign/DANIS/Empty.indd", false);
    r = await run([item("/out/InDesign/DANIS/Empty.indd")], { preview: true });
    ok(/structure problem/.test(r.items[0].error) && opened.indexOf(de) !== -1 && de.modified === false && copiesOpen() === 0 && log.close.length === log.copies.length,
        "already-open INDD stays open and unmodified when the check fails; only the working copy is closed");
    // Extend All (background): never saves / closes the designer's open document
    reset(); d = userOpen(A, true);
    let err = ""; try { await render.extendProductImage(item(A), "/out", "use_existing", null, { background: true }); } catch (e) { err = String(e.message || e); }
    ok(/unsaved changes/.test(err) && !log.save.length && !closedPaths().length && d.modified, "Extend All, INDD open with unsaved edits: refused — not saved, not closed");
    reset(); d = userOpen(A, false);
    try { await render.extendProductImage(item(A), "/out", "use_existing", null, { background: true }); } catch (e) {}
    ok(!closedPaths().length && opened.indexOf(d) !== -1, "Extend All, INDD already open: left open whatever happens");
    reset();
    try { await render.extendProductImage(item(A), "/out", "use_existing", null, { background: true }); } catch (e) {}
    ok(closedPaths().join() === A && !opened.length, "Extend All, INDD not open: plugin's own copy closed afterwards");

    // Save & Review: saveOpenDocument saves the designer's open INDD once and never closes it
    reset(); d = userOpen(A, true);
    let sv = await render.saveOpenDocument(A);
    ok(sv.saved && log.save.join() === A && opened.indexOf(d) !== -1 && d.modified === false && !closedPaths().length, "Save & Review: saved exactly once, document left open, nothing closed");
    sv = await render.saveOpenDocument(A);
    ok(!sv.saved && sv.reason === "no unsaved changes" && log.save.length === 1, "second call on the now-saved document: no duplicate save");
    reset();
    sv = await render.saveOpenDocument(A);
    ok(!sv.saved && sv.reason === "not open" && !log.save.length && !log.open.length, "INDD not open: nothing opened, nothing saved");
    reset(); d = userOpen(A, true); quirks.fullNameRejects = true;
    sv = await render.saveOpenDocument(A);
    ok(!sv.saved && !log.save.length && d.modified && !closedPaths().length, "path lookup fails: nothing saved blindly (Commit's own checks then refuse the unsaved document)");
    // umlauts: InDesign reports the open document's path decomposed (NFD), the product path is composed (NFC)
    const UNFC = "/out/InDesign/DANIS/DANIS_2026_Fahrradträger_Dachbox.indd", UNFD = UNFC.normalize("NFD");
    FILES[UNFD] = () => [goodPage(0)]; FILES[UNFC] = FILES[UNFD];
    reset(); quirks.alias[UNFC] = UNFD; d = userOpen(UNFD, true);
    let os = await render.inddOpenState(UNFC);
    ok(UNFC !== UNFD && os.open === true && os.modified === true && !os.uncertain, "umlaut name: the open (NFD) document IS found for the NFC product path — open + unsaved changes, not just 'uncertain'");
    sv = await render.saveOpenDocument(UNFC);
    ok(sv.saved && log.save.join() === UNFD && opened.indexOf(d) !== -1 && !closedPaths().length, "umlaut name: Save & Review saves that document (once), leaves it open");
    reset(); quirks.alias[UNFC] = UNFD; d = userOpen(UNFD, false);
    const hu = await render.acquireDocument(UNFC, { visible: false });
    ok(hu.wasOpen && !hu.owned && !hu.lookupMissed && hu.doc === d, "umlaut name: found by the path lookup itself (no fallback needed)");
    reset(); quirks.alias[UNFC] = UNFD; d = userOpen(UNFD, true);
    r = await run([item(UNFC)], { acknowledged: { [UNFC]: [] } });
    ok(!r.items[0].exported && r.items[0].unsavedEdits && !log.exportFile.length && !log.save.length && d.modified, "umlaut name: Export refuses the open document with unsaved edits");
    reset(); quirks.alias[UNFC] = UNFD; d = userOpen(UNFD, true);
    err = ""; try { await render.extendProductImage(item(UNFC), "/out", "use_existing", null, { background: true }); } catch (e) { err = String(e.message || e); }
    ok(/unsaved changes/.test(err) && !log.save.length && !closedPaths().length, "umlaut name: Extend All refuses it (not saved, not closed)");
    // carried warnings (Generate-only, e.g. Missing Detection Data) count like page warnings
    reset();
    const MDD = "Missing Detection Data: no Capsule JSON imported for this photo — the original default placement was used";
    r = await run([item(A)], { checkOnly: true, skipIfWarnings: true, carriedWarnings: { [A]: [MDD] } });
    ok(!r.items[0].committed && r.items[0].warnings.join() === MDD, "Commit check: a carried Missing Detection Data warning is a warning (first pass doesn't commit silently)");
    reset();
    r = await run([item(A)], { acknowledged: { [A]: [] }, carriedWarnings: { [A]: [MDD] } });
    ok(!r.items[0].exported && r.items[0].unacknowledged.join() === MDD && !log.exportFile.length, "Export: an unacknowledged carried warning blocks the export");
    reset();
    r = await run([item(A)], { acknowledged: { [A]: [MDD] }, carriedWarnings: { [A]: [MDD] } });
    ok(r.items[0].exported, "Export: acknowledged carried warning → exported");

    // INDD names: two rows with the same product name
    const r1 = rec("Fahrradträger"), r2 = rec("Felgen"), r3 = rec("Fahrradträger");
    const names = render.assignInddNames([r1, r2, r3], ["danis"]);
    ok(names.get(r1).danis !== names.get(r3).danis && /-2\.indd$/.test(names.get(r3).danis) && !/-\d\.indd$/.test(names.get(r1).danis), "same product name twice: second row gets its own INDD (-2), like Generate");
    ok(render.inddPathFor(r3, "/t/DANIS_PG_DataMerge.indd", "/out", [r1, r2, r3]).inddPath !== render.inddPathFor(r1, "/t/DANIS_PG_DataMerge.indd", "/out", [r1, r2, r3]).inddPath,
        "product list (inddPathFor with all rows): each row maps to its own INDD");
    ok(render.withInddSuffix("DANIS_2026_Fahrradtrger_1000x1000_up.jpg", r3, "danis", "/o/" + names.get(r3).danis) === "DANIS_2026_Fahrradtrger_1000x1000_up-2.jpg"
        && render.withInddSuffix("DANIS_2026_Fahrradtrger_1000x1000_up.jpg", r1, "danis", "/o/" + names.get(r1).danis) === "DANIS_2026_Fahrradtrger_1000x1000_up.jpg",
        "JPG names carry the INDD's -2 — the two products never overwrite each other's JPGs; single products unchanged");

    console.log(f ? `${f} FAILED` : "all passed");
    process.exit(f ? 1 : 0);
})().catch((e) => { console.log("FAIL harness error: " + (e && e.stack || e)); process.exit(1); });
