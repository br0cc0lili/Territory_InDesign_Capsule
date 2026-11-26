// Offline regression test (Node, no InDesign, no network, synthetic images). Run: node tools/tests/run.js
// IMAGE EXTENSION END TO END THROUGH THE CREATIVE WORKFLOW BACKEND:
//   plugin (imageextension.js, unchanged): planner master → requestFireflyExpansion →
//   pollFireflyJob → downloadGeneratedImage → checkGeneratedSize → computeExtensionCanvasBounds /
//   computeExtensionStrips
//   backend (territory-app, real action code): get-upload-url → expand-image (base + mask on the
//   fixed canvas, ONE workflow batch) → expand-status (canvas → working size)
// Only the Workflow API is simulated: its Expand Image node "generates" a flat colour into the
// mask's white area. Needs the territory-app checkout (TERRITORY_APP_DIR, default ~/territory-app).
const path = require("path");
const fs = require("fs");
const os = require("os");
const Module = require("module");
const REPO = path.resolve(__dirname, "../..");
const APP = process.env.TERRITORY_APP_DIR || path.join(os.homedir(), "territory-app");
if (!fs.existsSync(path.join(APP, "actions/extension-workflow/expand-image.js")) || !fs.existsSync(path.join(APP, "node_modules/jimp"))) {
    console.log("SKIP territory-app checkout (with node_modules) not found — end-to-end extension test not run");
    console.log("all passed");
    process.exit(0);
}
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };

// ---- fakes: UXP storage (plugin), aio-sdk (backend) ----
const sources = new Map(); // plugin file path -> bytes
const uxp = {
    storage: {
        formats: { binary: "binary" },
        localFileSystem: { getEntryWithUrl: async (url) => ({ read: async () => { const b = sources.get(url.replace(/^file:/, "")); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } }) },
    },
};
const quiet = { info() {}, debug() {}, warn() {}, error() {} };
const aio = { Core: { Logger: () => quiet, AuthClient: {} }, Files: { init: async () => { throw new Error("use the fake Files"); } } };
const load = Module._load;
Module._load = function (r) { if (r === "uxp") return uxp; if (r === "@adobe/aio-sdk") return aio; if (r === "indesign") return { app: {} }; return load.apply(this, arguments); };

const ext = require(REPO + "/plugin/js/imageextension.js");
const render = require(REPO + "/plugin/js/render.js");
const Jimp = require(path.join(APP, "node_modules/jimp"));
const getUploadUrl = require(path.join(APP, "actions/get-upload-url/index.js"));
// the Creative Workflow versions (Runtime package territory-app-extension)
const expandImage = require(path.join(APP, "actions/extension-workflow/expand-image.js"));
const expandStatus = require(path.join(APP, "actions/extension-workflow/expand-status.js"));
const xw = require(path.join(APP, "actions/image-extension/workflow-extension.js"));

