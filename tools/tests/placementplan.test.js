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

// ---------- matrix: synthetic templates (Service + DANIS) — shared fixture ----------
const { TEMPLATES, product, PHOTOS, BOXES, det, OVERRIDES } = require(REPO + "/tools/tests/fixtures/placementmatrix.js");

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
