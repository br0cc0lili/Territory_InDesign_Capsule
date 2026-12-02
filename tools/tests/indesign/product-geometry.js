// InDesign check of the PRODUCT geometry (render.js measureProductGeometry →
// productgeometry.js) on DISPOSABLE, SYNTHETIC files. Needs a running InDesign.
//   node tools/tests/indesign/product-geometry.js
// 1. builds two prepared Template Sets in tools/test-output/product-geometry/:
//    DANIS_PG (1200 up / 1200 footer / 1080x1920 bottom) and SERVICE_PG
//    (800x600 up / 1200x1200 bottom with a GROUPED headline on a HIDDEN layer,
//    a LOCKED Image layer and a red subject frame), three synthetic photos and
//    Capsule boxes for them
// 2. three products: a short headline without add-on (DANIS footer page
//    removed), a long multi-line headline with add-on, add-on "N/A"
// 3. measures the product geometry BEFORE placement, then runs Generate
//    (Auto Placement, then Custom Subject Frames) and compares:
//    - the pre-placement measurement = Generate's own measurement
//    - every placed graphic = placement preview from the product geometry
//    - template (placeholder) text areas vs product text areas
//    - cache: unchanged copy reused, one changed subline re-measured
// Only documents inside the test folder are closed; templates are not changed.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "../../..");
const ROOT = REPO + "/tools/test-output/product-geometry";
const { syntheticPng } = require(REPO + "/tools/workflow/synthetic.js");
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
for (const d of ["tpl", "photos", "out-auto", "out-frames"]) fs.mkdirSync(ROOT + "/" + d, { recursive: true });
const png = syntheticPng();
const PHOTOS = ["a3.png", "a6.png", "q5.png"].map((n) => { fs.writeFileSync(ROOT + "/photos/" + n, png); return ROOT + "/photos/" + n; });
const ROWS = [
    { headline: "A3", danis_subline: "Felgen", service_subline: "Felgen", danis_addon: "", year: "2026", imagePath: PHOTOS[0], status: "matched" },
    { headline: "Audi A6 Avant Dachbox mit einem sehr langen Produktnamen über mehrere Zeilen", danis_subline: "Dachbox mit Zubehör", service_subline: "Dachbox", danis_addon: "Inklusive Montage und Zubehör", year: "2026", imagePath: PHOTOS[1], status: "matched" },
    { headline: "Q5 Fahrradträger", danis_subline: "", service_subline: "Träger", danis_addon: "N/A", year: "2026", imagePath: PHOTOS[2], status: "matched" },
];
const TEMPLATES = [
    { file: "DANIS_PG_DataMerge.indd", sub: "<<DANIS SUBLINE>>", pages: [
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [60, 60, 400, 1140] },
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [820, 60, 1080, 1140], footer: [1100, 60, 1180, 1140] },
        { w: 1080, h: 1920, image: [0, 0, 1920, 1080], headline: [1450, 60, 1820, 1020] },
    ] },
    { file: "SERVICE_PG_DataMerge.indd", sub: "<<SERVICE SUBLINE>>", lockImage: true, pages: [
        { w: 800, h: 600, image: [0, 0, 600, 800], headline: [30, 40, 200, 760] },
        { w: 1200, h: 1200, image: [0, 0, 1200, 1200], headline: [860, 80, 1140, 1120], group: true, hiddenLayer: true, zone: [150, 300, 800, 900] },
    ] },
];

