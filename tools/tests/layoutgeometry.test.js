// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// plugin/js/layoutgeometry.js — the Layout Geometry JSON contract (schema v1):
// page-relative points, normalization, ids, diagnostics, determinism,
// validation, and the round trip to the placement preview page shape.
const path = require("path");
const REPO = path.resolve(__dirname, "../..");
const lg = require(REPO + "/plugin/js/layoutgeometry.js");
const placement = require(REPO + "/plugin/js/placement.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;

// raw pages as render.js collectLayoutGeometry() returns them (document coords, points)
const frame = (role, bounds, extra) => Object.assign({ id: role.length * 100 + bounds[0], name: { image: "<<MainImage>>", headline: "<<Headline>>", footer: "<<Footer>>" }[role] || "", role,
    layer: { image: "Image", headline: "text", footer: "footer" }[role] || "other", type: role === "image" ? "Rectangle" : "TextFrame", bounds,
    rotation: 0, shear: 0, inGroup: false, layerVisible: true, layerLocked: false, itemVisible: true }, extra || {});
function rawPage(index, size, variant, offset, opts) {
    const o = opts || {};
    const [w, h] = size.split("x").map(Number);
    const [oy, ox] = offset || [0, 0];
    const at = (b) => [b[0] + oy, b[1] + ox, b[2] + oy, b[3] + ox];
    const img = at(o.image || [0, 0, h, w]);
    const hl = at(o.headline || [h * 0.75, w * 0.05, h * 0.95, w * 0.95]);
    return {
        index, name: String(index + 1), bounds: [oy, ox, oy + h, ox + w], generatable: true, variant, size, known: !!o.known,
        policy: o.known ? { id: `service/${size}/${variant}`, placementMode: "extend", anchor: { horizontal: "center", vertical: "top" } } : null,
        problems: [], notes: [], zone: o.zone ? { bounds: at(o.zone), via: "red stroke on the Image layer", count: o.zoneCount || 1 } : null, pasteboard: o.pasteboard || [],
        image: frame("image", img, o.imageExtra), headline: frame("headline", hl, o.headlineExtra), footer: o.footer ? frame("footer", at(o.footer)) : null,
        avoid: [{ role: "headline", frameId: 1, bounds: at(o.avoid || [h * 0.8, w * 0.1, h * 0.9, w * 0.9]), trimmed: true }].concat(o.footer ? [{ role: "footer", frameId: 2, bounds: at(o.footer), trimmed: true }] : []),
        otherText: o.otherText || [],
    };
}
const RAW = {
    template: { name: "SERVICE_Test_DataMerge.indd", subType: "service", pageCount: 7, documentUnits: { horizontal: "MILLIMETERS", vertical: "MILLIMETERS" }, rulerOrigin: "SPREAD_ORIGIN", facingPages: true, fingerprint: { size: 1, modified: 2 } },
    pages: [
        rawPage(0, "250x250", "thumbnail", [0, 0], { known: true }),
        rawPage(1, "800x600", "up", [0, 250], { headline: [40, 40, 140, 760], avoid: [50, 60, 120, 700] }),        // second page of a spread: offset x 250
        rawPage(2, "1080x1920", "bottom", [0, 0], { image: [-9, -9, 1929, 1089], known: true }),                  // bleeds past the page
        rawPage(3, "1200x1200", "up", [0, 0], { headline: [60, 60, 300, 1140], zone: [400, 300, 1100, 900], known: true }),
        rawPage(4, "1200x1200", "bottom", [0, 1200], { zone: [100, 100, 800, 1100], zoneCount: 2, headlineExtra: { rotation: 90 }, known: true }),
        rawPage(5, "1200x1200", "bottom", [0, 0], { footer: [1120, 40, 1180, 1160], headlineExtra: { inGroup: true, layerVisible: false } }), // same size + variant again
        { index: 6, name: "7", bounds: [0, 0, 100, 100], generatable: false, variant: "", size: "100x100", known: false, problems: [], notes: ["page 7 (100x100): no placeholders — kept, not generated"], zone: null, pasteboard: ["<<Headline>>"] },
    ],
    problems: [], notes: [],
};
RAW.pages[1].otherText = [frame("other", [10, 260, 30, 400], { layer: "legal" })];
RAW.pages.push(Object.assign(rawPage(7, "777.5x333.25", "bottom", [0, 0]), { bounds: [0, 0, 333.25, 777.5] })); // unknown, non-integer size

const g = lg.buildLayoutGeometry(RAW, { generatedAt: "2026-11-18T00:00:00.000Z" });
ok(g.schema === "posterbatch.layout-geometry" && g.schemaVersion === 1 && g.units === "pt" && g.origin === "page-top-left" && g.exportPxPerPt === 1, "header: schema, version 1, pt, page-top-left, 1 px per pt at export");
ok(g.layouts.length === 7 && g.skippedPages.length === 1 && g.skippedPages[0].pageNumber === 7, "7 layouts; the page without placeholders is skipped, not invented");
ok(J(g.layouts.map((l) => l.layoutId)) === J(["service/250x250/thumbnail", "service/800x600/up", "service/1080x1920/bottom", "service/1200x1200/up", "service/1200x1200/bottom", "service/1200x1200/bottom-2", "service/777.5x333.25/bottom"]),
    "unique layout ids; a repeated size + variant gets -2 (same rule as the JPG names)");
ok(g.layouts[5].layoutKey === "service/1200x1200/bottom" && g.layouts[4].layoutKey === g.layouts[5].layoutKey, "layoutKey = capsule.js layout id (shared by the repeated layout)");
const L1 = g.layouts[1];
ok(J(L1.canvas) === J({ width: 800, height: 600 }) && J(L1.textFrames[0].rect) === J({ x: 40, y: 40, width: 720, height: 100 }) && J(L1.textFrames[0].native) === J([40, 290, 140, 1010]),
    "page offset in the spread removed: page-relative rect, native document bounds kept");
ok(J(L1.textAvoidBounds[0].rect) === J({ x: 60, y: 50, width: 640, height: 70 }) && L1.textAvoidBounds[0].trimmedToText === true && J(L1.textAvoidBounds[0].normalized) === J({ x: 0.075, y: 0.083333, width: 0.8, height: 0.116667 }),
    "textAvoidBounds = the trimmed text area (page-relative + normalized to the canvas)");
const L2 = g.layouts[2];
ok(J(L2.imageFrame.rect) === J({ x: -9, y: -9, width: 1098, height: 1938 }) && L2.imageFrame.normalized.x < 0 && L2.imageFrame.normalized.x + L2.imageFrame.normalized.width > 1 && J(L2.imageFrame.beyondPage) === J({ top: 9, left: 9, bottom: 9, right: 9 }),
    "bleeding image frame: negative / >1 normalized values (not clamped), beyondPage reported");
ok(!L2.diagnostics.some((d) => d.code === "frame-beyond-page"), "a bleeding IMAGE frame is normal — no warning");
const L3 = g.layouts[3];
ok(L3.subjectFrame && J(L3.subjectFrame.rect) === J({ x: 300, y: 400, width: 600, height: 700 }) && L3.subjectFrame.via === "red stroke on the Image layer", "Custom Subject Frame read as drawn (page-relative), source kept");
const L4 = g.layouts[4];
ok(L4.diagnostics.some((d) => d.code === "frame-rotated" && d.page === 5) && L4.diagnostics.some((d) => d.code === "subject-frame-multiple"), "rotated headline and two red frames → diagnostics with the page number");
const L5 = g.layouts[5];
ok(L5.footerBounds && J(L5.footerBounds.rect) === J({ x: 40, y: 1120, width: 1120, height: 60 }) && L5.textAvoidBounds.length === 2, "optional footer: bounds + avoid area when present");
ok(g.layouts[0].footerBounds === null && !g.layouts[0].diagnostics.some((d) => d.level === "error"), "no footer → footerBounds null, no error");
ok(L5.diagnostics.some((d) => d.code === "frame-hidden") && L5.diagnostics.some((d) => d.code === "frame-in-group"), "hidden layer and grouped frame → diagnostics");
ok(L1.otherTextFrames.length === 1 && L1.otherTextFrames[0].layer === "legal" && L1.diagnostics.some((d) => d.code === "other-text-frames"), "other text frames listed (information), not added to the avoid areas");
ok(g.skippedPages[0].diagnostics.some((d) => d.code === "frame-on-pasteboard"), "placeholder on the pasteboard → diagnostic");
const L7 = g.layouts[6];
ok(J(L7.canvas) === J({ width: 777.5, height: 333.25 }) && L7.policy === null && L7.known === false, "unknown non-integer page size kept exactly; no policy invented");
ok(g.template.documentUnits.horizontal === "MILLIMETERS" && g.template.rulerOrigin === "SPREAD_ORIGIN", "document's own units and ruler origin recorded (geometry always in pt)");
ok(g.ok === true && g.diagnostics.every((d) => d.level !== "error"), "no errors → ok");

// determinism
const g2 = lg.buildLayoutGeometry(JSON.parse(J(RAW)), { generatedAt: "2030-01-01T00:00:00.000Z" });
ok(g2.geometryHash === g.geometryHash && J(Object.assign({}, g2, { generatedAt: 0 })) === J(Object.assign({}, g, { generatedAt: 0 })), "deterministic: same template → same JSON (except generatedAt) and same geometryHash");
const shuffled = JSON.parse(J(RAW)); shuffled.pages.reverse();
ok(lg.buildLayoutGeometry(shuffled).geometryHash === g.geometryHash, "page order of the input doesn't matter (sorted by page index)");
const moved = JSON.parse(J(RAW)); moved.pages[3].headline.bounds[0] += 0.01;
ok(lg.buildLayoutGeometry(moved).geometryHash !== g.geometryHash, "a 0.01 pt change changes the hash");
ok(lg.buildLayoutGeometry(RAW, { placementMode: "frames" }).geometryHash === g.geometryHash && lg.buildLayoutGeometry(RAW, { placementMode: "frames" }).layouts[0].placementMode === "frames", "placementMode (panel setting) is recorded but not part of the geometry hash");
const reprep = JSON.parse(J(RAW));
for (const p of reprep.pages) for (const k of ["image", "headline", "footer"]) if (p[k]) p[k].id = Number(p[k].id) + 5000;
for (const p of reprep.pages) for (const a of p.avoid || []) a.frameId = 999;
reprep.template.name = "SERVICE_Test_copy_DataMerge.indd"; reprep.template.rulerOrigin = "PAGE_ORIGIN"; reprep.template.documentUnits = { horizontal: "POINTS", vertical: "POINTS" };
ok(lg.buildLayoutGeometry(reprep).geometryHash === g.geometryHash, "re-prepared copy (new frame ids, other file name, units, ruler origin) → same geometryHash");
const refp = JSON.parse(J(RAW)); refp.template.fingerprint = { size: 9, modified: 9 };
ok(lg.buildLayoutGeometry(refp).geometryHash === g.geometryHash, "file re-saved without changes (new fingerprint) → same geometryHash");

// precision + conversion
ok(J(lg.toRect([10.12345, 20.98765, 110.1, 220.2], [0, 0, 500, 500])) === J({ x: 20.988, y: 10.123, width: 199.212, height: 99.977 }), "rect rounding: 0.001 pt");
const n = lg.normalize({ x: 100, y: 50, width: 333, height: 77 }, { width: 1080, height: 1920 });
ok(Math.abs(n.width * 1080 - 333) < 0.001 && Math.abs(n.height * 1920 - 77) < 0.002, "normalized → pt again within 0.002 pt on a 1920 pt page");
ok(lg.validateLayoutGeometry(g).length === 0, "validator: the built JSON is valid");
const bad = JSON.parse(J(g));
bad.layouts[1].imageFrame.normalized.x = 0.5; bad.layouts[2].layoutId = bad.layouts[1].layoutId; bad.layouts[3].canvas.width = 0;
const errs = lg.validateLayoutGeometry(bad);
ok(errs.some((e) => /normalized\.x/.test(e)) && errs.some((e) => /duplicate layoutId/.test(e)) && errs.some((e) => /invalid canvas/.test(e)), "validator catches mismatched normalized values, duplicate ids, a bad canvas");

// errors are reported, nothing invented
const broken = { template: { subType: "danis" }, pages: [Object.assign(rawPage(0, "1200x1200", "up"), { image: frame("image", ["x", 0, 1, 1]) }),
    { index: 1, name: "2", bounds: [0, 0, 800, 600], generatable: false, size: "600x800", problems: ["page 2 (600x800): no <<Headline>> text frame"], notes: [] }], problems: ["page 2 (600x800): no <<Headline>> text frame"] };
const gb = lg.buildLayoutGeometry(broken);
ok(!gb.ok && gb.layouts[0].imageFrame === null && gb.layouts[0].diagnostics.some((d) => d.code === "no-image-frame") && gb.skippedPages[0].reason === "structural problem" && gb.diagnostics.filter((d) => /no <<Headline>>/.test(d.message)).length === 1,
    "unreadable frame / structural problem → error diagnostics with the page, no coordinates invented");

// round trip to the placement preview page shape: same plan as from InDesign coordinates
const pg = lg.toPlacementPage(L1, "service");
const fromDoc = { frameBounds: RAW.pages[1].image.bounds, avoid: RAW.pages[1].avoid.map((a) => a.bounds) };
const policy = placement.getLayoutPolicy({ subType: "service", size: "800x600", position: "up" });
const pol = policy.known ? policy : Object.assign({}, policy, { placementMode: "extend", anchor: { horizontal: "center", vertical: "top" } });
const box = { x: 0.3, y: 0.4, width: 0.3, height: 0.25 };
const a = placement.planImagePlacement({ frameBounds: pg.frameBounds, sourceSize: { width: 3000, height: 2000 }, policy: pol, subjectBounds: box, avoidBounds: pg.avoid });
const b = placement.planImagePlacement({ frameBounds: fromDoc.frameBounds, sourceSize: { width: 3000, height: 2000 }, policy: pol, subjectBounds: box, avoidBounds: fromDoc.avoid });
const shifted = b.graphicBounds.map((v, i) => v - (i % 2 === 0 ? 0 : 250));
ok(a.graphicBounds.every((v, i) => Math.abs(v - shifted[i]) < 1e-6) && a.subjectShift && b.subjectShift && Math.abs(a.subjectShift.frameFill - b.subjectShift.frameFill) < 1e-9,
    "placement.js gives the same plan from the JSON (page-relative) as from the document coordinates (only shifted by the page offset)");
ok(J(pg.pageBounds) === J([0, 0, 600, 800]) && pg.layoutId === "service/800x600/up" && J(pg.zone) === "null", "toPlacementPage: page at (0,0), capsule layout id, zone null without a red frame");

console.log(f ? `${f} FAILED` : "all passed");
process.exit(f ? 1 : 0);
