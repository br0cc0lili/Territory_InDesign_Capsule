// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// The OPTIMISED Execute Script bundle (tree-shaken + minified,
// tools/workflow/placement-script/bundles/execute-script-optimized.js) must print
// EXACTLY what the full bundle (build.js) prints — the whole output text, every
// plan value, warning, note and extension decision — on the 1680-case matrix and
// on the edge inputs. Also: no global dependencies, and the committed file equals
// a fresh build when the build tools are available.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const REPO = path.resolve(__dirname, "../..");
const pp = require(REPO + "/plugin/js/placementplan.js");
const { build } = require(REPO + "/tools/workflow/placement-script/build.js");
const { TEMPLATES, product, PHOTOS, BOXES, det, OVERRIDES } = require(REPO + "/tools/tests/fixtures/placementmatrix.js");
const DIST = REPO + "/tools/workflow/placement-script/bundles/execute-script-optimized.js";
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;

(async () => {
    const fullScript = build().script;
    const optScript = fs.readFileSync(DIST, "utf8");
    // committed file = fresh build (only where the build tools are installed)
    let tools = null;
    try { tools = require(REPO + "/tools/workflow/placement-script/build-optimized.js"); } catch (e) {}
    if (tools) {
        const fresh = (await tools.buildOptimized()).script;
        ok(fresh === optScript, "committed execute-script-optimized.js = a fresh build from the current sources (deterministic)");
    } else {
        console.log("SKIP fresh-build check (acorn / terser not installed here) — the committed bundle is still verified below");
    }
    const mk = (src) => { const ctx = vm.createContext({}); return { fn: vm.runInContext("(function ($inputs) {\n" + src + "\n})", ctx), ctx }; };
    const FULL = mk(fullScript), OPT = mk(optScript);
    ok(Buffer.byteLength(optScript) < Buffer.byteLength(fullScript) / 5, `optimised ${Buffer.byteLength(optScript)} bytes vs full ${Buffer.byteLength(fullScript)} bytes`);
    const forbidden = optScript.match(/\beval\s*\(|new Function|\bFunction\s*\(|\bfetch\s*\(|\bimport\s*\(|\bprocess\.|\bXMLHttpRequest\b|\bglobalThis\b|\bwindow\./g);
    ok(!forbidden, "no eval / Function / fetch / import() / process / XMLHttpRequest / globalThis / window in the optimised script" + (forbidden ? ": " + forbidden.join(", ") : ""));

    // 1680-case matrix: identical output TEXT
    let cases = 0, same = 0;
    const diffs = [];
    for (const [subType, tg] of Object.entries(TEMPLATES)) {
        const products = [product(tg, `${subType}_short`, 0.25, false), product(tg, `${subType}_long`, 0.95, true)];
        for (const px of PHOTOS) for (const bx of BOXES) for (const mode of ["auto", "frames"]) for (const ov of OVERRIDES) {
            const request = pp.buildPlacementRequest({ templateGeometry: tg, productEntries: products, image: { id: "photo", pixelSize: px, format: "jpeg" }, placementMode: mode, subjectOverrides: ov });
            const a = FULL.fn([det(bx), request]), b = OPT.fn([det(bx), request]);
            const n = JSON.parse(a).plans.length;
            cases += n;
            if (a === b) same += n; else if (diffs.length < 3) diffs.push(`${subType} ${J(px)} ${bx.name} ${mode} ${!!ov}: ${a.slice(0, 120)} … vs ${b.slice(0, 120)}`);
        }
    }
    ok(cases === 1680 && same === cases, `optimised output = full bundle output (whole text) in ${same}/${cases} product-layout cases` + (diffs.length ? "\n   " + diffs.join("\n   ") : ""));

    // edge inputs: identical output text too
    const tg = TEMPLATES.danis;
    const req = pp.buildPlacementRequest({ templateGeometry: tg, productEntries: [product(tg, "p_long", 0.95, true), product(tg, "p_short", 0.25, false)], image: { id: "x.png", pixelSize: { width: 1200, height: 800 }, format: "png" }, placementMode: "frames" });
    const D = det(BOXES[1]);
    const edge = {
        "objects (canvas)": [D, req],
        "detection as text, request as text": [J(D), J(req)],
        "request on input-text": [D, undefined, J(req)],
        "one-entry detection array": [[D], req],
        "two-image detection array": [[D, det(BOXES[0])], req],
        "detection without boundingBox": [{ focalPoint: { x: 0.5, y: 0.5, normalized: true } }, req],
        "normalized false": [{ focalPoint: { x: 0.5, y: 0.5, normalized: false }, boundingBox: { x: 0.1, y: 0.1, width: 0.5, height: 0.5, normalized: true } }, req],
        "box outside the photo": [{ focalPoint: { x: 0.5, y: 0.5, normalized: true }, boundingBox: { x: 0.8, y: 0.1, width: 0.5, height: 0.5, normalized: true } }, req],
        "missing pixel size": [D, Object.assign({}, req, { image: { id: "x" } })],
        "no format (eligibility not checked)": [D, Object.assign({}, req, { image: { id: "x", pixelSize: { width: 1200, height: 800 } } })],
        "unknown request schema": [D, { schema: "x" }],
        "broken request text": [D, "{ nope"],
        "no request": [D],
        "nothing": [],
        "not an array": [D],
        "unknown layout in request": [D, Object.assign({}, req, { products: [{ productId: "p", layouts: [{ layoutId: "zz", error: "layout not in the template geometry" }] }] })],
    };
    let edgeSame = 0;
    for (const [name, inputs] of Object.entries(edge)) {
        const a = FULL.fn(name === "not an array" ? inputs[0] : inputs), b = OPT.fn(name === "not an array" ? inputs[0] : inputs);
        if (a === b) edgeSame++; else console.log(`   differs on "${name}": ${a.slice(0, 160)} vs ${b.slice(0, 160)}`);
    }
    ok(edgeSame === Object.keys(edge).length, `edge inputs: identical output text in ${edgeSame}/${Object.keys(edge).length} cases (errors, warnings, host-dependent, extension eligibility)`);
    ok(Object.keys(OPT.ctx).length === 0, "the optimised bundle leaks no globals and needs none (empty sandbox)");
    console.log(f ? `${f} FAILED` : "all passed");
    process.exit(f ? 1 : 0);
})().catch((e) => { console.log("FAIL harness error: " + (e && e.stack || e)); process.exit(1); });
