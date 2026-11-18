// InDesign check of the Layout Reader (render.js readLayoutGeometry → layoutgeometry.js)
// on DISPOSABLE, SYNTHETIC prepared Template Sets. Needs a running InDesign.
//   node tools/tests/indesign/layout-reader.js
// 1. builds three Template Sets in tools/test-output/layout-reader/ (recreated each run):
//    SERVICE_LR (facing pages, saved in millimetres with the SPREAD ruler origin:
//      250x250, 800x600 + an overlapping "legal" text frame, 1080x1920 with a bleeding
//      image frame, 1200x1200 up + red subject frame, 1200x1200 bottom with a ROTATED
//      headline, 1200x1200 bottom AGAIN with a GROUPED headline on a HIDDEN layer,
//      777.5x333.25 (unknown, non-integer), a page without placeholders, a placeholder
//      on the pasteboard), DANIS_LR (1200 up / 1200 footer / 1080x1920 bottom, locked
//      Image layer, red subject frame on the PARENT page) and SERVICE_Subset (one page,
//      saved in inches)
// 2. reads each with readLayoutGeometry (twice) and detectTemplateLayouts, and the
//    existing readPlacementGeometry; compares with the construction values and runs
//    the placement preview from both (Auto Placement and Custom Subject Frames)
// 3. prints PASS / FAIL. Only documents inside the test folder are ever closed;
//    the template files must be unchanged after reading.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "../../..");
const ROOT = REPO + "/tools/test-output/layout-reader";
const lg = require(REPO + "/plugin/js/layoutgeometry.js");
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };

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
        if (p && p.indexOf(${JSON.stringify(ROOT + "/")}) !== -1) { try { d.close(SaveOptions.NO); } catch (e) {} }
    }
}`;
if (fs.existsSync(ROOT)) {
    fs.writeFileSync(ROOT + "/cleanup.idjs", `${CLOSE_TEST_DOCS}\nconst uxp = require("uxp");\nawait closeTestDocuments();\nconst f = await uxp.storage.localFileSystem.createEntryWithUrl("file:${ROOT}/cleanup.json", { type: uxp.storage.types.file, overwrite: true });\nawait f.write("{}");`);
    runInDesign(ROOT + "/cleanup.idjs", ROOT + "/cleanup.json", 60);
    fs.rmSync(ROOT, { recursive: true, force: true });
}
fs.mkdirSync(ROOT, { recursive: true });

// construction values: page-relative POINTS, [top, left, bottom, right]
const TEMPLATES = [
    { file: "SERVICE_LR_DataMerge.indd", facing: true, units: "MILLIMETERS", origin: "SPREAD_ORIGIN", pasteboard: true, pages: [
        { w: 250, h: 250, image: [0, 0, 250, 250], headline: [180, 15, 235, 235] },
        { w: 800, h: 600, image: [0, 0, 600, 800], headline: [40, 40, 140, 760], legal: [30, 500, 160, 790] },
        { w: 1080, h: 1920, image: [-9, -9, 1929, 1089], headline: [1500, 60, 1800, 1020] },
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [60, 60, 300, 1140], zone: [400, 300, 1100, 900] },
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [900, 60, 1140, 1140], rotate: 5 },
        { w: 1200, h: 1200, image: [100, 0, 1200, 1200], headline: [880, 80, 1120, 1120], group: true, hiddenLayer: true },
        { w: 777.5, h: 333.25, image: [0, 0, 333.25, 777.5], headline: [220, 40, 320, 700] },
        { w: 300, h: 300, empty: true },
    ] },
    { file: "DANIS_LR_DataMerge.indd", facing: false, units: "POINTS", origin: "PAGE_ORIGIN", lockImage: true, masterZone: [200, 200, 1000, 1000], pages: [
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [60, 60, 300, 1140] },
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [900, 60, 1080, 1140], footer: [1100, 60, 1180, 1140] },
        { w: 1080, h: 1920, image: [0, 0, 1920, 1080], headline: [1500, 60, 1800, 1020] },
    ] },
    { file: "SERVICE_Subset_DataMerge.indd", facing: false, units: "INCHES", origin: "PAGE_ORIGIN", pages: [
        { w: 1080, h: 1920, image: [0, 0, 1920, 1080], headline: [100, 60, 400, 1020] },
    ] },
];

fs.writeFileSync(ROOT + "/run.idjs", `${CLOSE_TEST_DOCS}
const uxp = require("uxp");
const id = require("indesign");
const { app } = id;
const render = require("../../../plugin/js/render.js");
const lg = require("../../../plugin/js/layoutgeometry.js");
const ROOT = ${JSON.stringify(ROOT)};
const TEMPLATES = ${JSON.stringify(TEMPLATES)};
const out = { templates: {}, steps: [] };
async function writeOut() {
    const f = await uxp.storage.localFileSystem.createEntryWithUrl("file:" + ROOT + "/result.json", { type: uxp.storage.types.file, overwrite: true });
    await f.write(JSON.stringify(out, null, 1));
}
const uil = app.scriptPreferences.userInteractionLevel;
async function stat(p) { const e = await uxp.storage.localFileSystem.getEntryWithUrl("file:" + p); const m = await e.getMetadata(); return { size: m.size, modified: new Date(m.dateModified).getTime() }; }
try {
    app.scriptPreferences.userInteractionLevel = id.UserInteractionLevels.NEVER_INTERACT;
    await closeTestDocuments();
    out.docsBefore = app.documents.length;
    // red swatch for the subject frames
    for (const T of TEMPLATES) {
        const doc = app.documents.add(false);
        doc.documentPreferences.facingPages = T.facing;
        doc.viewPreferences.horizontalMeasurementUnits = id.MeasurementUnits.POINTS;
        doc.viewPreferences.verticalMeasurementUnits = id.MeasurementUnits.POINTS;
        doc.viewPreferences.rulerOrigin = id.RulerOrigin.PAGE_ORIGIN;
        doc.documentPreferences.pageWidth = 1200;
        doc.documentPreferences.pageHeight = 1200;
        let red = null;
        try { red = doc.colors.add({ name: "Subject Red", model: id.ColorModel.PROCESS, space: id.ColorSpace.RGB, colorValue: [255, 0, 0] }); } catch (e) { out.steps.push("red: " + e); }
        while (doc.pages.length < T.pages.length) doc.pages.add();
        const imageLayer = doc.layers.add({ name: "Image" });
        const textLayer = doc.layers.add({ name: "text" });
        const footerLayer = doc.layers.add({ name: "footer" });
        const legalLayer = doc.layers.add({ name: "legal" });
        const hidden = doc.layers.add({ name: "text hidden" });
        if (T.masterZone) {
            const zl = doc.layers.add({ name: "subject" });
            const mp = doc.masterSpreads.item(0).pages.item(0);
            mp.rectangles.add({ geometricBounds: T.masterZone, itemLayer: zl, name: "zone on parent", strokeWeight: 6, strokeColor: red || "Black", fillColor: "None" });
        }
        for (let i = 0; i < T.pages.length; i++) {
            const P = T.pages[i];
            const page = doc.pages.item(i);
            page.resize(id.CoordinateSpaces.INNER_COORDINATES, id.AnchorPoint.TOP_LEFT_ANCHOR, id.ResizeMethods.REPLACING_CURRENT_DIMENSIONS_WITH, [P.w, P.h]);
            if (P.empty) { page.rectangles.add({ geometricBounds: [10, 10, 50, 50], itemLayer: legalLayer, name: "decoration" }); continue; }
            page.rectangles.add({ geometricBounds: P.image, itemLayer: imageLayer, name: "<<MainImage>>" });
            const tf = page.textFrames.add({ geometricBounds: P.headline, itemLayer: P.hiddenLayer ? hidden : textLayer, name: "<<Headline>>" });
            tf.contents = "<<DANIS + SERVICE HEADLINE +PRODUCT NAMING>>\\r<<SERVICE SUBLINE>>";
            try { tf.parentStory.pointSize = 40; } catch (e) {}
            if (P.rotate) tf.rotationAngle = P.rotate;
            if (P.group) { const deco = page.rectangles.add({ geometricBounds: [P.headline[0], P.headline[1], P.headline[0] + 10, P.headline[1] + 10], itemLayer: P.hiddenLayer ? hidden : textLayer, name: "deco" }); page.groups.add([tf, deco]); }
            if (P.footer) { const ft = page.textFrames.add({ geometricBounds: P.footer, itemLayer: footerLayer, name: "<<Footer>>" }); ft.contents = "<<DANIS ADD ON>>"; }
            if (P.legal) { const lt = page.textFrames.add({ geometricBounds: P.legal, itemLayer: legalLayer, name: "legal copy" }); lt.contents = "Legal"; }
            if (P.zone) page.rectangles.add({ geometricBounds: P.zone, itemLayer: imageLayer, name: "zone", strokeWeight: 8, strokeColor: red || "Black", fillColor: "None" });
        }
        if (T.pasteboard) doc.spreads.item(0).textFrames.add({ geometricBounds: [0, -600, 100, -300], itemLayer: footerLayer, name: "<<Footer>>" });
        if (T.lockImage) imageLayer.locked = true;
        hidden.visible = false;
        // the template's own units / ruler origin as saved
        doc.viewPreferences.horizontalMeasurementUnits = id.MeasurementUnits[T.units];
        doc.viewPreferences.verticalMeasurementUnits = id.MeasurementUnits[T.units];
        doc.viewPreferences.rulerOrigin = id.RulerOrigin[T.origin];
        doc.save(await uxp.storage.localFileSystem.createEntryWithUrl("file:" + ROOT + "/" + T.file, { overwrite: true }));
        doc.close(id.SaveOptions.NO);
        await new Promise((r) => setTimeout(r, 500));
    }
    out.steps.push("templates");
    const subject = { box: { x: 0.3, y: 0.45, width: 0.4, height: 0.3 }, source: "capsule", wholePhoto: false };
    for (const T of TEMPLATES) {
        const p = ROOT + "/" + T.file;
        const r = { before: await stat(p) };
        r.geo1 = await render.readLayoutGeometry(p);
        r.geo2 = await render.readLayoutGeometry(p, { placementMode: "frames" });
        const det = await render.detectTemplateLayouts(p);
        r.detect = { layouts: det.layouts, problems: det.problems, hash: det.geometry && det.geometry.geometryHash, error: det.geometry && det.geometry.error };
        const pg = await render.readPlacementGeometry(null, p);
        r.placement = pg.pages.map((x) => ({ layoutId: x.layoutId, page: x.page, pageBounds: x.pageBounds, frameBounds: x.frameBounds, avoid: x.avoid, zone: x.zone }));
        r.compare = [];
        for (const x of pg.pages) {
            const L = r.geo1.layouts.find((l) => l.pageNumber === x.page);
            if (!L) { r.compare.push({ page: x.page, missing: true }); continue; }
            const jp = lg.toPlacementPage(L, r.geo1.template.subType);
            for (const frames of [false, true]) {
                const a = render.previewPlacementForPage(x, subject, { width: 3000, height: 2000 }, frames);
                const b = render.previewPlacementForPage(jp, subject, { width: 3000, height: 2000 }, frames);
                r.compare.push({ page: x.page, frames, kindA: a.kind, kindB: b.kind, offset: [x.pageBounds[0], x.pageBounds[1]],
                    gA: a.graphicBounds, gB: b.graphicBounds, sA: a.stats, sB: b.stats, wA: a.warnings, wB: b.warnings });
            }
        }
        r.after = await stat(p);
        out.templates[T.file] = r;
    }
    out.steps.push("read");
} catch (e) {
    out.error = String(e && e.stack || e);
} finally {
    app.scriptPreferences.userInteractionLevel = uil;
    await closeTestDocuments();
    out.docsAfter = app.documents.length;
    await writeOut();
}
`);
const R = runInDesign(ROOT + "/run.idjs", ROOT + "/result.json", 600);
if (R.error) console.log("InDesign error: " + R.error);
ok(!R.error && R.steps.join() === "templates,read", "templates built and read in InDesign");

const near = (a, b, tol) => a != null && b != null && Math.abs(a - b) <= (tol || 0.01);
const rectOf = (b) => ({ x: b[1], y: b[0], width: b[3] - b[1], height: b[2] - b[0] });
const sameRect = (r, b) => r && near(r.x, rectOf(b).x) && near(r.y, rectOf(b).y) && near(r.width, rectOf(b).width) && near(r.height, rectOf(b).height);
for (const T of TEMPLATES) {
    const r = R.templates[T.file];
    if (!r) { ok(false, T.file + ": no result"); continue; }
    const g = r.geo1;
    const gen = T.pages.filter((p) => !p.empty);
    ok(lg.validateLayoutGeometry(g).length === 0, `${T.file}: valid schema v1 (${g.layouts.length} layouts)`);
    ok(g.layouts.length === gen.length && r.detect.layouts.length === gen.length && g.layouts.every((l, i) => l.size === r.detect.layouts[i].size && l.variant === r.detect.layouts[i].position),
        `${T.file}: the same layouts as the existing discovery (${g.layouts.map((l) => l.layoutId).join(", ")})`);
    ok(new Set(g.layouts.map((l) => l.layoutId)).size === g.layouts.length, `${T.file}: unique layout ids`);
    ok(g.template.documentUnits.horizontal.indexOf(T.units) !== -1 && String(g.template.rulerOrigin).indexOf(T.origin) !== -1,
        `${T.file}: template saved in ${g.template.documentUnits.horizontal} / ${g.template.rulerOrigin} — geometry still in pt, page-relative`);
    let geoOk = 0, geoMiss = [];
    gen.forEach((P, k) => {
        const L = g.layouts[k];
        const checks = [near(L.canvas.width, P.w) && near(L.canvas.height, P.h), sameRect(L.imageFrame.rect, P.image),
            P.rotate ? true : sameRect(L.textFrames.find((f) => f.role === "headline").rect, P.headline),
            P.footer ? sameRect(L.footerBounds.rect, P.footer) : L.footerBounds === null,
            P.zone ? sameRect(L.subjectFrame && L.subjectFrame.rect, P.zone) : true,
            T.masterZone ? sameRect(L.subjectFrame && L.subjectFrame.rect, T.masterZone) : true];
        if (checks.every(Boolean)) geoOk++; else geoMiss.push(`page ${L.pageNumber}: ${JSON.stringify(checks)} ${JSON.stringify({ canvas: L.canvas, image: L.imageFrame.rect, head: L.textFrames[0].rect, zone: L.subjectFrame })}`);
    });
    ok(geoOk === gen.length, `${T.file}: canvas, image, headline, footer and subject frame = the construction values on every page (${geoOk}/${gen.length})` + (geoMiss.length ? "\n   " + geoMiss.join("\n   ") : ""));
    // text avoid areas = the existing readPlacementGeometry (textAvoidBounds), page-relative
    let avOk = 0;
    for (const x of r.placement) {
        const L = g.layouts.find((l) => l.pageNumber === x.page);
        const [pt, pl] = x.pageBounds;
        const exp = x.avoid.map((b) => [b[0] - pt, b[1] - pl, b[2] - pt, b[3] - pl]);
        if (L && exp.length === L.textAvoidBounds.length && exp.every((b, i) => sameRect(L.textAvoidBounds[i].rect, b))) avOk++;
    }
    ok(avOk === r.placement.length, `${T.file}: textAvoidBounds = the avoid areas Generate uses (textAvoidBounds via readPlacementGeometry), ${avOk}/${r.placement.length} pages`);
    // placement preview from the JSON = from the document, Auto and Custom Subject Frames
    let same = 0;
    for (const c of r.compare) {
        if (c.missing) continue;
        const shiftB = c.gB ? c.gB.map((v, i) => v + (i % 2 === 0 ? c.offset[0] : c.offset[1])) : null;
        const eq = c.kindA === c.kindB && ((!c.gA && !c.gB) || (c.gA && shiftB && c.gA.every((v, i) => Math.abs(v - shiftB[i]) < 0.01))) &&
            JSON.stringify(c.sA) === JSON.stringify(c.sB) && JSON.stringify(c.wA) === JSON.stringify(c.wB);
        if (eq) same++; else console.log("   differs: " + JSON.stringify(c));
    }
    ok(same === r.compare.length && r.compare.length === 2 * gen.length, `${T.file}: placement preview from the JSON = from the document in all ${same}/${r.compare.length} cases (Auto Placement + Custom Subject Frames; ±0.01 pt = the JSON's 0.001 pt rounding)`);
    ok(r.geo1.geometryHash === r.geo2.geometryHash && r.detect.hash === r.geo1.geometryHash, `${T.file}: deterministic — 3 reads, one geometryHash ${g.geometryHash}`);
    ok(r.before.size === r.after.size && r.before.modified === r.after.modified, `${T.file}: template file unchanged by reading`);
}
const S = R.templates["SERVICE_LR_DataMerge.indd"].geo1;
const codes = (n) => (S.layouts.find((l) => l.pageNumber === n) || { diagnostics: [] }).diagnostics.map((d) => d.code);
ok(S.layouts.filter((l) => l.size === "1200x1200").map((l) => l.layoutId).join() === "service/1200x1200/up,service/1200x1200/bottom,service/1200x1200/bottom-2",
    "three 1200x1200 pages → up, bottom, bottom-2, each with its own geometry");
