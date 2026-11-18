// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Workflow placement plan (plugin/js/placementplan.js + the generated Execute
// Script bundle): the plan the bundle computes in an EMPTY sandbox (like the
// Workflow Builder node) must equal the ORIGINAL plugin preview
// (render.js previewPlacementForPage as of commit 0fe493c, before it moved to
// placementplan.js) on a matrix of layouts / copy / photos / boxes / modes.
const path = require("path");
const fs = require("fs");
const os = require("os");
const vm = require("vm");
const Module = require("module");
const { execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "../..");
const lg = require(REPO + "/plugin/js/layoutgeometry.js");
const pgm = require(REPO + "/plugin/js/productgeometry.js");
const pp = require(REPO + "/plugin/js/placementplan.js");
const capsule = require(REPO + "/plugin/js/capsule.js");
const ie = require(REPO + "/plugin/js/imageextension.js");
const { build } = require(REPO + "/tools/workflow/placement-script/build.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;

// ---------- the ORIGINAL preview (render.js before the move), from git ----------
const REF_COMMIT = "0fe493c";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "placement-ref-"));
fs.mkdirSync(tmp + "/js");
fs.writeFileSync(tmp + "/js/render.js", execFileSync("git", ["-C", REPO, "show", `${REF_COMMIT}:plugin/js/render.js`]));
for (const m of ["placement", "capsule", "subjectzone", "templatetype", "layoutgeometry", "productgeometry"]) {
    fs.writeFileSync(`${tmp}/js/${m}.js`, execFileSync("git", ["-C", REPO, "show", `${REF_COMMIT}:plugin/js/${m}.js`]));
}
const origLoad = Module._load;
Module._load = function (r) { if (r === "uxp" || r === "indesign") return {}; return origLoad.apply(this, arguments); };
const refRender = require(tmp + "/js/render.js");
Module._load = origLoad;
ok(typeof refRender.previewPlacementForPage === "function" && !/placementplan/.test(refRender.previewPlacementForPage.toString()), `reference: the original previewPlacementForPage from ${REF_COMMIT}`);
ok(execFileSync("git", ["-C", REPO, "diff", "--quiet", REF_COMMIT, "--", "plugin/js/placement.js"]).length === 0, "placement.js unchanged since the reference");

// ---------- the bundle, run like the Execute Script node ----------
const { script } = build();
const ctx = vm.createContext({});
const node = vm.runInContext("(function ($inputs) {\n" + script + "\n})", ctx);
const runNode = (detection, request) => JSON.parse(node([detection, JSON.stringify(request)]));
ok(Object.keys(ctx).length === 0, `bundle (${Math.round(script.length / 1024)} KB) runs in an empty sandbox — no require, no globals`);

// ---------- matrix: synthetic templates (Service + DANIS) ----------
const frame = (role, b) => ({ id: role.length, name: role, role, layer: role, bounds: b, rotation: 0, shear: 0 });
const tpage = (index, size, variant, w, h, o) => ({ index, name: String(index + 1), bounds: [0, 0, h, w], generatable: true, variant, size, known: !!o.known,
    problems: [], notes: [], zone: o.zone ? { bounds: o.zone, via: "name", count: 1 } : null, pasteboard: [], image: frame("image", o.image || [0, 0, h, w]),
    headline: frame("headline", o.headline), footer: o.footer ? frame("footer", o.footer) : null, avoid: [], otherText: [] });
