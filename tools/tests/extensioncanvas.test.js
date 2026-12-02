// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// IMAGE EXTENSION ON THE CREATIVE WORKFLOW CANVAS (plugin/js/extensioncanvas.js):
// the fixed-canvas fit, the output-quality gate and its effect on the planner's
// master groups — with the real planner (imageextension.js, unchanged).
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const Module = require("module");
const o = Module._load; Module._load = function (r) { return r === "uxp" ? { storage: {} } : o.apply(this, arguments); };
const REPO = path.resolve(__dirname, "../..");
const xc = require(REPO + "/plugin/js/extensioncanvas.js");
const ext = require(REPO + "/plugin/js/imageextension.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const C2048 = { width: 2048, height: 2048 };

// 1. fit geometry over many working requests (as the planner makes them)
let bad = 0, worstK = 0, n = 0;
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
for (let i = 0; i < 3000; i++) {
    const sw = 200 + Math.floor(rnd() * 3800), sh = 200 + Math.floor(rnd() * 3800);
    const e = { top: Math.floor(rnd() * sh * 0.4), bottom: Math.floor(rnd() * sh * 0.4), left: Math.floor(rnd() * sw * 0.4), right: Math.floor(rnd() * sw * 0.4) };
    const w = ext.fitWorkingGeometry(sw, sh, e);
    for (const canvas of [C2048, { width: 2688, height: 2688 }, { width: 2048, height: 1536 }]) {
        const fit = xc.fitCanvas(w, canvas);
        const s = fit.sourceRect, cw = fit.canvasWorking;
        n++;
        const inside = s.x >= 0 && s.y >= 0 && s.x + s.width <= canvas.width && s.y + s.height <= canvas.height &&
            fit.target.x >= 0 && fit.target.y >= 0 && fit.target.x + fit.target.width <= canvas.width && fit.target.y + fit.target.height <= canvas.height;
        const adds = cw.source.width + cw.inset.left + cw.inset.right === canvas.width && cw.source.height + cw.inset.top + cw.inset.bottom === canvas.height;
        // the source rectangle is the uniformly scaled working source (± rounding); k ≈ fit scale on both axes
        const kDev = Math.max(Math.abs(fit.k.x - fit.scale), Math.abs(fit.k.y - fit.scale)) * Math.min(w.source.width, w.source.height);
        worstK = Math.max(worstK, kDev);
        // the source sits where the inset puts it inside the target area (± 1 canvas px)
        const pos = Math.abs(s.x - (fit.target.x + w.inset.left * fit.scale)) <= 1 && Math.abs(s.y - (fit.target.y + w.inset.top * fit.scale)) <= 1;
        // the working target fills the canvas on its limiting axis
        const fills = fit.target.width === canvas.width || fit.target.height === canvas.height || Math.abs(fit.target.width - canvas.width) <= 1 || Math.abs(fit.target.height - canvas.height) <= 1;
        if (!(inside && adds && pos && fills && kDev <= 1.0001)) bad++;
    }
}
ok(bad === 0, `fitCanvas: ${n} random working requests on 3 canvases — source rect / target inside the canvas, canvasWorking adds up, source on its inset (±1 px), uniform scale (rounding ≤ ${worstK.toFixed(3)} px)`);
ok((() => { try { xc.fitCanvas({ source: { width: 10, height: 10 }, size: { width: 10, height: 12 }, inset: { top: 0, right: 0, bottom: 1, left: 0 } }, C2048); return false; } catch (e) { return /doesn't match/.test(e.message); } })(), "fitCanvas refuses a working request whose source + inset ≠ size");
ok(xc.validCanvas({ width: 2048, height: 2048 }) && xc.validCanvas({ width: 3999, height: 3999 }) && !xc.validCanvas({ width: 4000, height: 3999 }) && !xc.validCanvas({ width: 5000, height: 2048 }) && !xc.validCanvas({ width: 2048.5, height: 2048 }) && !xc.validCanvas(null), "validCanvas: integer sides 64–3999 only (Firefly Expand maximum 3999 × 3999)");

// workingToCanvas: the source rectangle maps exactly onto working.inset
{
    const w = { source: { width: 2688, height: 1344 }, size: { width: 2688, height: 1792 }, inset: { top: 0, right: 0, bottom: 448, left: 0 } };
    const fit = xc.fitCanvas(w, C2048);
    const a = xc.workingToCanvas(fit, w, w.inset.left, w.inset.top), b = xc.workingToCanvas(fit, w, w.inset.left + w.source.width, w.inset.top + w.source.height);
    ok(a.x === fit.sourceRect.x && a.y === fit.sourceRect.y && Math.abs(b.x - (fit.sourceRect.x + fit.sourceRect.width)) < 1e-9 && Math.abs(b.y - (fit.sourceRect.y + fit.sourceRect.height)) < 1e-9,
        `workingToCanvas: the working source corners land exactly on the source rectangle ${JSON.stringify(fit.sourceRect)}`);
}

// 2. quality: effective px/pt of the generated area on the canvas
{
    const plan = { working: { source: { width: 1920, height: 1280 }, size: { width: 1920, height: 1920 }, inset: { top: 0, right: 0, bottom: 640, left: 0 }, pxPerPt: 1.71 } };
    const q = xc.canvasQuality(plan, C2048, 1);
    ok(q.ok && q.generatedScale === 1 && q.effectivePxPerPt === 1.71, `working 1920² on 2048²: canvas larger → no loss (${q.effectivePxPerPt} px/pt)`);
    const big = { working: { source: { width: 2688, height: 1344 }, size: { width: 2688, height: 1792 }, inset: { top: 0, right: 0, bottom: 448, left: 0 }, pxPerPt: 1.2 } };
    const q2 = xc.canvasQuality(big, C2048, 1);
    ok(!q2.ok && q2.generatedScale === 0.76 && q2.effectivePxPerPt === 0.91 && /not generated/.test(q2.reason) && /2048×2048/.test(q2.reason),
        `working 2688×1792 at 1.2 px/pt on 2048²: ${q2.effectivePxPerPt} px/pt < 1 → refused with a reason`);
    ok(xc.canvasQuality(big, { width: 2688, height: 2688 }, 1).ok, "the same plan on a 2688² canvas: no loss → generated");
    const sharp = { working: Object.assign({}, big.working, { pxPerPt: 2.0 }) };
    ok(xc.canvasQuality(sharp, C2048, 1).ok, "working 2688×1792 at 2.0 px/pt on 2048²: 1.52 px/pt ≥ 1 → generated (smaller canvas, still enough resolution)");
}

// 3. the gate on the planner's master groups (real planner, Aerowischer geometry from master.test.js)
function page(frame, graphic, srcPath, w, h) {
    const d = ext.calculateRequiredExpansion(frame, graphic);
    const px = ext.convertExpansionToSourcePixels(d.missing, graphic, w, h);
    const plan = ext.createExtensionPlan({ sourcePath: srcPath, sourceWidth: w, sourceHeight: h, format: "jpeg", missingLayout: d.missing, graphicBounds: graphic, expansionPixels: px.expansionPixels });
    return { plan, graphicBounds: graphic };
}
const SRC = "/Pictures/aero.jpeg";
const pages = [
    page([0, 0, 1200, 1200], [0, 0, 874.199, 1200], SRC, 2965, 2160),
    page([0.5, 0.5, 604.5, 799.5], [0.5, 0.5, 582.571, 799.5], SRC, 2965, 2160),
    page([0, 0, 250, 250], [0, 0, 182.125, 250], SRC, 2965, 2160)];
const groups = ext.groupIntoMasterPlans(pages.map((p, i) => Object.assign({ ref: i }, p)));
const deps = { createMasterExtensionPlan: ext.createMasterExtensionPlan, requiredPxPerPt: ext.CONFIG.outputPxPerPt, allowLarge: false };
{
    const out = xc.splitGroupsForCanvas(groups, C2048, deps);
    const m = groups[0].master;
    ok(groups.length === 1 && out.length === 1 && out[0].master === m && !out[0].blocked && out[0].pages.length === 3,
        `Aerowischer (3 layouts, 1 master ${m.id}, working ${m.working.size.width}×${m.working.size.height}, ${m.working.pxPerPt} px/pt) on 2048²: the SAME master, shared by all layouts (${out[0].quality.effectivePxPerPt} px/pt)`);
}
{
    // a master that loses too much on a small canvas is split (each smaller master needs a smaller target)
    const small = { width: 1024, height: 1024 };
    const out = xc.splitGroupsForCanvas(groups, small, deps);
    const okUnits = out.filter((u) => !u.blocked);
    ok(out.length > 1 && out.every((u) => u.blocked || u.quality.ok) && out.reduce((s, u) => s + u.pages.length, 0) === 3,
        `the same group on a 1024² canvas: split into ${out.length} unit(s) (${okUnits.length} generated, ${out.length - okUnits.length} refused with a reason) — every page accounted for, none generated below the required resolution`);
    const tiny = xc.splitGroupsForCanvas(groups, { width: 256, height: 256 }, deps);
    const refused = tiny.filter((u) => u.blocked);
    const refusedRefs = refused.map((u) => u.pages[0].ref).sort();
    ok(refused.every((u) => u.pages.length === 1 && /not generated/.test(u.blocked)) && tiny.filter((u) => !u.blocked).every((u) => u.quality.ok) && JSON.stringify(refusedRefs) === JSON.stringify([0, 1]),
        `a 256² canvas: the 1200 pt and 800 pt layouts are refused individually with the reason; only the 250 pt layout (${tiny.filter((u) => !u.blocked).map((u) => u.quality.effectivePxPerPt + " px/pt").join(", ")}) still gets enough resolution`);
}

// 3b. TILES: a backend that tiles never shrinks the target — every pixel at fit scale >= 1
{
    const T = (w) => xc.planTiles(w, C2048);
    const refused = { source: { width: 2688, height: 1793 }, size: { width: 2688, height: 2001 }, inset: { top: 0, right: 0, bottom: 208, left: 0 } };
    ok(JSON.stringify(T(refused)) === JSON.stringify([{ x: 0, y: 0, width: 2048, height: 2001 }, { x: 640, y: 0, width: 2048, height: 2001 }]),
        "the refused service_bottom 1200×1200 page (working 2688×2001, bottom strip): 2 full-resolution tiles = 2 workflow runs");
    ok(JSON.stringify(T({ source: { width: 2687, height: 1957 }, size: { width: 2687, height: 2688 }, inset: { top: 0, right: 0, bottom: 731, left: 0 } })) ===
        JSON.stringify([{ x: 0, y: 640, width: 2048, height: 2048 }, { x: 639, y: 640, width: 2048, height: 2048 }]), "a bottom strip on a 2687×2688 master: 2 windows along the strip (reaching up into the source), not a 2×2 grid");
    ok(T({ source: { width: 1788, height: 1500 }, size: { width: 2688, height: 1500 }, inset: { top: 0, right: 900, bottom: 0, left: 0 } }).length === 1, "a right-side strip that fits one window: 1 run");
    ok(T({ source: { width: 1920, height: 1280 }, size: { width: 1920, height: 1920 }, inset: { top: 0, right: 0, bottom: 640, left: 0 } }).length === 1, "a target that fits the canvas: 1 run (as before)");
    let bad = 0, maxRuns = 0, cases = 0, sd = 11;
    const rr = () => (sd = (sd * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let k = 0; k < 4000; k++) {
        const sw = 800 + Math.floor(rr() * 1888), sh = 800 + Math.floor(rr() * 1888);
        const ins = { top: rr() < 0.5 ? Math.floor(rr() * sh * 0.5) : 0, bottom: rr() < 0.5 ? Math.floor(rr() * sh * 0.5) : 0, left: rr() < 0.5 ? Math.floor(rr() * sw * 0.5) : 0, right: rr() < 0.5 ? Math.floor(rr() * sw * 0.5) : 0 };
        const W = sw + ins.left + ins.right, H = sh + ins.top + ins.bottom;
        if (W > 2688 || H > 2688) continue;
        cases++;
        const w = { source: { width: sw, height: sh }, size: { width: W, height: H }, inset: ins };
        const tiles = T(w); maxRuns = Math.max(maxRuns, tiles.length);
        if (!xc.rectsCover({ x: 0, y: 0, width: W, height: H }, [xc.sourceRectOf(w)].concat(tiles))) bad++;
        if (tiles.some((r) => xc.fitRegion(r.width, r.height, C2048).scale < 1 || r.x < 0 || r.y < 0 || r.x + r.width > W || r.y + r.height > H)) bad++;
    }
    ok(bad === 0 && maxRuns <= 4, `${cases} random working targets (≤ 2688 px): tiles always cover everything to generate, each inside the target at fit scale ≥ 1; at most ${maxRuns} runs`);
    // the gate with a tiling backend: the Aerowischer master is NOT split on a small canvas any more, nothing refused
    const small = { width: 1024, height: 1024 };
    const tiled = xc.splitGroupsForCanvas(groups, small, Object.assign({}, deps, { tiling: true }));
    ok(tiled.length === 1 && tiled[0].master === groups[0].master && !tiled[0].blocked && tiled[0].quality.generatedScale === 1 && tiled[0].quality.runs > 1,
        `gate with a tiling backend: the shared master stays ONE master (${tiled[0].quality.runs} runs on a 1024² canvas, full resolution) — the same group without tiling was split / refused`);
    const q = xc.canvasQuality({ working: Object.assign({ pxPerPt: 1.14 }, refused) }, C2048, 1, { tiling: true });
    ok(q.ok && q.effectivePxPerPt === 1.14 && q.runs === 2, "the refused page with a tiling backend: 1.14 px/pt (no loss) → generated, 2 runs");
}

// 4. the plugin and backend copies are byte-identical (both sides compute the same canvas)
{
    const backend = path.join(process.env.TERRITORY_APP_DIR || path.join(os.homedir(), "territory-app"), "actions/image-extension/canvas.js");
    if (fs.existsSync(backend)) {
        const h = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
        ok(h(backend) === h(REPO + "/plugin/js/extensioncanvas.js"), `backend actions/image-extension/canvas.js is byte-identical to plugin/js/extensioncanvas.js (${h(backend).slice(0, 12)})`);
    } else console.log("SKIP backend checkout not found — byte-identity of canvas.js not checked");
}

// 5. render.js wires the gate for new generations only
{
    const src = fs.readFileSync(REPO + "/plugin/js/render.js", "utf8");
    ok(/mode === "use_existing" \? null : \(options && options\.canvas\) \|\| await loadExtensionCanvas\(\)/.test(src) && /splitGroupsForCanvas\(grouped, canvas/.test(src) && /if \(u\.blocked\) throw new Error\(u\.blocked\)/.test(src),
        "render.js extendOpenProduct: canvas gate for Extend / Re-extend (Use existing keeps the normal grouping); a refused unit is not generated, its reason is the page's error");
    const cfg = JSON.parse(fs.readFileSync(REPO + "/plugin/workflow.config.json", "utf8"));
    ok(xc.validCanvas(cfg.imageExtension && cfg.imageExtension.canvas) && cfg.imageExtension.canvas.width === 3999 && cfg.imageExtension.canvas.height === 3999, "workflow.config.json: imageExtension.canvas = 3999×3999 (no keys / tokens in the file)");
    // on the configured 3999 canvas: one generation per shared master, no downscaling, no tiling
    const C = cfg.imageExtension.canvas;
    let multi = 0, minScale = Infinity, n = 0;
    for (let W = 64; W <= ext.CONFIG.fireflyMaxSide; W += 47) for (let H = 64; H <= ext.CONFIG.fireflyMaxSide; H += 53) {
        n++;
        const w = { source: { width: W, height: H - Math.min(H - 1, 30) }, size: { width: W, height: H }, inset: { top: 0, right: 0, bottom: Math.min(H - 1, 30), left: 0 } };
        const tl = xc.planTiles(w, C); if (tl.length !== 1) multi++;
        minScale = Math.min(minScale, xc.fitRegion(tl[0].width, tl[0].height, C).scale);
    }
    ok(multi === 0 && minScale >= 1.48, `3999² canvas: all ${n} working sizes the planner can produce (≤ ${ext.CONFIG.fireflyMaxSide} px/side) = ONE run, fit scale ≥ ${minScale.toFixed(2)} (never downscaled)`);
    const g3999 = xc.splitGroupsForCanvas(groups, C, Object.assign({}, deps, { tiling: true }));
    const g3999NoTiling = xc.splitGroupsForCanvas(groups, C, deps);
    ok(g3999.length === 1 && g3999[0].master === groups[0].master && g3999[0].quality.runs === 1 && g3999[0].quality.generatedScale === 1 && g3999NoTiling.length === 1 && !g3999NoTiling[0].blocked,
        "3999²: the Aerowischer shared master stays ONE master with ONE run, with or without backend tiling (planner + grouping unchanged)");
    const refused = { working: { source: { width: 2688, height: 1793 }, size: { width: 2688, height: 2001 }, inset: { top: 0, right: 0, bottom: 208, left: 0 }, pxPerPt: 1.14 } };
    const q = xc.canvasQuality(refused, C, 1);
    ok(q.ok && q.runs === 1 && q.effectivePxPerPt === 1.14, "3999²: Ski service_bottom 1200 (refused on 2048) → one run at full resolution (1.14 px/pt)");
}

// 6. Step 4 → Open Workflow ↗ (under Extend All Images in Creative Workflow): the Image Extension workflow
{
    const cfg = JSON.parse(fs.readFileSync(REPO + "/plugin/workflow.config.json", "utf8"));
    const ow = cfg.imageExtension && cfg.imageExtension.openWorkflow;
    const u = ow && new URL(ow.builderUrl);
    ok(ow && u.protocol === "https:" && /(^|\.)adobe\.com$/.test(u.hostname) && u.searchParams.get("workflowId") === ow.workflowId && ow.workflowId !== cfg.openWorkflow.workflowId,
        `workflow.config.json imageExtension.openWorkflow: https on adobe.com, opens workflow ${ow && ow.workflowId} (not the Subject Detection one)`);
    const yml = path.join(process.env.TERRITORY_APP_DIR || path.join(os.homedir(), "territory-app"), "app.config.yaml");
    if (fs.existsSync(yml)) {
        const m = /territory-app-extension:[\s\S]*?EXTENSION_WORKFLOW_ID: ([0-9a-f-]{36})/.exec(fs.readFileSync(yml, "utf8"));
        ok(m && m[1] === ow.workflowId, "Open Workflow ↗ opens the same workflow the backend runs (territory-app-extension EXTENSION_WORKFLOW_ID)");
    } else console.log("SKIP backend checkout not found — workflow id not compared");
    const html = fs.readFileSync(REPO + "/plugin/index.html", "utf8"), js = fs.readFileSync(REPO + "/plugin/js/index.js", "utf8");
    ok(/id="btn-extend-all"[^>]*>Extend All Images in Creative Workflow</.test(html) && /<\/button>\s*<div id="btn-open-extension-workflow" class="sp-outline-btn is-disabled batch-workflow-link" role="button"[^>]*>Open Workflow ↗<\/div>/.test(html) &&
        /showWorkflowLink\(el\.btnOpenExtensionWorkflow, extensionWorkflowLink, "no extension"\)/.test(js) && /openExternal\(link\.url, "Open the Image Extension Creative Workflow in Workflow Builder"\)/.test(js),
        "panel: 'Extend All Images in Creative Workflow' with an Open Workflow ↗ pill right below it (opens the browser only — no run, no credits)");
}

console.log(f ? `${f} FAILED` : "all passed");
process.exit(f ? 1 : 0);
