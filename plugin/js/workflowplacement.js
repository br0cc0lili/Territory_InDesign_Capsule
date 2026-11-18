// workflowplacement.js — WORKFLOW PLACEMENT, SHADOW MODE (Capsule mode, step 3).
//
// Sends each photo with its placement request to the published placement
// workflow (Input Images → Detect Focal Point → Execute Script ← Input Text)
// through the team backend, and checks the plans that come back against the
// plugin's own calculation. NOTHING here changes a placement in InDesign:
// Generate keeps placing with placement.js exactly as before.
//
//   request   placementplan.js buildPlacementRequest — from the Template Set's
//             layout geometry and every product's measured geometry (Phase E/E.1,
//             render.js measureProductGeometry), the photo's pixel size + format
//             (imageextension.js readImagePixelSize, as Image Extension reads it)
//             and the designer's Capsule edits. One run per (photo, Template Set):
//             all products using the photo, all their layouts.
//   backend   subject-upload-url (each photo once) → capsule-place (one job, runs
//             grouped so a photo never spans two jobs) → capsule-place-status
//             (polled; plans validated there against their request)
//   shadow    each returned plan is compared, value by value, with
//             placementplan.js planPlacements for the same detection (the plan's
//             subject) and the same request — the code the panel's Preview
//             Placement uses. Fill layouts stay host-dependent (Content-Aware Fit
//             in InDesign); extension status / pixels / eligibility are compared too.
//   store     <output folder>/placement_plans.json, per photo × Template Set:
//             requestHash (stale when geometry, copy, photo, edits or mode change),
//             the plan, the batch, the shadow result.

/* global require, fetch */

const WORKFLOW_PLACEMENT = {
    file: "placement_plans.json",
    storeSchema: "posterbatch.placement-plan-store",
    storeVersion: 1,
    maxRunsPerJob: 50,          // = backend MAX_RUNS
    maxJobBytes: 600 * 1024,    // request body of one capsule-place call (Runtime limit ~1 MB)
    pollIntervalMs: 3000,
    timeoutMs: 15 * 60 * 1000,
    maxStatusErrors: 5,
    contentTypes: { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" },
};

const _mods = {};
function mod(name, probe) {
    if (_mods[name]) return _mods[name];
    for (const p of ["./" + name + ".js", "./js/" + name + ".js"]) {
        try { const m = require(p); if (m && (!probe || m[probe])) return (_mods[name] = m); } catch (e) {}
    }
    throw new Error("Could not load " + name + ".js");
}
const pp = () => mod("placementplan", "planPlacements");
const lg = () => mod("layoutgeometry", "fnv1a");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keyOf = (p) => String(p || "").toLowerCase();
const baseName = (p) => String(p || "").split(/[\\/]/).pop();

// ---------- requests ----------

// templates: [{ templatePath, templateGeometry, productGeometry }] (measureProductGeometry results)
// photos: Map(lower-case image path → { pixelSize, format, fingerprint }) — missing → skipped
// options: { placementMode, overridesFor(imagePath) → { all, layouts } | null, onlyProductIds: Set | null }
// → { runs: [{ imagePath, templatePath, subType, request, requestHash, productIds }], skipped: [{ imagePath, reason }] }
function assembleRuns(templates, photos, options) {
    const o = options || {};
    const runs = [];
    const skipped = [];
    for (const t of templates || []) {
        const groups = new Map();
        for (const p of (t.productGeometry && t.productGeometry.products) || []) {
            if (o.onlyProductIds && !o.onlyProductIds.has(p.productId)) continue;
            if (!p.imagePath) { skipped.push({ imagePath: "", productId: p.productId, reason: "no photo" }); continue; }
            if (!(p.layouts || []).length) { skipped.push({ imagePath: p.imagePath, productId: p.productId, reason: "no measured layout" }); continue; }
            const k = keyOf(p.imagePath);
            if (!groups.has(k)) groups.set(k, { imagePath: p.imagePath, products: [] });
            groups.get(k).products.push(p);
        }
        for (const [k, g] of groups) {
            const info = photos.get(k);
            if (!info || !info.pixelSize) { skipped.push({ imagePath: g.imagePath, reason: "photo size unreadable (JPG / PNG only)" }); continue; }
            const request = pp().buildPlacementRequest({
                templateGeometry: t.templateGeometry, productEntries: g.products,
                image: { id: baseName(g.imagePath), pixelSize: info.pixelSize, format: info.format || null },
                placementMode: o.placementMode, subjectOverrides: o.overridesFor ? o.overridesFor(g.imagePath) : null,
            });
            // fingerprints of everything the plan depends on (ignored by the workflow script)
            request.fingerprints = {
                image: info.fingerprint || null,
                templateGeometryHash: t.templateGeometry.geometryHash,
                products: Object.fromEntries(g.products.map((p) => [p.productId, p.contentHash])),
            };
            runs.push({ imagePath: g.imagePath, templatePath: t.templatePath, subType: request.subType, request,
                requestHash: lg().fnv1a(lg().canonical(request)), productIds: g.products.map((p) => p.productId) });
        }
    }
    return { runs, skipped };
}

// Jobs: whole photos only (a photo's runs share one upload, claimed by one job), ≤ maxRunsPerJob, ≤ maxJobBytes.
function chunkRuns(runs, options) {
    const o = Object.assign({}, WORKFLOW_PLACEMENT, options || {});
    const byPhoto = new Map();
    for (const r of runs) { const k = keyOf(r.imagePath); if (!byPhoto.has(k)) byPhoto.set(k, []); byPhoto.get(k).push(r); }
    const jobs = [];
    let cur = [], bytes = 0;
    for (const group of byPhoto.values()) {
        const gb = group.reduce((a, r) => a + JSON.stringify(r.request).length + 200, 0);
        if (cur.length && (cur.length + group.length > o.maxRunsPerJob || bytes + gb > o.maxJobBytes)) { jobs.push(cur); cur = []; bytes = 0; }
        cur.push(...group);
        bytes += gb;
    }
    if (cur.length) jobs.push(cur);
    return jobs;
}

// ---------- shadow comparison ----------

function diff(a, b, path, out) {
    if (out.length >= 20) return out;
    if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || (a === null) !== (b === null)) { out.push(path); return out; }
    if (a && typeof a === "object") {
        for (const k of new Set(Object.keys(a).concat(Object.keys(b)))) diff(a[k], b[k], path + "." + k, out);
        return out;
    }
    if (a !== b) out.push(path);
    return out;
}

