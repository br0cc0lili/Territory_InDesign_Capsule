// Local END-TO-END check of Creative Workflow placement in SHADOW mode — real code on
// both sides, only Adobe's servers simulated:
//   plugin workflowplacement.js (requests from REAL measured InDesign geometry,
//   tools/test-output/product-geometry/result.json — run product-geometry.js first)
//   → the REAL backend actions capsule-place / capsule-place-status
//     (~/territory-app, branch dev/capsule-place; in-memory App Builder Files)
//   → a fake Workflow API that runs the REAL optimised Execute Script bundle on each
//     run's text input and answers with the result-view shape of the live API run
//   → the plugin's shadow comparison.
//   node tools/tests/integration/placement-shadow-e2e.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const os = require("os");
const REPO = path.resolve(__dirname, "../../..");
const BACKEND = process.env.TERRITORY_APP || path.join(os.homedir(), "territory-app");
const wp = require(REPO + "/plugin/js/workflowplacement.js");
const wd = require(REPO + "/plugin/js/workflowdetect.js");
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };

const R = JSON.parse(fs.readFileSync(REPO + "/tools/test-output/product-geometry/result.json", "utf8"));
const place = require(BACKEND + "/actions/capsule-place/index.js");
const status = require(BACKEND + "/actions/capsule-place-status/index.js");
const CFG = {
    PLACEMENT_WORKFLOW_ID: "a1b8998f-fbc5-424e-b365-062b3d1a2d0b", PLACEMENT_IMAGE_NODE_ID: "node-1795008514939-97bisl1g3",
    PLACEMENT_TEXT_NODE_ID: "node_1795009651737_0khw1xex0_5_3zk703", PLACEMENT_SCRIPT_NODE_ID: "node_1795008530656_2iwunx017_2_64eb9u",
};
const KEY = "k";
const BUNDLE = fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-optimized.js", "utf8");
let script = vm.runInContext("(function ($inputs) {\n" + BUNDLE + "\n})", vm.createContext({}));
// Phase G: the Execute Script that uses the request's stored Capsule subject
const G_BUNDLE = fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-stored-subject.js", "utf8");
const DET = { focalPoint: { x: 0.49999999, y: 0.64375, normalized: true }, boundingBox: { x: 0.24947034, y: 0.41171876, width: 0.5010593, height: 0.46406248, normalized: true } };

// in-memory App Builder Files
const store = new Map();
const files = {
    list: async (p) => (store.has(p) ? [{ name: p, contentLength: store.get(p).length }] : []),
    read: async (p) => Buffer.from(store.get(p)), write: async (p, c) => { store.set(p, typeof c === "string" ? c : Buffer.from(c)); },
    delete: async (p) => { store.delete(p); return [p]; }, generatePresignURL: async (p) => "https://files.test/" + p + "?sig=S",
};
// fake Workflow API: runs the bundle per run (image node ignored — detection fixed)
let lastBody = null;
const adobe = {
    submitBody: async (body) => { lastBody = body; return { batchId: "batch-a1b8998f-e2e-0001", resultHref: "https://run-workflow.adobe.io/batches/batch-a1b8998f-e2e-0001?format=preview", status: "pending" }; },
    status: async () => ({ status: "completed", assets: { total: lastBody.workflow.inputs.length, completed: lastBody.workflow.inputs.length, failed: 0 } }),
    result: async () => ({ outputs: lastBody.workflow.inputs.map((run, i) => ({ status: "completed", asset_index: i, outputs: [
        { node_id: CFG.PLACEMENT_IMAGE_NODE_ID, status: "completed", content: { id: "x" } },
        { node_id: CFG.PLACEMENT_TEXT_NODE_ID, status: "completed", content: run[1].content },
        { node_id: "node-detect", status: "completed", content: DET },
        { node_id: CFG.PLACEMENT_SCRIPT_NODE_ID, status: "completed", content: script([DET, run[1].content]) }] })) }),
    cancel: async () => ({}),
};
// the plugin's backend connection → the action mains (as the web actions would answer)
const deps = Object.assign({
    async post(action, body) {
        const params = Object.assign({ PLUGIN_SHARED_KEY: KEY, __ow_headers: { "x-plugin-key": KEY } }, CFG, body);
        if (action === "subject-upload-url") { const sp = `subject/uploads/SUB_${String(store.size).padStart(12, "0")}-${Date.now()}.png`; return { uploadUrl: "https://files.test/put/" + sp, storagePath: sp, uploadHeaders: {} }; }
        const r = action === "capsule-place" ? await place.main(params, { files, workflow: adobe }) : await status.main(params, { files, workflow: adobe });
        if (r.error) { const e = new Error(r.error.body.error); e.status = r.error.statusCode; throw e; }
        return r.body;
    },
    async put(url, h, bytes) { store.set(url.replace("https://files.test/put/", ""), Buffer.from(bytes)); return null; },
    async readBytes() { return fs.readFileSync(REPO + "/tools/test-output/execute-script/canvas-test/synthetic-car.png"); },
}, { fingerprint: async () => ({ size: 8276, modified: 1 }), sleep: async () => {}, options: { pollIntervalMs: 0 } });

