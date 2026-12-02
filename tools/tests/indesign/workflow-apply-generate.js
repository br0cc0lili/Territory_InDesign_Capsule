// PHASE G in real InDesign: Generate applying verified Creative Workflow placement plans.
// DISPOSABLE, SYNTHETIC files only (tools/test-output/workflow-apply). Needs a running
// InDesign. No Adobe API call: the workflow is simulated by running the Phase G
// Execute Script bundle (bundles/execute-script-stored-subject.js) on the plugin's own
// requests, with a DIFFERENT detection than the stored Capsule box (the stored box must
// win), and every plan is validated with the backend's own planProblems.
//   node tools/tests/indesign/workflow-apply-generate.js
// 1. InDesign: two synthetic Template Sets (DANIS: 1200 up / 1200 footer / 1080x1920
//    unknown layout; SERVICE: 800x600, 1200x1200 with a red subject frame, locked Image
//    layer, grouped hidden headline), three photos, Capsule boxes, an adjustment for all
//    layouts (Q5) and one for a single layout (A6); product geometry measured; requests
//    assembled exactly as Check Placement with Creative Workflow does
// 2. Node: plans → placement_plans.json (as recordResult stores them after a live run)
// 3. InDesign: Generate with Placement calculation Local and with Creative Workflow plans
//    (Auto Placement and Custom Subject Frames); then once more after an adjustment made
//    AFTER the plans were computed → that photo is placed locally
// Compared: every placed graphic (±0.05 pt), Review warnings, Image Extension results.
// Only documents inside the test folder are closed; templates are not changed.
const fs = require("fs");
const path = require("path");
const os = require("os");
const vm = require("vm");
const { execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "../../..");
const ROOT = REPO + "/tools/test-output/workflow-apply";
const BACKEND = process.env.TERRITORY_APP || path.join(os.homedir(), "territory-app");
const { syntheticPng } = require(REPO + "/tools/workflow/synthetic.js");
const wp = require(REPO + "/plugin/js/workflowplacement.js");
const { planProblems } = require(BACKEND + "/actions/capsule/placement.js");
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const J = JSON.stringify;

function runInDesign(scriptPath, resultPath, timeoutS) {
    try { fs.unlinkSync(resultPath); } catch (e) {}
    execFileSync("osascript", ["-e", `with timeout of ${timeoutS} seconds`, "-e",
        `tell application id "com.adobe.InDesign" to do script "app.doScript(File('${scriptPath}'), ScriptLanguage.UXPSCRIPT); 'ok'" language javascript`, "-e", "end timeout"], { stdio: "ignore" });
    for (let i = 0; i < timeoutS; i++) {
        if (fs.existsSync(resultPath)) return JSON.parse(fs.readFileSync(resultPath, "utf8"));
        execFileSync("sleep", ["1"]);
    }
    throw new Error("no result from InDesign: " + resultPath);
}
const CLOSE_TEST_DOCS = `
async function closeTestDocuments() {
    const { app, SaveOptions } = require("indesign");
    for (let i = app.documents.length - 1; i >= 0; i--) {
        const d = app.documents.item(i);
        let p = "";
        try { const f = await d.fullName; p = String(typeof f === "string" ? f : (f && (f.nativePath || f.fsName)) || ""); } catch (e) {}
        if (p && p.indexOf(${J(ROOT + "/")}) !== -1) { try { d.close(SaveOptions.NO); } catch (e) {} }
    }
}`;
const HEAD = `${CLOSE_TEST_DOCS}
const uxp = require("uxp");
const id = require("indesign");
const { app } = id;
const render = require("../../../plugin/js/render.js");
const capsule = require("../../../plugin/js/capsule.js");
const wp = require("../../../plugin/js/workflowplacement.js");
const ROOT = ${J(ROOT)};
const out = { steps: [] };
const items = (c) => { const a = []; for (let i = 0; i < (c ? c.length : 0); i++) a.push(typeof c.item === "function" ? c.item(i) : c[i]); return a; };
async function stat(p) { const e = await uxp.storage.localFileSystem.getEntryWithUrl("file:" + p); const m = await e.getMetadata(); return { size: m.size, modified: new Date(m.dateModified).getTime() }; }
async function writeOut(name) {
    const f = await uxp.storage.localFileSystem.createEntryWithUrl("file:" + ROOT + "/" + name, { type: uxp.storage.types.file, overwrite: true });
    await f.write(JSON.stringify(out, null, 1));
}
`;