// plan (from the workflow) vs the local calculation for the same detection + request.
// → { status: "match" | "differs" | "failed", differences: [paths], plans, layouts }
function shadowCompare(plan, request) {
    if (!plan || !Array.isArray(plan.plans)) return { status: "failed", differences: ["no plan"] };
    if ((plan.errors || []).length) return { status: "failed", differences: plan.errors.map((e) => "error: " + e) };
    if (!plan.subject || !plan.subject.boundingBox) return { status: "failed", differences: ["plan has no subject"] };
    const detection = { boundingBox: Object.assign({ normalized: true }, plan.subject.boundingBox), focalPoint: Object.assign({ normalized: true }, plan.subject.focalPoint) };
    const local = pp().planPlacements(detection, request);
    local.engine = plan.engine; // the workflow script records which sources it ran — not computed locally
    const d = diff(plan, local, "plan", []);
    return { status: d.length ? "differs" : "match", differences: d, plans: plan.plans.length,
        hostDependent: plan.plans.filter((p) => p.hostDependent).length,
        extension: plan.plans.reduce((a, p) => { const s = p.extension && p.extension.status; a[s] = (a[s] || 0) + 1; return a; }, {}) };
}

// ---------- store ----------

const storeKey = (imagePath, templatePath) => keyOf(imagePath) + "|" + keyOf(templatePath);

function emptyStore() {
    return { schema: WORKFLOW_PLACEMENT.storeSchema, version: WORKFLOW_PLACEMENT.storeVersion, items: {} };
}

// "current" | "stale" | "missing" for a run assembled now
function runStatus(store, run) {
    const it = store && store.items && store.items[storeKey(run.imagePath, run.templatePath)];
    if (!it) return "missing";
    return it.requestHash === run.requestHash ? "current" : "stale";
}

function recordResult(store, run, result, meta) {
    const k = storeKey(run.imagePath, run.templatePath);
    if (!result.ok) {
        store.items[k] = Object.assign({}, store.items[k] || {}, { imagePath: run.imagePath, templatePath: run.templatePath,
            lastError: result.error, lastErrorAt: meta.now, lastBatchId: meta.batchId || null });
        return store.items[k];
    }
    store.items[k] = {
        imagePath: run.imagePath, templatePath: run.templatePath, subType: run.subType, productIds: run.productIds,
        requestHash: run.requestHash, request: run.request, plan: result.plan, batchId: meta.batchId || null, receivedAt: meta.now,
        shadow: Object.assign({ comparedAt: meta.now }, shadowCompare(result.plan, run.request)),
    };
    return store.items[k];
}

async function loadStore(outputPath, storage) {
    try {
        const st = storage || require("uxp").storage;
        const f = await st.localFileSystem.getEntryWithUrl("file:" + String(outputPath).replace(/\/+$/, "") + "/" + WORKFLOW_PLACEMENT.file);
        const j = JSON.parse(await f.read());
        if (j && j.schema === WORKFLOW_PLACEMENT.storeSchema && j.items) return j;
    } catch (e) {}
    return emptyStore();
}

async function saveStore(outputPath, store, storage) {
    const st = storage || require("uxp").storage;
    const f = await st.localFileSystem.createEntryWithUrl("file:" + String(outputPath).replace(/\/+$/, "") + "/" + WORKFLOW_PLACEMENT.file, { overwrite: true });
    await f.write(JSON.stringify(store, null, 1));
}

// ---------- photos ----------

