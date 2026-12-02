// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// The REAL panel script (plugin/js/index.js) on a fake DOM / fake UXP file
// system / stubbed render.js: Capsule import, coverage, Missing Detection
// Data, the source switch, Apply → Regenerate with its warnings.
// Synthetic files only (tools/test-output/capsule-panel, recreated each run).
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const Module = require("module");
const REPO = path.resolve(__dirname, "../..");
const PLUGIN = REPO + "/plugin";
const ROOT = REPO + "/tools/test-output/capsule-panel";
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;

// ---------- synthetic files ----------
fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of ["out/InDesign/Service", "photos/A6", "photos/Q5", "photos/A3", "downloads", "tpl"]) fs.mkdirSync(ROOT + "/" + d, { recursive: true });
const jpeg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const png = (w, h) => { const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0); b.writeUInt32BE(13, 8); b.write("IHDR", 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const P1 = ROOT + "/photos/A6/car_01.jpg", P2 = ROOT + "/photos/Q5/car_02.png", P3 = ROOT + "/photos/A3/hero.jpg";
fs.writeFileSync(P1, jpeg(6000, 4000));
fs.writeFileSync(P2, png(1920, 1280));
fs.writeFileSync(P3, jpeg(1080, 1350));
const TPL = ROOT + "/tpl/SERVICE_Template_DataMerge.indd";
fs.writeFileSync(TPL, "template");
const CAPSULE = { focalPoint: { x: 0.533717114, y: 0.649771365, normalized: true }, boundingBox: { x: 0.067434214, y: 0.2995427, width: 0.9325658, height: 0.70045733, normalized: true } };
fs.writeFileSync(ROOT + "/downloads/car_01.json", JSON.stringify(CAPSULE));
fs.writeFileSync(ROOT + "/downloads/unrelated.json", JSON.stringify(CAPSULE));
fs.writeFileSync(ROOT + "/downloads/capsule_export_7.json", JSON.stringify(CAPSULE));
fs.writeFileSync(ROOT + "/downloads/broken.json", "{ \"focalPoint\": ");
const OUT = ROOT + "/out";
const inddOf = (headline) => `${OUT}/InDesign/Service/${headline}.indd`;
fs.writeFileSync(inddOf("A6 Avant"), "indd"); // A6 was generated before

// ---------- fake UXP ----------
const picks = [];
const entry = (p) => {
    if (!fs.existsSync(p)) throw new Error("no such file " + p);
    const st = fs.statSync(p);
    return { name: path.basename(p), nativePath: p, isFolder: st.isDirectory(),
        async read(o) { const b = fs.readFileSync(p); return o && o.format === "binary" ? b.buffer.slice(b.byteOffset, b.byteOffset + b.length) : b.toString("utf8"); },
        async getMetadata() { const s = fs.statSync(p); return { size: s.size, dateModified: s.mtime }; } };
};
const uxp = {
    storage: {
        formats: { binary: "binary", utf8: "utf8" }, types: { file: "file", folder: "folder" },
        localFileSystem: {
            async getEntryWithUrl(url) { return entry(String(url).replace(/^file:/, "")); },
            async createEntryWithUrl(url) { const p = String(url).replace(/^file:/, ""); return { async write(t) { fs.writeFileSync(p, t); } }; },
            async getFileForOpening(o) { const next = picks.shift(); return next ? (o && o.allowMultiple ? next.map(entry) : entry(next[0])) : null; },
            async getFolder() { return null; },
            async getPluginFolder() { return { async getEntry(name) { if (!(name in pluginFiles)) throw new Error("no " + name); return { async read() { return pluginFiles[name]; } }; } }; },
        },
    },
    entrypoints: { setup() {} },
    shell: { async openPath() { return ""; }, async openExternal(url) { opened.push(url); return ""; } },
};
const pluginFiles = {}; // files in the plugin folder (workflow.config.json)
const opened = [];      // shell.openExternal calls
const o = Module._load;
Module._load = function (r) { if (r === "uxp") return uxp; if (r === "indesign") return { app: {} }; return o.apply(this, arguments); };
const realRender = require(PLUGIN + "/js/render.js");
const capsule = require(PLUGIN + "/js/capsule.js");
const wdMod = require(PLUGIN + "/js/workflowdetect.js");
const wpMod = require(PLUGIN + "/js/workflowplacement.js");
wpMod.WORKFLOW_PLACEMENT.pollIntervalMs = 1;
// the placement "cloud": the real optimised Execute Script bundle, Detect Focal Point fixed
const PLACE_BUNDLE = fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-optimized.js", "utf8");
const placeCloud = require("vm").runInContext("(function ($inputs) {\n" + PLACE_BUNDLE + "\n})", require("vm").createContext({}));
const PLACE_DET = { focalPoint: { x: 0.5, y: 0.6, normalized: true }, boundingBox: { x: 0.3, y: 0.35, width: 0.4, height: 0.4, normalized: true } };
const { TEMPLATES: PM_T, product: pmProduct } = require(REPO + "/tools/tests/fixtures/placementmatrix.js");
wdMod.WORKFLOW_DETECT.pollIntervalMs = 1;

// ---------- fake team backend for "Detect with Creative Workflow" ----------
const BACKEND = "https://ns-stage.adobeio-static.net/api/v1/web/territory-app";
const wfb = { config: null, puts: [], detectCalls: [], placeCalls: [], placeTamper: false, polls: 0, results: null, onDone: null, startError: null, n: 0 };
const fakeFetch = async (url, init) => {
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.startsWith(BACKEND + "/")) {
        if (init.headers["x-plugin-key"] !== "KEY") return reply(401, { error: "invalid plugin key" });
        const action = url.slice(BACKEND.length + 1), body = JSON.parse(init.body);
        if (action === "subject-upload-url") {
            const sp = `subject/uploads/SUB_${String(++wfb.n).padStart(12, "0")}-${Date.now()}.${body.contentType === "image/png" ? "png" : "jpg"}`;
            return reply(200, { uploadUrl: "https://files.example/put/" + sp + "?sig=SECRET", storagePath: sp, uploadHeaders: { "x-ms-blob-type": "BlockBlob", "Content-Type": body.contentType } });
        }
        if (action === "capsule-detect") {
            if (wfb.startError) return reply(409, { error: wfb.startError });
            wfb.detectCalls.push(body.storagePaths); wfb.polls = 0;
            return reply(200, { jobId: "CDJ_00000000000000aa", batchId: "batch-2d69b6ea-test-0000abcd", count: body.storagePaths.length, status: "pending" });
        }
        if (action === "capsule-place") {
            wfb.placeCalls.push(body.runs);
            return reply(200, { jobId: "CPJ_00000000000000" + String(wfb.placeCalls.length).padStart(2, "0"), batchId: "batch-a1b8998f-test-" + wfb.placeCalls.length, runs: body.runs.length, status: "pending" });
        }
        if (action === "capsule-place-status") {
            const runs = wfb.placeCalls[Number(body.jobId.slice(-2)) - 1];
            const results = runs.map((r, index) => {
                const plan = JSON.parse(placeCloud([PLACE_DET, JSON.stringify(r.request)]));
                if (wfb.placeTamper && index === 0) plan.plans[0].graphicBounds[0] += 2;
                return { index, ok: true, plan };
            });
            return reply(200, { state: "done", status: "completed", total: results.length, offset: 0, nextOffset: null, results });
        }
        if (action === "capsule-detect-status") {
            wfb.polls++;
            const paths = wfb.detectCalls[wfb.detectCalls.length - 1];
            if (wfb.polls === 1) return reply(200, { state: "running", status: "running", progress: { total: paths.length, completed: 0, failed: 0 } });
            if (wfb.onDone) wfb.onDone(paths);
            return reply(200, { state: "done", status: "completed", results: wfb.results(paths) });
        }
    }
    if (url.startsWith("https://files.example/put/")) {
        wfb.puts.push({ storagePath: url.slice("https://files.example/put/".length).split("?")[0], bytes: init.body.byteLength });
        return reply(201, null);
    }
    throw new Error("unexpected fetch " + url);
};

// ---------- stubbed render.js (no InDesign) ----------
const calls = { generate: [], closed: [], opened: [], backups: [] };
const unsavedPath = { value: "" }; // a product INDD "open with unsaved changes" in the fake InDesign
const ROWS = [
    { headline: "A6 Avant", imagePath: P1, status: "matched" },
    { headline: "Q5", imagePath: P2, status: "matched" },
    { headline: "A3", imagePath: P3, status: "matched" },
    { headline: "No photo", imagePath: "", status: "no_match", notes: "no folder" },
];
const GEOMETRY = { source: "product", pages: [
    { layout: { subType: "service", size: "1200x1200", position: "up", key: "service_up" }, layoutId: "service/1200x1200/up", page: 1, frameBounds: [0, 0, 1200, 1200], pageBounds: [0, 0, 1200, 1200], avoid: [[900, 60, 1140, 1140]], zone: null },
    { layout: { subType: "service", size: "1080x1920", position: "up", key: "service_up" }, layoutId: "service/1080x1920/up", page: 2, frameBounds: [0, 0, 1920, 1080], pageBounds: [0, 0, 1920, 1080], avoid: [], zone: null },
] };
const render = {
    checkAudiFont: () => ({ ok: true }),
    inddPathFor: (rec, tpl, out, allRows) => {
        const n = (allRows || []).filter((r) => r.status === "matched" && r.headline === rec.headline);
        const k = n.indexOf(rec);
        return { inddPath: k > 0 ? `${OUT}/InDesign/Service/${rec.headline}-${k + 1}.indd` : inddOf(rec.headline), subType: "service" };
    },
    pathExists: async (p) => fs.existsSync(p),
    async generateIndds(rows, tpls, out, onProgress, options) {
        calls.generate.push({ rows: rows.map((r) => r.headline), options });
        for (const r of rows) fs.writeFileSync(inddOf(r.headline), "indd");
        return { generated: rows.map((r) => ({ rec: r, subType: "service", inddPath: inddOf(r.headline), warnings: [], image: { status: "extension_available" },
            subject: { detected: true, mode: "auto", capsule: { status: "auto", boxSource: "auto", focalSource: "auto", edges: [], layoutEdits: [] } } })),
            failed: [], logLines: [], failures: [], imageChecks: [], templates: [] };
    },
    writeLog: async () => {},
    isInddOpen: (p) => p === inddOf("A6 Avant") || p === unsavedPath.value,
    inddOpenState: (p) => ({ open: p === inddOf("A6 Avant") || p === unsavedPath.value, modified: p === unsavedPath.value }),
    closeIndd: async (p) => { if (p === unsavedPath.value) throw new Error("unsaved"); calls.closed.push(p); },
    backupIndds: async (paths) => { calls.backups.push(paths.slice()); return { folder: OUT + "/InDesign/_backup/x", copied: paths.filter((x) => fs.existsSync(x)) }; },
    openIndd: async (p) => { calls.opened.push(p); return "x"; },
    activeDocumentPath: () => "",
    typeOfTemplate: () => "service", typeFolder: () => "Service", templateState: () => ({ open: false, modified: false }),
    outputFolderFor: () => OUT, detectTemplateLayouts: async () => ({ problems: [], detected: "" }),
    readPlacementGeometry: async (indd, tpl) => { calls.geometry = { indd, tpl }; return GEOMETRY; },
    // Phase E.1 (stub): synthetic Service layout geometry + each matched product's measured text areas
    measureProductGeometry: async (rows, tpls) => {
        calls.measure = (calls.measure || 0) + 1;
        const tg = PM_T.service;
        return tpls.map((tp) => ({ templatePath: tp, templateGeometry: tg, measured: rows.length, reused: 0, productGeometry: { products: rows.filter((r) => r.status === "matched")
            .map((r, i) => Object.assign(pmProduct(tg, "Service_" + r.headline.replace(/\W/g, ""), 0.3 + 0.2 * i, false), { imagePath: r.imagePath, contentHash: "fnv1a32:0000000" + i })) } }));
    },
    previewPlacementForPage: realRender.previewPlacementForPage,
    capsuleMissingWarning: realRender.capsuleMissingWarning,
    async saveOpenDocument(p) {
        if (p !== unsavedPath.value) return { saved: false, reason: "not open" };
        calls.saves = (calls.saves || []).concat([p]);
        fs.appendFileSync(p, " saved-edit-" + calls.saves.length); fs.utimesSync(p, new Date(), new Date(Date.now() + 3000 + calls.saves.length * 1000));
        unsavedPath.value = "";
        return { saved: true, reason: "" };
    },
    // Review / Commit (no InDesign): every check returns check.warnings for the INDD
    async exportFromIndds(items, out, onProgress, options) {
        calls.exports = (calls.exports || []).concat([{ paths: items.map((i) => i.inddPath), options }]);
        return { logLines: [], items: items.map((i) => {
            const saved = (calls.saves || []).indexOf(i.inddPath) !== -1 && check.afterSave && check.afterSave[i.inddPath];
            const w = (saved ? check.afterSave[i.inddPath] : options.checkOnly && !options.skipIfWarnings && check.atCommit ? check.atCommit : check.warnings[i.inddPath] || []).slice();
            for (const x of (options.carriedWarnings || {})[i.inddPath] || []) if (w.indexOf(x) === -1) w.push(x);
            // like render.ownershipDecision: an INDD open with unsaved changes — Commit only when confirmed, never exported
            const openUnsaved = i.inddPath === unsavedPath.value && !options.preview;
            if (openUnsaved && !(options.checkOnly && (options.saveOpenEdits || []).indexOf(i.inddPath) !== -1)) {
                return { inddPath: i.inddPath, warnings: [], error: "open in InDesign with unsaved changes", folder: "", image: null, unsavedEdits: true, committed: false, exported: false };
            }
            if (openUnsaved) calls.savedOpen = (calls.savedOpen || []).concat([i.inddPath]);
            const unacknowledged = options.acknowledged ? w.filter((x) => (options.acknowledged[i.inddPath] || []).indexOf(x) === -1) : undefined;
            if (check.forceNotCommitted && options.checkOnly) return { inddPath: i.inddPath, warnings: w, error: "", folder: "", image: null, committed: false, exported: false };
            const unsavedEdits = !!(options.acknowledged && check.unsaved && check.unsaved[i.inddPath]);
            const skipped = (options.skipIfWarnings && w.length) || (unacknowledged && unacknowledged.length) || unsavedEdits;
            return { inddPath: i.inddPath, warnings: w, error: "", folder: "", image: null, unacknowledged, unsavedEdits,
                committed: !!options.checkOnly && !skipped, exported: !options.checkOnly && !options.preview && !skipped };
        }) };
    },
    async setExtensionVisible(item, visible) { if (check.extendWrites) fs.appendFileSync(item.inddPath, visible ? " +shown" : " +hidden"); return { warnings: (check.warnings[item.inddPath] || []).slice(), image: { status: visible ? "extended" : "extension_hidden" }, saved: true }; },
    async extendProductImage(item) {
        calls.extend = (calls.extend || 0) + 1;
        if (check.extendWrites) fs.appendFileSync(item.inddPath, " +extension");
        return { warnings: (check.warnings[item.inddPath] || []).slice(), image: { status: "extended", versions: [{ version: 2 }] }, saved: !!check.extendWrites,
            textColor: check.extendMeasures ? { names: ["White RGB"], pages: 1, lowContrast: 0, waitingForExtension: 0 } : null,
            generations: [], pages: [{ applied: true }], units: [], newGenerations: 0, batchMode: "consistent", prompt: "", logLines: [] };
    },
};
const check = { warnings: {} };