if (fs.existsSync(ROOT)) {
    fs.writeFileSync(ROOT + "/cleanup.idjs", `${CLOSE_TEST_DOCS}\nconst uxp = require("uxp");\nawait closeTestDocuments();\nconst f = await uxp.storage.localFileSystem.createEntryWithUrl("file:${ROOT}/cleanup.json", { type: uxp.storage.types.file, overwrite: true });\nawait f.write("{}");`);
    runInDesign(ROOT + "/cleanup.idjs", ROOT + "/cleanup.json", 60);
    fs.rmSync(ROOT, { recursive: true, force: true });
}
const RUNS = [["local-auto", "auto", "local"], ["wf-auto", "auto", "workflow"], ["local-frames", "frames", "local"], ["wf-frames", "frames", "workflow"], ["wf-edited-auto", "auto", "workflow"]];
for (const d of ["tpl", "photos", "caps"].concat(RUNS.map((r) => "out-" + r[0]))) fs.mkdirSync(ROOT + "/" + d, { recursive: true });
const png = syntheticPng(); // 1200 x 800
const PHOTOS = ["a3.png", "a6.png", "q5.png"].map((n) => { fs.writeFileSync(ROOT + "/photos/" + n, png); return ROOT + "/photos/" + n; });
const ROWS = [
    { headline: "A3", danis_subline: "Felgen", service_subline: "Felgen", danis_addon: "", year: "2026", imagePath: PHOTOS[0], status: "matched" },
    { headline: "Audi A6 Avant Dachbox mit einem sehr langen Produktnamen über mehrere Zeilen", danis_subline: "Dachbox mit Zubehör", service_subline: "Dachbox", danis_addon: "Inklusive Montage und Zubehör", year: "2026", imagePath: PHOTOS[1], status: "matched" },
    { headline: "Q5 Fahrradträger", danis_subline: "", service_subline: "Träger", danis_addon: "N/A", year: "2026", imagePath: PHOTOS[2], status: "matched" },
];
const BOXES = [
    { boundingBox: { x: 0.3, y: 0.08, width: 0.4, height: 0.55 }, focalPoint: { x: 0.5, y: 0.3 } },
    { boundingBox: { x: 0.1, y: 0.35, width: 0.5, height: 0.45 }, focalPoint: { x: 0.35, y: 0.55 } },
    { boundingBox: { x: 0.45, y: 0.2, width: 0.3, height: 0.3 }, focalPoint: { x: 0.6, y: 0.35 } },
];
const TEMPLATES = [
    { file: "DANIS_WA_DataMerge.indd", sub: "<<DANIS SUBLINE>>", pages: [
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [60, 60, 400, 1140] },
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [820, 60, 1080, 1140], footer: [1100, 60, 1180, 1140] },
        { w: 1080, h: 1920, image: [0, 0, 1920, 1080], headline: [1450, 60, 1820, 1020] },
    ] },
    { file: "SERVICE_WA_DataMerge.indd", sub: "<<SERVICE SUBLINE>>", lockImage: true, pages: [
        { w: 800, h: 600, image: [0, 0, 600, 800], headline: [30, 40, 200, 760] },
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [860, 80, 1140, 1120], group: true, hiddenLayer: true, zone: [150, 300, 800, 900] },
    ] },
];