(async () => {
    const templates = R.A.map((a) => ({ templatePath: a.templatePath, templateGeometry: a.templateGeometry, productGeometry: a.productGeometry }));
    const photos = new Map();
    for (const a of R.A) for (const p of a.productGeometry.products) photos.set(p.imagePath.toLowerCase(), { pixelSize: { width: 1200, height: 800 }, format: "png", fingerprint: { size: 8276, modified: 1 } });
    for (const mode of ["auto", "frames"]) {
        lastBody = null;
        const { runs } = wp.assembleRuns(templates, photos, { placementMode: mode });
        const results = await wp.runPlacement(runs, Object.assign({}, deps));
        ok(lastBody && lastBody.workflow.workflowId === CFG.PLACEMENT_WORKFLOW_ID && lastBody.workflow.inputs.length === runs.length &&
            lastBody.workflow.inputs.every((r, i) => r[0].node_id === CFG.PLACEMENT_IMAGE_NODE_ID && r[0].content[0].storageType === "external" && r[1].node_id === CFG.PLACEMENT_TEXT_NODE_ID && typeof r[1].content === "string"),
            `${mode}: ONE batch, ${runs.length} runs (3 photos × 2 Template Sets): image node = read URL (external), text node = request JSON text`);
        const sh = results.map((r) => (r.ok ? wp.shadowCompare(r.plan, r.run.request) : { status: "failed", differences: [r.error] }));
        const layouts = results.reduce((a, r) => a + (r.ok ? r.plan.plans.length : 0), 0);
        ok(results.every((r) => r.ok) && sh.every((s) => s.status === "match"), `${mode}: every plan validated by the backend and identical to the plugin's calculation (${layouts} product-layout plans)` +
            (sh.some((s) => s.status !== "match") ? "\n   " + sh.map((s) => s.status + " " + s.differences.slice(0, 3).join(",")).join("\n   ") : ""));
        ok([...store.keys()].every((k) => /^capsule-place\/jobs\//.test(k)), `${mode}: uploads and claims deleted after the job (only job records left)`);
    }
    // Phase G: a workflow running the stored-subject script → plans Generate may apply
    {
        script = vm.runInContext("(function ($inputs) {\n" + G_BUNDLE + "\n})", vm.createContext({}));
        const STORED = { boundingBox: { x: 0.3, y: 0.08, width: 0.4, height: 0.55, normalized: true }, focalPoint: { x: 0.5, y: 0.3, normalized: true } }; // ≠ the workflow's detection (DET)
        const entry = { auto: STORED, manual: null, layouts: {} };
        lastBody = null;
        const { runs } = wp.assembleRuns(templates, photos, { placementMode: "auto", subjectFor: () => wp.capsuleInputs(entry).subject, overridesFor: () => wp.capsuleInputs(entry).overrides });
        const results = await wp.runPlacement(runs, Object.assign({}, deps));
        const store = wp.emptyStore();
        for (const r of results) wp.recordResult(store, r.run, r, { now: "t", batchId: r.batchId });
        const items = Object.values(store.items);
        const v = items.map((it) => wp.verifyForApply(it, { capsuleEntry: entry, capsuleStatus: "imported", placementMode: "auto", fingerprint: { size: 8276, modified: 1 } }));
        ok(results.every((r) => r.ok) && items.every((it) => it.shadow.status === "match" && it.shadow.subjectInput === "stored" && it.plan.subject.boundingBox.x === 0.3) && v.every((x) => x.ok),
            `Phase G: plans computed from the STORED Capsule box (not the workflow's detection), validated by the backend, identical to the plugin, usable by Generate (${items.length} photo × Template Set)` +
            (v.some((x) => !x.ok) ? " — " + v.filter((x) => !x.ok).map((x) => x.reason).join("; ") : ""));
        const moved = Object.assign({}, entry, { manual: { boundingBox: { x: 0.25, y: 0.1, width: 0.4, height: 0.5 }, focalPoint: null } });
        ok(items.every((it) => wp.verifyForApply(it, { capsuleEntry: moved, capsuleStatus: "manual", placementMode: "auto", fingerprint: { size: 8276, modified: 1 } }).code === "edits-changed"),
            "Phase G: after a Capsule adjustment the stored plans are no longer applied (local placement until checked again)");
    }
    console.log(fails ? `${fails} FAILED` : "all passed");
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log("FAIL harness error: " + (e && e.stack || e)); process.exit(1); });
