// Prepares the Workflow Builder CANVAS test of the placement-plan Execute Script
// (compatibility test 2). Local only: no Workflow API call, nothing published.
//   node tools/workflow/placement-script/prepare-canvas-test.js
// Writes tools/test-output/execute-script/canvas-test/:
//   execute-script.js        → the full bundle (187 KB — the editor lags on it)
//   execute-script-optimized.js → paste THIS into the Execute Script node (JavaScript, text output; ~25 KB, same output)
//   input-text-request.json  → paste into the Input Text node (connected to Execute Script input-1)
//   synthetic-car.png        → the image for Input assets (1200 × 800 PNG — the request's pixelSize)
//   expected-plan.json       → the plan this computes locally for the detection Adobe returned for this
//                              image in the live API test (compare with compare-canvas-output.js)
//   detection-live-api.json  → that detection
//   MANIFEST.json            → sizes + SHA-256 of every file
// The request uses REAL measured product geometry (Phase E.1 InDesign run,
// tools/test-output/product-geometry/result.json): DANIS template, two products
// sharing the photo — a short headline without add-on (footer page removed) and a
// long multi-line headline with add-on — on three layouts (5 product-layout plans).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const REPO = path.resolve(__dirname, "../../..");
const OUT = REPO + "/tools/test-output/execute-script/canvas-test";
const pp = require(REPO + "/plugin/js/placementplan.js");
const pgm = require(REPO + "/plugin/js/productgeometry.js");
const lg = require(REPO + "/plugin/js/layoutgeometry.js");
const { build } = require("./build.js");
const { syntheticPng } = require(REPO + "/tools/workflow/synthetic.js");

const GEOMETRY = REPO + "/tools/test-output/product-geometry/result.json";
const LIVE = REPO + "/tools/test-output/workflow-probe/2026-11-18T11-44-54-572Z/8-result-batches-preview.json";
const IMAGE = { id: "synthetic-car.png", pixelSize: { width: 1200, height: 800 }, format: "png" };

function main() {
    if (!fs.existsSync(GEOMETRY)) throw new Error("run tools/tests/indesign/product-geometry.js first (real measured product geometry)");
    const R = JSON.parse(fs.readFileSync(GEOMETRY, "utf8"));
    const d = R.A.find((x) => x.templateGeometry.template.subType === "danis");
    if (lg.validateLayoutGeometry(d.templateGeometry).length || pgm.validateProductGeometry(d.productGeometry).length) throw new Error("geometry invalid");
    const products = d.productGeometry.products.filter((p) => /_A3$|AudiA6/.test(p.productId));
    if (products.length !== 2) throw new Error("expected the A3 and A6 products");
    const request = pp.buildPlacementRequest({ templateGeometry: d.templateGeometry, productEntries: products, image: IMAGE, placementMode: "auto" });
    const reqErrors = pp.validateRequest(request);
    if (reqErrors.length) throw new Error(reqErrors.join("; "));

    // the detection Adobe's Detect Focal Point returned for exactly this image (live API run, batch …8cdccea7)
    const live = JSON.parse(fs.readFileSync(LIVE, "utf8"));
    const node = live.outputs[0].outputs.find((o) => o.content && o.content.focalPoint && o.content.boundingBox);
    const detection = { focalPoint: node.content.focalPoint, boundingBox: node.content.boundingBox };

    const png = syntheticPng();
    if (png.length !== 8276) throw new Error("synthetic image changed — it must equal the live-run image");
    const { script, hashes } = build();
    const expected = pp.planPlacements(detection, request);
    expected.engine = { bundle: "placement-plan.execute-script", sources: hashes }; // as the bundle adds it
    if (expected.errors.length) throw new Error(expected.errors.join("; "));

    fs.mkdirSync(OUT, { recursive: true });
    const files = {
        "execute-script.js": script,
        // the optimised bundle (tree-shaken + minified; same output — tools/tests/placementplan-optimized.test.js)
        "execute-script-optimized.js": fs.readFileSync(path.join(__dirname, "bundles/execute-script-optimized.js"), "utf8"),
        "input-text-request.json": JSON.stringify(request, null, 2),
        "synthetic-car.png": png,
        "expected-plan.json": JSON.stringify(expected, null, 2),
        "detection-live-api.json": JSON.stringify(detection, null, 2),
    };
    const manifest = {};
    for (const [name, data] of Object.entries(files)) {
        fs.writeFileSync(path.join(OUT, name), data);
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        manifest[name] = { bytes: buf.length, sha256: crypto.createHash("sha256").update(buf).digest("hex") };
    }
    manifest.sources = hashes;
    manifest.plans = expected.plans.map((p) => `${p.productId} · ${p.layoutId} · ${p.decision}${p.hostDependent ? " (host-dependent)" : ""} · extension ${p.extension.status}`);
    fs.writeFileSync(path.join(OUT, "MANIFEST.json"), JSON.stringify(manifest, null, 2));
    return { manifest, request, expected };
}

if (require.main === module) {
    const { manifest } = main();
    console.log(OUT);
    for (const [k, v] of Object.entries(manifest)) if (v && v.bytes) console.log(`  ${k.padEnd(26)} ${String(v.bytes).padStart(7)} bytes  sha256 ${v.sha256.slice(0, 16)}…`);
    console.log("  plans:\n    " + manifest.plans.join("\n    "));
}
module.exports = { main, IMAGE };