// ---------- 1. InDesign: templates, Capsule data, product geometry, requests ----------
fs.writeFileSync(ROOT + "/run1.idjs", `${HEAD}
const TEMPLATES = ${J(TEMPLATES)};
const ROWS = ${J(ROWS)};
const BOXES = ${J(BOXES)};
const uil = app.scriptPreferences.userInteractionLevel;
try {
    app.scriptPreferences.userInteractionLevel = id.UserInteractionLevels.NEVER_INTERACT;
    await closeTestDocuments();
    out.docsBefore = app.documents.length;
    for (const T of TEMPLATES) {
        const doc = app.documents.add(false);
        doc.documentPreferences.facingPages = false;
        doc.viewPreferences.horizontalMeasurementUnits = id.MeasurementUnits.POINTS;
        doc.viewPreferences.verticalMeasurementUnits = id.MeasurementUnits.POINTS;
        doc.viewPreferences.rulerOrigin = id.RulerOrigin.PAGE_ORIGIN;
        doc.documentPreferences.pageWidth = 1200; doc.documentPreferences.pageHeight = 1200;
        let red = null; try { red = doc.colors.add({ name: "Subject Red", model: id.ColorModel.PROCESS, space: id.ColorSpace.RGB, colorValue: [255, 0, 0] }); } catch (e) {}
        while (doc.pages.length < T.pages.length) doc.pages.add();
        const imageLayer = doc.layers.add({ name: "Image" }), textLayer = doc.layers.add({ name: "text" }), footerLayer = doc.layers.add({ name: "footer" }), hidden = doc.layers.add({ name: "text hidden" });
        for (let i = 0; i < T.pages.length; i++) {
            const P = T.pages[i], page = doc.pages.item(i);
            page.resize(id.CoordinateSpaces.INNER_COORDINATES, id.AnchorPoint.TOP_LEFT_ANCHOR, id.ResizeMethods.REPLACING_CURRENT_DIMENSIONS_WITH, [P.w, P.h]);
            page.rectangles.add({ geometricBounds: P.image, itemLayer: imageLayer, name: "<<MainImage>>" });
            const tf = page.textFrames.add({ geometricBounds: P.headline, itemLayer: P.hiddenLayer ? hidden : textLayer, name: "<<Headline>>" });
            tf.contents = "<<DANIS + SERVICE HEADLINE +PRODUCT NAMING>>\\r" + T.sub;
            try { tf.parentStory.pointSize = 56; } catch (e) {}
            if (P.group) { const deco = page.rectangles.add({ geometricBounds: [P.headline[0], P.headline[1], P.headline[0] + 8, P.headline[1] + 8], itemLayer: hidden, name: "deco" }); page.groups.add([tf, deco]); }
            if (P.footer) { const ft = page.textFrames.add({ geometricBounds: P.footer, itemLayer: footerLayer, name: "<<Footer>>" }); ft.contents = "<<DANIS ADD ON>>"; try { ft.parentStory.pointSize = 24; } catch (e) {} }
            if (P.zone) page.rectangles.add({ geometricBounds: P.zone, itemLayer: imageLayer, name: "zone", strokeWeight: 8, strokeColor: red || "Black", fillColor: "None" });
        }
        if (T.lockImage) imageLayer.locked = true;
        hidden.visible = false;
        doc.save(await uxp.storage.localFileSystem.createEntryWithUrl("file:" + ROOT + "/tpl/" + T.file, { overwrite: true }));
        doc.close(id.SaveOptions.NO);
        await new Promise((r) => setTimeout(r, 500));
    }
    const TPLS = TEMPLATES.map((T) => ROOT + "/tpl/" + T.file);
    out.tplBefore = []; for (const p of TPLS) out.tplBefore.push(await stat(p));
    out.steps.push("templates");
    // product geometry, both modes (text depends on the copy, not on the subject)
    const geo = {};
    for (const mode of ["auto", "frames"]) geo[mode] = await render.measureProductGeometry(ROWS, TPLS, { placementMode: mode });
    out.steps.push("measured");
    // Capsule data: imported boxes, an adjustment for all layouts (Q5), one for a single layout (A6)
    const store = await capsule.loadCapsuleStore(ROOT + "/caps");
    for (let i = 0; i < ROWS.length; i++) {
        capsule.importDetection(store, ROWS[i].imagePath, BOXES[i], { fingerprint: await capsule.photoFingerprint(ROWS[i].imagePath), pixelSize: { width: 1200, height: 800 } }, false);
    }
    capsule.saveEdit(store, ROWS[2].imagePath, { boundingBox: { x: 0.4, y: 0.15, width: 0.4, height: 0.4 }, focalPoint: null }, "", "2026-11-18T10:00:00Z");
    const zoneLayout = geo.frames.map((g) => g.templateGeometry.layouts.find((l) => l.subjectFrame)).find(Boolean);
    out.layoutEdit = zoneLayout ? zoneLayout.layoutKey : null;
    if (zoneLayout) capsule.saveEdit(store, ROWS[1].imagePath, { boundingBox: { x: 0.2, y: 0.3, width: 0.35, height: 0.4 }, focalPoint: { x: 0.4, y: 0.5 } }, zoneLayout.layoutKey, "2026-11-18T10:00:00Z");
    await capsule.saveCapsuleStore(store);
    // requests exactly as Check Placement with Creative Workflow assembles them
    const info = await wp.photoInfo(ROWS.map((r) => r.imagePath), (p) => capsule.photoFingerprint(p));
    const inputs = (p) => wp.capsuleInputs(store.items[capsule.storeKey(p)]);
    out.runs = {};
    for (const mode of ["auto", "frames"]) {
        const templates = geo[mode].map((g) => ({ templatePath: g.templatePath, templateGeometry: g.templateGeometry, productGeometry: g.productGeometry }));
        const a = wp.assembleRuns(templates, info, { placementMode: mode, subjectFor: (p) => inputs(p).subject, overridesFor: (p) => inputs(p).overrides });
        out.runs[mode] = a.runs;
        out["skipped_" + mode] = a.skipped;
    }
    out.steps.push("requests");
    out.docsAfter = app.documents.length;
} catch (e) {
    out.error = String(e && (e.stack || e.message) || e);
} finally {
    app.scriptPreferences.userInteractionLevel = uil;
    await writeOut("result1.json");
}
`);
const R1 = runInDesign(ROOT + "/run1.idjs", ROOT + "/result1.json", 900);
ok(!R1.error && R1.steps.join(",") === "templates,measured,requests", "InDesign setup: synthetic templates, product geometry, Capsule data + adjustments, requests" + (R1.error ? " — " + R1.error : ""));
if (R1.error) process.exit(1);

