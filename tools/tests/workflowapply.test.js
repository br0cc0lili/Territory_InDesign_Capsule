// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// PHASE G — applying verified Creative Workflow placement plans in Generate.
//  1. render.js applyWorkflowPlan on a simulated InDesign frame places the photo EXACTLY
//     where the original local placement (placeProductImage → placement.js) places it,
//     and returns the same placement contract (mode, allowExtension, policy, subject,
//     zone, warnings, notes) — so Image Extension, the frame label and Auto Text Color
//     see no difference. Fill layouts stay local (Content-Aware Fit). Pages on a
//     non-zero page origin; plans from the Phase G Execute Script bundle with the
//     STORED Capsule subject (the workflow's own detection deliberately different).
//  2. per-page checks against the live page: any difference → not applied (local).
//  3. workflowplacement.js verifyForApply: only plans computed from the stored Capsule
//     subject, for the current box + adjustments, photo and mode, and identical to the
//     plugin's own calculation.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const Module = require("module");
const REPO = path.resolve(__dirname, "../..");
const FitOptions = { PROPORTIONALLY: "proportionally", CONTENT_AWARE_FIT: "content-aware", FILL_PROPORTIONALLY: "fill", CENTER_CONTENT: "center" };
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === "indesign" ? { app: {}, FitOptions } : origLoad.call(this, req, ...rest); };
const render = require(REPO + "/plugin/js/render.js");
const pp = require(REPO + "/plugin/js/placementplan.js");
const capsule = require(REPO + "/plugin/js/capsule.js");
const wp = require(REPO + "/plugin/js/workflowplacement.js");
const { TEMPLATES, product, PHOTOS, BOXES, det, OVERRIDES } = require(REPO + "/tools/tests/fixtures/placementmatrix.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;
const G = vm.runInContext("(function ($inputs) {\n" + fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-stored-subject.js", "utf8") + "\n})", vm.createContext({}));
const PUB = vm.runInContext("(function ($inputs) {\n" + fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-optimized.js", "utf8") + "\n})", vm.createContext({}));

// ---- simulated InDesign frame / graphic (72 ppi photo placed at 100% at the frame's top-left) ----
function fakeFrame(bounds, px, opts) {
    const o = opts || {};
    const ppi = o.ppi || 72;
    const frame = {
        geometricBounds: bounds.slice(), graphic: null, places: 0,
        place() {
            this.places++;
            const [t, l] = this.geometricBounds;
            const w100 = (px.width * 72) / ppi, h100 = (px.height * 72) / ppi;
            let gb = [t, l, t + h100, l + w100];
            this.graphic = {
                get geometricBounds() { return gb.slice(); },
                set geometricBounds(v) { if (!o.ignoreBounds) gb = v.map(Number); },
                actualPpi: [ppi, ppi],
                get effectivePpi() { const s = (gb[3] - gb[1]) / w100; return [ppi / s, ppi / s]; },
            };
        },
        get allGraphics() { return this.graphic ? { length: 1, item: () => this.graphic } : { length: 0 }; },
        fit(opt) {
            const g = this.graphic.geometricBounds, fb = this.geometricBounds;
            const gw = g[3] - g[1], gh = g[2] - g[0];
            if (opt === FitOptions.PROPORTIONALLY) { const s = Math.min((fb[3] - fb[1]) / gw, (fb[2] - fb[0]) / gh); this.graphic.geometricBounds = [fb[0], fb[1], fb[0] + gh * s, fb[1] + gw * s]; return; }
            if (opt === FitOptions.CONTENT_AWARE_FIT || opt === FitOptions.FILL_PROPORTIONALLY) { const s = Math.max((fb[3] - fb[1]) / gw, (fb[2] - fb[0]) / gh); this.graphic.geometricBounds = [fb[0], fb[1], fb[0] + gh * s, fb[1] + gw * s]; return; }
        },
    };
    return frame;
}
const near = (a, b) => a && b && a.every((v, i) => Math.abs(v - b[i]) <= 0.05);