fs.writeFileSync(ROOT + "/run.idjs", `${CLOSE_TEST_DOCS}
const uxp = require("uxp");
const id = require("indesign");
const { app } = id;
const render = require("../../../plugin/js/render.js");
const capsule = require("../../../plugin/js/capsule.js");
const pgm = require("../../../plugin/js/productgeometry.js");
const ROOT = ${JSON.stringify(ROOT)};
const TEMPLATES = ${JSON.stringify(TEMPLATES)};
const ROWS = ${JSON.stringify(ROWS)};
const out = { steps: [] };
async function writeOut() {
    const f = await uxp.storage.localFileSystem.createEntryWithUrl("file:" + ROOT + "/result.json", { type: uxp.storage.types.file, overwrite: true });
    await f.write(JSON.stringify(out, null, 1));
}
const items = (c) => { const a = []; for (let i = 0; i < (c ? c.length : 0); i++) a.push(typeof c.item === "function" ? c.item(i) : c[i]); return a; };
async function stat(p) { const e = await uxp.storage.localFileSystem.getEntryWithUrl("file:" + p); const m = await e.getMetadata(); return { size: m.size, modified: new Date(m.dateModified).getTime() }; }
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
    // Capsule boxes for the photos (placement uses the text areas around them)
    for (const dir of ["out-auto", "out-frames"]) {
        const store = await capsule.loadCapsuleStore(ROOT + "/" + dir);
        for (const r of ROWS) {
            capsule.importDetection(store, r.imagePath, { boundingBox: { x: 0.3, y: 0.08, width: 0.4, height: 0.55 }, focalPoint: { x: 0.5, y: 0.3 } },
                { fingerprint: await capsule.photoFingerprint(r.imagePath), pixelSize: { width: 1200, height: 800 } }, false);
        }
        await capsule.saveCapsuleStore(store);
    }
    out.steps.push("setup");
    // 1. BEFORE placement
    const t0 = Date.now();
    const A = await render.measureProductGeometry(ROWS, TPLS);
    out.measureMs = Date.now() - t0;
    out.A = A.map((x) => ({ templatePath: x.templatePath, measured: x.measured, reused: x.reused, templateGeometry: x.templateGeometry, productGeometry: x.productGeometry }));
    out.docsAfterMeasure = app.documents.length;
    // 2. Generate (unchanged pipeline) — Auto, then Custom Subject Frames
    for (const mode of ["auto", "frames"]) {
        const gen = await render.generateIndds(ROWS, TPLS, ROOT + "/out-" + mode, null, { placementMode: mode, subjectSource: "capsule" });
        const prods = [];
        for (const g of gen.generated) {
            const d = app.open(g.inddPath, false);
            const pages = [];
            try {
                d.viewPreferences.horizontalMeasurementUnits = id.MeasurementUnits.POINTS; d.viewPreferences.verticalMeasurementUnits = id.MeasurementUnits.POINTS;
                for (const page of items(d.pages)) {
                    const frame = items(page.allPageItems).find((it) => String(it.name) === "<<MainImage>>");
                    const gr = frame && frame.allGraphics.length ? items(frame.allGraphics)[0] : null;
                    pages.push({ pageBounds: Array.from(page.bounds, Number), graphic: gr ? Array.from(gr.geometricBounds, Number) : null });
                }
            } finally { d.close(id.SaveOptions.NO); await new Promise((r) => setTimeout(r, 400)); }
            prods.push({ inddPath: g.inddPath, subType: g.subType, headline: g.rec.headline, imagePath: g.rec.imagePath, textGeometry: g.textGeometry, pages, warnings: g.warnings });
        }
        out["gen_" + mode] = { generated: prods, failed: gen.failed.map((x) => ({ headline: x.rec.headline, error: String(x.error) })) };
    }
    out.steps.push("generate");
    // 3. previews from the product geometry (and from the template geometry) for every generated page
    const store = await capsule.loadCapsuleStore(ROOT + "/out-auto");
    out.previews = {};
    for (const mode of ["auto", "frames"]) {
        out.previews[mode] = [];
        for (const g of out["gen_" + mode].generated) {
            const a = A.find((x) => x.templateGeometry.template.subType === g.subType);
            const productId = g.inddPath.split("/").pop().replace(/\\.indd$/i, "");
            const prod = a.productGeometry.products.find((p) => p.productId === productId);
            const subject = capsule.subjectFromEntry(store.items[capsule.storeKey(g.imagePath)], await capsule.photoFingerprint(g.imagePath));
            for (const pl of prod.layouts) {
                const tl = a.templateGeometry.layouts.find((l) => l.layoutId === pl.layoutId);
                const pv = render.previewPlacementForPage(pgm.toPlacementPage(tl, pl, g.subType), subject, { width: 1200, height: 800 }, mode === "frames");
                const pvT = render.previewPlacementForPage(require("../../../plugin/js/layoutgeometry.js").toPlacementPage(tl, g.subType), subject, { width: 1200, height: 800 }, mode === "frames");
                out.previews[mode].push({ productId, layoutId: pl.layoutId, productPage: pl.productPageNumber, kind: pv.kind, graphic: pv.graphicBounds, templateGraphic: pvT.graphicBounds });
            }
        }
    }
    // 4. cache: unchanged → reused; one subline changed → only that product re-measured
    const cache = {}; for (const x of A) cache[x.templatePath.toLowerCase()] = x.productGeometry;
    const B = await render.measureProductGeometry(ROWS, TPLS, { cache });
    const rows2 = JSON.parse(JSON.stringify(ROWS)); rows2[0].danis_subline = "Felgen und Reifen — neue Subline";
    const C = await render.measureProductGeometry(rows2, TPLS, { cache });
    out.cache = { B: B.map((x) => ({ measured: x.measured, reused: x.reused, hash: x.templateGeometry.geometryHash })), C: C.map((x) => ({ measured: x.measured, reused: x.reused, hash: x.templateGeometry.geometryHash,
        products: x.productGeometry.products.map((p) => ({ productId: p.productId, contentHash: p.contentHash, layouts: p.layouts.map((l) => ({ layoutId: l.layoutId, geometryHash: l.geometryHash })) })) })) };
    out.tplAfter = []; for (const p of TPLS) out.tplAfter.push(await stat(p));
    out.steps.push("compare");
} catch (e) {
    out.error = String(e && e.stack || e);
} finally {
    app.scriptPreferences.userInteractionLevel = uil;
    await closeTestDocuments();
    out.docsAfter = app.documents.length;
    await writeOut();
}
`);
const R = runInDesign(ROOT + "/run.idjs", ROOT + "/result.json", 1200);
if (R.error) console.log("InDesign error: " + R.error);
ok(!R.error && R.steps.join() === "setup,generate,compare", "synthetic templates, photos and boxes; measured, generated and compared in InDesign");
const pgm = require(REPO + "/plugin/js/productgeometry.js");
const lg = require(REPO + "/plugin/js/layoutgeometry.js");
ok(R.A.length === 2 && R.A.every((a) => pgm.validateProductGeometry(a.productGeometry).length === 0 && lg.validateLayoutGeometry(a.templateGeometry).length === 0),
    `product geometry valid for both Template Sets (measured in ${Math.round(R.measureMs / 1000)} s; ${R.A.map((a) => a.measured).join(" + ")} product measurements)`);