// ---------- 2. the simulated workflow (Phase G script) → placement_plans.json ----------
const G = vm.runInContext("(function ($inputs) {\n" + fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-stored-subject.js", "utf8") + "\n})", vm.createContext({}));
const WORKFLOW_DETECTION = { boundingBox: { x: 0.05, y: 0.05, width: 0.9, height: 0.9, normalized: true }, focalPoint: { x: 0.5, y: 0.5, normalized: true } }; // NOT a stored box
const capsText = fs.readFileSync(ROOT + "/caps/capsule_subjects.json", "utf8");
for (const [mode, runs] of Object.entries(R1.runs)) {
    const store = wp.emptyStore();
    let problems = 0, stored = 0;
    for (const run of runs) {
        const plan = JSON.parse(G([WORKFLOW_DETECTION, J(run.request)]));
        problems += planProblems(plan, run.request).length;
        if (plan.subjectInput === "request" && run.request.subject) stored++;
        wp.recordResult(store, run, { ok: true, plan }, { now: "2026-11-18T12:00:00Z", batchId: "batch-sim-g-" + mode });
    }
    ok(runs.length === 6 && problems === 0 && stored === runs.length && Object.values(store.items).every((i) => i.shadow.status === "match" && i.shadow.subjectInput === "stored"),
        `${mode}: ${runs.length} runs (3 photos × 2 Template Sets) — plans from the STORED Capsule boxes, backend validation passed, identical to the plugin`);
    for (const [dir, m] of RUNS.map((r) => [r[0], r[1]])) {
        fs.writeFileSync(ROOT + "/out-" + dir + "/capsule_subjects.json", capsText);
        if (m === mode && /^wf/.test(dir)) fs.writeFileSync(ROOT + "/out-" + dir + "/placement_plans.json", J(store));
    }
}
// an adjustment AFTER the plans were computed (A3, all layouts) → A3 is placed locally
{
    const c = JSON.parse(capsText);
    const k = PHOTOS[0].toLowerCase();
    c.items[k].manual = { boundingBox: { x: 0.25, y: 0.1, width: 0.45, height: 0.5 }, focalPoint: null, editedAt: "2026-11-18T13:00:00Z" };
    fs.writeFileSync(ROOT + "/out-wf-edited-auto/capsule_subjects.json", J(c));
}