const TEMPLATES = {
    service: lg.buildLayoutGeometry({ template: { name: "SERVICE_M_DataMerge.indd", subType: "service" }, pages: [
        tpage(0, "250x250", "thumbnail", 250, 250, { known: true, headline: [180, 15, 235, 235] }),
        tpage(1, "800x600", "up", 800, 600, { known: true, headline: [40, 40, 140, 760] }),                                   // landscape
        tpage(2, "1080x1920", "bottom", 1080, 1920, { known: true, headline: [1500, 60, 1800, 1020] }),                        // portrait, Fill
        tpage(3, "1200x1200", "up", 1200, 1200, { known: true, headline: [60, 60, 300, 1140], zone: [400, 300, 1100, 900] }),  // square + red frame
        tpage(4, "1200x1200", "bottom", 1200, 1200, { known: true, headline: [900, 60, 1140, 1140], zone: [1300, 1300, 1500, 1500] }), // red frame outside
        tpage(5, "1000x700", "bottom", 1000, 700, { image: [-9, -9, 709, 1009], headline: [520, 50, 680, 950] }),              // unknown, bleeding frame
        tpage(6, "778x333", "bottom", 777.5, 333.25, { headline: [220, 40, 320, 700] }),                                        // unknown, non-integer
    ] }),
    danis: lg.buildLayoutGeometry({ template: { name: "DANIS_M_DataMerge.indd", subType: "danis" }, pages: [
        tpage(0, "1200x1200", "up", 1200, 1200, { known: true, headline: [60, 60, 400, 1140], zone: [200, 200, 1000, 1000] }),
        tpage(1, "1200x1200", "footer", 1200, 1200, { known: true, headline: [820, 60, 1080, 1140], footer: [1100, 60, 1180, 1140] }),
        tpage(2, "1080x1920", "bottom", 1080, 1920, { headline: [1450, 60, 1820, 1020] }),                                      // unknown for DANIS → geometry fallback
        tpage(3, "1920x1080", "up", 1920, 1080, { headline: [40, 100, 260, 1800] }),                                            // landscape, unknown
    ] }),
};
// product text areas: short / long headline (real measurements would come from measureProductGeometry)
const area = (b, frac) => [b[0], b[1], b[0] + (b[2] - b[0]) * frac, b[1] + (b[3] - b[1]) * frac];
function product(tg, id, frac, withFooter) {
    const pages = tg.layouts.filter((l) => withFooter || l.variant !== "footer").map((l, k) => {
        const hb = lg.rectToBounds(l.textFrames.find((t) => t.role === "headline").rect);
        const fr = l.textFrames.find((t) => t.role === "footer");
        const areas = [{ role: "headline", frameId: 1, bounds: area(hb, frac), trimmed: true }].concat(fr ? [{ role: "footer", frameId: 2, bounds: area(lg.rectToBounds(fr.rect), 0.4), trimmed: true }] : []);
        return { productPage: k, templatePage: l.pageIndex, layout: {}, measured: { pageBounds: [0, 0, l.canvas.height, l.canvas.width], areas,
            headline: { fits: true, brokenWord: false, overset: false, empty: false }, footer: fr ? { overset: false, empty: false } : null } };
    });
    return pgm.buildProductEntry({ templateGeometry: tg, productId: id, contentHash: "fnv1a32:00000000", measured: { pages, errors: [] } });
}
const PHOTOS = [{ width: 3000, height: 2000 }, { width: 1080, height: 1350 }, { width: 1000, height: 1000 }, { width: 300, height: 200 }];
const BOXES = [
    { name: "centre", b: { x: 0.35, y: 0.3, width: 0.3, height: 0.35 }, fp: { x: 0.5, y: 0.5 } },
    { name: "touching right/bottom edge", b: { x: 0.067434, y: 0.299543, width: 0.932566, height: 0.700457 }, fp: { x: 0.533717, y: 0.649771 } },
    { name: "touching left/top edge", b: { x: 0, y: 0, width: 0.4, height: 0.5 }, fp: { x: 0.2, y: 0.25 } },
    { name: "whole photo", b: { x: 0.01, y: 0.01, width: 0.97, height: 0.98 }, fp: { x: 0.5, y: 0.5 } },
    { name: "tiny", b: { x: 0.6, y: 0.7, width: 0.05, height: 0.04 }, fp: { x: 0.62, y: 0.72 } },
];
const det = (bx) => ({ focalPoint: Object.assign({ normalized: true }, bx.fp), boundingBox: Object.assign({ normalized: true }, bx.b), metadata: { uncertaintyScore: 0.2, sourceName: "sample.jpeg" } });
const OVERRIDES = [null, { all: { boundingBox: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 }, focalPoint: null }, layouts: { "danis/1200x1200/up": { boundingBox: { x: 0.1, y: 0.5, width: 0.3, height: 0.3 }, focalPoint: { x: 0.2, y: 0.6 } } } }];