ok(R.docsAfterMeasure === R.docsBefore, "measuring leaves no document open");
for (const mode of ["auto", "frames"]) ok(R["gen_" + mode].failed.length === 0 && R["gen_" + mode].generated.length === 6, `Generate (${mode}): 6 INDDs, none failed`);

// 1. pre-placement measurement = Generate's own measurement (same products, same layouts, same rects, same text status)
let same = 0, total = 0;
const diffs = [];
for (const g of R.gen_auto.generated) {
    const a = R.A.find((x) => x.templateGeometry.template.subType === g.subType);
    const productId = g.inddPath.split("/").pop().replace(/\.indd$/i, "");
    const pre = a.productGeometry.products.find((p) => p.productId === productId);
    const fromGen = pgm.entryFromGenerate(a.templateGeometry, productId, pre.contentHash, g.imagePath, g.textGeometry);
    total++;
    if (JSON.stringify(fromGen.layouts) === JSON.stringify(pre.layouts) && JSON.stringify(fromGen.skippedLayouts) === JSON.stringify(pre.skippedLayouts)) same++;
    else diffs.push(productId + ": " + JSON.stringify({ pre: pre.layouts.map((l) => [l.layoutId, l.textAvoidBounds.map((x) => x.rect)]), gen: fromGen.layouts.map((l) => [l.layoutId, l.textAvoidBounds.map((x) => x.rect)]) }));
}
ok(same === total && total === 6, `pre-placement measurement = Generate's measurement for ${same}/${total} product INDDs (text areas, text status, skipped layouts)` + (diffs.length ? "\n   " + diffs.join("\n   ") : ""));

// 2. same template, different copy → different text areas; multi-line; optional footer
const D = R.A.find((x) => x.templateGeometry.template.subType === "danis").productGeometry;
const prodOf = (head) => D.products.find((p) => p.productId.indexOf(head) !== -1);
const pShort = D.products.find((p) => /A3/.test(p.productId)), pLong = D.products.find((p) => /A6/.test(p.productId)), pNA = D.products.find((p) => /Q5/.test(p.productId));
const upS = pShort.layouts.find((l) => l.layoutId === "danis/1200x1200/up"), upL = pLong.layouts.find((l) => l.layoutId === "danis/1200x1200/up");
const hS = upS.textAvoidBounds[0].rect, hL = upL.textAvoidBounds[0].rect;
ok(hL.height > hS.height && hL.width > hS.width && upS.geometryHash !== upL.geometryHash, `same layout danis/1200x1200/up: short headline area ${JSON.stringify(hS)} vs long (multi-line) ${JSON.stringify(hL)}`);
const tUp = R.A.find((x) => x.templateGeometry.template.subType === "danis").templateGeometry.layouts.find((l) => l.layoutId === "danis/1200x1200/up").textAvoidBounds[0].rect;
ok(JSON.stringify(tUp) !== JSON.stringify(hS) && JSON.stringify(tUp) !== JSON.stringify(hL), `template (placeholder text) area ${JSON.stringify(tUp)} matches neither product`);
ok(pLong.layouts.some((l) => l.layoutId === "danis/1200x1200/footer" && l.textAvoidBounds.some((a) => a.role === "footer")) &&
    pShort.skippedLayouts.some((s) => s.layoutId === "danis/1200x1200/footer") && pNA.skippedLayouts.some((s) => s.layoutId === "danis/1200x1200/footer"),
    "footer layout only for the product with an add-on (empty and \"N/A\" → footer page removed, as in Generate)");