// ---------- 3. InDesign: Generate, Local vs Creative Workflow plans ----------
fs.writeFileSync(ROOT + "/run2.idjs", `${HEAD}
const TPLS = ${J(TEMPLATES.map((T) => ROOT + "/tpl/" + T.file))};
const ROWS = ${J(ROWS)};
const RUNS = ${J(RUNS)};
const uil = app.scriptPreferences.userInteractionLevel;
try {
    app.scriptPreferences.userInteractionLevel = id.UserInteractionLevels.NEVER_INTERACT;
    await closeTestDocuments();
    out.docsBefore = app.documents.length;
    out.gen = {};
    for (const [dir, mode, source] of RUNS) {
        const gen = await render.generateIndds(ROWS, TPLS, ROOT + "/out-" + dir, null, { placementMode: mode, subjectSource: "capsule", placementSource: source });
        const prods = [];
        for (const g of gen.generated) {
            const d = app.open(g.inddPath, false);
            const pages = [];
            try {
                d.viewPreferences.horizontalMeasurementUnits = id.MeasurementUnits.POINTS; d.viewPreferences.verticalMeasurementUnits = id.MeasurementUnits.POINTS;
                for (const page of items(d.pages)) {
                    const frame = items(page.allPageItems).find((it) => String(it.name) === "<<MainImage>>");
                    const gr = frame && frame.allGraphics.length ? items(frame.allGraphics)[0] : null;
                    let label = null; try { label = JSON.parse(frame.extractLabel("posterBatch.placement")); } catch (e) {}
                    pages.push({ pageBounds: Array.from(page.bounds, Number), graphic: gr ? Array.from(gr.geometricBounds, Number) : null, label });
                }
            } finally { d.close(id.SaveOptions.NO); await new Promise((r) => setTimeout(r, 300)); }
            prods.push({ name: g.inddPath.split("/").pop(), headline: g.rec.headline, pages, warnings: g.warnings, image: g.image });
        }
        out.gen[dir] = { generated: prods, failed: gen.failed.map((x) => String(x.error)), workflowPlacement: gen.workflowPlacement,
            imageChecks: gen.imageChecks.map((r) => ({ product: r.product, page: r.page, layout: r.layout, status: r.status, reasons: r.reasons || null, expansion: r.plan ? r.plan.expansionPixels || null : null })),
            log: gen.logLines.filter((l) => /workflow placement|placement: /.test(l)).map((l) => l.split(",").slice(1).join(",")) };
        out.steps.push(dir);
    }
    out.tplAfter = []; for (const p of TPLS) out.tplAfter.push(await stat(p));
    out.docsAfter = app.documents.length;
} catch (e) {
    out.error = String(e && (e.stack || e.message) || e);
} finally {
    app.scriptPreferences.userInteractionLevel = uil;
    await writeOut("result2.json");
}
`);
const R2 = runInDesign(ROOT + "/run2.idjs", ROOT + "/result2.json", 1800);
ok(!R2.error && R2.steps.length === RUNS.length, "Generate ran 5 times (Local / Creative Workflow plans × Auto / Custom Subject Frames, + adjusted after the plans)" + (R2.error ? " — " + R2.error : ""));
if (R2.error) process.exit(1);

