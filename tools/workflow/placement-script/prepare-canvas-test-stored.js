// Prepares the Workflow Builder CANVAS test of the Phase G Execute Script
// (execute-script-stored-subject.js) for the SubjectPlacement-StoredSubject-TEST
// workflow. Local only: no Workflow API call, nothing published.
//   node tools/workflow/placement-script/prepare-canvas-test-stored.js
// Writes tools/test-output/execute-script/canvas-test-stored-subject/:
//   execute-script-stored-subject.js → paste into the Execute Script node (JavaScript, text output)
//   input-text-request.json          → paste into the Input Text node (→ Execute Script input-1)
//   synthetic-car.png                → the image for Input images (1200 × 800, synthetic)
//   expected-plan.json               → the plan the script must return (stored subject used)
//   wrong-plan-if-detection-used.json → what the OLD script returns (Detect Focal Point used) — for diagnosis
//   MANIFEST.json                    → sizes + SHA-256, stored subject, adjustments, plan list
// Synthetic Capsule data: a stored box DIFFERENT from what Detect Focal Point finds on
// this image (live API run: x 0.249 y 0.412 w 0.501 h 0.464), and a per-layout
// adjustment on the DANIS 1200x1200 "up" layout. Real measured product geometry
// (tools/test-output/product-geometry/result.json), as the earlier canvas tests.
// Check the canvas output with compare-canvas-output-stored.js.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");
const REPO = path.resolve(__dirname, "../../..");
const OUT = REPO + "/tools/test-output/execute-script/canvas-test-stored-subject";
const pp = require(REPO + "/plugin/js/placementplan.js");
const { syntheticPng } = require(REPO + "/tools/workflow/synthetic.js");
const GEOMETRY = REPO + "/tools/test-output/product-geometry/result.json";
const BUNDLE = path.join(__dirname, "bundles/execute-script-stored-subject.js");
const IMAGE = { id: "synthetic-car.png", pixelSize: { width: 1200, height: 800 }, format: "png" };
// what Adobe's Detect Focal Point returned for exactly this image (live API run)
const DETECTION = { focalPoint: { x: 0.49999999, y: 0.64375, normalized: true }, boundingBox: { x: 0.24947034, y: 0.41171876, width: 0.5010593, height: 0.46406248, normalized: true } };
// synthetic stored Capsule data (imported earlier, then adjusted for one layout)
const STORED = { boundingBox: { x: 0.3, y: 0.08, width: 0.4, height: 0.55 }, focalPoint: { x: 0.5, y: 0.3 } };
const LAYOUT_EDIT = { boundingBox: { x: 0.18, y: 0.3, width: 0.35, height: 0.42 }, focalPoint: { x: 0.36, y: 0.5 }, editedAt: "2026-11-18T10:00:00Z" };

function request() {
    if (!fs.existsSync(GEOMETRY)) throw new Error("run tools/tests/indesign/product-geometry.js first (real measured product geometry)");
    const R = JSON.parse(fs.readFileSync(GEOMETRY, "utf8"));
    const d = R.A.find((x) => x.templateGeometry.template.subType === "danis");
    const products = d.productGeometry.products.filter((p) => /_A3$|AudiA6/.test(p.productId));
    if (products.length !== 2) throw new Error("expected the A3 and A6 products");
    const up = d.templateGeometry.layouts.find((l) => l.size === "1200x1200" && l.variant === "up");
    const req = pp.buildPlacementRequest({ templateGeometry: d.templateGeometry, productEntries: products, image: IMAGE, placementMode: "auto",
        subject: STORED, subjectOverrides: { all: null, layouts: { [up.layoutKey]: LAYOUT_EDIT } } });
    const errs = pp.validateRequest(req);
    if (errs.length) throw new Error(errs.join("; "));
    return { req, layoutKey: up.layoutKey };
}

function main() {
    const { req, layoutKey } = request();
    const src = fs.readFileSync(BUNDLE, "utf8");
    const run = vm.runInContext("(function ($inputs) {\n" + src + "\n})", vm.createContext({}));
    const expected = JSON.parse(run([DETECTION, JSON.stringify(req)]));
    const local = Object.assign(pp.planPlacements(null, req), { engine: expected.engine });
    if (JSON.stringify(local) !== JSON.stringify(expected)) throw new Error("bundle ≠ local planner — rebuild the bundle");
    if (expected.errors.length || expected.subjectInput !== "request") throw new Error("stored subject not used: " + expected.errors.join("; "));
    const old = vm.runInContext("(function ($inputs) {\n" + fs.readFileSync(path.join(__dirname, "bundles/execute-script-optimized.js"), "utf8") + "\n})", vm.createContext({}));
    const wrong = JSON.parse(old([DETECTION, JSON.stringify(req)]));
    const png = syntheticPng();
    if (png.length !== 8276) throw new Error("synthetic image changed — it must equal the live-run image");
    fs.mkdirSync(OUT, { recursive: true });
    const files = {
        "execute-script-stored-subject.js": src,
        "input-text-request.json": JSON.stringify(req, null, 2),
        "synthetic-car.png": png,
        "expected-plan.json": JSON.stringify(expected, null, 2),
        "wrong-plan-if-detection-used.json": JSON.stringify(wrong, null, 2),
    };
    const manifest = {};
    for (const [name, data] of Object.entries(files)) {
        fs.writeFileSync(path.join(OUT, name), data);
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        manifest[name] = { bytes: buf.length, sha256: crypto.createHash("sha256").update(buf).digest("hex") };
    }
    manifest.storedSubject = req.subject;
    manifest.layoutAdjustment = { [layoutKey]: LAYOUT_EDIT };
    manifest.detectFocalPointOnThisImage = DETECTION;
    manifest.sources = expected.engine.sources;
    manifest.plans = expected.plans.map((p) => `${p.productId} · ${p.layoutId} · ${p.decision}${p.hostDependent ? " (host-dependent)" : ""} · extension ${p.extension.status}`);
    fs.writeFileSync(path.join(OUT, "MANIFEST.json"), JSON.stringify(manifest, null, 2));
    return { manifest, req, expected, wrong };
}

if (require.main === module) {
    const { manifest, expected, wrong } = main();
    console.log(OUT);
    for (const [k, v] of Object.entries(manifest)) if (v && v.bytes) console.log(`  ${k.padEnd(34)} ${String(v.bytes).padStart(7)} bytes  sha256 ${v.sha256.slice(0, 16)}…`);
    const moved = expected.plans.filter((p, i) => JSON.stringify(p.graphicBounds) !== JSON.stringify(wrong.plans[i].graphicBounds)).length;
    console.log(`  plans: ${expected.plans.length} (${moved} placed differently than with Detect Focal Point's box)\n    ` + manifest.plans.join("\n    "));
}
module.exports = { main, STORED, LAYOUT_EDIT, DETECTION };