// 3. hidden / grouped / locked / red frame
const S = R.A.find((x) => x.templateGeometry.template.subType === "service");
const sl = S.productGeometry.products[0].layouts.find((l) => l.layoutId === "service/1200x1200/bottom");
ok(sl && sl.textAvoidBounds.length === 1 && sl.subjectFrame && sl.subjectFrame.rect.x === 300 && S.templateGeometry.layouts[1].diagnostics.some((d) => d.code === "frame-hidden") &&
    S.templateGeometry.layouts[1].diagnostics.some((d) => d.code === "frame-in-group"), "grouped headline on a hidden layer, locked Image layer, red frame: measured as Generate does; red frame kept from the template");
// 4. placement: every placed graphic = the preview from the PRODUCT geometry
for (const mode of ["auto", "frames"]) {
    let eq = 0, n = 0, templDiff = 0, zone = 0;
    const miss = [];
    for (const g of R["gen_" + mode].generated) {
        const productId = g.inddPath.split("/").pop().replace(/\.indd$/i, "");
        for (const pv of R.previews[mode].filter((p) => p.productId === productId)) {
            const page = g.pages[pv.productPage - 1];
            if (pv.kind === "fill") continue;
            n++;
            if (pv.kind === "zone") zone++;
            const [pt, pl] = page.pageBounds;
            const real = page.graphic.map((v, i) => v - (i % 2 === 0 ? pt : pl));
            if (pv.graphic.every((v, i) => Math.abs(v - real[i]) <= 0.05)) eq++; else miss.push(`${productId} ${pv.layoutId}: preview ${JSON.stringify(pv.graphic)} vs placed ${JSON.stringify(real)}`);
            if (pv.templateGraphic && pv.templateGraphic.some((v, i) => Math.abs(v - real[i]) > 0.05)) templDiff++;
        }
    }
    ok(eq === n && n > 0, `${mode}: ${eq}/${n} placed graphics = placement preview from the product geometry (±0.05 pt)${mode === "frames" ? `, ${zone} via red frame` : ""}` + (miss.length ? "\n   " + miss.join("\n   ") : ""));
    console.log(`   (${mode}: the template's placeholder text areas would have predicted ${templDiff} of these ${n} placements wrongly)`);
}
// 5. cache
ok(R.cache.B.every((x) => x.measured === 0 && x.reused === 3), "unchanged copy → all products reused from the cache, nothing re-measured");
const cD = R.cache.C.find((x) => x.products.some((p) => /DANIS/.test(p.productId)));
const cS = R.cache.C.find((x) => x.products.some((p) => /SERVICE|AuSe/i.test(p.productId)) && x !== cD) || R.cache.C.find((x) => x !== cD);
ok(cD.measured === 1 && cD.reused === 2 && cS.measured === 0 && cS.reused === 3, "DANIS subline of one product changed → only that product re-measured (Service unaffected: its subline unchanged)");
ok(R.cache.C.every((x, i) => x.hash === R.A[i].templateGeometry.geometryHash), "template geometryHash unchanged by copy changes");
ok(R.tplAfter.every((s, i) => s.size === R.tplBefore[i].size && s.modified === R.tplBefore[i].modified), "template files unchanged");
ok(R.docsAfter === R.docsBefore, `InDesign documents: ${R.docsBefore} before, ${R.docsAfter} after`);
// sample: two products, same layout
const sample = Object.assign({}, D, { products: [pShort, pLong].map((p) => Object.assign({}, p, { layouts: p.layouts.filter((l) => l.layoutId === "danis/1200x1200/up") })) });
fs.writeFileSync(ROOT + "/sample_product_geometry.json", JSON.stringify(sample, null, 1));
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