// Map(lower-case path → { pixelSize, format, fingerprint }) — as Image Extension reads them.
async function photoInfo(paths, fingerprintOf) {
    const ie = mod("imageextension", "readImagePixelSize");
    const out = new Map();
    for (const p of paths) {
        const k = keyOf(p);
        if (out.has(k)) continue;
        try {
            const h = await ie.readImagePixelSize(p);
            if (h && h.width > 0 && h.height > 0) out.set(k, { pixelSize: { width: h.width, height: h.height }, format: h.format || null, fingerprint: fingerprintOf ? await fingerprintOf(p) : null });
        } catch (e) {}
    }
    return out;
}

// ---------- backend ----------

// Uploads each photo once, runs the jobs, returns one result per run:
//   { run, ok: true, plan, batchId } | { run, ok: false, error, batchId? }
// deps: workflowdetect.js createDeps(...) + { readBytes, fingerprint, onProgress, sleep, now, options }
async function runPlacement(runs, deps) {
    const o = Object.assign({}, WORKFLOW_PLACEMENT, deps.options || {});
    const wait = deps.sleep || sleep;
    const now = deps.now || (() => Date.now());
    const progress = deps.onProgress || (() => {});
    const results = runs.map((run) => ({ run, ok: false, error: "not run" }));
    const fail = (r, error, batchId) => { const i = runs.indexOf(r); results[i] = { run: r, ok: false, error, batchId }; };

    // 1. each photo once
    const photos = [...new Map(runs.map((r) => [keyOf(r.imagePath), r.imagePath])).values()];
    const upload = new Map(); // key → { storagePath, fingerprint } | { error }
    for (let i = 0; i < photos.length; i++) {
        progress({ phase: "upload", done: i, total: photos.length });
        const p = photos[i];
        const ct = o.contentTypes[String(p).split(".").pop().toLowerCase()];
        if (!ct) { upload.set(keyOf(p), { error: "only JPG and PNG photos can be sent" }); continue; }
        try {
            const fingerprint = await deps.fingerprint(p);
            const bytes = await deps.readBytes(p);
            const target = await deps.post("subject-upload-url", { contentType: ct });
            const err = await deps.put(target.uploadUrl, target.uploadHeaders, bytes);
            upload.set(keyOf(p), err ? { error: err } : { storagePath: target.storagePath, fingerprint });
        } catch (e) {
            upload.set(keyOf(p), { error: "upload failed: " + String((e && e.message) || e) });
        }
    }
    progress({ phase: "upload", done: photos.length, total: photos.length });
    const ready = runs.filter((r) => {
        const u = upload.get(keyOf(r.imagePath));
        if (u.error) { fail(r, u.error); return false; }
        return true;
    });

    // 2. jobs (whole photos), polled one after the other
    const jobs = chunkRuns(ready, o);
    let doneRuns = 0;
    for (const job of jobs) {
        let started;
        try {
            started = await deps.post("capsule-place", { runs: job.map((r) => ({ storagePath: upload.get(keyOf(r.imagePath)).storagePath, request: r.request })) });
        } catch (e) {
            for (const r of job) fail(r, "Adobe Workflow placement could not be started: " + String((e && e.message) || e));
            continue;
        }
        const t0 = now();
        let errors = 0, st = null;
        for (;;) {
            try { st = await deps.post("capsule-place-status", { jobId: started.jobId }); errors = 0; } catch (e) {
                if (++errors >= o.maxStatusErrors) { st = { error: "Adobe Workflow status unavailable: " + String((e && e.message) || e) }; break; }
            }
            if (st && st.state === "done") break;
            progress({ phase: "place", done: doneRuns, total: ready.length, progress: st && st.progress, status: st && st.status });
            if (now() - t0 > o.timeoutMs) { st = { error: "Adobe Workflow took too long — try again later" }; break; }
            await wait(o.pollIntervalMs);
        }
        if (!st || st.error || st.state !== "done") { for (const r of job) fail(r, (st && st.error) || "no result", started.batchId); continue; }
        // all pages
        let page = st;
        const all = (page.results || []).slice();
        while (page.nextOffset !== null && page.nextOffset !== undefined) {
            try { page = await deps.post("capsule-place-status", { jobId: started.jobId, offset: page.nextOffset }); } catch (e) { break; }
            all.push(...(page.results || []));
        }
        job.forEach((r, k) => {
            const res = all.find((x) => x && x.index === k);
            if (!res) fail(r, "no result returned for this run", started.batchId);
            else if (!res.ok) fail(r, String(res.error || "failed"), started.batchId);
            else results[runs.indexOf(r)] = { run: r, ok: true, plan: res.plan, batchId: started.batchId };
        });
        doneRuns += job.length;
    }
    // 3. a photo that changed during the run: its plans are not kept
    for (const res of results) {
        if (!res.ok) continue;
        const u = upload.get(keyOf(res.run.imagePath));
        const fp = await deps.fingerprint(res.run.imagePath);
        if (!u.fingerprint || !fp || u.fingerprint.size !== fp.size || String(u.fingerprint.modified) !== String(fp.modified)) {
            Object.assign(res, { ok: false, error: "the photo changed during the run — check again", plan: undefined });
        }
    }
    return results;
}

module.exports = { WORKFLOW_PLACEMENT, assembleRuns, chunkRuns, shadowCompare, storeKey, emptyStore, runStatus, recordResult, loadStore, saveStore, photoInfo, runPlacement };