let cases = 0, equal = 0, kinds = {}, hostDep = 0;
const diffs = [];
for (const [subType, tg] of Object.entries(TEMPLATES)) {
    const products = [product(tg, `${subType}_short`, 0.25, false), product(tg, `${subType}_long`, 0.95, true)];
    for (const px of PHOTOS) for (const bx of BOXES) for (const mode of ["auto", "frames"]) for (const ov of OVERRIDES) {
        const request = pp.buildPlacementRequest({ templateGeometry: tg, productEntries: products, image: { id: "photo", pixelSize: px }, placementMode: mode, subjectOverrides: ov });
        const plan = runNode(det(bx), request);
        if (plan.errors.length) { diffs.push(`errors ${J(plan.errors)}`); continue; }
        // reference subject: the plugin's own capsule.js result for the same data
        const entry = { auto: { boundingBox: bx.b, focalPoint: bx.fp }, manual: ov ? ov.all : null, layouts: ov ? ov.layouts : {}, photo: null };
        const refSubject = capsule.subjectFromEntry(entry, null);
        for (const pr of products) for (const pl of pr.layouts) {
            cases++;
            const tl = tg.layouts.find((l) => l.layoutId === pl.layoutId);
            const ref = refRender.previewPlacementForPage(pgm.toPlacementPage(tl, pl, subType), refSubject, px, mode === "frames");
            const got = plan.plans.find((p) => p.productId === pr.productId && p.layoutId === pl.layoutId);
            const same = got && got.decision === ref.kind && got.policy.id === ref.policyId && J(got.graphicBounds) === J(ref.graphicBounds) &&
                J(got.subjectRect) === J(ref.subjectRect) && J(got.focal) === J(ref.focal) && J(got.stats) === J(ref.stats) &&
                J(got.warnings) === J(ref.warnings) && J(got.notes) === J(ref.notes) && J(got.frameBounds) === J(ref.frameBounds) && J(got.avoidBounds) === J(ref.avoid);
            if (same) equal++; else if (diffs.length < 5) diffs.push(J({ case: [subType, px, bx.name, mode, !!ov, pr.productId, pl.layoutId], got: got && [got.decision, got.graphicBounds, got.stats, got.warnings], ref: [ref.kind, ref.graphicBounds, ref.stats, ref.warnings] }));
            kinds[ref.kind] = (kinds[ref.kind] || 0) + 1;
            if (got && got.hostDependent) hostDep++;
            // extension: Image Extension's own rules on the same final placement
            if (got && got.graphicBounds) {
                const d = ie.calculateRequiredExpansion(got.frameBounds, got.graphicBounds);
                if (got.extension.required !== d.needsExtension || J(got.extension.missingPt) !== J(d.missing)) { equal--; diffs.push("extension mismatch " + pl.layoutId); }
            }
        }
    }
}
ok(cases >= 1600 && equal === cases, `bundle plan = ORIGINAL preview in ${equal}/${cases} product-layout cases (decision, policy, graphic, subject rect, focal, stats, warnings, notes — exact)` + (diffs.length ? "\n   " + diffs.join("\n   ") : ""));
console.log(`   decisions covered: ${J(kinds)}; Fill (Content-Aware Fit) cases marked host-dependent: ${hostDep}`);
ok(kinds.zone > 0 && kinds.extend > 0 && kinds.fill > 0 && hostDep === kinds.fill, "zone, extend and fill all covered; every Fill case is marked host-dependent (no substitute crop)");

// ---------- plan details on one case ----------
const tgD = TEMPLATES.danis;
const reqD = pp.buildPlacementRequest({ templateGeometry: tgD, productEntries: [product(tgD, "danis_long", 0.95, true), product(tgD, "danis_short", 0.25, false)],
    image: { id: "a6.jpg", pixelSize: { width: 3000, height: 2000 } }, placementMode: "auto" });
const pD = runNode(det(BOXES[0]), reqD);
const one = pD.plans.find((p) => p.productId === "danis_long" && p.layoutId === "danis/1200x1200/up");
ok(pD.schema === "posterbatch.placement-plan" && pD.schemaVersion === 1 && pD.units === "pt" && pD.origin === "page-top-left" && pD.boundsConvention === "[top, left, bottom, right]",
    "plan header: schema v1, pt, page-top-left, the plugin's bounds convention");
ok(J(pD.engine.sources["placement.js"]) === J(require(REPO + "/tools/workflow/placement-script/build.js").fnv1a(fs.readFileSync(REPO + "/plugin/js/placement.js", "utf8"))), "engine records the hash of the bundled placement.js");
ok(pD.plans.length === 4 + 3 && pD.plans.every((p) => p.productId && p.layoutId) && new Set(pD.plans.map((p) => p.productId + "|" + p.layoutId)).size === 7 &&
    !pD.plans.some((p) => p.productId === "danis_short" && p.layoutId === "danis/1200x1200/footer"),
    "one plan per product × layout: 4 for the long product, 3 for the short one (no footer layout); two products, same photo");