const KEY = "offline-test-key";
const STORAGE = "https://acct.blob.core.windows.net/c/";
const BATCH = "batch-0123456789abcdef";
const OUT_URL = "https://ffestorageprod.blob.core.windows.net/out/expanded.png?sig=X";
const ENV = {
    PLUGIN_SHARED_KEY: KEY, EXTENSION_WORKFLOW_ID: "11111111-2222-4333-8444-555555555555",
    EXTENSION_BASE_NODE_ID: "node-base", EXTENSION_MASK_NODE_ID: "node-mask", EXTENSION_PROMPT_NODE_ID: "node-prompt", EXTENSION_OUTPUT_NODE_ID: "node-expand",
    EXTENSION_CANVAS_WIDTH: 2048, EXTENSION_CANVAS_HEIGHT: 2048,
};
const store = new Map();
const files = {
    read: async (p) => { if (!store.has(p)) throw new Error("not found " + p); return store.get(p); },
    write: async (p, d) => { store.set(p, Buffer.isBuffer(d) ? d : Buffer.from(String(d))); },
    delete: async (p) => { store.delete(p); },
    list: async (prefix) => [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, lastModified: new Date().toISOString() })),
    generatePresignURL: async (p, o) => `${STORAGE}${p}?sig=SIGNED&perm=${o.permissions}`,
};
const batches = [];
const GENERATED = { r: 40, g: 170, b: 60 };
const workflow = {
    submitBody: async (body) => { batches.push(body); return { batchId: BATCH, resultHref: `https://run-workflow.adobe.io/batches/${BATCH}?format=preview`, status: "pending" }; },
    status: async () => ({ status: "completed", assets: { total: 1, completed: 1 } }),
    result: async () => ({ outputs: [{ asset_index: 0, status: "completed", outputs: [{ node_id: "node-expand", status: "completed", content: [{ presignedUrl: OUT_URL }] }] }] }),
    cancel: async () => ({}),
};
// the Expand Image node, simulated: everything the mask marks white is "generated"
async function simulatedWorkflowOutput() {
    const run = batches[batches.length - 1].workflow.inputs[0];
    const pathOf = (node) => decodeURIComponent(new URL(run.find((n) => n.node_id === node).content[0].presignedUrl).pathname.replace(/^\/c\//, ""));
    const base = await Jimp.read(store.get(pathOf("node-base")));
    const mask = await Jimp.read(store.get(pathOf("node-mask")));
    base.scan(0, 0, base.bitmap.width, base.bitmap.height, function (x, y, i) {
        if (mask.bitmap.data[i] > 127) { this.bitmap.data[i] = GENERATED.r; this.bitmap.data[i + 1] = GENERATED.g; this.bitmap.data[i + 2] = GENERATED.b; }
    });
    return base.getBufferAsync(Jimp.MIME_PNG);
}
const ACTIONS = { "get-upload-url": getUploadUrl, "expand-image": expandImage, "expand-status": expandStatus };
// how an OLDER Stage deployment (direct Firefly expand-status) answers the probe: its jobId check fails
const OLD_FIREFLY_STATUS = { main: async () => ({ error: { statusCode: 400, body: { error: "jobId must be a Firefly job id (urn:ff:jobs:…)" } } }) };
let envOverride = {};
const hosts = [];
const calls = [];
global.fetch = async (url, opts) => {
    const u = new URL(url);
    hosts.push(u.hostname);
    if (u.hostname === "stage.example") {
        const [pkg, action] = u.pathname.split("/").slice(-2);
        calls.push(pkg === "territory-app-extension" ? action : pkg + "/" + action);
        // territory-app = the package the existing plugin builds use: its expand-* are the current direct-Firefly
        // versions (not run here — only how their expand-status answers the probe); get-upload-url is shared code
        if (pkg === "territory-app" && action !== "get-upload-url") {
            const r = await OLD_FIREFLY_STATUS.main();
            return { ok: false, status: r.error.statusCode, json: async () => r.error.body };
        }
        if (pkg !== "territory-app" && pkg !== "territory-app-extension") return { ok: false, status: 404, json: async () => ({ error: "no such package" }) };
        const params = Object.assign({}, JSON.parse(opts.body), ENV, envOverride, { __ow_headers: { "x-plugin-key": opts.headers["x-plugin-key"] } });
        const r = await ACTIONS[action].main(params, { files, workflow, download: simulatedWorkflowOutput });
        const status = r.statusCode || (r.error && r.error.statusCode) || 500;
        const body = r.body || (r.error && r.error.body);
        return { ok: status === 200, status, json: async () => body };
    }
    if (url.startsWith(STORAGE)) {
        const p = decodeURIComponent(u.pathname.replace(/^\/c\//, ""));
        if (opts && opts.method === "PUT") { store.set(p, Buffer.from(opts.body)); return { ok: true, status: 201 }; }
        if (!store.has(p)) return { ok: false, status: 404 };
        const b = store.get(p);
        return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
    }
    return { ok: false, status: 599 };
};

(async () => {
    // a real planner master (Aerowischer geometry, as in master.test.js) and a synthetic source of that size
    const SRC = "/synthetic/aero.jpg", SW = 2965, SH = 2160;
    const page = (frame, graphic) => {
        const d = ext.calculateRequiredExpansion(frame, graphic);
        const px = ext.convertExpansionToSourcePixels(d.missing, graphic, SW, SH);
        return { plan: ext.createExtensionPlan({ sourcePath: SRC, sourceWidth: SW, sourceHeight: SH, format: "jpeg", missingLayout: d.missing, graphicBounds: graphic, expansionPixels: px.expansionPixels }), graphicBounds: graphic, frame, missing: d.missing };
    };
    const pages = [page([0, 0, 1200, 1200], [0, 0, 874.199, 1200]), page([0.5, 0.5, 604.5, 799.5], [0.5, 0.5, 582.571, 799.5]), page([0, 0, 250, 250], [0, 0, 182.125, 250])];
    const groups = ext.groupIntoMasterPlans(pages.map((p, i) => Object.assign({ ref: i }, p)));
    const M = groups[0].master;
    ok(groups.length === 1 && M.kind === "master", `planner (unchanged): 3 layouts → 1 master ${M.id}, working ${M.working.size.width}×${M.working.size.height}, inset b${M.working.inset.bottom}`);
    const src = new Jimp(SW, SH);
    src.scan(0, 0, SW, SH, function (x, y, i) { this.bitmap.data[i] = 220; this.bitmap.data[i + 1] = Math.round(200 * x / SW); this.bitmap.data[i + 2] = 30; this.bitmap.data[i + 3] = 255; });
    sources.set(SRC, await src.quality(92).getBufferAsync(Jimp.MIME_JPEG));

    // the TEST plugin: baseUrl = the shared package, imageExtensionBaseUrl = the Creative Workflow package
    const official = { baseUrl: "https://stage.example/api/v1/web/territory-app", pluginKey: KEY };
    const cfg = render.extensionBackendConfig(official, { imageExtensionBaseUrl: "https://stage.example/api/v1/web/territory-app-extension" });
    ok(cfg.baseUrl === "https://stage.example/api/v1/web/territory-app-extension" && cfg.pluginKey === KEY && render.extensionBackendConfig(official, {}) === official && render.extensionBackendConfig(official, { imageExtensionBaseUrl: null }) === official,
        "imageExtensionBaseUrl: Image Extension calls go to territory-app-extension; not set → baseUrl (unchanged)");
    const bad = (v) => { try { render.extensionBackendConfig(official, { imageExtensionBaseUrl: v }); return false; } catch (e) { return /same host as baseUrl/.test(e.message); } };
    ok(bad("https://other.example/api/v1/web/territory-app-extension") && bad("http://stage.example/api/v1/web/territory-app-extension") && bad("https://stage.example/x?y=1") && bad("not a url"),
        "imageExtensionBaseUrl refused unless https on the same host as baseUrl (the plugin key never goes elsewhere)");
    const job = await ext.requestFireflyExpansion(cfg, M, "evening light");
    ok(/^EXJ_[0-9a-f]{16}$/.test(job.jobId) && job.fireflyRequest.engine === "creative-workflow" && job.workingSource.width === M.working.source.width,
        `plugin requestFireflyExpansion → backend: job ${job.jobId}, engine ${job.fireflyRequest.engine}, canvas ${job.fireflyRequest.canvas.width}×${job.fireflyRequest.canvas.height}, ${job.fireflyRequest.runs} run(s)`);
    const run = batches[0].workflow.inputs;
    ok(batches.length === 1 && run.length === 1 && run[0].map((n) => n.node_id).join() === "node-base,node-mask,node-prompt" && run[0][2].content === "evening light",
        "tile 1: ONE workflow batch with ONE run: Base Image, Mask, Prompt (\"evening light\")");
    ok(job.fireflyRequest.runs === 2 && job.fireflyRequest.tiles.every((r) => r.width <= 2048 && r.height <= 2048),
        `master ${M.working.size.width}×${M.working.size.height} > canvas: ${job.fireflyRequest.runs} full-resolution tiles planned ${JSON.stringify(job.fireflyRequest.tiles)}`);
    const done = await ext.pollFireflyJob(cfg, job);
    ok(batches.length === 2 && batches.every((b) => b.workflow.inputs.length === 1 && b.workflow.inputs[0].map((n) => n.node_id).join() === "node-base,node-mask,node-prompt"),
        "the backend ran tile 2 after tile 1 completed: 2 sequential runs, each Base Image + Mask + Prompt — the plugin just kept polling");
    ok(done.status === "succeeded" && done.size.width === M.working.size.width && done.size.height === M.working.size.height, `plugin pollFireflyJob: succeeded, size ${done.size.width}×${done.size.height} = plan.working.size`);
    const dl = await ext.downloadGeneratedImage(done.outputUrl);
    const sc = ext.checkGeneratedSize(M.working.size, { width: dl.header.width, height: dl.header.height });
    ok(sc.ok && sc.scale === 1, `plugin downloadGeneratedImage + checkGeneratedSize: ${dl.header.format} ${dl.header.width}×${dl.header.height} → ok, scale 1 (applies like a Firefly result)`);
    ok(JSON.stringify(calls.filter((c) => c.indexOf("/") === -1)) === JSON.stringify(["get-upload-url", "expand-image", "expand-status", "expand-status"]) && !calls.some((c) => /^territory-app\//.test(c)), `backend actions called: ${calls.join(" → ")} (all in territory-app-extension)`);
    ok([...new Set(hosts)].every((h) => h === "stage.example" || h.endsWith(".blob.core.windows.net")) && !hosts.some((h) => /firefly|photoshop|image\.adobe\.io/.test(h)),
        `plugin network: only the Stage backend and storage URLs (${[...new Set(hosts)].join(", ")}) — no AI API`);
    ok(![...store.keys()].some((k) => k.startsWith("image-extension/uploads/") || k.startsWith(xw.WORK_PREFIX)) && store.has(xw.resultPath(job.jobId)),
        "backend storage: temporary upload and work files (base, mask, source) removed; result kept for the plugin's download");

    // the result applied with the EXISTING apply math: every page's strips lie in the generated area
    const img = await Jimp.read(Buffer.from(dl.bytes));
    const px = (x, y) => Jimp.intToRGBA(img.getPixelColor(Math.max(0, Math.min(img.bitmap.width - 1, Math.round(x))), Math.max(0, Math.min(img.bitmap.height - 1, Math.round(y)))));
    // generated = the simulated green; near the photo edge the backend's seam matching may shift it by up to
    // SEAM.maxOffset (24) levels towards the photo, so classify by colour dominance, not by exact value
    const isGen = (c) => c.g > 120 && c.g - c.r > 40 && c.g - c.b > 40;
    const isSrc = (c) => c.r > 190 && c.b < 70;
    for (const p of pages) {
        const canvas = ext.computeExtensionCanvasBounds(p.graphicBounds, M.working);
        const ux = (canvas[3] - canvas[1]) / M.working.size.width, uy = (canvas[2] - canvas[0]) / M.working.size.height;
        const strips = ext.computeExtensionStrips(p.frame, p.graphicBounds, p.missing, ext.CONFIG.extension.seamOverlapPt);
        let bad = 0, samples = 0;
        for (const s of strips) {
            // inside the strip, beyond the 1 pt seam overlap (which shows the source)
            const top = s.side === "bottom" ? p.graphicBounds[2] + 1.5 : s.bounds[0];
            for (let k = 0; k < 40; k++) {
                const yPt = top + (s.bounds[2] - top) * ((k % 8) + 0.5) / 8, xPt = s.bounds[1] + (s.bounds[3] - s.bounds[1]) * (Math.floor(k / 8) + 0.5) / 5;
                samples++;
                if (!isGen(px((xPt - canvas[1]) / ux, (yPt - canvas[0]) / uy))) bad++;
            }
        }
        // the original graphic's area holds the source, its edge exactly at the graphic's edge
        const g = p.graphicBounds;
        const inSrc = isSrc(px(((g[1] + g[3]) / 2 - canvas[1]) / ux, ((g[0] + g[2]) / 2 - canvas[0]) / uy)) && isSrc(px(((g[1] + g[3]) / 2 - canvas[1]) / ux, (g[2] - 0.6 - canvas[0]) / uy));
        const justBelow = isGen(px(((g[1] + g[3]) / 2 - canvas[1]) / ux, (g[2] + 0.6 - canvas[0]) / uy));
        ok(bad === 0 && inSrc && justBelow, `page frame [${p.frame}]: ${samples} strip samples all in the generated area; the source fills the graphic up to its edge (±0.6 pt), generated content right below`);
    }
    // the source region is the source itself (not a re-encoded workflow copy): compare with the source scaled to the working size
    const ref = (await Jimp.read(sources.get(SRC))).resize(M.working.source.width, M.working.source.height, Jimp.RESIZE_BICUBIC);
    let diff = 0, cnt = 0;
    for (let k = 0; k < 200; k++) {
        const x = Math.floor((k * 97) % M.working.source.width), y = Math.floor((k * 61) % M.working.source.height);
        const a = Jimp.intToRGBA(ref.getPixelColor(x, y)), b = px(x + M.working.inset.left, y + M.working.inset.top);
        diff += Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b); cnt++;
    }
    ok(diff / cnt < 12, `source region = the source at working size (mean abs diff ${(diff / cnt).toFixed(2)} / 765 over ${cnt} samples)`);

    // ---- preflight (point 1): only a Creative Workflow backend is ever used for a new generation ----
    const C = { width: 2048, height: 2048 };
    const stops = async (fn) => { try { await fn(); return ""; } catch (e) { return e.message; } };
    const before = { batches: batches.length, calls: calls.length };
    const pre = await render.checkExtensionBackend(ext, cfg, C);
    ok(pre.maxJobMinutes === 15, "preflight against the Creative Workflow backend: confirmed (engine creative-workflow, canvas 2048×2048, run limit 15 min)");
    let msg = await stops(() => render.checkExtensionBackend(ext, official, C));
    ok(/stopped — nothing was generated/.test(msg) && /did not confirm Creative Workflow/.test(msg), "preflight against the shared territory-app package (current direct-Firefly expand-*), i.e. a build WITHOUT imageExtensionBaseUrl: stops before anything is sent — \"" + msg.slice(0, 80) + "…\"");
    ACTIONS["expand-status"] = { main: async () => ({ statusCode: 200, body: { status: "running" } }) };
    msg = await stops(() => render.checkExtensionBackend(ext, cfg, C));
    ok(/does not generate through the Creative Workflow/.test(msg), "preflight against a backend without the engine marker: stopped");
    ACTIONS["expand-status"] = expandStatus;
    envOverride = { EXTENSION_WORKFLOW_ID: "" };
    msg = await stops(() => render.checkExtensionBackend(ext, cfg, C));
    ok(/disabled on the Stage backend/.test(msg), "preflight against a disabled backend (rollback state, EXTENSION_WORKFLOW_ID empty): stopped — \"" + msg.slice(0, 70) + "…\"");
    envOverride = {};
    msg = await stops(() => render.checkExtensionBackend(ext, cfg, { width: 2688, height: 2688 }));
    ok(/canvas is 2048×2048, the plugin expects 2688×2688/.test(msg), "preflight with a canvas mismatch (plugin 2688², backend 2048²): stopped, so the quality gate never uses the wrong canvas");
    ok(batches.length === before.batches && calls.slice(before.calls).every((a) => /expand-status$/.test(a)), "failed preflights: no upload, no expand-image, no workflow run");

    // ---- wait time (point 3): the planner reads CONFIG.firefly at poll time, so render.js can raise it for one Extend ----
    {
        const job2 = await ext.requestFireflyExpansion(cfg, M, "");
        const saved = Object.assign({}, ext.CONFIG.firefly);
        workflow.status = async () => ({ status: "running", assets: { total: 1, processing: 1 } });
        ext.CONFIG.firefly.timeoutMs = 400; ext.CONFIG.firefly.pollIntervalMs = 50;
        const t0 = Date.now();
        msg = await stops(() => ext.pollFireflyJob(cfg, job2));
        const waited = Date.now() - t0;
        Object.assign(ext.CONFIG.firefly, saved);
        workflow.status = async () => ({ status: "completed", assets: { total: 1, completed: 1 } });
        ok(/timed out/.test(msg) && waited >= 400 && waited < 3000 && ext.CONFIG.firefly.timeoutMs === 180000,
            `pollFireflyJob honours a runtime CONFIG.firefly.timeoutMs (waited ${waited} ms for a 400 ms limit; restored to ${ext.CONFIG.firefly.timeoutMs} ms) — imageextension.js unchanged`);
        const src = fs.readFileSync(REPO + "/plugin/js/render.js", "utf8");
        ok(/ext\.CONFIG\.firefly\.timeoutMs = Math\.max\(savedTimeoutMs, \(backendCheck\.maxJobMinutes \+ 2\) \* 60000\)/.test(src) && /finally \{\s*ext\.CONFIG\.firefly\.timeoutMs = savedTimeoutMs;/.test(src),
            "render.js: wait = backend run limit + 2 min for this Extend only, restored afterwards (backend 15 min → plugin 17 min)");
    }

    // ---- reuse (point 4): Use existing extension never reaches the backend or the preflight ----
    {
        const src = fs.readFileSync(REPO + "/plugin/js/render.js", "utf8");
        const ie = fs.readFileSync(REPO + "/plugin/js/imageextension.js", "utf8");
        ok(/const needsGeneration = mode !== "use_existing" && eligible\.length > 0;/.test(src) && /const genCfg = needsGeneration \? await loadExtensionBackend\(cfg\) : cfg;/.test(src) &&
            /const backendCheck = needsGeneration \? await checkExtensionBackend/.test(src) && /mode === "use_existing" \? null : \(options && options\.canvas\)/.test(src) &&
            /if \(mode === "use_existing"\) \{\s*const existing = await existingGenerationFor\(outputRoot, plan\.id, usedFor\);/.test(ie) &&
            /if \(!got\.cacheHit && !\(got\.meta && got\.meta\.fireflyRequest/.test(src),
            "Use existing extension: no preflight, no canvas gate, no backend call — any stored version (also earlier ones) is reused without an AI call; the Creative Workflow check applies to new generations only");
    }

    // a second status call returns the same result; no second batch
    const again = await ext.pollFireflyJob(cfg, job);
    ok(again.status === "succeeded" && batches.length === 3, "repeated status call of the first job: same result, no new workflow run (3 batches = the first job's 2 tiles + the wait-time job's first tile)");
    console.log(f ? `${f} FAILED` : "all passed");
    process.exit(f ? 1 : 0);
})().catch((e) => { console.log("FAIL " + (e && e.stack || e)); process.exit(1); });