// one photo × template × mode × box × edits → plan (stored subject) + everything a page needs
function scenario(subType, px, bx, mode, ov, k) {
    const tg = TEMPLATES[subType];
    const prods = [product(tg, `${subType}_long`, 0.95, true)];
    const stored = det(bx);
    const request = pp.buildPlacementRequest({ templateGeometry: tg, productEntries: prods, image: { id: "photo.jpg", pixelSize: px, format: "jpeg" }, placementMode: mode, subjectOverrides: ov, subject: stored });
    const workflowDetection = det(BOXES[(BOXES.indexOf(bx) + 2) % BOXES.length]); // deliberately NOT the stored box
    const plan = JSON.parse(G([workflowDetection, J(request)]));
    const entry = { auto: { boundingBox: stored.boundingBox, focalPoint: stored.focalPoint }, manual: ov ? ov.all : null, layouts: ov ? ov.layouts : {} };
    const subject = capsule.subjectFromEntry(entry, null);
    const origin = [137.25 + k, -48.5]; // pages are never at 0/0 on a spread
    return { tg, request, plan, subject, origin, px, mode };
}
function pageCtx(sc, lp) {
    const rl = sc.request.products[0].layouts.find((l) => l.layoutId === lp.layoutId);
    const page = pp.pageFor(rl, sc.request.subType);
    const [o0, o1] = sc.origin;
    const abs = (b) => (b ? [b[0] + o0, b[1] + o1, b[2] + o0, b[3] + o1] : null);
    const s = sc.subject.forLayout(page.layout);
    const usableBox = s.box && (s.source === "chosen" || !s.wholePhoto) ? s.box : null;
    const framesMode = sc.mode === "frames";
    const zoneLive = framesMode && page.zone ? abs(page.zone.bounds) : null;
    return { page, abs, usableBox, s, ctx: { origin: sc.origin, avoid: (page.avoid || []).map(abs), zone: zoneLive, framesMode, subjectBox: usableBox || s.box, pixelSize: sc.px, batchId: "batch-test" } };
}

// ---------- 1. applied plan = local placement ----------
{
    let pages = 0, applied = 0, same = 0, fillLocal = 0, zone = 0, extend = 0;
    const bad = [];
    let k = 0;
    for (const subType of Object.keys(TEMPLATES)) for (const px of PHOTOS) for (const bx of BOXES) for (const mode of ["auto", "frames"]) for (const ov of OVERRIDES) {
        const sc = scenario(subType, px, bx, mode, ov, k++);
        if (sc.plan.errors.length || sc.plan.subjectInput !== "request") { bad.push(`${subType} plan errors ${sc.plan.errors.join(";")}`); continue; }
        for (const lp of sc.plan.plans) {
            pages++;
            const pc = pageCtx(sc, lp);
            const A = fakeFrame(pc.abs(pc.page.frameBounds), px);
            const r = render.applyWorkflowPlan(A, "photo.jpg", pc.page.layout, lp, pc.ctx);
            if (lp.decision === "fill") { if (!r.ok && r.local && A.places === 0) fillLocal++; else bad.push(`${lp.layoutId} fill not local`); continue; }
            if (!r.ok) { if (bad.length < 6) bad.push(`${subType} ${lp.layoutId} ${mode} ${bx.name}: not applied — ${r.reason}`); continue; }
            applied++;
            if (lp.decision === "zone") zone++; else extend++;
            const B = fakeFrame(pc.abs(pc.page.frameBounds), px);
            const local = render.placeProductImage(B, "photo.jpg", pc.page.layout, pc.usableBox || pc.s.box, pc.ctx.avoid, pc.ctx.zone && pc.usableBox ? pc.ctx.zone : null);
            const a = r.placed;
            const contractSame = a.mode === local.mode && a.allowExtension === local.allowExtension && J(a.policy) === J(local.policy) &&
                J(a.subject || null) === J(local.subject || null) && J(a.zone || null) === J(local.zone || null) &&
                J(a.warnings || []) === J(local.warnings || []) && J(a.notes || []) === J(local.notes || []);
            if (near(A.graphic.geometricBounds, B.graphic.geometricBounds) && contractSame) same++;
            else if (bad.length < 6) bad.push(`${subType} ${lp.layoutId} ${mode} ${bx.name} ${!!ov}: ${J(A.graphic.geometricBounds)} vs ${J(B.graphic.geometricBounds)} · ${J([a.mode, a.allowExtension, a.policy.id, a.zone, a.warnings, a.notes])} vs ${J([local.mode, local.allowExtension, local.policy.id, local.zone, local.warnings, local.notes])}`);
        }
    }
    ok(applied > 0 && same === applied && zone > 0 && extend > 0 && bad.length === 0,
        `applied workflow plan = local placement (image bounds ±0.05 pt + the whole placement contract) on ${same}/${applied} Zone/Extend pages (${zone} red frame, ${extend} extend)` + (bad.length ? "\n   " + bad.join("\n   ") : ""));
    ok(fillLocal > 0 && fillLocal + applied === pages, `Fill layouts: ${fillLocal} pages placed locally by Content-Aware Fit (nothing placed by the plan) — ${pages} pages in all`);
}