// ---------- fake DOM ----------
const nodes = {};
function node(id) {
    const n = { id, textContent: "", value: "", disabled: false, style: {}, children: [], listeners: {}, _cls: new Set(),
        classList: { add: (c) => n._cls.add(c), remove: (c) => n._cls.delete(c), contains: (c) => n._cls.has(c) },
        set className(v) { n._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }, get className() { return [...n._cls].join(" "); },
        set innerHTML(v) { n.children = []; }, get innerHTML() { return ""; },
        appendChild(c) { n.children.push(c); return c; }, addEventListener(t, fn) { (n.listeners[t] = n.listeners[t] || []).push(fn); },
        fire(t) { return Promise.all((n.listeners[t] || []).map((fn) => fn({}))); },
        setAttribute() {}, removeAttribute() {}, querySelector: () => node("q"), remove() {} };
    return n;
}
const document = { getElementById: (id) => (nodes[id] = nodes[id] || node(id)), createElement: (t) => node(t), body: node("body") };
const storage = {};
const localStorage = { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); }, removeItem: (k) => { delete storage[k]; } };
storage["posterBatch.excelPath"] = JSON.stringify(ROOT + "/tpl/x.xlsx");
fs.writeFileSync(ROOT + "/tpl/x.xlsx", "x");
storage["posterBatch.photosPath"] = JSON.stringify(ROOT + "/photos");
storage["posterBatch.outputPath"] = JSON.stringify(OUT);
storage["posterBatch.templatePaths"] = JSON.stringify([TPL]);

// dialogs: answered from a queue of { pick: /label/ } (null = Cancel)
const dialogs = [];
const answers = [];
const editorAnswers = [];
const sandboxRequire = (r) => {
    if (r === "uxp") return uxp;
    if (r === "indesign") return { app: {} };
    if (r === "./js/render.js") return render;
    if (r === "./js/matcher.js") return { buildManifest: async () => ROWS.map((x) => Object.assign({}, x)) };
    if (r === "./js/capsule.js") return capsule;
    if (r === "./js/capsulepaste.js") return require(PLUGIN + "/js/capsulepaste.js");
    if (r === "./js/workflowdetect.js") return wdMod;
    if (r === "./js/workflowplacement.js") return wpMod;
    if (r === "./js/subject.js") return { loadSubjectConfig: async () => (wfb.config ? { config: wfb.config, reason: "" } : { config: null, reason: "backend not configured (plugin/backend.config.json missing)" }) };
    // the real module's pure helpers, with the window replaced by a scripted answer
    if (r === "./js/capsuleeditor.js") return Object.assign({}, require(PLUGIN + "/js/capsuleeditor.js"), { showCapsuleEditor: async (opts) => { const a = editorAnswers.shift(); return typeof a === "function" ? a(opts) : a; } });
    return {};
};
const sandbox = {
    require: sandboxRequire, document, localStorage, location: { reload() {} }, console, fetch: fakeFetch,
    setTimeout, clearTimeout, setInterval: () => 0, Promise, Date, JSON, Math, Array, Object, Map, Set, String, Number, Error, RegExp, isNaN, Uint8Array,
    __dialog: async (title, message, buttons, options) => {
        // every clickable button, also inside compact rows, collapsed groups and the footer
        const flat = [];
        for (const b of buttons || []) {
            if (b.row) flat.push(...b.row); else if (b.more) flat.push(...b.more.items); else if (b.footer) flat.push(...b.footer);
            else if (b.pdPrimary) flat.push(...b.pdPrimary); else if (b.pdFooter) flat.push(...b.pdFooter.links);
            else if (b.pdSection) { if (b.pdSection.action) flat.push(b.pdSection.action); for (const it of (b.pdSection.more ? b.pdSection.more.items : [])) { if (it.group) flat.push(...it.items); else flat.push(it); } }
            else if (b.label) flat.push(b);
        }
        dialogs.push({ title, message, buttons: flat.map((b) => b.label), entries: buttons, options });
        const a = answers.shift();
        const btn = a && a.pick ? flat.find((b) => a.pick.test(b.label)) : null;
        if (a && a.pick && !btn) throw new Error(`dialog "${title}": no button ${a.pick} in ${flat.map((b) => b.label).join(" | ")}`);
        const value = btn ? btn.value : null;
        return options && (options.withText || options.input) ? { value, text: "" } : value;
    },
};
vm.createContext(sandbox);
let src = fs.readFileSync(PLUGIN + "/js/index.js", "utf8");
src = src.replace("function showDialog(title, message, buttons, options) {", "function showDialog(title, message, buttons, options) { if (globalThis.__dialog) return globalThis.__dialog(title, message, buttons, options);");
src += "\n;globalThis.__panel = { init, loadWorkflowLinks, openDetectionWorkflow, refreshCapsuleSummary, confirmCapsuleCoverage, importCapsuleFiles, importCapsuleForRow, detectWithWorkflow, editSubjectRow, regenerateRow, productActions, subjectLine, warningSummary, getStatus, setStatus, capsulePendingLine, rows: () => manifestRows, commitRow, previewRow, toggleExtension, extendRow, recordGeneration, renderTable, rowState, displayState, reviewSplit, productDetailText, products: () => products, detailLines, STATE_LABEL, productStatusLines, productSummary, exportableRows, checkCommitFiles, commitFileIssue, sha256Hex, refreshProducts, contrastState, recordContrastFile, capsulePendingLine, runExport, inputWarnings };";
vm.runInContext(src, sandbox, { filename: "index.js" });
const P = sandbox.__panel;
const text = (id) => nodes[id] ? nodes[id].textContent : "";
const storeFile = OUT + "/capsule_subjects.json";
const readStore = () => JSON.parse(fs.readFileSync(storeFile, "utf8"));
const rowOf = (h) => P.rows().find((r) => r.headline === h);

