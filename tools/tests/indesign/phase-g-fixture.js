// Synthetic fixture for the Phase G regression of the ORIGINAL plugin (panel UI + live batch).
// DISPOSABLE files only: tools/test-output/phase-g-original (gitignored).
//   node tools/tests/indesign/phase-g-fixture.js            → photos, Excel, run-templates.idjs
//   then the InDesign step builds the two prepared Template Sets (DANIS_PG, SERVICE_PG):
//   osascript … app.doScript(File('<root>/run-templates.idjs'), ScriptLanguage.UXPSCRIPT)
// Products: two with the SAME headline share one photo (non-English file name), one with a
// long multi-line name and add-on "N/A", one more; empty add-on → DANIS footer page removed.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const REPO = path.resolve(__dirname, "../../..");
const ROOT = REPO + "/tools/test-output/phase-g-original";
const XLSX = require(REPO + "/plugin/js/lib/xlsx.full.min.js");
const src = fs.readFileSync(REPO + "/tools/tests/indesign/capsule-indesign.js", "utf8");
const { carPng } = new Function("zlib", src.slice(src.indexOf("function crc32"), src.indexOf("// close test documents")) + "; return { carPng };")(zlib);

const PHOTOS = [
    { file: "fahrradträger_übersicht.png", w: 1920, h: 1280, box: { x: 0.12, y: 0.3, width: 0.76, height: 0.6 }, focal: { x: 0.5, y: 0.62 } },
    { file: "dachbox_ß.png", w: 1080, h: 1350, box: { x: 0.28, y: 0.5, width: 0.44, height: 0.24 }, focal: { x: 0.5, y: 0.62 } },
    { file: "felgen_winter.png", w: 3000, h: 2000, box: { x: 0.25, y: 0.4, width: 0.45, height: 0.3 }, focal: { x: 0.47, y: 0.55 } },
];
const ROWS = [
    ["Fahrradträger für die Anhängerkupplung", "fahrradträger_übersicht", "Für bis zu drei Räder", "Inklusive Montage", "Fahrradträger", "2026"],
    ["Fahrradträger für die Anhängerkupplung", "fahrradträger_übersicht", "Kompakte Version", "", "Kompakt", "2026"],
    ["Dachbox mit Zubehör und einem sehr langen Produktnamen über mehrere Zeilen", "dachbox_ß", "Mit Zubehör", "N/A", "Dachbox", "2026"],
    ["Felgen Winter", "felgen_winter", "Satz mit vier Felgen", "Montage inklusive", "Felgen", "2026"],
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

function build() {
    fs.rmSync(ROOT, { recursive: true, force: true });
    for (const d of ["photos", "tpl", "out"]) fs.mkdirSync(ROOT + "/" + d, { recursive: true });
    for (const p of PHOTOS) fs.writeFileSync(ROOT + "/photos/" + p.file, carPng(p.w, p.h, p.box));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["DANIS + SERVICE HEADLINE +PRODUCT NAMING", "PICTURE NAME", "DANIS SUBLINE", "DANIS ADD ON", "SERVICE SUBLINE", "YEAR"]].concat(ROWS)), "AOZ+AOT");
    fs.writeFileSync(ROOT + "/products.xlsx", XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    fs.writeFileSync(ROOT + "/fixture.json", JSON.stringify({ PHOTOS, ROWS, TEMPLATES }, null, 1));
    fs.writeFileSync(ROOT + "/run-templates.idjs", `
const uxp = require("uxp"); const id = require("indesign"); const { app } = id;
const ROOT = ${JSON.stringify(ROOT)}; const TEMPLATES = ${JSON.stringify(TEMPLATES)};
const out = {};
const uil = app.scriptPreferences.userInteractionLevel;
try {
    app.scriptPreferences.userInteractionLevel = id.UserInteractionLevels.NEVER_INTERACT;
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
    out.docsAfter = app.documents.length;
} catch (e) { out.error = String(e && (e.stack || e.message) || e); }
finally {
    app.scriptPreferences.userInteractionLevel = uil;
    const f = await uxp.storage.localFileSystem.createEntryWithUrl("file:" + ROOT + "/templates.json", { type: uxp.storage.types.file, overwrite: true });
    await f.write(JSON.stringify(out));
}
`);
    return { ROOT, PHOTOS, ROWS, TEMPLATES };
}
if (require.main === module) { const r = build(); console.log("fixture → " + r.ROOT + " (" + r.PHOTOS.length + " photos, " + r.ROWS.length + " products, " + r.TEMPLATES.length + " Template Sets: run run-templates.idjs in InDesign)"); }
module.exports = { build, ROOT, PHOTOS, ROWS, TEMPLATES };
