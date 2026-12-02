// Mask-based Image Extension — proof-of-concept assets (OFFLINE: no API, no generation).
//   node tools/workflow/mask-extension/prepare-poc.js
// Uses the EXISTING Image Extension Planner (plugin/js/imageextension.js) on the real page
// records Generate produced for the synthetic product "A6 Avant Dachbox" (car_01.png, 1920x1280,
// three SERVICE layouts needing extension), builds the planner's MASTER plan (one generation
// for all three layouts), fits its target area uniformly into a fixed 2048x2048 canvas and writes:
//   base.png    2048x2048: the scaled source at its exact position; everything else neutral grey
//   mask.png    2048x2048: black = protect (the source rectangle), white = generate (all the rest)
//   preview.png the base with outlines: source (red), master target area (blue), page strips (green)
//   poc.json    every number: planner master, canvas transform, per-page strips + resolution,
//               and the "canvas working" object the existing apply math consumes
// Every coordinate / dimension / pixel is verified (exits non-zero on any failure).
// Output: tools/test-output/mask-extension-poc/ (gitignored). Synthetic files only.
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const REPO = path.resolve(__dirname, "../../..");
const ie = require(REPO + "/plugin/js/imageextension.js");
const Jimp = require((process.env.TERRITORY_APP || path.join(os.homedir(), "territory-app")) + "/node_modules/jimp");
const OUT = REPO + "/tools/test-output/mask-extension-poc";
const CAPSULE = path.resolve(REPO, "../Territory_InDesign_Capsule/tools/test-output");
const SOURCE = CAPSULE + "/capsule-ui/photos/01_A6 Avant Dachbox/car_01.png"; // = the records' originalAsset
const RECORDS = CAPSULE + "/phase-g-e2e/gen-local/gen-result.json";
const CANVAS = { width: 2048, height: 2048 };
const GREY = 0x808080ff, BLACK = 0x000000ff, WHITE = 0xffffffff;

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const r3 = (v) => Math.round(v * 1000) / 1000;