(async () => {
    await P.init();
    ok(!nodes["src-api"] && !nodes["src-capsule"] && !nodes["capsule-actions"].classList.contains("hidden"), "no Backend API option: Creative Workflow detection / Capsule controls always shown");
    ok(text("detect-status") === "Not detected" && nodes["advanced-body"].classList.contains("hidden") && text("advanced-chevron") === "▸", "new step 3: status pill 'Not detected', Advanced Options collapsed");
    await nodes["advanced-toggle"].fire("click");
    const advOpen = !nodes["advanced-body"].classList.contains("hidden");
    await nodes["advanced-toggle"].fire("click");
    ok(advOpen && nodes["advanced-body"].classList.contains("hidden"), "Advanced Options open / close on click");
    ok(text("sp-badge") === "Creative Workflow · not connected" && !nodes["sp-badge"].classList.contains("pill-green"), "header badge without backend.config.json: 'Creative Workflow · not connected' (grey)");
    ok((nodes["btn-check-placement"].listeners.click || []).length === 1, "Advanced Options → Check Placement with Creative Workflow button wired");
    // Open Workflow ↗ — the configured Workflow Builder address of the SUBJECT DETECTION workflow; runs nothing
    await P.loadWorkflowLinks();
    ok(nodes["btn-open-workflow"].disabled === true, "Open Workflow ↗ disabled without plugin/workflow.config.json");
    const cfgOf = (url) => JSON.stringify({ subjectDetection: { workflowId: "2d69b6ea-70a5-4119-b930-3d5e15ceff4e", name: "Subject Detection", builderUrl: url } });
    pluginFiles["workflow.config.json"] = cfgOf("");
    await P.loadWorkflowLinks();
    await nodes["btn-open-workflow"].fire("click");
    ok(nodes["btn-open-workflow"].disabled === true && opened.length === 0 && /Set openWorkflow\.builderUrl in plugin\/workflow\.config\.json/.test(text("capsule-message")),
        "no builderUrl → disabled, nothing opened, how to configure it is shown");
    for (const bad of ["http://firefly.adobe.com/x", "https://adobe.com.evil.example/x", "javascript:alert(1)"]) { pluginFiles["workflow.config.json"] = cfgOf(bad); await P.loadWorkflowLinks(); if (!nodes["btn-open-workflow"].disabled) ok(false, "accepted " + bad); }
    ok(true, "builderUrl must be https on adobe.com (http / look-alike host / javascript: refused)");
    pluginFiles["workflow.config.json"] = JSON.stringify({ openWorkflow: { workflowId: "0af4149c-70c1-4f9c-8c6a-bfd5ab718c16", builderUrl: "https://firefly.adobe.com/x?workflowId=2d69b6ea-70a5-4119-b930-3d5e15ceff4e" } });
    await P.loadWorkflowLinks();
    ok(nodes["btn-open-workflow"].disabled === true, "builderUrl whose workflowId differs from the configured workflowId → refused");
    pluginFiles["workflow.config.json"] = fs.readFileSync(PLUGIN + "/workflow.config.json", "utf8");
    await P.loadWorkflowLinks();
    ok(nodes["btn-open-workflow"].disabled === false, "the committed workflow.config.json (openWorkflow → Subject Detection 2d69b6ea…) is accepted");
    const URL_ = "https://example.adobe.com/test-workflow-builder-address";
    pluginFiles["workflow.config.json"] = cfgOf(URL_);
    await P.loadWorkflowLinks();
    const callsBefore = J([wfb.puts.length, wfb.detectCalls.length, wfb.placeCalls.length]);
    await nodes["btn-open-workflow"].fire("click");
    ok(nodes["btn-open-workflow"].disabled === false && J(opened) === J([URL_]) && J([wfb.puts.length, wfb.detectCalls.length, wfb.placeCalls.length]) === callsBefore,
        "Open Workflow ↗ opens exactly the configured address in the browser — no upload, detection or placement call");
    ok(!!nodes["btn-capsule-workflow"] && !!nodes["btn-capsule-import"], "step 3 shows the Capsule controls (Detect with Creative Workflow, Import JSON)");
    // Import before Match: the import matches first, then pairs the files
    picks.push([ROOT + "/downloads/unrelated.json"]);
    answers.push(null);
    await P.importCapsuleFiles();
    ok(P.rows().length === 4 && dialogs[dialogs.length - 1].title === "Import Capsule JSON" && /unrelated\.json — no matched photo/.test(dialogs[dialogs.length - 1].message),
        "Import before Match → products matched automatically, then the files are paired");
    await nodes["btn-match"].fire("click");
    ok(text("capsule-summary") === "No subjects detected yet." && !nodes["capsule-summary"].classList.contains("sp-warn"), "after Match, nothing detected yet: " + text("capsule-summary"));
    ok(text("detect-details-label") === "View detection details (3)" && nodes["detect-details"].classList.contains("hidden") && /⚠ Missing Detection Data — /.test(text("detect-details-list")),
        "detection details collapsed by default: 'View detection details (3)', one line per photo (warnings first)");

    // bulk import: name matching only; unrelated / broken never applied
    picks.push([ROOT + "/downloads/car_01.json", ROOT + "/downloads/unrelated.json", ROOT + "/downloads/capsule_export_7.json"]);
    answers.push({ pick: /^Import 1 File/ });
    await P.importCapsuleFiles();
    const d1 = dialogs[dialogs.length - 1];
    ok(/car_01\.json → A6\/car_01\.jpg/.test(d1.message) && /unrelated\.json — no matched photo/.test(d1.message) && /capsule_export_7\.json — no matched photo/.test(d1.message),
        "bulk import lists the match and what is NOT imported");
    const s1 = readStore();
    ok(Object.keys(s1.items).length === 1 && s1.items[P1.toLowerCase()].auto.sourceFile === "car_01.json", "only car_01 stored (capsule_subjects.json in the output folder)");
    ok(s1.items[P1.toLowerCase()].pixelSize.width === 6000 && s1.items[P1.toLowerCase()].manual === null, "pixel size recorded, no edit");
    ok(text("capsule-summary") === "2 images may need review" && nodes["capsule-summary"].classList.contains("sp-warn"), "compact warning summary after import (amber): " + text("capsule-summary"));
    ok((text("detect-details-list").match(/⚠ Missing Detection Data/g) || []).length === 2, "… the two photos and why are listed in the detection details");
    ok(text("btn-capsule-workflow") === "Detect with Creative Workflow", "main button: Detect (not every photo has data)");
    ok(text("detect-status") === "1/3 detected" && nodes["detect-status"].classList.contains("pill-amber"), "Subject Detection status pill: " + text("detect-status") + " (amber)");
    ok(/✓ Imported 1 Capsule JSON file/.test(text("capsule-message")), "import message: " + text("capsule-message").split("\n")[0]);

    // per product: a differently named JSON needs explicit confirmation
    picks.push([ROOT + "/downloads/capsule_export_7.json"]);
    answers.push(null); // Cancel at "Use this JSON for this photo?"
    await P.importCapsuleForRow(rowOf("Q5"));
    ok(dialogs[dialogs.length - 1].title === "Use this JSON for this photo?" && !readStore().items[P2.toLowerCase()], "per product: other file name → confirmation; Cancel → nothing stored");
    picks.push([ROOT + "/downloads/capsule_export_7.json"]);
    answers.push({ pick: /Use for This Photo/ });
    await P.importCapsuleForRow(rowOf("Q5"));
    ok(!!readStore().items[P2.toLowerCase()], "per product: confirmed → stored for Q5's photo");
    // broken JSON → rejected with the reason, store unchanged
    const before = fs.readFileSync(storeFile, "utf8");
    picks.push([ROOT + "/downloads/broken.json"]);
    answers.push({ pick: /Use for This Photo/ });
    await P.importCapsuleForRow(rowOf("A3"));
    ok(/was not imported:\n• not valid JSON/.test(text("gen-message")) && fs.readFileSync(storeFile, "utf8") === before, "malformed JSON → rejected with the reason, nothing stored");

    // Generate All in Capsule mode: A3 has no data → explicit choice
    answers.push(null); // Cancel at Missing Detection Data
    await nodes["btn-generate"].fire("click");
    const md = dialogs[dialogs.length - 1];
    ok(md.title === "Missing Detection Data" && /A3 — A3\/hero\.jpg/.test(md.message) && !/A6 Avant —/.test(md.message), "Generate All: lists only the product without Capsule data");
    ok(md.buttons.join("|") === "Detect with Creative Workflow…|Import Capsule JSON Files…|Continue with Default Placement", "choices: detect with Creative Workflow, import, or continue with the default placement");
    ok(calls.generate.length === 0, "Cancel → nothing generated");
    answers.push({ pick: /Continue with Default Placement/ }, { pick: /Replace and Generate All/ });
    await nodes["btn-generate"].fire("click");
    ok(calls.generate.length === 1 && calls.generate[0].options.subjectSource === undefined && calls.generate[0].options.useChoices === undefined && calls.generate[0].rows.length === 4, "continue → Generate (Capsule data is the only subject source — no source / choices options)");
    ok(calls.generate[0].options.placementSource === "local" && text("btn-placement-source") === "Local (plugin)", "default Placement calculation: Local (plugin) — Generate places as before");
    ok(dialogs[dialogs.length - 1].title === "Generate All .indd", "the existing 'replace existing INDDs' warning still follows");

    // Placement calculation: Creative Workflow plans (verified)
    const nDialogs = dialogs.length;
    await nodes["btn-placement-source"].fire("click");
    ok(text("btn-placement-source") === "Creative Workflow plans (verified)" && /only where they match your Capsule boxes and adjustments/.test(text("placement-source-hint")) && /Fill layouts are placed locally/.test(text("placement-source-hint")),
        "Placement calculation → Creative Workflow plans (verified), with what is checked and that Fill stays local");
    answers.push({ pick: /Continue with Default Placement/ }, { pick: /Replace and Generate All/ });
    await nodes["btn-generate"].fire("click");
    ok(dialogs.length === nDialogs + 2 && dialogs[dialogs.length - 2].title === "Missing Detection Data" && dialogs[dialogs.length - 1].title === "Generate All .indd",
        "Generate: the Missing Detection Data check, then the existing replace warning");
    ok(calls.generate[1].options.placementSource === "workflow", "Generate gets placementSource 'workflow'");
    await nodes["btn-placement-source"].fire("click");
    ok(text("btn-placement-source") === "Local (plugin)" && text("placement-source-hint") === "", "… and back to Local (plugin)");

    // status lines
    const miss = { subject: { detected: false, reason: "Missing Detection Data — …", capsule: { status: "missing" } } };
    ok(P.subjectLine(miss)[1] === "Subject ⚠ Missing Detection Data — default placement" && P.subjectLine(miss)[0] === "detail-warning", "missing → 'Subject ⚠ Missing Detection Data'");
    const okLine = P.subjectLine({ subject: { detected: true, capsule: { status: "manual" } } });
    ok(okLine[1] === "Subject ✓ Auto-centred · Capsule (adjusted)", "adjusted → original line + '· Capsule (adjusted)'");
    ok(P.subjectLine({ subject: { detected: true } })[1] === "Subject ✓ Auto-centred", "result without Capsule status (INDDs generated by older versions) → original line unchanged");
    const ws = P.warningSummary({ warnings: ["Missing Detection Data: no Capsule JSON imported for this photo — the original default placement was used"] });
    ok(ws.length === 1 && ws[0][1] === "⚠ Missing Detection Data · 1", "Review summary groups 'Missing Detection Data'");

    // ⋯ menu: Capsule group with live status
    answers.push(null);
    await P.productActions(rowOf("A3"));
    const menu = dialogs[dialogs.length - 1];
    ok(menu.buttons.indexOf("Paste Capsule JSON (Step 3)") !== -1 && menu.buttons.indexOf("Import Capsule JSON File…") !== -1 && menu.buttons.indexOf("Edit Subject Placement…") === -1 &&
        menu.entries.some((e) => (e.pdSection && /No Capsule subject data/.test(e.pdSection.desc) && e.pdSection.descClass === "warn")), "⋯ (no data): warning visible + Paste + Import, no Edit");
    answers.push(null);
    await P.productActions(rowOf("A6 Avant"));
    const menu2 = dialogs[dialogs.length - 1];
    ok(menu2.buttons.indexOf("Paste Capsule JSON (Step 3)") !== -1 && menu2.buttons.indexOf("Re-import Capsule JSON File…") !== -1 && menu2.buttons.indexOf("Edit Subject Placement…") !== -1,
        "⋯ (data): Paste + Re-import + Edit Subject Placement");

    // Edit → Apply to all layouts → warnings → Save & Regenerate
    const A6 = inddOf("A6 Avant");
    P.setStatus(A6, { status: "ready", committedAt: "2026-11-16T10:00:00Z", exportedAt: "2026-11-16T11:00:00Z", warnings: [], image: { status: "extended", versions: [{ version: 1 }] } });
    let seen = null;
    const edited = { boundingBox: { x: 0.1, y: 0.32, width: 0.85, height: 0.66 }, focalPoint: { x: 0.5, y: 0.6 } };
    editorAnswers.push((opts) => { seen = opts; return { action: "apply_all", layoutId: "", values: edited }; });
    answers.push({ pick: /^Save & Regenerate$/ });
    const gBefore = calls.generate.length;
    await P.editSubjectRow(rowOf("A6 Avant"));
    ok(seen && seen.pixelSize.width === 6000 && seen.layouts.length === 2 && calls.geometry.indd === A6 && calls.geometry.tpl === TPL, "editor gets the photo size and the product's layouts (read from the INDD + template)");
    ok(Math.abs(seen.auto.boundingBox.x - 0.067434) < 1e-6 && seen.current.boundingBox.x === seen.auto.boundingBox.x, "editor starts from the imported Capsule values");
    const pv = seen.preview(edited);
    ok(pv.length === 2 && pv[0].kind === "extend" && pv[1].kind === "fill" && pv[0].layoutId === "service/1200x1200/up", "Preview runs the existing placement per layout (extend / fill)");
    const ap = dialogs[dialogs.length - 1];
    ok(ap.title === "Apply subject change?" && /Regenerating will replace the current INDD and may discard manual edits/.test(ap.message), "Apply: the existing Regenerate warning");
    ok(/Completed artwork: A6 Avant/.test(ap.message) && /JPGs already exported are not deleted/.test(ap.message), "Apply: Committed / Exported artwork flagged");
    ok(/Image Extension results exist for A6 Avant/.test(ap.message) && /extend again/.test(ap.message), "Apply: existing Image Extension results flagged");
    ok(/Open in InDesign \(no unsaved changes\): A6 Avant — closed first/.test(ap.message) && /Template Set is not changed/.test(ap.message), "Apply: open (saved) INDD + templates preserved stated");
    ok(!/doesn't match the current template/.test(ap.message), "Apply: no template-mismatch note when the INDD matches the template");
    ok(/_backup/.test(ap.message) && calls.backups.length === 1 && calls.backups[0].join() === A6, "Apply: the INDD is backed up before it is replaced");
    ok(calls.generate.length === gBefore + 1 && calls.generate[gBefore].rows.join() === "A6 Avant" && !("subjectSource" in calls.generate[gBefore].options), "Save & Regenerate → only the products using this photo");
    ok(calls.closed.indexOf(A6) !== -1, "the open INDD was closed (without saving) before regenerating");
    const st = readStore().items[P1.toLowerCase()];
    ok(JSON.stringify(st.manual.boundingBox) === JSON.stringify(edited.boundingBox) && Math.abs(st.auto.boundingBox.x - 0.067434) < 1e-6, "edit stored separately from the imported box");
    const after = P.getStatus(A6);
    ok(after.status === "review" && after.warnings.some((w) => /before the subject change/.test(w)) && !after.committedAt, "regenerated product with old extension results → Review + 're-check extension' warning");
    ok(P.inputWarnings(after).some((w) => /before the subject change/.test(w)), "… kept as a carried warning (Preview / Commit re-checks can't drop it)");

    // Apply to current layout → Save Only: stored, nothing regenerated
    editorAnswers.push(() => ({ action: "apply_layout", layoutId: "service/1080x1920/up", values: { boundingBox: { x: 0.2, y: 0.3, width: 0.5, height: 0.5 }, focalPoint: edited.focalPoint } }));
    answers.push({ pick: /^Save Only$/ });
    const g2 = calls.generate.length;
    await P.editSubjectRow(rowOf("A6 Avant"));
    const st2 = readStore().items[P1.toLowerCase()];
    ok(calls.generate.length === g2 && st2.layouts["service/1080x1920/up"] && JSON.stringify(st2.manual.boundingBox) === JSON.stringify(edited.boundingBox),
        "Apply to Current Layout + Save Only → layout edit stored, image-level edit kept, nothing regenerated");
    ok(/Subject ↻ Capsule data changed — Regenerate/.test((P.capsulePendingLine(rowOf("A6 Avant"), P.getStatus(A6)) || [])[1] || ""), "row shows 'Capsule data changed — Regenerate .indd to apply'");
    // Cancel in the confirmation → nothing saved
    editorAnswers.push(() => ({ action: "apply_all", layoutId: "", values: { boundingBox: { x: 0.3, y: 0.3, width: 0.3, height: 0.3 }, focalPoint: edited.focalPoint } }));
    answers.push(null);
    const raw = fs.readFileSync(storeFile, "utf8");
    await P.editSubjectRow(rowOf("A6 Avant"));
    ok(fs.readFileSync(storeFile, "utf8") === raw, "Cancel at Apply → store unchanged");
    // INDD out of date with the current template → the Apply confirmation says so (Cancel → nothing saved)
    GEOMETRY.mismatches = [{ page: 2, layoutId: "service/1080x1920/up", reasons: ["its image frame differs from the current template"] }];
    GEOMETRY.templateNewer = true; GEOMETRY.templateName = "SERVICE_DataMerge.indd";
    let seenCheck = null;
    editorAnswers.push((opts) => { seenCheck = opts.geometryCheck; return { action: "apply_layout", layoutId: "service/1080x1920/up", values: { boundingBox: { x: 0.3, y: 0.3, width: 0.3, height: 0.3 }, focalPoint: edited.focalPoint } }; });
    answers.push(null);
    await P.editSubjectRow(rowOf("A6 Avant"));
    const apm = dialogs[dialogs.length - 1];
    ok(seenCheck && seenCheck.mismatches.length === 1 && seenCheck.templateNewer && seenCheck.templateName === "SERVICE_DataMerge.indd", "editor gets the template check (mismatched pages, template saved later)");
    ok(apm.title === "Apply subject change?" && /⚠ Layout differs from template · Regenerate recommended\. Save & Regenerate rebuilds the INDD from the current template; Save Only keeps the current INDD\./.test(apm.message),
        "Apply: changed template geometry → one short line before saving (what Save & Regenerate / Save Only do)");
    ok(fs.readFileSync(storeFile, "utf8") === raw, "Cancel at Apply (template mismatch) → store unchanged");
    // template only saved later, same geometry → no note at all
    GEOMETRY.mismatches = []; GEOMETRY.unverified = []; GEOMETRY.verified = true;
    editorAnswers.push(() => ({ action: "apply_layout", layoutId: "service/1080x1920/up", values: { boundingBox: { x: 0.3, y: 0.3, width: 0.3, height: 0.3 }, focalPoint: edited.focalPoint } }));
    answers.push(null);
    await P.editSubjectRow(rowOf("A6 Avant"));
    ok(!/Template layout changed|Template not verified|Layout differs|Regenerate re/.test(dialogs[dialogs.length - 1].message), "Apply: template saved later with identical geometry → no template note");
    // geometry can't be verified (e.g. auto-sizing headline) → one short 'Template not verified' line, never treated as a match
    GEOMETRY.unverified = ["page 2: the headline frame sizes itself to its text"];
    editorAnswers.push(() => ({ action: "apply_layout", layoutId: "service/1080x1920/up", values: { boundingBox: { x: 0.3, y: 0.3, width: 0.3, height: 0.3 }, focalPoint: edited.focalPoint } }));
    answers.push(null);
    await P.editSubjectRow(rowOf("A6 Avant"));
    ok(/(^|\n)Template not verified · Preview may be approximate\./.test(dialogs[dialogs.length - 1].message) && !/⚠ Template|Template layout changed/.test(dialogs[dialogs.length - 1].message),
        "Apply: a page that can't be compared → one short neutral 'Template not verified' line (no ⚠)");
    delete GEOMETRY.mismatches; delete GEOMETRY.templateNewer; delete GEOMETRY.templateName; delete GEOMETRY.unverified; delete GEOMETRY.verified;
    // editor Cancel → nothing
    editorAnswers.push(null);
    const nd = dialogs.length;
    await P.editSubjectRow(rowOf("A6 Avant"));
    ok(dialogs.length === nd && fs.readFileSync(storeFile, "utf8") === raw, "editor Cancel → no dialog, nothing saved");

    // re-import over edits: keep / discard asked
    picks.push([ROOT + "/downloads/car_01.json"]);
    answers.push({ pick: /Discard My Adjustments/ });
    await P.importCapsuleForRow(rowOf("A6 Avant"));
    const ri = dialogs[dialogs.length - 1];
    const st3 = readStore().items[P1.toLowerCase()];
    ok(ri.title === "Replace Capsule data?" && /You adjusted/.test(ri.message) && st3.manual === null && Object.keys(st3.layouts).length === 0, "re-import over edits → asked; Discard → imported values only");

    // an INDD open WITH unsaved changes: Apply and ⋯ → Regenerate stop, nothing saved / closed / generated
    unsavedPath.value = A6;
    editorAnswers.push(() => ({ action: "apply_all", layoutId: "", values: { boundingBox: { x: 0.3, y: 0.3, width: 0.3, height: 0.3 }, focalPoint: edited.focalPoint } }));
    const raw2 = fs.readFileSync(storeFile, "utf8"), g4 = calls.generate.length, c4 = calls.closed.length, b4 = calls.backups.length;
    await P.editSubjectRow(rowOf("A6 Avant"));
    const us = dialogs[dialogs.length - 1];
    ok(us.title === "Unsaved changes" && /A6 Avant\.indd is open in InDesign with unsaved changes/.test(us.message) && us.buttons.length === 0,
        "Apply with unsaved changes in the open INDD → 'Unsaved changes' message only");
    ok(fs.readFileSync(storeFile, "utf8") === raw2 && calls.generate.length === g4 && calls.closed.length === c4 && calls.backups.length === b4,
        "… nothing saved, closed, backed up or regenerated");
    await P.regenerateRow(rowOf("A6 Avant"));
    ok(dialogs[dialogs.length - 1].title === "Unsaved changes" && calls.generate.length === g4 && calls.closed.length === c4, "⋯ → Regenerate .indd with unsaved changes → stops, nothing closed");
    unsavedPath.value = "";

    // changed photo → stale → Missing Detection Data again until confirmed
    fs.writeFileSync(P1, Buffer.concat([jpeg(6000, 4000), Buffer.from([0, 0, 0])]));
    answers.push(null);
    await P.confirmCapsuleCoverage([rowOf("A6 Avant")]);
    ok(/1 photo changed after the Capsule JSON was imported/.test(dialogs[dialogs.length - 1].message), "photo replaced on disk → flagged before Generate (stale)");

    // Regenerate .indd (⋯) in Capsule mode also checks coverage first
    answers.push(null);
    const g3 = calls.generate.length;
    await P.regenerateRow(rowOf("A3"));
    ok(dialogs[dialogs.length - 1].title === "Missing Detection Data" && calls.generate.length === g3, "⋯ → Regenerate .indd: Missing Detection Data prompt first; Cancel → nothing");
    ok(!fs.existsSync(ROOT + "/tpl/SERVICE_Template_DataMerge.indd.bak") && fs.readFileSync(TPL, "utf8") === "template", "Template Set file untouched");

    // Paste Capsule JSON (the box in step 3): the designer picks the photo; nothing is guessed
    const COPIED = JSON.stringify(CAPSULE);
    const box = nodes["capsule-paste-text"], sel = nodes["capsule-paste-photo"], imp = nodes["btn-capsule-paste-import"], pst = () => text("capsule-paste-status");
    const raw5 = fs.readFileSync(storeFile, "utf8");
    await P.refreshCapsuleSummary();
    const labels = sel.children.map((o) => o.textContent);
    ok(labels.length === 4 && labels[0] === "Choose the photo this JSON was made from…" && labels.indexOf("A3 — A3/hero.jpg · no data") !== -1 && labels.indexOf("A6 Avant — A6/car_01.jpg · photo changed") !== -1,
        "photo list: one entry per matched photo with products + status, nothing chosen: " + labels.join(" | "));
    box.value = "{ broken"; await box.fire("input");
    ok(/^✗ Not a valid Capsule JSON:\n• not valid JSON/.test(pst()) && imp.disabled, "invalid paste → reason shown, Import disabled");
    box.value = "```json\n" + COPIED + "\n```"; await box.fire("input");
    ok(/^✓ Valid — box x 0\.067/.test(pst()) && /Note — the bounding box touches/.test(pst()) && /Choose the photo it was made from/.test(pst()) && imp.disabled,
        "valid paste (fenced) → ✓ + notes, but Import disabled until a photo is chosen");
    sel.value = P3; await sel.fire("change");
    ok(!imp.disabled && !/Choose the photo/.test(pst()), "photo chosen → Import enabled");
    await imp.fire("click");
    const s5 = readStore().items[P3.toLowerCase()];
    ok(s5 && /^Pasted \d{4}-\d\d-\d\d \d\d:\d\d$/.test(s5.auto.sourceFile) && s5.pixelSize.width === 1080 && Math.abs(s5.auto.boundingBox.x - 0.067434) < 1e-6 && fs.readFileSync(storeFile, "utf8") !== raw5,
        "Import for This Photo → stored for A3's photo, source 'Pasted <date time>', pixel size read");
    ok(/✓ Capsule data pasted for A3\/hero\.jpg \(A3\)/.test(text("capsule-message")), "message: " + text("capsule-message").split("\n")[0]);
    ok(box.value === "" && sel.value === "" && imp.disabled && sel.children.some((o) => o.textContent === "A3 — A3/hero.jpg · has data"), "after import: box cleared, photo choice reset, list shows 'has data'");
    // Paste Capsule JSON button: the clipboard into the box (UXP returns { "text/plain": … })
    global.navigator = { clipboard: { readText: async () => ({ "text/plain": COPIED.replace("0.533717114", "0.5") }) } };
    await nodes["btn-capsule-paste"].fire("click");
    ok(box.value === COPIED.replace("0.533717114", "0.5") && /^✓ Valid/.test(pst()), "Paste Capsule JSON → clipboard text in the box, validated");
    global.navigator = { clipboard: { readText: async () => { throw new Error("denied"); } } };
    await nodes["btn-capsule-paste"].fire("click");
    ok(/Couldn't read the clipboard — click in the box below and press ⌘V/.test(text("capsule-message")) && /^✓ Valid/.test(pst()), "clipboard unreadable → asks for ⌘V, the box is kept");
    // ⋯ → Paste Capsule JSON (Step 3): selects that photo; replacing existing data asks first
    answers.push({ pick: /Paste Capsule JSON \(Step 3\)/ });
    await P.productActions(rowOf("Q5"));
    ok(!nodes["advanced-body"].classList.contains("hidden") && text("advanced-chevron") === "▾", "⋯ → Paste opens Advanced Options (the paste box is in it)");
    ok(sel.value === P2 && /Paste the Capsule JSON into the box in step 3 — Q5\/car_02\.png \(Q5\) is selected/.test(text("gen-message")), "⋯ → Paste: Q5's photo selected in step 3");
    const raw6 = fs.readFileSync(storeFile, "utf8");
    answers.push(null); // Cancel at "Replace Capsule data?"
    await imp.fire("click");
    ok(dialogs[dialogs.length - 1].title === "Replace Capsule data?" && fs.readFileSync(storeFile, "utf8") === raw6 && box.value !== "", "photo with data → asked first; Cancel → nothing stored, the box kept");
    answers.push({ pick: /^Replace$/ });
    await imp.fire("click");
    ok(readStore().items[P2.toLowerCase()].auto.focalPoint.x === 0.5 && /✓ Capsule data pasted for Q5\/car_02\.png \(Q5\)/.test(text("capsule-message")), "Replace → stored for Q5");

    // ---------- Detect with Creative Workflow ----------
    // state here: A6 (P1) photo changed → stale; Q5 (P2) and A3 (P3) have pasted data
    const sizeOf = (p) => fs.statSync(p).size;
    const photoOfUpload = (paths) => paths.map((sp) => { const put = wfb.puts.find((x) => x.storagePath === sp); return [P1, P2, P3].find((p) => sizeOf(p) === put.bytes); });
    const W = (x) => ({ ok: true, focalPoint: { x: x + 0.1, y: 0.55, normalized: true }, boundingBox: { x, y: 0.3, width: 0.5, height: 0.6, normalized: true }, source: "detect-focal-point" });
    let raw7 = fs.readFileSync(storeFile, "utf8");
    // no backend connection → explained, nothing uploaded
    await nodes["btn-capsule-workflow"].fire("click");
    ok(/needs the team backend connection \(plugin\/backend\.config\.json\).*paste or import/.test(text("capsule-message")) && wfb.puts.length === 0, "no backend.config.json → explained, paste/import suggested, nothing uploaded");
    wfb.config = { baseUrl: BACKEND, pluginKey: "KEY" };
    // the choice dialog; Cancel → nothing
    answers.push(null);
    await nodes["btn-capsule-workflow"].fire("click");
    const wd1 = dialogs[dialogs.length - 1];
    ok(wd1.title === "Detect with Creative Workflow" && wd1.buttons.join("|") === "Detect 1 photo|Re-detect All 3 photos|Check Placement…" && /1 photo without data or changed · 2 photos already with Capsule data/.test(wd1.message) && /Adobe credits/.test(wd1.message),
        "dialog: detect the photos without data/changed, or re-detect all; credits mentioned");
    ok(/Re-detecting replaces the stored subject boxes of those photos\. For photos with your adjustments you are asked whether to keep or discard them\./.test(wd1.message),
        "re-detection states that stored boxes are replaced and adjustments are asked about (explicit choice, Cancel possible)");
    ok(wfb.puts.length === 0 && fs.readFileSync(storeFile, "utf8") === raw7, "Cancel → nothing uploaded or stored");
    // detect the changed photo (A6): one upload, one batch, stored through capsule.js, no longer stale
    wfb.results = (paths) => photoOfUpload(paths).map((p, i) => Object.assign({ index: i }, W(p === P1 ? 0.12 : 0.2)));
    answers.push({ pick: /^Detect 1 photo$/ });
    await nodes["btn-capsule-workflow"].fire("click");
    const e1 = readStore().items[P1.toLowerCase()];
    ok(wfb.puts.length === 1 && wfb.detectCalls.length === 1 && wfb.detectCalls[0].length === 1 && photoOfUpload(wfb.detectCalls[0])[0] === P1, "only the changed photo uploaded (its own bytes), one batch");
    ok(e1 && e1.auto.boundingBox.x === 0.12 && /^Creative Workflow · \d{4}-\d\d-\d\d \d\d:\d\d · 0000abcd$/.test(e1.auto.sourceFile) && e1.photo.size === sizeOf(P1) && e1.pixelSize.width === 6000,
        "A6 stored via capsule.js with source 'Creative Workflow · <date> · <batch>', current photo fingerprint, pixel size");
    ok(/^Creative Workflow: ✓ 1 detected — /.test(text("capsule-message")) && /✓ A6 Avant — A6\/car_01\.jpg/.test(text("capsule-message")) && !/SECRET|files\.example|sig=/.test(text("capsule-message")),
        "per-photo result shown; no upload URL in the message: " + text("capsule-message").split("\n")[0]);
    ok(text("capsule-summary") === "3 subjects detected successfully" && !nodes["capsule-summary"].classList.contains("sp-warn"), "summary: no longer stale: " + text("capsule-summary"));
    ok(nodes["btn-open-workflow"].classList.contains("is-disabled") === nodes["btn-open-workflow"].disabled, "Open Workflow ↗ greyed out exactly when disabled (is-disabled class)");
    ok(text("btn-capsule-workflow") === "Re-detect Subjects", "every photo has data → main button 'Re-detect Subjects'");
    ok(text("detect-status") === "3/3 detected" && nodes["detect-status"].classList.contains("pill-green"), "status pill when every photo has data: " + text("detect-status") + " (green)");

    // re-detect all, with an adjusted photo → keep my adjustments; results out of order; one run failed
    const st8 = readStore();
    st8.items[P2.toLowerCase()].manual = { boundingBox: { x: 0.05, y: 0.05, width: 0.5, height: 0.5 }, focalPoint: null };
    fs.writeFileSync(storeFile, JSON.stringify(st8));
    wfb.results = (paths) => photoOfUpload(paths).map((p, i) => p === P3 ? { index: i, ok: false, error: "workflow run failed: input asset not reachable (403)" } : Object.assign({ index: i }, W(p === P2 ? 0.33 : 0.13))).reverse();
    answers.push({ pick: /^Re-detect All 3 photos$/ }, { pick: /Keep My Adjustments/ });
    await nodes["btn-capsule-workflow"].fire("click");
    const keepDlg = dialogs[dialogs.length - 1];
    const s9 = readStore().items;
    ok(keepDlg.title === "Replace Capsule data?" && /1 photo has your adjustments/.test(keepDlg.message) && /Q5\/car_02\.png/.test(keepDlg.message), "adjusted photo → keep/discard asked");
    ok(wfb.detectCalls[1].length === 3 && s9[P2.toLowerCase()].auto.boundingBox.x === 0.33 && s9[P2.toLowerCase()].manual.boundingBox.x === 0.05 && s9[P1.toLowerCase()].auto.boundingBox.x === 0.13,
        "3 photos in one batch; results matched by index although returned out of order; Q5 adjustment kept");
    ok(s9[P3.toLowerCase()].auto.sourceFile !== undefined && !/^Creative Workflow/.test(s9[P3.toLowerCase()].auto.sourceFile) && /✗ A3 — A3\/hero\.jpg: workflow run failed: input asset not reachable \(403\)/.test(text("capsule-message")) && /✓ 2 detected · ✗ 1 not detected/.test(text("capsule-message")),
        "failed run → that photo keeps its previous data, error shown per photo");
    // discard adjustments
    answers.push({ pick: /^Re-detect All 3 photos$/ }, { pick: /Discard My Adjustments/ });
    wfb.results = (paths) => paths.map((sp, i) => Object.assign({ index: i }, W(0.15)));
    await nodes["btn-capsule-workflow"].fire("click");
    ok(readStore().items[P2.toLowerCase()].manual === null && readStore().items[P2.toLowerCase()].auto.boundingBox.x === 0.15, "Discard My Adjustments → imported values only");

    // a photo that changes during detection is not stored (and is stale afterwards)
    const before10 = readStore().items[P3.toLowerCase()].auto.boundingBox.x;
    wfb.onDone = () => { if (sizeOf(P3) === 23) fs.writeFileSync(P3, Buffer.concat([fs.readFileSync(P3), Buffer.from([1, 2, 3, 4])])); };
    wfb.results = (paths) => paths.map((sp, i) => Object.assign({ index: i }, W(0.4)));
    answers.push({ pick: /^Re-detect All 3 photos$/ });
    await nodes["btn-capsule-workflow"].fire("click");
    wfb.onDone = null;
    ok(readStore().items[P3.toLowerCase()].auto.boundingBox.x === before10 && /✗ A3 — A3\/hero\.jpg: the photo changed during detection — detect it again/.test(text("capsule-message")) && text("capsule-summary") === "1 image may need review" && /⚠ photo changed since detection/.test(text("detect-details-list")),
        "photo changed during the run → not stored, reported, marked stale");
    // invalid detection from the backend → rejected by capsule.js
    wfb.results = (paths) => paths.map((sp, i) => ({ index: i, ok: true, focalPoint: { x: 0.5, y: 0.5, normalized: true }, boundingBox: { x: 0.7, y: 0.1, width: 0.6, height: 0.3, normalized: true } }));
    raw7 = fs.readFileSync(storeFile, "utf8");
    answers.push({ pick: /^Detect 1 photo$/ });
    await nodes["btn-capsule-workflow"].fire("click");
    ok(fs.readFileSync(storeFile, "utf8") === raw7 && /✗ A3 — A3\/hero\.jpg: boundingBox\.x \+ width = 1\.3 is greater than 1/.test(text("capsule-message")), "invalid box (x + width > 1) → rejected by the existing capsule.js validation, nothing stored: " + text("capsule-message").split("\n")[1]);
    // backend refuses to start → every photo reported, nothing stored
    wfb.startError = "upload already used by another detection: SUB_x.png";
    answers.push({ pick: /^Detect 1 photo$/ });
    await nodes["btn-capsule-workflow"].fire("click");
    wfb.startError = null;
    ok(fs.readFileSync(storeFile, "utf8") === raw7 && /✗ A3 — A3\/hero\.jpg: Creative Workflow could not be started: upload already used/.test(text("capsule-message")), "capsule-detect refused → reported per photo, nothing stored");
    // ⋯ menu: per product; Missing Detection Data dialog offers it too
    answers.push({ pick: /^Detect Subject…$/ }, { pick: /^Detect 1 photo$/ });
    wfb.results = (paths) => paths.map((sp, i) => Object.assign({ index: i }, W(0.21)));
    const calls11 = wfb.detectCalls.length;
    await P.productActions(rowOf("A3"));
    ok(wfb.detectCalls.length === calls11 + 1 && wfb.detectCalls[calls11].length === 1 && readStore().items[P3.toLowerCase()].auto.boundingBox.x === 0.21 && /Creative Workflow: ✓ 1 detected/.test(text("gen-message")),
        "⋯ → Detect with Creative Workflow… on one product → only its photo; result in the product area");
    ok(!nodes["btn-capsule-workflow"].disabled && wfb.detectCalls.every((c) => c.every((sp) => /^subject\/uploads\/SUB_\d{12}-\d{13}\.(png|jpg)$/.test(sp))), "button enabled again; only subject-upload-url paths sent to capsule-detect");

    // ---------- Creative Workflow placement, SHADOW mode ----------
    const capsuleBefore = fs.readFileSync(storeFile, "utf8");
    const genBefore = calls.generate.length;
    const placeFile = OUT + "/placement_plans.json";
    answers.push({ pick: /^Check Placement…$/ }, null); // choose it, then Cancel at the confirmation
    await nodes["btn-capsule-workflow"].fire("click");
    const conf = dialogs[dialogs.length - 1];
    ok(conf.title === "Check Placement with Creative Workflow" && /3 photos · 3 workflow runs \(photo × Template Set\)/.test(conf.message) && /Nothing in InDesign changes/.test(conf.message) && /Adobe credits/.test(conf.message),
        "Check Placement (Shadow): confirmation lists photos / runs / layouts, says InDesign is not changed and credits are used");
    ok(wfb.placeCalls.length === 0 && !fs.existsSync(placeFile), "Cancel → nothing sent or stored");
    const putsBefore = wfb.puts.length;
    answers.push({ pick: /^Check Placement…$/ }, { pick: /^Send 3 Runs$/ });
    await nodes["btn-capsule-workflow"].fire("click");
    const sent = wfb.placeCalls[0];
    ok(wfb.puts.length - putsBefore === 3 && wfb.placeCalls.length === 1 && sent.length === 3 && sent.every((r) => r.request.schema === "posterbatch.placement-request" && r.request.products.length === 1),
        "each photo uploaded once, ONE placement job with 3 runs, each with its product's request — no JSON prepared by hand");
    ok(J(sent.map((r) => [r.request.image.id, r.request.image.pixelSize, r.request.image.format])) === J([["", { width: 6000, height: 4000 }, "jpeg"], ["", { width: 1920, height: 1280 }, "png"], ["", { width: 1080, height: 1350 }, "jpeg"]]) ||
        (J(sent.map((r) => [r.request.image.pixelSize, r.request.image.format])) === J([[{ width: 6000, height: 4000 }, "jpeg"], [{ width: 1920, height: 1280 }, "png"], [{ width: 1080, height: 1350 }, "jpeg"]]) &&
            sent.every((r) => /^I[0-9a-f]{8}$/.test(r.request.image.id)) && new Set(sent.map((r) => r.request.image.id)).size === 3),
        "pixel size + format read from each photo (as Image Extension reads them); photo ids opaque and unique per run");
    ok(sent.every((r) => !/car_0|hero|A6 Avant|Q5|A3|Herbst|_DataMerge/.test(J(r.request)) && r.request.products.every((p) => /^P\d\d$/.test(p.productId))),
        "opaque ids: no headline, product id, photo or template name in any request sent to Adobe");
    const pstore = JSON.parse(fs.readFileSync(placeFile, "utf8"));
    const items = Object.values(pstore.items);
    ok(pstore.schema === "posterbatch.placement-plan-store" && items.length === 3 && items.every((i) => i.shadow.status === "match" && i.plan && i.requestHash && /^batch-a1b8998f-test-1$/.test(i.batchId)),
        "placement_plans.json: 3 photo × Template Set entries, each with plan, request hash, batch and shadow result 'match'");
    ok(/^Creative Workflow placement: ✓ 3 identical — nothing placed yet \(Placement calculation: Local\)\./.test(text("capsule-message")) && /✓ A6 Avant — A6\/car_01\.jpg · service: \d+ layout plans identical to the plugin.* — computed from the workflow's own detection: comparison only, never applied/.test(text("capsule-message")),
        "message: per photo 'identical to the plugin' + published workflow's plans marked comparison-only: " + text("capsule-message").split("\n")[0]);
    {
        const cs = JSON.parse(fs.readFileSync(storeFile, "utf8")).items;
        // the photo of each sent request: through the plugin's LOCAL mapping (stored item), never through the request
        const itemOf = (r) => Object.values(JSON.parse(fs.readFileSync(placeFile, "utf8")).items).find((i) => J(i.request) === J(r.request));
        ok(sent.every((r) => { const it = itemOf(r); const e = it && Object.values(cs).find((x) => x.imagePath.toLowerCase() === it.imagePath.toLowerCase());
            return e && it.ids && it.ids.image === r.request.image.id && Object.values(it.ids.products).length === r.request.products.length && r.request.subject && r.request.subject.source === "capsule" && r.request.subject.boundingBox.x === e.auto.boundingBox.x && r.request.subject.boundingBox.width === e.auto.boundingBox.width && r.request.subject.focalPoint.y === e.auto.focalPoint.y; }),
            "Phase G: every request carries the STORED Capsule box + focal point (request.subject), edits as subjectOverrides");
    }
    ok(calls.generate.length === genBefore && fs.readFileSync(storeFile, "utf8") === capsuleBefore, "shadow mode: nothing generated, Capsule data unchanged — InDesign placement not touched");
    wfb.placeTamper = true;
    answers.push({ pick: /^Check Placement…$/ }, { pick: /^Send 3 Runs$/ });
    await nodes["btn-capsule-workflow"].fire("click");
    wfb.placeTamper = false;
    ok(/✓ 2 identical · ⚠ 1 differ/.test(text("capsule-message")) && /⚠ A6 Avant — A6\/car_01\.jpg · service: differs from the plugin — plan\.plans\.0\.graphicBounds\.0/.test(text("capsule-message")),
        "a workflow plan that differs is shown with the differing value's path");
    ok(Object.values(JSON.parse(fs.readFileSync(placeFile, "utf8")).items).filter((i) => i.shadow.status === "differs").length === 1, "… and stored as 'differs'");
    answers.push({ pick: /^Check Placement…$/ }, { pick: /^Send 1 Run$/ });
    await P.productActions(rowOf("A3"));
    const last = wfb.placeCalls[wfb.placeCalls.length - 1];
    const heroItem = Object.values(JSON.parse(fs.readFileSync(placeFile, "utf8")).items).find((i) => /hero\.jpg$/.test(i.imagePath));
    ok(last.length === 1 && heroItem && J(heroItem.request) === J(last[0].request) && /✓ 1 identical/.test(text("gen-message")), "⋯ → Check Placement with Creative Workflow… → only that product's photo; result in the product area");

    // ---------- Review warnings after Commit: explicit acknowledgement ----------
    {
        const Q = rowOf("Q5"), QI = inddOf("Q5"), R3 = rowOf("A3"), RI = inddOf("A3");
        const C1 = "service_up 1200x1200: low text contrast — headline White RGB reaches Lc 37.03 in its weakest part (needs Lc 45); best of the selected colours";
        const C2 = "service_up 1080x1920: low text contrast — subline Audi Black RGB reaches Lc 41.2 in its weakest part (needs Lc 45); best of the selected colours";
        const T1 = "service_footer 1200x1200: headline/subline doesn't fit its frame";
        const label = (r = Q, i = QI) => P.STATE_LABEL[P.displayState(P.rowState(r), P.getStatus(i))];
        const lines = (r = Q, i = QI) => P.detailLines(r, P.rowState(r), P.getStatus(i)).map((l) => [l[0], l[1], !!(l[2] && l[2].acknowledged)]);
        // Product settings: summary rows + alert lines exactly as the dialog gets them
        const settings = (r = Q, i = QI) => P.productSummary(P.productStatusLines(P.getStatus(i), P.rowState(r)));
        const amber = (ls) => ls.filter((l) => l[0] === "detail-warning").map((l) => l[1]);
        const grey = (ls) => ls.filter((l) => l[0] === "detail-muted").map((l) => l[1]);
        const rowNode = () => { P.renderTable(); return nodes["results"].children.find((r) => r.children[0] && r.children[0].children[0] && r.children[0].children[0].textContent === "Q5"); };
        const allText = (n) => [n.textContent].concat((n.children || []).map(allText)).join(" ");
        const lastDialog = () => dialogs[dialogs.length - 1];
        const detailsOf = (d) => ((d.entries || []).find((e) => e && e.details) || {}).details || "";
        const noDetails = (d) => !(d.entries || []).some((e) => e && e.details); // Commit dialogs have no "View details"
        const noteOf = (d) => ((d.entries || []).find((e) => e && e.status) || { status: [] }).status.map((x) => x[1]).join(" ");
        const fresh = (i, warnings) => P.setStatus(i, { status: warnings.length ? "review" : "ready", warnings, error: "", committedAt: null, exportedAt: null, image: { status: "not_required" }, subject: null });
        fresh(QI, [C1, C2]); check.warnings[QI] = [C1, C2];
        fresh(RI, []); check.warnings[RI] = [];

        // ----- before Commit -----
        ok(P.rowState(Q) === "review" && label()[0] === "⚠ Needs Review" && label()[1] === "status-review", "before Commit: '⚠ Needs Review' (amber)");
        ok(JSON.stringify(lines()) === JSON.stringify([["detail-muted", "Image ✓ Covered", false], ["detail-warning", "⚠ Low text contrast · 2", false]]), "before Commit: one amber 'Low text contrast · 2' line");
        ok(JSON.stringify(settings().alerts.map((l) => [l[0], l[1]])) === JSON.stringify([["detail-warning", "⚠ Low text contrast · 2"]]), "Product settings before Commit: the same amber line");
        ok((allText(rowNode()).match(/needs review/gi) || []).length === 1, "no duplicate 'Needs Review' labels in the row");

        // ----- Commit with warnings: Cancel, then Acknowledge & Commit -----
        answers.push(null);
        await P.commitRow(Q);
        const cd = lastDialog();
        ok(cd.title === "Commit with Warnings" && cd.buttons.join() === "Acknowledge & Commit" && cd.message === "2 warnings will stay visible as notices.\nAcknowledging doesn't fix them." && noDetails(cd)
            && P.productDetailText(Q, P.products().get(Q), P.getStatus(QI)).indexOf(C1) !== -1,
            "valid APCA + warnings: short 'Commit with Warnings' (2 lines, Acknowledge & Commit / Cancel); no View details — the warnings with their scores are in Product Details");
        ok(P.rowState(Q) === "review" && !P.getStatus(QI).committedAt && !P.getStatus(QI).acknowledgedWarnings, "Cancel → still Needs Review, nothing acknowledged");
        answers.push({ pick: /^Acknowledge & Commit$/ });
        await P.commitRow(Q);
        let st = P.getStatus(QI);
        const firstCommit = st.committedAt;
        ok(P.rowState(Q) === "committed" && st.acknowledgedWarnings.join("|") === [C1, C2].join("|") && st.acknowledgedAt === st.committedAt, "Acknowledge & Commit → Committed; the exact warning texts recorded");
        ok(st.warnings.join("|") === [C1, C2].join("|"), "original warnings (APCA Lc values) kept unchanged");
        ok(label()[0] === "✓ Committed" && label()[1] === "status-ready", "Committed with acknowledged warnings → green '✓ Committed'");
        ok(JSON.stringify(lines()) === JSON.stringify([["detail-muted", "Image ✓ Covered", false], ["detail-muted", "2 contrast notices · acknowledged", true]]), "list: grey '2 contrast notices · acknowledged', no amber");
        const ps = settings();
        ok(amber(ps.alerts).length === 0 && grey(ps.alerts).length === 2 && grey(ps.alerts)[0] === "2 contrast notices · acknowledged" && /^Committed \d{4}-\d\d-\d\d \d\d:\d\d$/.test(grey(ps.alerts)[1]) && ps.rows.every((r) => r.icon !== "warn"),
            "Product settings: the same grey notice + 'Committed <time>', no amber, no warning icon: " + JSON.stringify(ps.alerts));
        const rn2 = rowNode();
        const ackLine = rn2.children.find((c) => /contrast notices/.test(c.textContent));
        const link = ackLine && ackLine.children.find((c) => c.textContent === "View details");
        ok(link && /detail-muted/.test(ackLine.className) && link.className === "product-detail-link", "row: grey notice line with one 'View details' link");
        ok(rn2.children.some((c) => c.className === "product-actions" && c.children.some((b) => b.textContent === "Recommit .indd")), "committed → 'Recommit .indd'");
        const det = P.productDetailText(Q, P.products().get(Q), st);
        ok(/Acknowledged at Commit .*: 2 warnings/.test(det) && det.indexOf("✓ " + C1) !== -1 && /Lc 37\.03/.test(det), "Details: acknowledgement + every warning with its APCA score");
        answers.push(null);
        const nd0 = dialogs.length;
        await link.fire("click");
        for (let i = 0; i < 50 && dialogs.length === nd0; i++) await new Promise((r) => setTimeout(r, 10));
        const foot = lastDialog().entries.find((e) => e.pdFooter);
        ok(lastDialog().options.windowTitle === "Product settings" && foot.pdFooter.detailsOpen === true && foot.pdFooter.details.indexOf(C1) !== -1, "View details → Product settings with Details open");
        ok(JSON.stringify(P.getStatus(QI).acknowledgedWarnings) === JSON.stringify([C1, C2]) && P.getStatus(QI).committedAt === firstCommit, "opening Details changes nothing");

        // ----- Preview keeps the acknowledgement; a new warning → Needs Review, Commit kept as history -----
        await P.previewRow(Q);
        ok(P.rowState(Q) === "committed" && label()[0] === "✓ Committed" && P.getStatus(QI).acknowledgedWarnings.length === 2, "Preview (output unchanged) → still Committed, acknowledgement kept");
        check.warnings[QI] = [C1, C2, T1];
        await P.previewRow(Q);
        st = P.getStatus(QI);
        ok(st.committedAt === firstCommit && st.acknowledgedWarnings.length === 2 && label()[0] === "⚠ Needs Review" && label()[1] === "status-review",
            "new warning after Commit (Preview) → '⚠ Needs Review'; Commit + acknowledgement kept as history");
        ok(JSON.stringify(amber(lines())) === JSON.stringify(["⚠ Text doesn't fit · 1"]) && grey(lines()).some((t) => t === "2 contrast notices · acknowledged") && grey(lines()).some((t) => /^Committed \d{4}-.* — warnings not acknowledged; not exported until you Recommit \.indd$/.test(t)),
            "list: new warning amber, acknowledged ones grey, earlier Commit as a grey history line (no green): " + JSON.stringify(lines()));
        ok(JSON.stringify(amber(settings().alerts)) === JSON.stringify(["⚠ Text doesn't fit · 1"]) && grey(settings().alerts).some((t) => /— warnings not acknowledged/.test(t)), "Product settings: the same lines");
        ok(!/✓ Committed/.test(allText(rowNode())), "never green 'Committed' next to an unacknowledged warning");

        // ----- Export All: valid committed products go, unacknowledged ones are held back -----
        fresh(RI, []);
        await P.commitRow(R3);
        ok(label(R3, RI)[0] === "✓ Committed" && !P.getStatus(RI).acknowledgedWarnings, "A3: committed without warnings");
        ok(P.exportableRows().map((r) => r.headline).join() === "A3", "Export queue: A3 only — Q5 (unacknowledged warning) held back");
        const ex0 = (calls.exports || []).length;
        await nodes["btn-export"].fire("click");
        const exCall = calls.exports[ex0];
        ok(exCall.paths.join() === RI && exCall.options.acknowledged && JSON.stringify(exCall.options.acknowledged[RI]) === "[]", "Export All: only A3 sent, with its (empty) acknowledgement list as the guard");
        ok(P.rowState(R3) === "exported" && P.rowState(Q) === "committed" && P.getStatus(QI).committedAt === firstCommit && !P.getStatus(QI).exportedAt, "A3 exported; Q5 not exported, its Commit record untouched");
        ok(/✓ Exported 1 product\(s\) · ⚠ 1 not exported — 1 with warnings not acknowledged \(Recommit \.indd to review\)/.test(text("export-message")), "Export message names the held-back product: " + text("export-message").split("\n")[0]);
        const needReview = P.rows().filter((r) => r.status === "matched" && label(r, inddOf(r.headline))[0] === "⚠ Needs Review").length;
        ok(new RegExp(`\\b${needReview} Need Review`).test(text("status-counts")) && /1 Exported/.test(text("status-counts")) && !/Committed/.test(text("status-counts")) && label()[0] === "⚠ Needs Review",
            "counts match the labels: Q5 counted as Need Review, not Committed: " + text("status-counts"));

        // ----- Recommit with warnings: Cancel keeps the earlier Commit + acknowledgement -----
        answers.push(null);
        await P.commitRow(Q);
        const rd = lastDialog();
        st = P.getStatus(QI);
        ok(rd.title === "Recommit with Warnings" && rd.message === "3 warnings will stay visible as notices.\nAcknowledging doesn't fix them." && noDetails(rd),
            "explicit Recommit with warnings asks again (short, no details)");
        ok(st.committedAt === firstCommit && st.acknowledgedWarnings.join("|") === [C1, C2].join("|") && /keeps its earlier Commit \(its warnings still need review before Export\)/.test(text("gen-message")), "Recommit → Cancel: earlier Commit + acknowledgement preserved, said so");
        answers.push({ pick: /^Acknowledge & Commit$/ });
        await P.commitRow(Q);
        st = P.getStatus(QI);
        ok(st.acknowledgedWarnings.length === 3 && st.committedAt !== firstCommit && label()[0] === "✓ Committed" && P.exportableRows().map((r) => r.headline).join() === "Q5", "Acknowledge & Recommit → Committed, all 3 acknowledged, back in the Export queue");
        ok(JSON.stringify(lines().slice(1)) === JSON.stringify([["detail-muted", "2 contrast notices, 1 text-fit notice · acknowledged", true]]), "all acknowledged groups on one grey line (one 'View details')");

        // ----- Export-time guard: a warning that appears after Commit blocks that product only -----
        const T2 = "service_up 1200x1200: footer doesn't fit its frame";
        check.warnings[QI] = [C1, C2, T1, T2];
        const ex1 = calls.exports.length;
        await nodes["btn-export"].fire("click");
        st = P.getStatus(QI);
        ok(calls.exports[ex1].paths.join() === QI && calls.exports[ex1].options.acknowledged[QI].length === 3, "Export All sends Q5 with its 3 acknowledged warnings");
        ok(!st.exportedAt && st.committedAt && label()[0] === "⚠ Needs Review" && amber(lines()).join() === "⚠ Text doesn't fit · 1", "warning new at export time → not exported, Needs Review, Commit record kept");
        check.warnings[QI] = [C1, C2, T1];
        answers.push({ pick: /^Acknowledge & Commit$/ });
        await P.commitRow(Q);
        await nodes["btn-export"].fire("click");
        ok(P.rowState(Q) === "exported" && label()[0] === "✓ Exported" && P.getStatus(QI).acknowledgedWarnings.length === 3, "after Recommit → exported; acknowledgement kept");
        P.setStatus(QI, { warnings: [C1, C2, T1, T2] });
        ok(label()[0] === "⚠ Needs Review" && grey(lines()).some((t) => /^Exported \d{4}-.* — warnings not acknowledged since; Recommit \.indd before exporting again$/.test(t)), "exported product with a new warning → Needs Review + grey 'Exported <time>' history");

        // ----- legacy Commit (before acknowledgements existed) -----
        P.setStatus(QI, { status: "review", warnings: [C1], committedAt: "2026-11-01T10:00:00Z", exportedAt: null, acknowledgedWarnings: undefined, acknowledgedAt: undefined });
        delete P.getStatus(QI).acknowledgedWarnings; delete P.getStatus(QI).acknowledgedAt;
        check.warnings[QI] = [C1];
        ok(P.rowState(Q) === "committed" && label()[0] === "⚠ Needs Review" && amber(lines()).join() === "⚠ Low text contrast · 1" && grey(lines()).some((t) => /^Committed 2026-11-01 \d\d:\d\d — warnings not acknowledged/.test(t)),
            "legacy Commit with warnings, no acknowledgement → Needs Review (amber) + historical Commit (grey); never treated as acknowledged");
        ok(JSON.stringify(amber(settings().alerts)) === JSON.stringify(["⚠ Low text contrast · 1"]) && grey(settings().alerts).some((t) => /^Committed 2026-11-01/.test(t)), "legacy: Product settings shows the same");
        ok(P.exportableRows().length === 0, "legacy: held back from Export");
        answers.push(null);
        await P.commitRow(Q);
        ok(P.getStatus(QI).committedAt === "2026-11-01T10:00:00Z" && !P.getStatus(QI).acknowledgedWarnings && noDetails(lastDialog()), "legacy: Recommit → Cancel keeps the historical Commit record");
        answers.push({ pick: /^Acknowledge & Commit$/ });
        await P.commitRow(Q);
        ok(P.getStatus(QI).acknowledgedWarnings.join() === C1 && label()[0] === "✓ Committed" && P.exportableRows().map((r) => r.headline).join() === "Q5", "legacy: acknowledge & recommit → Committed, exportable");

        // ----- acknowledged image-coverage warnings: grey in the list AND in Product settings -----
        const IMG = "service_up 1200x1200: image doesn't cover its frame (bottom 400 pt)";
        P.setStatus(QI, { status: "review", warnings: [IMG], committedAt: "2026-11-27T11:00:00Z", exportedAt: null, acknowledgedWarnings: [IMG], acknowledgedAt: "2026-11-27T11:00:00Z", image: { status: "extension_available", pages: 1 } });
        const imgRow = settings().rows.find((r) => r.label === "Extension available");
        ok(label()[0] === "✓ Committed" && lines().find((l) => /^Image ↗ Extension available/.test(l[1]))[0] === "detail-muted" && imgRow && imgRow.icon === "info",
            "acknowledged image warning: grey Image line in the list, no ⚠ icon in Product settings: " + JSON.stringify(imgRow));
        P.setStatus(QI, { acknowledgedWarnings: [] });
        ok(label()[0] === "⚠ Needs Review" && lines().find((l) => /^Image ↗/.test(l[1]))[0] === "detail-warning" && settings().rows.find((r) => r.label === "Extension available").icon === "warn",
            "not acknowledged: amber Image line + ⚠ icon in both places");

        // ----- only what the dialog showed is acknowledged -----
        fresh(QI, [C1]); check.warnings[QI] = [C1]; check.atCommit = [C1, T1];
        answers.push({ pick: /^Acknowledge & Commit$/ });
        await P.commitRow(Q);
        check.atCommit = null;
        ok(P.getStatus(QI).acknowledgedWarnings.join("|") === C1 && label()[0] === "⚠ Needs Review" && amber(lines()).join() === "⚠ Text doesn't fit · 1", "a warning found after the dialog is not acknowledged — stays amber");
        P.setStatus(QI, { warnings: [C1.replace("37.03", "36.50")] });
        ok(label()[0] === "⚠ Needs Review" && amber(lines()).join() === "⚠ Low text contrast · 1", "changed warning content (different APCA score) is not covered by the old acknowledgement");

        // ----- output changes invalidate the acknowledgement -----
        const commitAck = () => P.setStatus(QI, { status: "review", warnings: [C1, C2], committedAt: "2026-11-27T10:00:00Z", exportedAt: null, acknowledgedWarnings: [C1, C2], acknowledgedAt: "2026-11-27T10:00:00Z", image: { status: "extended", versions: [{ version: 1 }] },
            commitFile: { path: QI, sha256: "0".repeat(64), size: 1, modified: 1, at: "2026-11-27T10:00:00Z" }, commitFileChanged: null });
        check.warnings[QI] = [C1, C2];
        commitAck();
        P.recordGeneration({ generated: [{ inddPath: QI, warnings: ["WARNING " + C1, "WARNING " + C2], image: null, subject: null }], failed: [] });
        ok(P.rowState(Q) === "review" && !P.getStatus(QI).acknowledgedWarnings && !P.getStatus(QI).commitFile && label()[0] === "⚠ Needs Review", "Generate / Regenerate (same warnings) → Needs Review, acknowledgement + Commit fingerprint not carried forward");
        commitAck();
        await P.extendRow(Q, "use_existing");
        ok(P.rowState(Q) === "review" && !P.getStatus(QI).acknowledgedWarnings, "Image Extension (re-applies text colours) → Needs Review, acknowledgement dropped");
        commitAck();
        await P.toggleExtension(Q, false);
        ok(P.rowState(Q) === "review" && !P.getStatus(QI).acknowledgedWarnings, "Hide Extension → Needs Review, acknowledgement dropped");
        check.warnings[QI] = [];
        commitAck();
        await P.toggleExtension(Q, true);
        ok(P.rowState(Q) === "ready" && !P.getStatus(QI).acknowledgedWarnings && label()[0] === "✓ Ready", "Show Extension, no warnings → Ready (not Committed)");

        // ----- Commit without warnings: plain Committed -----
        fresh(QI, []);
        const nd = dialogs.length;
        await P.commitRow(Q);
        ok(dialogs.length === nd && P.rowState(Q) === "committed" && !P.getStatus(QI).acknowledgedWarnings && label()[0] === "✓ Committed" && lines().length === 1, "Commit with no warnings → '✓ Committed', no dialog, no notices");
        ok(new Set(["ready", "review", "committed", "committed-review"].map((k) => P.STATE_LABEL[k].join("/"))).size === 3 && P.STATE_LABEL["committed-review"].join() === P.STATE_LABEL["review"].join() && P.STATE_LABEL["committed"].join() === P.STATE_LABEL["committed-ack"].join(),
            "labels: Ready / Needs Review (also for an unacknowledged Commit) / Committed (+ grey notices when acknowledged)");

        // ----- committed file integrity (fingerprint of the saved INDD) -----
        {
            const A6 = rowOf("A6 Avant"), A6I = inddOf("A6 Avant");
            const sha = (b) => require("crypto").createHash("sha256").update(b).digest("hex");
            const exportOnce = async () => { const n0 = calls.exports.length; await nodes["btn-export"].fire("click"); return calls.exports.slice(n0).map((c) => c.paths.map((x) => path.basename(x)).join()).join("|"); };
            ok(P.sha256Hex(new Uint8Array(Buffer.from("abc"))) === sha(Buffer.from("abc")) && P.sha256Hex(new Uint8Array(0)) === sha(Buffer.alloc(0)), "SHA-256 helper = standard SHA-256");
            fs.writeFileSync(QI, "INDD Q5 v1 " + "x".repeat(200)); fs.writeFileSync(RI, "INDD A3 v1 " + "y".repeat(200)); fs.writeFileSync(A6I, "INDD A6 v1 " + "z".repeat(200));
            check.warnings[QI] = [C1]; check.warnings[RI] = []; check.warnings[A6I] = [];
            fresh(QI, [C1]); fresh(RI, []); fresh(A6I, []);
            answers.push({ pick: /^Acknowledge & Commit$/ });
            await P.commitRow(Q);
            await P.commitRow(R3);
            const fq = P.getStatus(QI).commitFile;
            ok(fq && fq.sha256 === sha(fs.readFileSync(QI)) && fq.size === fs.statSync(QI).size && fq.path === QI && fq.at === P.getStatus(QI).committedAt,
                "Commit records the saved INDD's fingerprint (SHA-256 + size + modification time) for that product's file");
            // Commit itself doesn't invalidate it: an immediate full re-check passes
            ok(await P.checkCommitFiles([Q, R3], true) === 0 && label()[0] === "✓ Committed" && label(R3, RI)[0] === "✓ Committed", "the fingerprint matches straight after Commit (Commit doesn't invalidate itself)");
            // unchanged file: reopening / previewing / inspecting keeps the Commit
            answers.push(null);
            await P.productActions(Q);
            await P.previewRow(Q);
            await P.refreshProducts();
            ok(!P.getStatus(QI).commitFileChanged && label()[0] === "✓ Committed" && P.exportableRows().map((r) => r.headline).sort().join() === "A3,Q5", "unchanged INDD: Product settings, Preview and a refresh keep it Committed + exportable");

            // manual edit + save after Commit (content, size and time change)
            const committedAt = P.getStatus(QI).committedAt;
            fs.appendFileSync(QI, " edited in InDesign"); fs.utimesSync(QI, new Date(), new Date(Date.now() + 5000));
            answers.push(null);
            await P.productActions(Q); // reopening the product re-checks it
            let sq = P.getStatus(QI);
            ok(sq.commitFileChanged && sq.committedAt === committedAt && sq.acknowledgedWarnings.join() === C1 && label()[0] === "⚠ Needs Review" && P.commitFileIssue(sq) === "changed",
                "INDD edited + saved after Commit → Needs Review; Commit time + acknowledgement kept as history");
            ok(grey(lines()).some((t) => /^Committed \d{4}-.* — the \.indd was changed after Commit; not exported until you Recommit \.indd$/.test(t)) && grey(settings().alerts).some((t) => /changed after Commit/.test(t)),
                "list + Product settings: 'the .indd was changed after Commit' (grey history), no green Committed");
            ok(P.exportableRows().map((r) => r.headline).join() === "A3", "changed INDD is not eligible for Export");
            ok(fs.readFileSync(QI, "utf8").endsWith(" edited in InDesign"), "the INDD itself is left as it is (nothing regenerated or overwritten)");
            // cancelled Recommit keeps the history; Acknowledge & Commit takes a new fingerprint
            answers.push(null);
            await P.commitRow(Q);
            sq = P.getStatus(QI);
            ok(/^(Recommit with Warnings|Contrast Not Verified)$/.test(lastDialog().title) && sq.commitFileChanged && sq.committedAt === committedAt && label()[0] === "⚠ Needs Review", "Recommit → Cancel: still changed / Needs Review, earlier Commit kept");
            answers.push({ pick: /^Acknowledge & Commit$/ });
            await P.commitRow(Q);
            sq = P.getStatus(QI);
            ok(!sq.commitFileChanged && sq.commitFile.sha256 === sha(fs.readFileSync(QI)) && label()[0] === "✓ Committed" && P.exportableRows().length === 2, "Acknowledge & Recommit → new fingerprint of the edited INDD, exportable again");

            // same-path replacement keeping size AND modification time: the quick check can't see it, Export's hash does
            const st0 = fs.statSync(QI), len = st0.size;
            fs.writeFileSync(QI, "R".repeat(len)); fs.utimesSync(QI, st0.atime, st0.mtime);
            await P.refreshProducts();
            ok(label()[0] === "✓ Committed", "replaced file with identical size + time: the quick refresh check can't tell (content hash runs at Export)");
            const sent = await exportOnce();
            sq = P.getStatus(QI);
            ok(sent === "A3.indd" && sq.commitFileChanged && !sq.exportedAt && label()[0] === "⚠ Needs Review" && P.rowState(R3) === "exported",
                "Export All: content hash finds the replaced Q5 → not exported, Needs Review; A3 still exported");
            ok(/✓ Exported 1 product\(s\) · ⚠ 1 not exported — 1 changed after Commit/.test(text("export-message")), "Export message: '1 changed after Commit': " + text("export-message").split("\n")[0]);

            // legacy Commit without a fingerprint → held back until recommitted
            P.setStatus(A6I, { status: "ready", warnings: [], inputWarnings: [], committedAt: "2026-11-01T09:00:00Z", exportedAt: null, commitFile: null, commitFileChanged: null, acknowledgedWarnings: null });
            delete P.getStatus(A6I).commitFile;
            ok(label(A6, A6I)[0] === "⚠ Needs Review" && P.commitFileIssue(P.getStatus(A6I)) === "unverified" && grey(lines(A6, A6I)).some((t) => /^Committed 2026-11-01 .* — no file record \(committed before file checks\)/.test(t)),
                "legacy Commit without fingerprint (even without warnings) → Needs Review, 'no file record' history");
            ok(P.exportableRows().every((r) => r !== A6), "legacy Commit without fingerprint is not eligible for Export");
            await P.commitRow(A6);
            ok(P.getStatus(A6I).commitFile.sha256 === sha(fs.readFileSync(A6I)) && label(A6, A6I)[0] === "✓ Committed", "Recommit gives the legacy product a fingerprint → Committed");

            // inaccessible INDD (exists, can't be read) and a missing one
            fs.chmodSync(A6I, 0o000);
            let readable = true; try { fs.readFileSync(A6I); } catch (e) { readable = false; }
            if (!readable) {
                const sent2 = await exportOnce();
                ok(sent2 === "" && P.commitFileIssue(P.getStatus(A6I)) === "unreadable" && label(A6, A6I)[0] === "⚠ Needs Review" && /1 \.indd not readable/.test(text("export-message")),
                    "unreadable INDD → not exported, 'the .indd can't be read' (Commit not cleared): " + text("export-message").split("\n")[0]);
                fs.chmodSync(A6I, 0o644);
                await P.refreshProducts();
                ok(P.commitFileIssue(P.getStatus(A6I)) === "" && label(A6, A6I)[0] === "✓ Committed", "readable again (unchanged) → Committed again");
            } else { fs.chmodSync(A6I, 0o644); ok(true, "(running as a user who can read mode-000 files — unreadable case skipped)"); }
            const moved = A6I + ".moved";
            fs.renameSync(A6I, moved);
            const sent3 = await exportOnce();
            ok(sent3 === "" && P.commitFileIssue(P.getStatus(A6I)) === "unreadable" && P.getStatus(A6I).committedAt && !P.getStatus(A6I).exportedAt, "missing INDD → not exported, Commit record kept");
            fs.renameSync(moved, A6I);
            await P.refreshProducts();

            // several products: each judged on its own
            check.unsaved = { [A6I]: true };
            fs.writeFileSync(RI, "INDD A3 v2 " + "y".repeat(210));
            fresh(RI, []); await P.commitRow(R3);
            answers.push({ pick: /^Acknowledge & Commit$/ });
            await P.commitRow(Q);
            const sent4 = await exportOnce();
            ok(sent4.split(",").sort().join() === "A3.indd,A6 Avant.indd,Q5.indd" && P.rowState(R3) === "exported" && P.rowState(Q) === "exported" && P.rowState(A6) === "committed",
                "Export All, 3 valid products: A3 + Q5 exported; A6 (open with unsaved edits) refused by the export step, the others unaffected");
            ok(/· ⚠ 1 not exported — 1 open with unsaved changes/.test(text("export-message")), "Export message: '1 open with unsaved changes'");
            check.unsaved = {};
        }

        // ----- contrast validity: which saved INDD version the APCA scores belong to -----
        {
            const A6 = rowOf("A6 Avant"), A6I = inddOf("A6 Avant");
            const shaOf = (f) => require("crypto").createHash("sha256").update(fs.readFileSync(f)).digest("hex");
            const exportOnce = async () => { const n0 = calls.exports.length; await nodes["btn-export"].fire("click"); return calls.exports.slice(n0).map((c) => c.paths.map((x) => path.basename(x)).join()).join("|"); };
            const edit = (f, what) => { fs.appendFileSync(f, " " + what); fs.utimesSync(f, new Date(), new Date(Date.now() + 1000 + Math.random() * 100000)); };
            const reopen = async (r) => { answers.push(null); await P.productActions(r); };
            check.extendWrites = true;

            // freshly generated INDD with valid APCA data
            fs.writeFileSync(QI, "INDD Q5 generated " + "c".repeat(300));
            fresh(QI, [C1]); check.warnings[QI] = [C1];
            await P.recordContrastFile(QI, true, true); // what runGenerate does after Generate saved the INDD
            let sq = P.getStatus(QI);
            ok(sq.contrastFile.sha256 === shaOf(QI) && sq.contrastFile.apca === true && P.contrastState(sq) === "measured", "after Generate: contrast record = SHA-256 of the final saved INDD (stored in the plugin, not in the INDD)");
            answers.push({ pick: /^Acknowledge & Commit$/ });
            await P.commitRow(Q);
            ok(lastDialog().title === "Commit with Warnings" && !/APCA|contrast hasn't been checked/.test(lastDialog().message) && !/old score/.test(detailsOf(lastDialog())),
                "fresh APCA data: the short warnings dialog only — no contrast review, scores not marked old");
            ok(label()[0] === "✓ Committed" && !P.getStatus(QI).contrastReview && P.exportableRows().indexOf(Q) !== -1, "fresh APCA data: Committed, exportable, no manual review recorded");
            await reopen(Q); await P.previewRow(Q);
            ok(label()[0] === "✓ Committed" && P.contrastState(P.getStatus(QI)) === "measured", "unchanged INDD: Product settings / Preview / Details keep Committed + measured contrast");

            // manual text colour change (edit + save in InDesign)
            const updatedBefore = P.getStatus(QI).updatedAt;
            edit(QI, "headline recoloured by hand");
            await reopen(Q);
            sq = P.getStatus(QI);
            ok(P.contrastState(sq) === "stale" && sq.commitFileChanged && label()[0] === "⚠ Needs Review" && P.exportableRows().indexOf(Q) === -1,
                "text colour changed by hand → contrast stale, Commit invalid, Needs Review, not exportable");
            ok(amber(lines()).some((t) => t === "⚠ Contrast not re-measured — the .indd changed after the last APCA check"), "list: amber 'Contrast not re-measured'");
            ok(amber(settings().alerts).some((t) => /Contrast not re-measured/.test(t)), "Product settings: the same amber line");
            const det = P.productDetailText(Q, P.products().get(Q), sq);
            ok(/the contrast scores below are OLD/.test(det) && det.indexOf("(old score) " + C1) !== -1, "Details: stored APCA scores marked as old, not current");
            ok(sq.updatedAt === updatedBefore, "file checks don't move the status time (Capsule 'Regenerate to apply' line unaffected)");

            // Recommit after the external edit: explicit contrast review, Cancel keeps everything
            answers.push(null);
            await P.commitRow(Q);
            const rd = lastDialog();
            ok(rd.title === "Contrast Not Verified" && rd.buttons.join() === "Reviewed & Commit" && rd.message === "The text contrast hasn't been checked for this version.\nReview it visually before committing.\n1 warning will be acknowledged."
                && noteOf(rd) === "Manual review does not count as an APCA check." && !rd.entries.some((e) => e && e.details),
                "stale APCA: compact 'Contrast Not Verified' (Reviewed & Commit / Cancel), small note, NO details section");
            sq = P.getStatus(QI);
            ok(sq.commitFileChanged && !sq.contrastReview && label()[0] === "⚠ Needs Review", "Cancel → nothing recorded, still Needs Review, earlier Commit kept as history");
            answers.push({ pick: /^Reviewed & Commit$/ });
            await P.commitRow(Q);
            sq = P.getStatus(QI);
            ok(sq.contrastReview && sq.contrastReview.sha256 === shaOf(QI) && sq.commitFile.sha256 === shaOf(QI) && P.contrastState(sq) === "reviewed",
                "Reviewed & Commit → 'Reviewed manually' bound to this exact file version");
            ok(sq.contrastFile.sha256 !== shaOf(QI) && sq.acknowledgedWarnings.join() === C1, "… not recorded as an APCA pass (contrast record still the old version); warning acknowledged");
            ok(label()[0] === "✓ Committed" && grey(lines()).some((t) => /^Contrast reviewed manually \d{4}-.* \(not an APCA measurement\)$/.test(t)) && grey(settings().alerts).some((t) => /reviewed manually/.test(t)),
                "list + Product settings: Committed + grey 'Contrast reviewed manually (not an APCA measurement)'");
            ok(P.exportableRows().indexOf(Q) !== -1, "manually reviewed + committed → exportable");

            ok(P.contrastState({ contrastFile: { sha256: "a", apca: true }, seenFile: { sha256: "c" }, contrastReview: { sha256: "b", at: "x" } }) === "stale"
                && P.contrastState({ seenFile: { sha256: "c" }, contrastReview: { sha256: "b", at: "x" } }) === "unknown"
                && P.contrastState({ contrastFile: { sha256: "a", apca: true }, seenFile: { sha256: "b" }, contrastReview: { sha256: "b", at: "x" } }) === "reviewed"
                && P.contrastState({ contrastFile: { sha256: "a", apca: false }, seenFile: { sha256: "b" } }) === "none",
                "a manual review only counts for the exact file version it was made on; no APCA run → nothing to validate");
            // another file change voids the manual review
            edit(QI, "background image moved");
            await P.refreshProducts();
            sq = P.getStatus(QI);
            ok(!sq.contrastReview && P.contrastState(sq) === "stale" && label()[0] === "⚠ Needs Review" && P.exportableRows().indexOf(Q) === -1, "background/image changed again → manual review void, stale, not exportable");
            answers.push(null);
            await P.commitRow(Q);
            ok(lastDialog().title === "Contrast Not Verified", "… Recommit asks for the review again");

            // a fresh measurement (Re-extend with Auto Text Color) makes it 'measured' again
            check.extendMeasures = true;
            await P.extendRow(Q, "use_existing");
            check.extendMeasures = false;
            sq = P.getStatus(QI);
            ok(P.contrastState(sq) === "measured" && sq.contrastFile.sha256 === shaOf(QI) && !sq.contrastReview, "Re-extend with Auto Text Color → contrast measured on the new file version");
            // Hide Extension changes the background without measuring → stale
            await P.toggleExtension(Q, false);
            ok(P.contrastState(P.getStatus(QI)) === "stale", "Hide / Show Extension (background changed, not re-measured) → stale");
            // an extension applied without Auto Text Color → stale too
            await P.extendRow(Q, "use_existing");
            ok(P.contrastState(P.getStatus(QI)) === "stale", "Image Extension without Auto Text Color → older APCA scores stale");

            // uncommitted product: manual background change → no longer Ready
            fs.writeFileSync(RI, "INDD A3 generated " + "d".repeat(300));
            fresh(RI, []); check.warnings[RI] = [];
            await P.recordContrastFile(RI, true, true);
            ok(label(R3, RI)[0] === "✓ Ready", "A3 freshly generated, no warnings: Ready");
            edit(RI, "photo swapped by hand");
            await P.refreshProducts();
            ok(label(R3, RI)[0] === "⚠ Needs Review" && amber(lines(R3, RI)).some((t) => /Contrast not re-measured/.test(t)), "uncommitted, background changed by hand → Needs Review (not Ready)");
            const ca0 = calls.exports.length;
            await nodes["btn-commit-all"].fire("click");
            ok(!P.getStatus(RI).committedAt, "Commit All Ready never commits stale contrast silently");
            answers.push({ pick: /^Reviewed & Commit$/ });
            await P.commitRow(R3);
            ok(lastDialog().title === "Contrast Not Verified" && lastDialog().message === "The text contrast hasn't been checked for this version.\nReview it visually before committing." && label(R3, RI)[0] === "✓ Committed",
                "no warnings, stale contrast: just the two-line review dialog → Committed (reviewed manually)");

            // legacy INDD: no record of which version was measured
            fs.writeFileSync(A6I, "INDD A6 legacy " + "e".repeat(300));
            P.setStatus(A6I, { status: "ready", warnings: [], committedAt: null, exportedAt: null, contrastFile: null, contrastReview: null, seenFile: null });
            check.warnings[A6I] = []; check.unsaved = {};
            ok(P.contrastState(P.getStatus(A6I)) === "unknown" && label(A6, A6I)[0] === "✓ Ready", "legacy INDD (no contrast record): unknown — row stays Ready, Commit will ask");
            await nodes["btn-commit-all"].fire("click");
            ok(!P.getStatus(A6I).committedAt && /1 need a contrast review — commit it one by one/.test(text("gen-message")), "Commit All Ready skips it: 'need a contrast review — commit it one by one'");
            answers.push(null);
            await P.commitRow(A6);
            ok(lastDialog().title === "Contrast Not Verified" && !lastDialog().entries.some((e) => e && e.details) && !P.getStatus(A6I).committedAt,
                "legacy: Commit asks for one explicit review; Cancel → not committed");
            answers.push({ pick: /^Reviewed & Commit$/ });
            await P.commitRow(A6);
            ok(P.contrastState(P.getStatus(A6I)) === "reviewed" && label(A6, A6I)[0] === "✓ Committed", "legacy: reviewed manually → Committed");

            // export eligibility across products (+ a Commit made by an earlier build without a contrast record)
            P.setStatus(QI, { committedAt: null }); // Q5 stale & uncommitted
            const st6 = P.getStatus(A6I);
            P.setStatus(A6I, { contrastReview: null }); // as committed by a build without contrast checks
            const sent = await exportOnce();
            ok(sent === "A3.indd" && P.rowState(R3) === "exported" && P.rowState(A6) === "committed" && /1 contrast not verified/.test(text("export-message")),
                "Export All: A3 (reviewed) exported; A6 (committed without contrast record) held back 'contrast not verified': " + text("export-message").split("\n")[0]);
            P.setStatus(A6I, { contrastReview: st6.contrastReview });
            check.extendWrites = false;
        }

        // ----- open documents, Generate-only warnings, Extend with unsaved edits -----
        {
            const MDD = "Missing Detection Data: no Capsule JSON imported for this photo — the original default placement was used";
            // ----- A5: unsaved changes → Save & Review → validate the SAVED file → review → Commit -----
            const shaOf = (f) => require("crypto").createHash("sha256").update(fs.readFileSync(f)).digest("hex");
            const nSaves = () => (calls.saves || []).length;
            const closed0 = calls.closed.length;
            // Cancel before saving: nothing saved, edits stay unsaved, no "failed"
            fs.writeFileSync(RI, "INDD A3 open " + "o".repeat(200));
            fresh(RI, []); check.warnings[RI] = []; await P.recordContrastFile(RI, true, true);
            const b0 = shaOf(RI);
            unsavedPath.value = RI;
            answers.push(null);
            await P.commitRow(R3);
            let dl = lastDialog();
            ok(dl.title === "Unsaved Changes" && dl.buttons.join() === "Save & Review" && /has unsaved changes\.\nSave them, then review before committing\./.test(dl.message),
                "unsaved changes → compact 'Unsaved Changes' dialog with Save & Review / Cancel");
            ok(!P.getStatus(RI).committedAt && nSaves() === 0 && shaOf(RI) === b0 && unsavedPath.value === RI && /nothing saved/.test(text("gen-message")) && !/failed/.test(text("gen-message")),
                "Cancel before saving → nothing saved (file bytes unchanged), edits still unsaved, not committed, no 'failed'");
            // Save & Review → saving changes the file → APCA stale → ONE 'Contrast Not Verified' → Reviewed & Commit
            const nd5 = dialogs.length;
            answers.push({ pick: /^Save & Review$/ }, { pick: /^Reviewed & Commit$/ });
            await P.commitRow(R3);
            let sa = P.getStatus(RI);
            const b1 = shaOf(RI);
            ok(nSaves() === 1 && b1 !== b0 && unsavedPath.value === "", "Save & Review → saved exactly once; the file bytes / fingerprint really changed");
            ok(dialogs.length === nd5 + 2 && dialogs[nd5].title === "Unsaved Changes" && dialogs[nd5 + 1].title === "Contrast Not Verified", "then exactly one review dialog: 'Contrast Not Verified' (APCA measured on the old bytes)");
            ok(sa.committedAt && sa.commitFile.sha256 === b1 && sa.seenFile.sha256 === b1 && sa.contrastReview.sha256 === b1 && sa.contrastFile.sha256 === b0 && P.contrastState(sa) === "reviewed",
                "Commit fingerprint = the SAVED file; manual review bound to it; the old APCA record is NOT presented as a fresh measurement");
            ok(label(R3, RI)[0] === "✓ Committed" && P.exportableRows().indexOf(R3) !== -1 && calls.closed.length === closed0, "→ Committed, exportable; no document closed");
            // Save & Review → valid context, no warnings → Commit directly after the save (no further popup)
            fs.writeFileSync(RI, "INDD A3 none " + "n".repeat(220));
            fresh(RI, []); await P.recordContrastFile(RI, true, false); // no APCA evaluation (Auto Text Color off) → nothing to validate
            unsavedPath.value = RI;
            const nd6 = dialogs.length, s6 = nSaves();
            answers.push({ pick: /^Save & Review$/ });
            await P.commitRow(R3);
            sa = P.getStatus(RI);
            ok(dialogs.length === nd6 + 1 && nSaves() === s6 + 1 && sa.committedAt && sa.commitFile.sha256 === shaOf(RI) && /✓ Committed A3/.test(text("gen-message")),
                "Save & Review, no warnings, nothing to validate → committed straight after the save (only the save dialog)");
            // Cancel AFTER saving: the save stays, no new Commit / acknowledgement, history kept but not exportable, no 'failed'
            fs.writeFileSync(RI, "INDD A3 committed " + "k".repeat(240));
            fresh(RI, []); await P.recordContrastFile(RI, true, true);
            await P.commitRow(R3);
            const before7 = P.getStatus(RI), b7 = shaOf(RI);
            ok(before7.committedAt && before7.commitFile.sha256 === b7, "(A3 committed on its measured file)");
            unsavedPath.value = RI;
            const s7 = nSaves();
            answers.push({ pick: /^Save & Review$/ }, null);
            await P.commitRow(R3);
            sa = P.getStatus(RI);
            ok(nSaves() === s7 + 1 && shaOf(RI) !== b7 && unsavedPath.value === "", "Cancel after saving: the explicit save happened (once)");
            ok(sa.committedAt === before7.committedAt && sa.commitFile.sha256 === b7 && sa.commitFileChanged && !sa.contrastReview && !sa.acknowledgedWarnings,
                "… no new Commit / manual review / acknowledgement; the earlier Commit kept as history, marked 'changed after Commit'");
            ok(label(R3, RI)[0] === "⚠ Needs Review" && P.exportableRows().indexOf(R3) === -1, "… shows Needs Review and is NOT exportable");
            ok(/Saved, not committed — A3: review cancelled/.test(text("gen-message")) && !/failed/.test(text("gen-message")), "… message 'Saved, not committed — review cancelled' (never 'Commit failed')");
            // warnings that only appear after saving are found and must be acknowledged
            const TF = "service_footer 1200x1200: headline/subline doesn't fit its frame";
            fs.writeFileSync(RI, "INDD A3 newwarn " + "w".repeat(260));
            fresh(RI, []); await P.recordContrastFile(RI, true, false);
            check.afterSave = { [RI]: [TF] };
            unsavedPath.value = RI;
            answers.push({ pick: /^Save & Review$/ }, { pick: /^Acknowledge & Commit$/ });
            await P.commitRow(R3);
            dl = lastDialog(); sa = P.getStatus(RI);
            ok(dl.title === "Commit with Warnings" && /^1 warning will stay visible/.test(dl.message) && noDetails(dl) && sa.committedAt && sa.acknowledgedWarnings.join() === TF && sa.commitFile.sha256 === shaOf(RI),
                "new warning after saving → 'Commit with Warnings' lists it → acknowledged + committed on the saved fingerprint");
            check.afterSave = null;
            // a check that still finds warnings but doesn't commit → "needs review", never "failed"
            fresh(RI, [TF]); check.warnings[RI] = [TF]; check.forceNotCommitted = true;
            answers.push({ pick: /^Acknowledge & Commit$/ });
            await P.commitRow(R3);
            check.forceNotCommitted = false; check.warnings[RI] = [];
            ok(/⚠ Not committed: A3 needs review/.test(text("gen-message")) && !/failed/.test(text("gen-message")), "not committed because of warnings → 'needs review', never 'Commit failed'");
            ok(calls.closed.length === closed0 && !(calls.savedOpen || []).length, "no document closed; no second save path used (Commit never saves through the export step)");
            // Commit All Ready: no confirmation in a batch → skipped
            fresh(RI, []); await P.recordContrastFile(RI, true, false);
            unsavedPath.value = RI;
            await nodes["btn-commit-all"].fire("click");
            ok(!P.getStatus(RI).committedAt && /1 open with unsaved changes — commit it one by one \(Save & Review\)/.test(text("gen-message")) && unsavedPath.value === RI, "Commit All Ready skips an INDD open with unsaved changes (says so), saves nothing");
            // Export All: committed INDD now open with unsaved changes → refused, not saved
            unsavedPath.value = "";
            await P.commitRow(R3);
            unsavedPath.value = RI;
            const s9 = nSaves();
            await nodes["btn-export"].fire("click");
            ok(P.rowState(R3) === "committed" && nSaves() === s9 && /open with unsaved changes/.test(text("export-message")), "Export All: committed INDD open with unsaved changes → not exported, not saved");
            // single Extend with unsaved changes: stops before touching the INDD
            const e0 = calls.extend || 0;
            await P.extendRow(R3, "use_existing");
            ok((calls.extend || 0) === e0 && lastDialog().title === "Unsaved changes", "Extend Image, INDD open with unsaved changes: stops ('Unsaved changes'), nothing extended or saved");
            unsavedPath.value = "";

            // Missing Detection Data (Generate-only) stays a warning through Commit / Preview / Export
            fs.writeFileSync(QI, "INDD Q5 mdd " + "m".repeat(200));
            P.setStatus(QI, { status: "review", warnings: [C1, MDD], inputWarnings: [MDD], error: "", committedAt: null, exportedAt: null, image: { status: "not_required" },
                subject: { mode: "frames", zones: 1, inFrame: 0, detected: false, capsule: { status: "missing" } } });
            check.warnings[QI] = [C1]; await P.recordContrastFile(QI, true, true);
            ok(label()[0] === "⚠ Needs Review" && lines().filter((l) => /Missing Detection Data/.test(l[1])).length === 1 && lines().find((l) => /Missing Detection Data/.test(l[1]))[0] === "detail-warning",
                "before Commit: Missing Detection Data shown once (subject line), amber: " + JSON.stringify(lines()));
            await P.previewRow(Q);
            ok(P.getStatus(QI).warnings.indexOf(MDD) !== -1, "Preview re-check keeps the Generate-only warning (no longer dropped)");
            answers.push(null);
            await P.commitRow(Q);
            dl = lastDialog();
            ok(dl.title === "Commit with Warnings" && /^2 warnings will stay visible/.test(dl.message) && noDetails(dl) && P.getStatus(QI).warnings.indexOf(MDD) !== -1 && P.getStatus(QI).warnings.indexOf(C1) !== -1 && !P.getStatus(QI).committedAt, "Commit dialog counts Missing Detection Data with the other warnings (2); Cancel → not committed");
            answers.push({ pick: /^Acknowledge & Commit$/ });
            await P.commitRow(Q);
            const sm = P.getStatus(QI);
            ok(sm.committedAt && sm.acknowledgedWarnings.indexOf(MDD) !== -1 && label()[0] === "✓ Committed", "Acknowledge & Commit → Missing Detection Data acknowledged with the rest");
            ok(lines().find((l) => /Missing Detection Data/.test(l[1]))[0] === "detail-muted" && amber(lines()).length === 0 && settings().rows.find((r) => r.label === "Subject data missing").icon === "info",
                "acknowledged: subject line grey, no amber line left; Product settings row without a warning icon");
            P.setStatus(QI, { acknowledgedWarnings: [C1] });
            ok(label()[0] === "⚠ Needs Review" && lines().find((l) => /Missing Detection Data/.test(l[1]))[0] === "detail-warning" && settings().rows.find((r) => r.label === "Subject data missing").icon === "warn",
                "not acknowledged → Needs Review, amber in the list AND Product settings (never green Committed + amber warning)");
            const ex1 = calls.exports.length;
            await nodes["btn-export"].fire("click");
            ok(!P.getStatus(QI).exportedAt && P.exportableRows().indexOf(Q) === -1, "Export All: unacknowledged Missing Detection Data → not exported");
            // older status records: no inputWarnings stored, warning already dropped by an old Preview → derived from the subject status
            P.setStatus(QI, { warnings: [C1], inputWarnings: undefined });
            delete P.getStatus(QI).inputWarnings;
            ok(P.inputWarnings(P.getStatus(QI)).join() === MDD, "older record without inputWarnings: Missing Detection Data derived from the subject status (same text as Generate)");
            // a new extension answers the "subject changed after the extension" warning; Missing Detection Data stays
            const EXTW = "Extension results from before the subject change exist — extend again or validate them before Commit";
            P.setStatus(QI, { inputWarnings: [MDD, EXTW], warnings: [C1, MDD, EXTW] });
            await P.extendRow(Q, "use_existing");
            ok(P.inputWarnings(P.getStatus(QI)).join() === MDD && P.getStatus(QI).warnings.indexOf(EXTW) === -1 && P.getStatus(QI).warnings.indexOf(MDD) !== -1,
                "Extend again → 'subject changed' warning cleared, Missing Detection Data kept");
            P.setStatus(QI, { subject: null, inputWarnings: [], warnings: [] }); // leave Q5 clean for the reload checks
        }

        // ----- plugin reload: the acknowledgement persists with the right product -----
        check.warnings[QI] = [C1, C2]; fresh(QI, [C1, C2]);
        await P.recordContrastFile(QI, true, true); // freshly measured
        answers.push({ pick: /^Acknowledge & Commit$/ });
        await P.commitRow(Q);
        const saved = JSON.stringify(P.getStatus(QI));
        const eligibleBefore = P.exportableRows().map((r) => r.headline).sort().join();
        const a6Before = JSON.stringify(P.getStatus(inddOf("A6 Avant")).contrastReview);
        ok(JSON.parse(saved).commitFile && JSON.parse(saved).commitFile.sha256, "before reload: Q5 committed with a fingerprint");
        for (const n of Object.values(nodes)) n.listeners = {}; // the old panel is gone
        const sandbox2 = Object.assign({}, sandbox); delete sandbox2.__panel;
        vm.createContext(sandbox2);
        vm.runInContext(src, sandbox2, { filename: "index.js (reloaded)" });
        const P2 = sandbox2.__panel;
        await P2.init();
        await nodes["btn-match"].fire("click");
        const Q2 = P2.rows().find((r) => r.headline === "Q5");
        const s2 = P2.getStatus(QI);
        ok(Q2 && JSON.stringify(s2) === saved && s2.acknowledgedWarnings.join("|") === [C1, C2].join("|"), "reload: acknowledgement read back from the saved status store (localStorage), unchanged");
        ok(P2.STATE_LABEL[P2.displayState(P2.rowState(Q2), s2)][0] === "✓ Committed" && P2.detailLines(Q2, P2.rowState(Q2), s2).some((l) => l[1] === "2 contrast notices · acknowledged"), "reload: still '✓ Committed' + grey notices");
        ok(!P2.getStatus(RI).acknowledgedWarnings && !P2.getStatus(inddOf("A6 Avant")).acknowledgedWarnings, "reload: other products carry no acknowledgement (keyed by their own INDD path)");
        ok(P2.exportableRows().map((r) => r.headline).sort().join() === eligibleBefore, "reload: export eligibility unchanged: " + eligibleBefore);
        ok(JSON.stringify(P2.getStatus(inddOf("A6 Avant")).contrastReview) === a6Before && P2.contrastState(P2.getStatus(inddOf("A6 Avant"))) === "reviewed", "reload: 'Reviewed manually' persists for the same file version");
        ok(s2.commitFile && s2.commitFile.sha256 && JSON.stringify(s2.commitFile) === JSON.stringify(JSON.parse(saved).commitFile), "reload: the Commit fingerprint is read back unchanged");
        // the INDD changes while the plugin is closed → found when it is reopened (refresh on load)
        for (const n of Object.values(nodes)) n.listeners = {};
        fs.appendFileSync(QI, " edited while the plugin was closed"); fs.utimesSync(QI, new Date(), new Date(Date.now() + 9000));
        const sandbox3 = Object.assign({}, sandbox); delete sandbox3.__panel;
        vm.createContext(sandbox3);
        vm.runInContext(src, sandbox3, { filename: "index.js (reloaded again)" });
        const P3 = sandbox3.__panel;
        await P3.init();
        await nodes["btn-match"].fire("click");
        const Q3 = P3.rows().find((r) => r.headline === "Q5");
        ok(P3.getStatus(QI).commitFileChanged && P3.STATE_LABEL[P3.displayState(P3.rowState(Q3), P3.getStatus(QI))][0] === "⚠ Needs Review" && P3.exportableRows().indexOf(Q3) === -1,
            "INDD edited while the plugin was closed → found on reopen: Needs Review, not exportable");
        // two Excel rows with the same product name → two INDDs (like Generate), exported once each
        ROWS.push({ headline: "Q5", imagePath: P2, status: "matched" });
        await nodes["btn-match"].fire("click");
        const qs = P3.rows().filter((r) => r.headline === "Q5");
        const qp = qs.map((r) => P3.products().get(r) && P3.products().get(r).inddPath);
        ok(qs.length === 2 && qp[0] === QI && qp[1] === `${OUT}/InDesign/Service/Q5-2.indd`, "same product name twice: the second row maps to its own INDD (Q5-2), not to the first row's: " + qp.join(" | "));
        const nE = calls.exports.length;
        const rdup = await P3.runExport([{ rec: qs[0], subType: "service", inddPath: QI }, { rec: qs[0], subType: "service", inddPath: QI }], "preview", "x");
        ok(calls.exports[nE].paths.length === 1 && rdup.duplicates.length === 1, "two references to the same INDD in one run → processed once (duplicate reported, nothing overwritten)");
        ROWS.pop();
        await nodes["btn-match"].fire("click");
    }

    console.log(f ? `${f} FAILED` : "all passed");
    process.exit(f ? 1 : 0);
})().catch((e) => { console.log("FAIL harness error: " + (e && e.stack || e)); process.exit(1); });
