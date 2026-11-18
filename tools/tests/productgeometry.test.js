// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// plugin/js/productgeometry.js — product-specific text areas on top of the
// template geometry: mapping, footer page removal, warnings, content hash /
// cache invalidation, validation, preview page shape.
const path = require("path");
const REPO = path.resolve(__dirname, "../..");
const pgm = require(REPO + "/plugin/js/productgeometry.js");
const lg = require(REPO + "/plugin/js/layoutgeometry.js");
const placement = require(REPO + "/plugin/js/placement.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;

// template geometry: DANIS 1200 up / 1200 footer / 1080x1920 bottom (one spread offset on page 2)
const frame = (role, b) => ({ id: role.length, name: role, role, layer: role, bounds: b, rotation: 0, shear: 0 });
const tpage = (index, size, variant, bounds, o) => ({ index, name: String(index + 1), bounds, generatable: true, variant, size, known: true,
    problems: [], notes: [], zone: o.zone || null, pasteboard: [], image: frame("image", o.image), headline: frame("headline", o.headline),
    footer: o.footer ? frame("footer", o.footer) : null, avoid: [{ role: "headline", bounds: o.headline, trimmed: true }], otherText: [] });
const TG = lg.buildLayoutGeometry({ template: { name: "DANIS_PG_DataMerge.indd", subType: "danis" }, pages: [
    tpage(0, "1200x1200", "up", [0, 0, 1200, 1200], { image: [0, 0, 1200, 1200], headline: [60, 60, 300, 1140], zone: { bounds: [400, 300, 1100, 900], via: "name", count: 1 } }),
    tpage(1, "1200x1200", "footer", [0, 1200, 1200, 2400], { image: [0, 1200, 1200, 2400], headline: [900, 1260, 1080, 2340], footer: [1100, 1260, 1180, 2340] }),
    tpage(2, "1080x1920", "bottom", [0, 0, 1920, 1080], { image: [0, 0, 1920, 1080], headline: [1500, 60, 1800, 1020] }),
] });

// measurements as render.js measureProductText returns them (document coords of the PRODUCT copy)
const meas = (productPage, templatePage, pageBounds, areas, extra) => ({ productPage, templatePage, layout: {}, measured: Object.assign({ pageBounds, areas,
    headline: { fits: true, brokenWord: false, overset: false, empty: false }, footer: null }, extra || {}) });
const SHORT = { pages: [meas(0, 0, [0, 0, 1200, 1200], [{ role: "headline", frameId: 7, bounds: [60, 60, 112.5, 400.25], trimmed: true }]),
    meas(1, 2, [0, 0, 1920, 1080], [{ role: "headline", frameId: 9, bounds: [1500, 60, 1552.5, 380], trimmed: true }])], errors: [] }; // footer page removed
const LONG = { pages: [meas(0, 0, [0, 0, 1200, 1200], [{ role: "headline", frameId: 7, bounds: [60, 60, 290, 1138.5], trimmed: true }]),
    meas(1, 1, [0, 1200, 1200, 2400], [{ role: "headline", frameId: 8, bounds: [900, 1260, 1010, 2300], trimmed: true }, { role: "footer", frameId: 10, bounds: [1100, 1260, 1116, 1500], trimmed: true }],
        { footer: { overset: false, empty: false } }),
    meas(2, 2, [0, 0, 1920, 1080], [{ role: "headline", frameId: 9, bounds: [1500, 60, 1795, 1019], trimmed: true }], { headline: { fits: false, brokenWord: false, overset: true, empty: false } })], errors: [] };

const hS = pgm.contentHash({ headline: "A3", subline: "Felgen", footer: "", footerApplies: false }, TG.geometryHash);
const hL = pgm.contentHash({ headline: "A very long headline that wraps", subline: null, footer: "Add-on text", footerApplies: true }, TG.geometryHash);
const eS = pgm.buildProductEntry({ templateGeometry: TG, productId: "DANIS_A3", contentHash: hS, imagePath: "/p/a3.png", measured: SHORT });
const eL = pgm.buildProductEntry({ templateGeometry: TG, productId: "DANIS_LONG", contentHash: hL, imagePath: "/p/long.png", measured: LONG });

ok(J(eS.layouts.map((l) => [l.layoutId, l.templatePageNumber, l.productPageNumber])) === J([["danis/1200x1200/up", 1, 1], ["danis/1080x1920/bottom", 3, 2]]),
    "product pages mapped to the template layouts (footer page removed → product page 2 = template page 3)");
ok(eS.skippedLayouts.length === 1 && eS.skippedLayouts[0].layoutId === "danis/1200x1200/footer" && /DANIS ADD ON is empty/.test(eS.skippedLayouts[0].reason), "removed footer page listed with the reason, not invented");
const up = (e) => e.layouts.find((l) => l.layoutId === "danis/1200x1200/up");
ok(J(up(eS).textAvoidBounds[0].rect) === J({ x: 60, y: 60, width: 340.25, height: 52.5 }) && J(up(eL).textAvoidBounds[0].rect) === J({ x: 60, y: 60, width: 1078.5, height: 230 }),
    "same layout, different copy → different text areas (short vs multi-line headline)");
ok(up(eS).geometryHash !== up(eL).geometryHash && J(up(eS).canvas) === J(up(eL).canvas) && J(up(eS).subjectFrame) === J(up(eL).subjectFrame) && up(eS).subjectFrame.rect.x === 300,
    "per-layout geometryHash differs; canvas and the red subject frame come from the template unchanged");
const ft = eL.layouts.find((l) => l.layoutId === "danis/1200x1200/footer");
ok(ft && J(ft.textAvoidBounds.map((a) => a.role)) === J(["headline", "footer"]) && J(ft.textAvoidBounds[1].rect) === J({ x: 60, y: 1100, width: 240, height: 16 }), "footer page with an add-on: headline + footer areas, page-relative (spread offset removed)");
ok(eL.layouts[2].warnings.some((w) => /overset/.test(w)) && eL.ok === false && eS.ok === true, "overset headline → warning, product not ok (Generate would reject the page)");
ok(J(up(eS).textAvoidBounds[0].normalized) === J(lg.normalize({ x: 60, y: 60, width: 340.25, height: 52.5 }, { width: 1200, height: 1200 })), "normalized against the layout canvas");

// content hash / cache
ok(hS === pgm.contentHash({ headline: "A3", subline: "Felgen", footer: "", footerApplies: false }, TG.geometryHash), "same copy + template → same contentHash");
ok(hS !== pgm.contentHash({ headline: "A3", subline: "Felgen neu", footer: "", footerApplies: false }, TG.geometryHash), "subline changed → contentHash changes (re-measure this product)");
ok(hS !== pgm.contentHash({ headline: "A3", subline: "Felgen", footer: "x", footerApplies: true }, TG.geometryHash), "footer / add-on changed → contentHash changes");
ok(pgm.contentHash({ headline: "A3", subline: null }, TG.geometryHash) !== pgm.contentHash({ headline: "A3", subline: "" }, TG.geometryHash), "template subline (null) vs empty subline are different copy");
ok(hS !== pgm.contentHash({ headline: "A3", subline: "Felgen", footer: "", footerApplies: false }, "fnv1a32:00000000"), "template geometry changed → every product re-measured");
ok(pgm.isCurrent(eS, hS) && !pgm.isCurrent(eS, hL) && !pgm.isCurrent(null, hS), "isCurrent: reuse only with the same contentHash");

// document + validation
const doc = pgm.buildProductGeometry(TG, [eL, eS], { generatedAt: "2026-11-18T00:00:00.000Z" });
ok(doc.schema === "posterbatch.product-geometry" && doc.schemaVersion === 1 && doc.units === "pt" && doc.origin === "page-top-left" && doc.templateGeometry.geometryHash === TG.geometryHash,
    "document: schema v1, pt, page-top-left, references the template geometry by geometryHash");
ok(J(doc.products.map((p) => p.productId)) === J(["DANIS_A3", "DANIS_LONG"]), "products sorted by productId (deterministic)");
ok(pgm.validateProductGeometry(doc).length === 0, "validator: valid");
const bad = JSON.parse(J(doc)); bad.products[1].productId = "DANIS_A3"; bad.products[0].layouts[0].layoutId = "danis/9x9/up"; bad.products[0].layouts[1].textAvoidBounds[0].normalized.x = 0.9;
const errs = pgm.validateProductGeometry(bad);
ok(errs.some((e) => /duplicate/.test(e)) && errs.some((e) => /not in the template geometry/.test(e)) && errs.some((e) => /normalized/.test(e)), "validator catches duplicate products, unknown layouts, wrong normalized values");
ok(J(doc.products[0]).indexOf("Felgen") === -1 && J(doc).indexOf("long headline") === -1, "the copy itself is not stored (hash only)");

// Generate's own record → the same entry
const fromGen = pgm.entryFromGenerate(TG, "DANIS_A3", hS, "/p/a3.png", { pages: SHORT.pages });
ok(J(fromGen.layouts) === J(eS.layouts), "Generate's record and the pre-placement measurement build identical entries from identical measurements");

// preview page with the PRODUCT's text area: placement.js result differs from the template's placeholder area
const tl = TG.layouts[0];
const pS = pgm.toPlacementPage(tl, up(eS), "danis"), pT = lg.toPlacementPage(tl, "danis");
ok(J(pS.frameBounds) === J(pT.frameBounds) && J(pS.avoid) === J([[60, 60, 112.5, 400.25]]) && J(pS.zone) === J(pT.zone), "toPlacementPage: template frame and red frame, the product's text area");
const pol = placement.getLayoutPolicy({ subType: "danis", size: "1200x1200", position: "up" });
const box = { x: 0.35, y: 0.05, width: 0.3, height: 0.3 };
const a = placement.planImagePlacement({ frameBounds: pS.frameBounds, sourceSize: { width: 3000, height: 2000 }, policy: pol, subjectBounds: box, avoidBounds: pS.avoid });
const b = placement.planImagePlacement({ frameBounds: pS.frameBounds, sourceSize: { width: 3000, height: 2000 }, policy: pol, subjectBounds: box, avoidBounds: pgm.toPlacementPage(tl, up(eL), "danis").avoid });
ok(pol.placementMode === "extend" && J(a.graphicBounds) !== J(b.graphicBounds), "placement.js places the same photo differently for the short and the long headline — why the product's own area matters");

console.log(f ? `${f} FAILED` : "all passed");
process.exit(f ? 1 : 0);
