// The Execute Script placement plan vs REAL Generate output in InDesign.
// Uses the data of tools/tests/indesign/product-geometry.js (run it first):
// its synthetic templates, products, photos and Capsule boxes, the measured
// template + product geometry, and every graphic Generate placed (Auto and
// Custom Subject Frames) with Generate's warnings. No InDesign needed here.
//   node tools/tests/indesign/product-geometry.js && node tools/tests/indesign/placement-plan-vs-generate.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const REPO = path.resolve(__dirname, "../../..");
const RES = REPO + "/tools/test-output/product-geometry/result.json";
const pp = require(REPO + "/plugin/js/placementplan.js");
const { build } = require(REPO + "/tools/workflow/placement-script/build.js");
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
if (!fs.existsSync(RES)) { console.log("FAIL no data — run tools/tests/indesign/product-geometry.js first"); process.exit(1); }
const R = JSON.parse(fs.readFileSync(RES, "utf8"));
const { script } = build();
const fullNode = vm.runInContext("(function ($inputs) {\n" + script + "\n})", vm.createContext({}));
// the OPTIMISED bundle (tree-shaken + minified) — its output must be identical
const OPT = REPO + "/tools/workflow/placement-script/bundles/execute-script-stored-subject.js"; // the current sources (Phase G bundle)
const optNode = vm.runInContext("(function ($inputs) {\n" + fs.readFileSync(OPT, "utf8") + "\n})", vm.createContext({}));
let optSame = 0, optRuns = 0;
const node = (inputs) => { const a = fullNode(inputs), b = optNode(inputs); optRuns++; if (a === b) optSame++; return b; };
// the same detection product-geometry.js imported for every photo
const DETECTION = { boundingBox: { x: 0.3, y: 0.08, width: 0.4, height: 0.55, normalized: true }, focalPoint: { x: 0.5, y: 0.3, normalized: true } };
const PIXELS = { width: 1200, height: 800 }; // tools/workflow/synthetic.js

// Generate's Image Extension result per page, from its warnings (imageextension.js describeCoverage):
//   "Image doesn't cover its frame (…) — extension required (top +N px, …, plan EXT_…)" → extension_required + px
//   "Image needs review: <reasons>"                                                → needs_review + reasons
//   no image warning                                                                → not_required
function extensionWarnings(warnings) {
    const out = [];
    for (const w of warnings || []) {
        let m = /\(page (\d+)\): Image doesn't cover its frame .*extension required \(([^)]*?)(, plan [^)]*)?\)/.exec(w);
        if (m) {
            const px = { top: 0, right: 0, bottom: 0, left: 0 };
            for (const part of m[2].split(",")) { const p = /(top|right|bottom|left) \+(\d+) px/.exec(part.trim()); if (p) px[p[1]] = Number(p[2]); }
            out.push({ page: Number(m[1]), status: "extension_required", px });
            continue;
        }
        m = /\(page (\d+)\): Image needs review: (.*)$/.exec(w);
        if (m) out.push({ page: Number(m[1]), status: "needs_review", reasons: m[2] });
    }
    return out;
}

for (const mode of ["auto", "frames"]) {
    let n = 0, same = 0, fill = 0, zone = 0, extChecked = 0, extSame = 0;
    const miss = [];
    for (const g of R["gen_" + mode].generated) {
        const a = R.A.find((x) => x.templateGeometry.template.subType === g.subType);
        const productId = g.inddPath.split("/").pop().replace(/\.indd$/i, "");
        const prod = a.productGeometry.products.find((p) => p.productId === productId);
        const request = pp.buildPlacementRequest({ templateGeometry: a.templateGeometry, productEntries: [prod], image: { id: path.basename(g.imagePath), pixelSize: PIXELS, format: "png" }, placementMode: mode });
        const plan = JSON.parse(node([DETECTION, JSON.stringify(request)]));
        if (plan.errors.length) { miss.push(productId + ": " + plan.errors.join("; ")); continue; }
        const genExt = extensionWarnings(g.warnings);
        for (const p of plan.plans) {
            const page = g.pages[p.pageNumber - 1];
            n++;
            if (p.decision === "fill") { fill++; if (p.hostDependent && p.hostDependent.kind === "content-aware-fit") same++; continue; }
            if (p.decision === "zone") zone++;
            const [pt, pl] = page.pageBounds;
            const real = page.graphic.map((v, i) => v - (i % 2 === 0 ? pt : pl));
            if (p.graphicBounds.every((v, i) => Math.abs(v - real[i]) <= 0.05)) same++;
            else miss.push(`${productId} ${p.layoutId}: plan ${JSON.stringify(p.graphicBounds)} vs placed ${JSON.stringify(real)}`);
            // extension status (and source px / reasons) vs Generate's Image Extension result for this page
            const w = genExt.find((e) => e.page === p.pageNumber) || { status: "not_required" };
            const e = p.extension;
            extChecked++;
            const sp = e.sourcePixels && e.sourcePixels.expansionPixels;
            const eq = e.status === w.status && (w.status !== "extension_required" || ["top", "right", "bottom", "left"].every((s) => sp[s] === w.px[s])) &&
                (w.status !== "needs_review" || e.reasons.join("; ") === w.reasons);
            if (eq) extSame++;
            else miss.push(`${productId} ${p.layoutId}: plan ${e.status} ${JSON.stringify(sp || e.reasons)} vs Generate ${w.status} ${JSON.stringify(w.px || w.reasons || "")}`);
        }
    }
    ok(n > 0 && same === n, `${mode}: ${same}/${n} plans = what Generate placed in InDesign (±0.05 pt; ${zone} via red frame; ${fill} Fill layouts reported host-dependent, not computed)` + (miss.length ? "\n   " + miss.join("\n   ") : ""));
    ok(extSame === extChecked && extChecked > 0, `${mode}: Image Extension status = Generate's on ${extSame}/${extChecked} non-Fill pages (not required / extension required with exact source px / needs review with the same reasons)`);
}
ok(optRuns > 0 && optSame === optRuns, `optimised bundle output = full bundle output in ${optSame}/${optRuns} runs (the comparisons above use the OPTIMISED bundle)`);
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