const near = (a, b) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= 0.05);
for (const mode of ["auto", "frames"]) {
    const L = R2.gen["local-" + mode], W = R2.gen["wf-" + mode];
    let pages = 0, same = 0, applied = 0;
    const bad = [];
    for (const lp of L.generated) {
        const wpd = W.generated.find((x) => x.name === lp.name);
        if (!wpd) { bad.push("missing " + lp.name); continue; }
        lp.pages.forEach((pg, i) => {
            pages++;
            const w = wpd.pages[i];
            if (w && near(pg.graphic, w.graphic) && J(pg.label) === J(w.label)) same++;
            else if (bad.length < 5) bad.push(`${lp.name} p${i + 1}: ${J(pg.graphic)} vs ${J(w && w.graphic)} · label ${J(pg.label)} vs ${J(w && w.label)}`);
        });
    }
    applied = W.workflowPlacement ? W.workflowPlacement.appliedPages : 0;
    const appliedLines = W.log.filter((l) => /Creative Workflow plan applied/.test(l)).length;
    const fillLines = W.log.filter((l) => /Fill layout — InDesign Content-Aware Fit/.test(l)).length;
    const notUsed = W.log.filter((l) => /plan not used/.test(l));
    ok(L.generated.length === 6 && W.generated.length === 6 && !L.failed.length && !W.failed.length, `${mode}: 6 product INDDs each way, none failed`);
    ok(W.workflowPlacement && W.workflowPlacement.active && applied > 0 && applied === appliedLines && applied + W.workflowPlacement.localPages === pages && fillLines === W.workflowPlacement.localPages && notUsed.length === 0,
        `${mode}: Creative Workflow plans applied on ${applied}/${pages} pages; the other ${pages - applied} are Fill layouts (Content-Aware Fit, local by design); no plan rejected` + (notUsed.length ? " — " + notUsed.slice(0, 3).join(" | ") : ""));
    ok(same === pages && pages > 0, `${mode}: every placed graphic + placement label identical to Local placement (${same}/${pages}, ±0.05 pt)` + (bad.length ? "\n   " + bad.join("\n   ") : ""));
    const warn = (G) => J(G.generated.map((p) => [p.name, p.warnings.slice().sort()]));
    ok(warn(L) === warn(W), `${mode}: Review warnings identical`);
    ok(J(L.imageChecks) === J(W.imageChecks) && J(L.generated.map((p) => p.image)) === J(W.generated.map((p) => p.image)),
        `${mode}: Image Extension results identical (status, reasons, source-pixel expansion per page; ${L.imageChecks.filter((r) => r.status === "extension_required").length} pages need extension)`);
}
{
    const E = R2.gen["wf-edited-auto"];
    const a3 = E.log.filter((l) => /^A3,/.test(l) && /plan not used — your Capsule adjustments changed/.test(l));
    const othersApplied = E.log.filter((l) => !/^A3,/.test(l) && /Creative Workflow plan applied/.test(l)).length;
    const a3Applied = E.log.filter((l) => /^A3,/.test(l) && /plan applied/.test(l)).length;
    ok(a3.length === 2 && a3Applied === 0 && othersApplied > 0,
        `adjustment made after the plans: A3 placed locally in both Template Sets (\"your Capsule adjustments changed\"), the other photos still use their plans (${othersApplied} pages)`);
}
ok(J(R1.tplBefore) === J(R2.tplAfter), "templates not changed");
ok(R1.docsBefore === R2.docsAfter, `open documents unchanged (${R2.docsAfter}) — every test document closed`);
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