ok(codes(5).indexOf("frame-rotated") !== -1, "rotated headline (page 5) → diagnostic");
ok(codes(6).indexOf("frame-hidden") !== -1 && codes(6).indexOf("frame-in-group") !== -1, "grouped headline on a hidden layer (page 6) → diagnostics; its bounds still read");
ok(codes(2).indexOf("other-text-frames") !== -1 && S.layouts[1].textAvoidBounds.length === 1, "overlapping 'legal' text frame (page 2) listed, not added to the avoid areas (as in Generate)");
ok(S.layouts[2].imageFrame.beyondPage && S.layouts[2].imageFrame.normalized.x < 0, "bleeding image frame (page 3): beyondPage + normalized x < 0");
ok(S.skippedPages.some((p) => p.pageNumber === 8 && p.reason === "no placeholders") && S.diagnostics.some((d) => d.code === "frame-on-pasteboard"), "page without placeholders skipped; <<Footer>> on the pasteboard reported");
ok(S.layouts.find((l) => l.size === "777.5x333.25" || l.size === "778x333") && S.layouts[6].canvas.width === 777.5 && S.layouts[6].canvas.height === 333.25, `unknown non-integer page kept exactly (size "${S.layouts[6].size}", canvas ${JSON.stringify(S.layouts[6].canvas)})`);
const D = R.templates["DANIS_LR_DataMerge.indd"].geo1;
ok(D.layouts.map((l) => l.variant).join() === "up,footer,bottom" && D.layouts.every((l) => l.subjectFrame) && D.layouts[1].footerBounds && D.layouts[0].footerBounds === null,
    `DANIS: up / footer / bottom; footer only where present; red subject frame from the parent page on every layout (via "${D.layouts[0].subjectFrame && D.layouts[0].subjectFrame.via}")`);
ok(R.templates["SERVICE_Subset_DataMerge.indd"].geo1.layouts.length === 1 && R.templates["SERVICE_Subset_DataMerge.indd"].geo1.ok, "a template with one layout only is valid (nothing invented)");
ok(R.docsAfter === R.docsBefore, `InDesign documents: ${R.docsBefore} before, ${R.docsAfter} after (only test documents)`);
fs.writeFileSync(ROOT + "/sample_SERVICE_LR.layout_geometry.json", JSON.stringify(S, null, 1));
fs.writeFileSync(ROOT + "/sample_DANIS_LR.layout_geometry.json", JSON.stringify(D, null, 1));
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