(async () => {
    // 1. the planner's page records (real Generate output) → the planner's master plan
    const recs = JSON.parse(fs.readFileSync(RECORDS, "utf8")).imageChecks
        .filter((r) => r.status === "extension_required" && /A6 Avant Dachbox/.test(r.product));
    // each page plan recomputed with the planner's own functions from the recorded geometry
    // (the order of analyzeImageCoverage: bounds rounded to 0.01 pt → expansion → source px → plan)
    const r2 = (v) => Math.round(v * 100) / 100;
    const pages = recs.map((r) => {
        const gR = r.graphicBounds.map(r2), fR = r.frameBounds.map(r2);
        const d = ie.calculateRequiredExpansion(fR, gR);
        const px = ie.convertExpansionToSourcePixels(d.missing, gR, r.sourceWidth, r.sourceHeight);
        const plan = ie.createExtensionPlan({ sourcePath: r.originalAsset, sourceWidth: r.sourceWidth, sourceHeight: r.sourceHeight, format: "png",
            missingLayout: d.missing, graphicBounds: gR, expansionPixels: px.expansionPixels });
        ok(JSON.stringify(px.expansionPixels) === JSON.stringify(r.expansionPixels) && plan.id === r.plan.id,
            `${r.layout}: planner recomputes expansion ${JSON.stringify(px.expansionPixels)} and plan ${plan.id} = the recorded Generate result`);
        return { plan, graphicBounds: gR, ref: Object.assign({}, r, { graphicBounds: gR, frameBounds: fR, missing: d.missing }) };
    });
    const groups = ie.groupIntoMasterPlans(pages);
    // the planner's own grouping: as FEW masters as its rules allow (same source, combined extension ≤ 50 %)
    for (const g of groups) console.log(`     planner master ${g.master.id}: ${g.pages.map((p) => p.ref.layout).join(" + ")} · expansion t${g.master.expansionPixels.top} b${g.master.expansionPixels.bottom} · ratio ${g.master.ratio.max}`);
    const shared = groups.slice().sort((a, b) => b.pages.length - a.pages.length)[0];
    ok(groups.length >= 1 && shared.pages.length >= 2, `planner: ${groups.length} master plan(s) for ${pages.length} layouts — the PoC uses the shared master (${shared.pages.length} layouts, one generation)`);
    const master = shared.master;
    const w = master.working;
    ok(master.eligibility.eligible && w.resolutionOk, `master ${master.id}: expansion t${master.expansionPixels.top} r${master.expansionPixels.right} b${master.expansionPixels.bottom} l${master.expansionPixels.left} px, working ${w.size.width}x${w.size.height} (scale ${w.scale}), eligible, ${w.pxPerPt} px/pt ≥ ${w.requiredPxPerPt}`);

    // 2. fit the master's target area (working size) uniformly into the 2048x2048 canvas, centred
    const s = Math.min(CANVAS.width / w.size.width, CANVAS.height / w.size.height);
    const tw = Math.round(w.size.width * s), th = Math.round(w.size.height * s);
    const ox = Math.floor((CANVAS.width - tw) / 2), oy = Math.floor((CANVAS.height - th) / 2);
    const src = { x: ox + Math.round(w.inset.left * s), y: oy + Math.round(w.inset.top * s), width: Math.round(w.source.width * s), height: Math.round(w.source.height * s) };
    const k = { x: src.width / w.source.width, y: src.height / w.source.height }; // exact canvas px per working px
    // the object the existing apply math (computeExtensionCanvasBounds) consumes for the generated canvas
    const canvasWorking = { source: { width: src.width, height: src.height }, inset: { top: src.y, left: src.x, bottom: CANVAS.height - src.y - src.height, right: CANVAS.width - src.x - src.width }, size: CANVAS };

    // 3. images
    const original = await Jimp.read(SOURCE);
    ok(original.bitmap.width === master.source.width && original.bitmap.height === master.source.height, `source ${path.basename(SOURCE)} ${original.bitmap.width}x${original.bitmap.height} = planner source`);
    const scaled = original.clone().resize(src.width, src.height, Jimp.RESIZE_BICUBIC);
    const base = new Jimp(CANVAS.width, CANVAS.height, GREY).composite(scaled, src.x, src.y);
    const mask = new Jimp(CANVAS.width, CANVAS.height, WHITE);
    mask.scan(src.x, src.y, src.width, src.height, function (x, y, idx) { this.bitmap.data[idx] = 0; this.bitmap.data[idx + 1] = 0; this.bitmap.data[idx + 2] = 0; this.bitmap.data[idx + 3] = 255; });

    // 4. verification
    ok(base.bitmap.width === 2048 && base.bitmap.height === 2048 && mask.bitmap.width === 2048 && mask.bitmap.height === 2048, "base and mask are 2048x2048");
    let black = 0, white = 0, other = 0, blackOutside = 0, whiteInside = 0;
    mask.scan(0, 0, 2048, 2048, function (x, y, idx) {
        const v = this.bitmap.data[idx], inside = x >= src.x && x < src.x + src.width && y >= src.y && y < src.y + src.height;
        if (v === 0) { black++; if (!inside) blackOutside++; } else if (v === 255) { white++; if (inside) whiteInside++; } else other++;
    });
    ok(black === src.width * src.height && blackOutside === 0 && whiteInside === 0 && other === 0 && white === 2048 * 2048 - black,
        `mask: black exactly the source rectangle (${black} px), everything else white (${white} px), binary`);
    let srcDiff = 0, outsideNotGrey = 0;
    base.scan(0, 0, 2048, 2048, function (x, y, idx) {
        const inside = x >= src.x && x < src.x + src.width && y >= src.y && y < src.y + src.height;
        if (inside) { const j = scaled.getPixelIndex(x - src.x, y - src.y); for (let c = 0; c < 3; c++) if (this.bitmap.data[idx + c] !== scaled.bitmap.data[j + c]) srcDiff++; }
        else if (this.bitmap.data[idx] !== 0x80 || this.bitmap.data[idx + 1] !== 0x80 || this.bitmap.data[idx + 2] !== 0x80) outsideNotGrey++;
    });
    ok(srcDiff === 0 && outsideNotGrey === 0, "base: the source rectangle holds exactly the scaled source; everything else neutral grey (#808080)");
    ok(Math.abs(k.x - k.y) / k.x < 0.001 && Math.abs(k.x - s) / s < 0.001, `uniform scale: ${r3(k.x)} x / ${r3(k.y)} y canvas px per working px (fit ${r3(s)}; difference < 0.1%)`);
    const regErr = Math.max(Math.abs(src.width / s - w.source.width), Math.abs(src.height / s - w.source.height));
    ok(regErr <= 0.5, `rounding: ≤ ${r3(regErr)} working px registration error (removed by using the exact rectangle above)`);

    // 5. per page: the generated canvas placed with the EXISTING apply math, strips, resolution
    const perPage = [];
    for (const p of shared.pages) {
        const r = p.ref;
        const g = r.graphicBounds;
        const plannerCanvas = ie.computeExtensionCanvasBounds(g, w);            // master canvas as the planner places it today
        const maskCanvas = ie.computeExtensionCanvasBounds(g, canvasWorking);   // 2048 canvas, same math
        // the master target area inside the 2048 canvas must land exactly on the planner's canvas
        const ux = (g[3] - g[1]) / src.width, uy = (g[2] - g[0]) / src.height;
        const targetOnLayout = [maskCanvas[0] + oy * uy, maskCanvas[1] + ox * ux, maskCanvas[0] + (oy + th) * uy, maskCanvas[1] + (ox + tw) * ux];
        const dev = Math.max(...targetOnLayout.map((v, i) => Math.abs(v - plannerCanvas[i])));
        // containment: the planner's required canvas must lie inside the placed 2048 canvas (± 0.5 canvas px rounding)
        const tol = 0.5 * Math.max(ux, uy);
        const contained = plannerCanvas[0] >= maskCanvas[0] - tol && plannerCanvas[1] >= maskCanvas[1] - tol && plannerCanvas[2] <= maskCanvas[2] + tol && plannerCanvas[3] <= maskCanvas[3] + tol;
        const strips = ie.computeExtensionStrips(r.frameBounds, g, r.missing, ie.CONFIG.extension.seamOverlapPt);
        // each strip in canvas px — must lie inside the canvas and in the WHITE (generated) area, apart from the seam overlap
        const toCanvas = (b) => [(b[0] - maskCanvas[0]) / uy, (b[1] - maskCanvas[1]) / ux, (b[2] - maskCanvas[0]) / uy, (b[3] - maskCanvas[1]) / ux];
        const st = strips.map((x) => {
            const c = toCanvas(x.bounds).map(r3);
            const insideCanvas = c[0] >= -0.5 && c[1] >= -0.5 && c[2] <= 2048.5 && c[3] <= 2048.5;
            const overlapPx = { top: Math.max(0, c[2] - src.y), bottom: Math.max(0, src.y + src.height - c[0]) }[x.side] || 0;
            return { side: x.side, layoutBounds: x.bounds.map(r3), canvasPx: c, insideCanvas, intoSourcePx: r3(Math.min(overlapPx, Math.max(0, c[2] - c[0]))) };
        });
        const pxPerPt = Math.min(src.width / (g[3] - g[1]), src.height / (g[2] - g[0])); // generated px per layout pt on this page
        perPage.push({ contained, page: r.page, layout: r.layout, frameBounds: r.frameBounds, graphicBounds: g, missingPt: r.missing, plannerCanvasBounds: plannerCanvas.map(r3), maskCanvasBounds: maskCanvas.map(r3), deviationPt: r3(dev), strips: st, pxPerPt: r3(pxPerPt) });
        ok(contained, `${r.layout}: the planner's required canvas ${JSON.stringify(plannerCanvas.map(r3))} lies inside the placed 2048 canvas ${JSON.stringify(maskCanvas.map(r3))} (source anchored exactly; rounding margin ≤ ${r3(dev)} pt)`);
        ok(st.length > 0 && st.every((x) => x.insideCanvas) && st.every((x) => x.intoSourcePx <= ie.CONFIG.extension.seamOverlapPt / Math.min(ux, uy) + 0.5),
            `${r.layout}: ${st.map((x) => x.side + " strip canvas px " + x.canvasPx.map((v) => Math.round(v)).join(",")).join("; ")} — inside the canvas, generated area (only the ${ie.CONFIG.extension.seamOverlapPt} pt seam overlap reaches into the source)`);
        ok(pxPerPt >= ie.CONFIG.outputPxPerPt, `${r.layout}: ${r3(pxPerPt)} generated px per layout pt ≥ ${ie.CONFIG.outputPxPerPt} (planner requirement)`);
    }

    // 6. write
    fs.mkdirSync(OUT, { recursive: true });
    await base.writeAsync(OUT + "/base.png");
    await mask.writeAsync(OUT + "/mask.png");
    const preview = base.clone();
    const rect = (x, y, wd, ht, col, t) => { for (let i = 0; i < t; i++) { preview.scan(x, y + i, wd, 1, function (a, b, idx) { this.bitmap.writeUInt32BE ? 0 : 0; preview.setPixelColor(col, a, b); }); preview.scan(x, y + ht - 1 - i, wd, 1, function (a, b) { preview.setPixelColor(col, a, b); }); preview.scan(x + i, y, 1, ht, function (a, b) { preview.setPixelColor(col, a, b); }); preview.scan(x + wd - 1 - i, y, 1, ht, function (a, b) { preview.setPixelColor(col, a, b); }); } };
    rect(ox, oy, tw, th, 0x2f6fffff, 6);
    rect(src.x, src.y, src.width, src.height, 0xff3030ff, 6);
    for (const p of perPage) for (const st of p.strips) { const c = st.canvasPx.map(Math.round); rect(Math.max(0, c[1]), Math.max(0, c[0]), Math.min(2048, c[3]) - Math.max(0, c[1]), Math.min(2048, c[2]) - Math.max(0, c[0]), 0x30d050ff, 3); }
    await preview.writeAsync(OUT + "/preview.png");
    const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
    const poc = {
        createdAt: new Date().toISOString(), source: { file: path.basename(SOURCE), pixelSize: { width: original.bitmap.width, height: original.bitmap.height }, sha256: sha(SOURCE) },
        plannerMaster: { id: master.id, members: master.members, expansionPixels: master.expansionPixels, target: master.target, working: w, eligibility: master.eligibility },
        canvas: { size: CANVAS, fitScale: r3(s), scale: { x: k.x, y: k.y }, targetArea: { x: ox, y: oy, width: tw, height: th }, sourceRect: src, background: "#808080",
            mask: "black = protect (source rectangle), white = generate (everything else); binary, same size as the base" },
        canvasWorking, pages: perPage,
        workflow: { expectedOutput: { width: 2048, height: 2048 }, runs: 1, prompt: "" },
        files: { "base.png": sha(OUT + "/base.png"), "mask.png": sha(OUT + "/mask.png"), "preview.png": sha(OUT + "/preview.png") },
    };
    fs.writeFileSync(OUT + "/poc.json", JSON.stringify(poc, null, 1));
    console.log(`\nassets → ${OUT}\n  canvas: source rect ${src.x},${src.y} ${src.width}x${src.height} · target area ${ox},${oy} ${tw}x${th} · scale ${r3(k.x)}`);
    console.log(fails ? `${fails} FAILED` : "all passed");
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log("FAIL " + (e && e.stack || e)); process.exit(1); });