const t = one.transform, g = one.graphicBounds;
ok(Math.abs(t.scale * 3000 - (g[3] - g[1])) < 0.01 && Math.abs(t.scaleY * 2000 - (g[2] - g[0])) < 0.01 && Math.abs(t.scale - t.scaleY) < 1e-3 && t.x === Math.round(g[1] * 1000) / 1000,
    `transform: uniform scale ${t.scale} pt/px, top-left (${t.x}, ${t.y}) = graphicBounds; effective ${t.effectivePpi} ppi`);
ok(one.crop && one.crop.width <= 3000 && one.crop.height <= 2000, `crop: the photo's visible part in source px ${J(one.crop)}`);
ok(one.extension && typeof one.extension.required === "boolean" && (one.extension.required ? one.extension.sourcePixels.targetWidth >= 3000 : one.extension.sourcePixels === null),
    `extension (Image Extension rules): required ${one.extension.required} ${J(one.extension.missingPt)}`);
const shortUp = pD.plans.find((p) => p.productId === "danis_short" && p.layoutId === "danis/1200x1200/up");
ok(J(shortUp.avoidBounds) !== J(one.avoidBounds), "each product's own text areas are used (short vs long headline on the same layout)");

// ---------- inputs ----------
const asText = JSON.parse(node([J(det(BOXES[0])), J(reqD)]));
ok(J(asText.plans) === J(pD.plans), "detection as JSON text or object → same plan");
const asArray = JSON.parse(node([[det(BOXES[0])], J(reqD)]));
ok(J(asArray.plans) === J(pD.plans) && asArray.errors.length === 0, "detection as a one-entry array (one per input image) → same plan");
const viaTextPort = JSON.parse(node([det(BOXES[0]), undefined, J(reqD)]));
ok(J(viaTextPort.plans) === J(pD.plans), "request on input-text ($inputs[2]) accepted");
// The Workflow Builder canvas delivers BOTH inputs as already-parsed objects (compatibility test 1)
const deepFreeze = (o) => { if (o && typeof o === "object") { Object.values(o).forEach(deepFreeze); Object.freeze(o); } return o; };
const objDet = deepFreeze(JSON.parse(J(det(BOXES[0])))), objReq = deepFreeze(JSON.parse(J(reqD)));
const asObjects = JSON.parse(node([objDet, objReq]));
ok(J(asObjects.plans) === J(pD.plans) && asObjects.errors.length === 0, "request as an already-parsed OBJECT on $inputs[1] (as in the canvas) → same plan as JSON text");
ok(J(objDet) === J(det(BOXES[0])) && J(objReq) === J(reqD), "inputs are only read — deep-frozen objects work and stay unchanged");
ok(J(JSON.parse(node([J(det(BOXES[0])), objReq])).plans) === J(pD.plans) && J(JSON.parse(node([objDet, J(reqD)])).plans) === J(pD.plans), "mixed: text detection + object request, object detection + text request → same plan");
ok(build().script === build().script && build().script === script, "bundle build is deterministic (same sources → identical script)");
const badDet = JSON.parse(node([{ focalPoint: { x: 0.5, y: 0.5, normalized: true } }, J(reqD)]));
ok(badDet.plans.length === 0 && badDet.errors.some((e) => /detection: .*boundingBox/.test(e)), "invalid detection → errors (capsule.js validation), no plan invented");
const noPx = JSON.parse(node([det(BOXES[0]), J(Object.assign({}, reqD, { image: { id: "x" } }))]));
ok(noPx.plans.length === 0 && noPx.errors.some((e) => /pixelSize/.test(e)), "missing pixel size → error");
const brokenReq = JSON.parse(node([det(BOXES[0]), "{ not json"]));
ok(brokenReq.errors.some((e) => /^execute script:/.test(e)), "broken request text → error output, no exception");
ok(J(pp.planPlacements(det(BOXES[0]), reqD).plans) === J(pD.plans), "bundle = the plugin module itself (same plan)");

fs.rmSync(tmp, { recursive: true, force: true });
console.log(f ? `${f} FAILED` : "all passed");
process.exit(f ? 1 : 0);
