// Offline regression test (Node, no network). Run: node tools/tests/run.js
// plugin/js/workflowplacement.js — Creative Workflow placement in SHADOW mode:
// request assembly from template + product geometry, fingerprints / stale
// detection, jobs, the client flow against a fake backend whose "cloud" runs the
// REAL optimised Execute Script bundle, and the value-by-value shadow comparison.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const REPO = path.resolve(__dirname, "../..");
const wp = require(REPO + "/plugin/js/workflowplacement.js");
const { TEMPLATES, product } = require(REPO + "/tools/tests/fixtures/placementmatrix.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;

// the cloud: the optimised bundle as the Execute Script node runs it
const BUNDLE = fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-optimized.js", "utf8");
const cloud = vm.runInContext("(function ($inputs) {\n" + BUNDLE + "\n})", vm.createContext({}));
const DET = { focalPoint: { x: 0.5, y: 0.64375, normalized: true }, boundingBox: { x: 0.24947034, y: 0.41171876, width: 0.5010593, height: 0.46406248, normalized: true }, metadata: { uncertaintyScore: 0.17 } };

// product geometry with photos: two products share /p/a.jpg, one uses /p/b.png
function withPhotos(tg, list) {
    return list.map(([id, frac, footer, imagePath]) => Object.assign(product(tg, id, frac, footer), { imagePath, contentHash: "fnv1a32:" + id.length.toString(16).padStart(8, "0") }));
}
const T = [
    { templatePath: "/t/DANIS_DataMerge.indd", templateGeometry: TEMPLATES.danis, productGeometry: { products: withPhotos(TEMPLATES.danis, [["D_A3", 0.25, false, "/p/a.jpg"], ["D_A6", 0.95, true, "/p/a.jpg"], ["D_Q5", 0.5, true, "/p/b.png"]]) } },
    { templatePath: "/t/SERVICE_DataMerge.indd", templateGeometry: TEMPLATES.service, productGeometry: { products: withPhotos(TEMPLATES.service, [["S_A3", 0.25, false, "/p/a.jpg"], ["S_Q5", 0.5, false, "/p/b.png"], ["S_X", 0.5, false, "/p/c.gif"]]) } },
];
const PHOTOS = new Map([["/p/a.jpg", { pixelSize: { width: 1200, height: 800 }, format: "jpeg", fingerprint: { size: 1, modified: 1 } }],
    ["/p/b.png", { pixelSize: { width: 1080, height: 1350 }, format: "png", fingerprint: { size: 2, modified: 2 } }]]);

// ---------- assembly ----------
const A = wp.assembleRuns(T, PHOTOS, { placementMode: "auto" });
ok(A.runs.length === 4 && J(A.runs.map((r) => [r.imagePath, r.subType, r.productIds.join("+")])) === J([["/p/a.jpg", "danis", "D_A3+D_A6"], ["/p/b.png", "danis", "D_Q5"], ["/p/a.jpg", "service", "S_A3"], ["/p/b.png", "service", "S_Q5"]]),
    "one run per photo × Template Set; products sharing a photo go in ONE request");
ok(A.skipped.length === 1 && A.skipped[0].imagePath === "/p/c.gif" && /unreadable/.test(A.skipped[0].reason), "a photo without readable size (GIF) is skipped with the reason");
const rA = A.runs[0].request;
ok(rA.schema === "posterbatch.placement-request" && /^I[0-9a-f]{8}$/.test(rA.image.id) && J(rA.image.pixelSize) === J({ width: 1200, height: 800 }) && rA.image.format === "jpeg" && rA.products.length === 2 &&
    rA.products[1].layouts.length === 4 && rA.products[0].layouts.length === 3 && rA.products[0].layouts.every((l) => l.textAvoidBounds.length >= 1),
    "request: photo size + format, every product's layouts with ITS measured text areas (short product: no footer layout)");
ok(rA.fingerprints === undefined && J(A.runs[0].fingerprints) === J({ image: { size: 1, modified: 1 }, templateGeometryHash: TEMPLATES.danis.geometryHash, products: { D_A3: "fnv1a32:00000004", D_A6: "fnv1a32:00000004" } }),
    "fingerprints: photo, template geometry, each product's contentHash — kept locally (run.fingerprints), not sent");
// opaque identifiers: nothing in the request identifies a product or photo
ok(J(rA.products.map((p) => p.productId)) === J(["P01", "P02"]) && J(A.runs[0].ids) === J({ image: rA.image.id, products: { P01: "D_A3", P02: "D_A6" } }) && new Set(A.runs.map((r) => r.request.image.id)).size === A.runs.length &&
    rA.products.every((p) => p.warnings.length === 0 && p.layouts.every((l) => !l.pageName)),
    "opaque ids: products P01/P02 (shared photo), photo id unique per run (I + 8 hex), no page names / product warnings; local mapping in run.ids");
ok(A.runs.every((r) => !/D_A3|D_A6|D_Q5|S_A3|S_Q5|a\.jpg|b\.png|DANIS_DataMerge|SERVICE_DataMerge/.test(J(r.request))), "no product id, photo or template file name anywhere in any request");
// stale detection
const store = wp.emptyStore();
ok(wp.runStatus(store, A.runs[0]) === "missing", "no stored plan → missing");
wp.recordResult(store, A.runs[0], { ok: true, plan: JSON.parse(cloud([DET, rA])) }, { now: "t", batchId: "batch-x" });
ok(wp.runStatus(store, A.runs[0]) === "current", "stored with the same request → current");
const variants = {
    "product copy changed": () => { const t = JSON.parse(J(T)); t[0].productGeometry.products[0].contentHash = "fnv1a32:deadbeef"; return wp.assembleRuns(t, PHOTOS, { placementMode: "auto" }); },
    "photo replaced": () => wp.assembleRuns(T, new Map([...PHOTOS].map(([k, v]) => [k, Object.assign({}, v, { fingerprint: { size: 9, modified: 9 } })])), { placementMode: "auto" }),
    "designer's Capsule edit": () => wp.assembleRuns(T, PHOTOS, { placementMode: "auto", overridesFor: () => ({ all: { boundingBox: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, focalPoint: null }, layouts: {} }) }),
    "Custom Subject Frames on": () => wp.assembleRuns(T, PHOTOS, { placementMode: "frames" }),
};
for (const [name, fn] of Object.entries(variants)) ok(wp.runStatus(store, fn().runs[0]) === "stale", `${name} → stored plan stale`);
ok(wp.runStatus(store, wp.assembleRuns(T, PHOTOS, { placementMode: "auto" }).runs[0]) === "current", "nothing changed → still current (deterministic request)");

// ---------- shadow comparison ----------
const planA = JSON.parse(cloud([DET, rA]));
const sh = wp.shadowCompare(planA, rA);
ok(sh.status === "match" && sh.differences.length === 0 && sh.plans === 7 && sh.hostDependent > 0, `workflow plan = local calculation, value by value (${sh.plans} layout plans, ${sh.hostDependent} Fill host-dependent, extension ${J(sh.extension)})`);
const tampered = JSON.parse(J(planA)); tampered.plans[0].graphicBounds[1] += 0.0001; tampered.plans[2].extension.status = tampered.plans[2].extension.status === "unknown" ? "not_required" : "unknown";
const shT = wp.shadowCompare(tampered, rA);
ok(shT.status === "differs" && shT.differences.indexOf("plan.plans.0.graphicBounds.1") !== -1 && shT.differences.some((d) => /plans\.2\.extension\.status/.test(d)), "a 0.0001 pt or extension-status difference is reported with its path: " + shT.differences.join(", "));
const withEdit = wp.assembleRuns(T, PHOTOS, { placementMode: "frames", overridesFor: () => ({ all: { boundingBox: { x: 0.2, y: 0.3, width: 0.4, height: 0.5 }, focalPoint: null }, layouts: { "danis/1200x1200/up": { boundingBox: { x: 0.1, y: 0.5, width: 0.3, height: 0.3 } } } }) }).runs[0].request;
ok(wp.shadowCompare(JSON.parse(cloud([DET, withEdit])), withEdit).status === "match", "with the designer's edits (all + per layout) and Custom Subject Frames → still identical");
ok(wp.shadowCompare(JSON.parse(cloud([{ focalPoint: { x: 1, y: 1, normalized: true } }, rA])), rA).status === "failed", "workflow plan with errors → failed (not compared as identical)");

// ---------- jobs ----------
const many = Array.from({ length: 23 }, (_, i) => Object.assign({}, A.runs[i % 4], { imagePath: `/p/${Math.floor(i / 2)}.jpg` }));
const jobs = wp.chunkRuns(many, { maxRunsPerJob: 5 });
ok(jobs.every((j) => j.length <= 5) && jobs.reduce((a, j) => a + j.length, 0) === 23 &&
    jobs.every((j, i) => jobs.slice(i + 1).every((k) => !k.some((r) => j.some((x) => x.imagePath === r.imagePath)))), `jobs ≤ 5 runs, a photo never split across jobs (${jobs.map((j) => j.length).join("+")})`);
ok(wp.chunkRuns(many, { maxJobBytes: 30000 }).length > 1, "jobs also split by request size");

// ---------- client flow with a fake backend (its cloud = the real bundle) ----------
function fakeBackend(opts) {
    const o = Object.assign({ tamper: null, failRun: null, startError: null, runningPolls: 1, page: 2, statusErrors: 0 }, opts);
    const calls = { uploads: 0, puts: [], place: [], status: 0 };
    let n = 0, polls = 0, statusErrors = o.statusErrors;
    const deps = {
        async post(action, body) {
            if (action === "subject-upload-url") { calls.uploads++; n++; return { uploadUrl: "https://files.example/" + n + "?sig=S", storagePath: `subject/uploads/SUB_${String(n).padStart(12, "0")}-1795000000000.png`, uploadHeaders: {} }; }
            if (action === "capsule-place") { if (o.startError) throw new Error(o.startError); calls.place.push(body.runs); polls = 0; return { jobId: "CPJ_" + String(calls.place.length).padStart(16, "0"), batchId: "batch-test-" + calls.place.length, runs: body.runs.length }; }
            if (action === "capsule-place-status") {
                calls.status++;
                if (statusErrors > 0) { statusErrors--; throw new Error("Workflow status unavailable — try again"); }
                if (body.offset === undefined && ++polls <= o.runningPolls) return { state: "running", status: "running", progress: {} };
                const runs = calls.place[Number(body.jobId.slice(4)) - 1];
                const results = runs.map((r, index) => {
                    if (o.failRun === index) return { index, ok: false, error: "workflow run failed: input asset not reachable (403)" };
                    const plan = JSON.parse(cloud([DET, r.request]));
                    if (o.tamper === index) plan.plans[0].graphicBounds[0] += 1;
                    return { index, ok: true, plan };
                });
                const from = body.offset || 0;
                return { state: "done", status: "completed", total: results.length, offset: from, nextOffset: from + o.page < results.length ? from + o.page : null, results: results.slice(from, from + o.page) };
            }
            throw new Error("unexpected " + action);
        },
        async put(url, h, bytes) { calls.puts.push(url); return null; },
        async readBytes(p) { return Buffer.from("bytes " + p); },
        async fingerprint(p) { return o.changed && o.changed === p && calls.status > 0 ? { size: 99, modified: 99 } : (PHOTOS.get(p) || { fingerprint: { size: 0, modified: 0 } }).fingerprint; },
        sleep: async () => {},
        options: { pollIntervalMs: 0 },
    };
    return { deps, calls };
}
(async () => {
    let fb = fakeBackend({});
    let res = await wp.runPlacement(A.runs, fb.deps);
    ok(fb.calls.uploads === 2 && fb.calls.place.length === 1 && fb.calls.place[0].length === 4, "2 photos uploaded once each, ONE job with 4 runs (photo × Template Set)");
    ok(J(fb.calls.place[0].map((r) => [r.storagePath.slice(20, 32), r.request.subType])) === J([["000000000001", "danis"], ["000000000001", "service"], ["000000000002", "danis"], ["000000000002", "service"]]),
        "a photo's runs reuse its one upload (job grouped by photo: a × DANIS/Service, then b × DANIS/Service)");
    ok(res.every((r) => r.ok) && res.every((r) => wp.shadowCompare(r.plan, r.run.request).status === "match"), "all 4 plans received (3 result pages) and identical to the local calculation");
    const st = wp.emptyStore();
    for (const r of res) wp.recordResult(st, r.run, r, { now: "t", batchId: r.batchId });
    ok(Object.keys(st.items).length === 4 && Object.values(st.items).every((i) => i.shadow.status === "match" && i.batchId === "batch-test-1" && i.plan.plans.length > 0), "stored per photo × Template Set with the plan, batch and shadow result");
    fb = fakeBackend({ tamper: 1, failRun: 3 }); // job order: a-danis, a-service, b-danis, b-service
    res = await wp.runPlacement(A.runs, fb.deps);
    const byRun = (img, sub) => res.find((r) => r.run.imagePath === img && r.run.subType === sub);
    ok(wp.shadowCompare(byRun("/p/a.jpg", "service").plan, byRun("/p/a.jpg", "service").run.request).status === "differs" &&
        !byRun("/p/b.png", "service").ok && /input asset not reachable/.test(byRun("/p/b.png", "service").error) &&
        wp.shadowCompare(byRun("/p/a.jpg", "danis").plan, A.runs[0].request).status === "match" && byRun("/p/b.png", "danis").ok,
        "results mapped back to the right run: the differing plan is flagged, the failed run reported, the others identical");
    const st2 = wp.emptyStore();
    wp.recordResult(st2, A.runs[3], res[3], { now: "t2", batchId: res[3].batchId });
    ok(st2.items[wp.storeKey(A.runs[3].imagePath, A.runs[3].templatePath)].lastError && !st2.items[wp.storeKey(A.runs[3].imagePath, A.runs[3].templatePath)].plan, "a failed run records the error, no plan");
    fb = fakeBackend({ startError: "upload already used by another placement job" });
    res = await wp.runPlacement(A.runs, fb.deps);
    ok(res.every((r) => !r.ok && /could not be started: upload already used/.test(r.error)), "capsule-place refused → every run reported");
    fb = fakeBackend({ statusErrors: 2 });
    res = await wp.runPlacement(A.runs, fb.deps);
    ok(res.every((r) => r.ok), "two failed status calls → polled again");
    fb = fakeBackend({ changed: "/p/b.png" });
    res = await wp.runPlacement(A.runs, fb.deps);
    ok(res.filter((r) => !r.ok).every((r) => r.run.imagePath === "/p/b.png" && /changed during the run/.test(r.error)) && res.filter((r) => r.ok).length === 2, "a photo changed during the run → its plans are not kept");
    fb = fakeBackend({});
    const big = Array.from({ length: 7 }, (_, i) => Object.assign({}, A.runs[0], { imagePath: `/p/${i}.jpg` }));
    fb.deps.fingerprint = async () => ({ size: 1, modified: 1 });
    res = await wp.runPlacement(big, Object.assign(fb.deps, { options: { pollIntervalMs: 0, maxRunsPerJob: 3 } }));
    ok(fb.calls.place.length === 3 && res.every((r) => r.ok), "more runs than a job allows → several jobs, all results back");
    fb = fakeBackend({});
    res = await wp.runPlacement([Object.assign({}, A.runs[0], { imagePath: "/p/x.gif" })], fb.deps);
    ok(!res[0].ok && /only JPG and PNG/.test(res[0].error) && fb.calls.place.length === 0, "unsupported photo type → not sent");
    console.log(f ? `${f} FAILED` : "all passed");
    process.exit(f ? 1 : 0);
})().catch((e) => { console.log("FAIL harness error: " + (e && e.stack || e)); process.exit(1); });