// ---------- 2. live page checks ----------
{
    const sc = scenario("service", PHOTOS[0], BOXES[0], "frames", null, 0);
    const lpZone = sc.plan.plans.find((p) => p.decision === "zone");
    const lpExt = sc.plan.plans.find((p) => p.decision === "extend");
    const run = (lp, change, frameOpts, px) => {
        const pc = pageCtx(sc, lp);
        const fb = pc.abs(pc.page.frameBounds);
        const ctx = Object.assign({}, pc.ctx);
        let layout = pc.page.layout;
        let frameB = fb;
        if (change === "frame") frameB = [fb[0], fb[1] + 2, fb[2], fb[3] + 2];
        if (change === "text") ctx.avoid = ctx.avoid.map((b) => [b[0], b[1], b[2] + 3, b[3]]);
        if (change === "zone") ctx.zone = ctx.zone ? [ctx.zone[0] + 5, ctx.zone[1], ctx.zone[2], ctx.zone[3]] : [0, 0, 10, 10];
        if (change === "layout") layout = Object.assign({}, layout, { position: "bottom" });
        if (change === "origin") ctx.origin = [ctx.origin[0] + 1, ctx.origin[1]];
        const A = fakeFrame(frameB, px || sc.px, frameOpts);
        return render.applyWorkflowPlan(A, "photo.jpg", layout, lp, ctx);
    };
    ok(run(lpZone).ok && run(lpExt).ok, "unchanged page → applied (red frame and extend)");
    const cases = {
        "image frame moved": [lpExt, "frame", null, null, /image frame differs/],
        "text area changed (copy / template)": [lpExt, "text", null, null, /text areas differ/],
        "red frame moved": [lpZone, "zone", null, null, /red subject frame differs/],
        "other layout": [lpExt, "layout", null, null, /the plan is for layout/],
        "page origin off (geometry not page-relative)": [lpExt, "origin", null, null, /image frame differs/],
        "other photo proportions": [lpExt, null, null, { width: 2000, height: 2000 }, /proportions differ/],
        "InDesign ignores the bounds": [lpExt, null, { ignoreBounds: true }, null, /did not take the planned image bounds/],
    };
    for (const [name, [lp, change, fo, px, re]] of Object.entries(cases)) {
        const r = run(lp, change, fo, px);
        ok(!r.ok && !r.local && re.test(r.reason), `${name} → not applied, local placement (${r.reason})`);
    }
    ok(!render.applyWorkflowPlan(fakeFrame([0, 0, 1, 1], sc.px), "p", { subType: "service", size: "1x1", position: "up" }, null, pageCtx(sc, lpExt).ctx).ok, "no plan for the page → local");
    ok(/failed/.test(render.workflowPlanMismatch({ error: "x" }, {})), "a layout plan with an error → local");
}

// ---------- 3. verifyForApply ----------
{
    const sc = scenario("danis", PHOTOS[0], BOXES[0], "auto", OVERRIDES[1], 0);
    const stored = det(BOXES[0]);
    const entry = { imagePath: "/p/photo.jpg", auto: { boundingBox: stored.boundingBox, focalPoint: stored.focalPoint }, manual: OVERRIDES[1].all, layouts: OVERRIDES[1].layouts };
    const fp = { size: 1234, modified: 99 };
    const request = Object.assign({}, sc.request, { fingerprints: { image: fp } });
    const item = { imagePath: "/p/photo.jpg", templatePath: "/t.indd", request, plan: sc.plan, batchId: "batch-g", receivedAt: "now" };
    const ctx = { capsuleEntry: entry, capsuleStatus: "manual", placementMode: "auto", fingerprint: fp };
    const v = wp.verifyForApply(item, ctx);
    ok(v.ok && v.byProduct.get("danis_long") && v.byProduct.get("danis_long").size === sc.plan.plans.length && v.batchId === "batch-g", "current plan from the stored Capsule data → usable, layout plans by product and page");
    const no = (name, it, cx, code) => { const r = wp.verifyForApply(it, Object.assign({}, ctx, cx || {})); ok(!r.ok && r.code === code, `${name} → not applied (${r.reason})`); };
    no("no stored plan", null, null, "no-plan");
    no("last run failed, no plan", { lastError: "boom" }, null, "no-plan");
    const pubPlan = JSON.parse(PUB([stored, J(sc.request)]));
    no("plan from the published workflow (its own detection)", Object.assign({}, item, { plan: pubPlan }), null, "workflow-detection");
    no("photo without Capsule data", item, { capsuleEntry: null, capsuleStatus: "missing" }, "capsule-missing");
    no("photo replaced (Capsule data stale)", item, { capsuleStatus: "stale" }, "capsule-missing");
    no("other placement mode", item, { placementMode: "frames" }, "mode");
    no("photo changed since the plan", item, { fingerprint: { size: 1234, modified: 100 } }, "photo-changed");
    no("Capsule box re-imported / re-detected", item, { capsuleEntry: Object.assign({}, entry, { auto: { boundingBox: Object.assign({}, entry.auto.boundingBox, { x: 0.36 }), focalPoint: entry.auto.focalPoint } }) }, "capsule-changed");
    no("adjustment changed (all layouts)", item, { capsuleEntry: Object.assign({}, entry, { manual: { boundingBox: { x: 0.2, y: 0.2, width: 0.55, height: 0.5 }, focalPoint: null } }) }, "edits-changed");
    no("adjustment added for one layout", item, { capsuleEntry: Object.assign({}, entry, { layouts: Object.assign({ "danis/1200x1200/footer": { boundingBox: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 }, focalPoint: null } }, entry.layouts) }) }, "edits-changed");
    no("adjustments reset to auto", item, { capsuleEntry: Object.assign({}, entry, { manual: null, layouts: {} }) }, "edits-changed");
    const tampered = JSON.parse(J(sc.plan));
    const tp = tampered.plans.find((p) => p.graphicBounds);
    tp.graphicBounds[0] += 1;
    no("plan values differ from the plugin's calculation", Object.assign({}, item, { plan: tampered }), null, "differs");
    const wrongSubject = JSON.parse(J(sc.plan));
    wrongSubject.subject.boundingBox.x += 0.03; // (the edit for all layouts sets x 0.2 — change it, not to it)
    no("plan claims the stored subject but used another box", Object.assign({}, item, { plan: wrongSubject }), null, "differs");
    const ci = wp.capsuleInputs(entry);
    ok(J(ci.subject.boundingBox) === J(entry.auto.boundingBox) && J(ci.overrides) === J({ all: entry.manual, layouts: entry.layouts }) && J(wp.capsuleInputs({ auto: entry.auto, manual: null, layouts: {} }).overrides) === "null" && wp.capsuleInputs(null).subject === null,
        "capsuleInputs: stored box + focal point, edits as overrides (none → null)");
    const sh = wp.shadowCompare(sc.plan, sc.request);
    const shPub = wp.shadowCompare(pubPlan, sc.request);
    ok(sh.status === "match" && sh.subjectInput === "stored" && sh.storedSubject === "used" && shPub.status === "match" && shPub.subjectInput === "workflow-detection" && shPub.storedSubject === "ignored",
        "shadow comparison: Phase G plans checked against the stored subject; published-workflow plans against their own detection, marked 'ignored'");
}

Module._load = origLoad;
console.log(f ? `${f} FAILED` : "all passed");
process.exit(f ? 1 : 0);
