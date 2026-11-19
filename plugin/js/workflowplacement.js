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

// ---------- opaque identifiers ----------
// Nothing that leaves the plugin identifies a client product or photo:
//   products "P01", "P02"… (their order in the request); the photo "I" + 8 hex — a hash of
//   (local random salt, photo path, Template Set path): unique per run, so the backend's
//   plan ↔ request check (plan.image.id) binds every plan to ITS request even when two runs
//   of a job look alike, and not reversible without the salt (placement_plans.json, local);
//   no template page names, no product warnings (they quote product names and file paths),
//   no fingerprints. The mapping back stays local — run.ids / the stored item's ids:
//   { image: "I…", products: { P01: <product INDD base name>, … } }
// The placement does not depend on any of these values (only identifiers change).
const OPAQUE = {
    image: (salt, imagePath, templatePath) => "I" + lg().fnv1a(String(salt || "") + "|" + keyOf(imagePath) + "|" + keyOf(templatePath)).replace(/^fnv1a32:/, ""),
    product: (i) => "P" + String(i + 1).padStart(2, "0"),
    minTermLength: 8,
};
// A random salt for OPAQUE.image (stored with the plans, never sent).
function newSalt() {
    let s = "";
    for (let i = 0; i < 4; i++) s += Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
    return s;
}

// Every string VALUE in the request that contains a sensitive term (case-insensitive).
// Terms shorter than OPAQUE.minTermLength are skipped: they can't be told apart from the
// request's own vocabulary ("service", "footer", "frames"…) — and are never sent by
// construction anyway. → [ "path: term" ] ([] = nothing disclosed)
function disclosures(request, terms) {
    const t = [...new Set((terms || []).map((x) => String(x || "").trim().toLowerCase()).filter((x) => x.length >= OPAQUE.minTermLength))];
    const out = [];
    const walk = (v, path) => {
        if (out.length >= 10) return;
        if (typeof v === "string") { const lv = v.toLowerCase(); for (const term of t) if (lv.indexOf(term) !== -1) out.push(path); return; }
        if (v && typeof v === "object") for (const k of Object.keys(v)) walk(v[k], path + "." + k);
    };
    if (t.length) walk(request, "request");
    return out;
}

// ---------- per-layout template signatures (plan freshness) ----------
// What a stored plan was computed with, per template layout, split by what each placement
// mode depends on:
//   geo   — page size, image frame, template text frames (every mode)
//   frame — the red subject frame (Custom Subject Frames only; Auto Placement ignores it)
// Moving a red frame therefore outdates only the plans of the layouts whose frame moved,
// and only for Custom Subject Frames — the stored subject detection is never touched.
function layoutSignatures(templateGeometry) {
    const out = {};
    for (const l of (templateGeometry && templateGeometry.layouts) || []) {
        out[l.layoutId] = {
            geo: lg().fnv1a(lg().canonical({ canvas: l.canvas, image: l.imageFrame ? l.imageFrame.rect : null, text: (l.textFrames || []).map((t) => [t.role, t.rect]) })),
            frame: lg().fnv1a(lg().canonical(l.subjectFrame ? l.subjectFrame.rect : null)),
        };
    }
    return out;
}

// ---------- requests ----------

// templates: [{ templatePath, templateGeometry, productGeometry }] (measureProductGeometry results)
// photos: Map(lower-case image path → { pixelSize, format, fingerprint }) — missing → skipped
// options: { placementMode, overridesFor(imagePath) → { all, layouts } | null, onlyProductIds: Set | null,
//            subjectFor(imagePath) → stored Capsule detection { boundingBox, focalPoint } | null (Phase G:
//            sent as request.subject — the authoritative placement input),
//            sensitiveTerms(imagePath) → extra strings that must never be sent (e.g. the headlines),
//            idSalt: the store's salt (store.salt) for the opaque photo ids }
// → { runs: [{ imagePath, templatePath, subType, request, requestHash, productIds, ids, fingerprints }],
//     skipped: [{ imagePath, reason }] }
//   request: what is sent (opaque identifiers); ids: the local mapping back; fingerprints:
//   what the plan depends on (photo, template geometry, each product's copy) — local only.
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
            const ids = { image: OPAQUE.image(o.idSalt, g.imagePath, t.templatePath), products: {} };
            const entries = g.products.map((p, i) => {
                ids.products[OPAQUE.product(i)] = p.productId;
                return Object.assign({}, p, { productId: OPAQUE.product(i), warnings: [] });
            });
            const request = pp().buildPlacementRequest({
                templateGeometry: t.templateGeometry, productEntries: entries,
                image: { id: ids.image, pixelSize: info.pixelSize, format: info.format || null },
                placementMode: o.placementMode, subjectOverrides: o.overridesFor ? o.overridesFor(g.imagePath) : null,
                subject: o.subjectFor ? o.subjectFor(g.imagePath) : null,
            });
            for (const p of request.products) for (const l of p.layouts) if ("pageName" in l) l.pageName = "";
            // fingerprints of everything the plan depends on — kept locally, never sent
            const fingerprints = {
                image: info.fingerprint || null,
                templateGeometryHash: t.templateGeometry.geometryHash,
                products: Object.fromEntries(g.products.map((p) => [p.productId, p.contentHash])),
            };
            const base = baseName(g.imagePath);
            const leaks = disclosures(request, g.products.map((p) => p.productId)
                .concat([base, base.replace(/\.[^.]+$/, ""), baseName(t.templatePath).replace(/\.indd$/i, "")], o.sensitiveTerms ? o.sensitiveTerms(g.imagePath) || [] : []));
            if (leaks.length) { skipped.push({ imagePath: g.imagePath, reason: "the request would contain product or file names — not sent (" + leaks.slice(0, 3).join(", ") + ")" }); continue; }
            runs.push({ imagePath: g.imagePath, templatePath: t.templatePath, subType: request.subType, request, ids, fingerprints,
                templateLayouts: layoutSignatures(t.templateGeometry),
                requestHash: lg().fnv1a(lg().canonical({ request, ids, fingerprints })), productIds: g.products.map((p) => p.productId) });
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

// plan (from the workflow) vs the local calculation for the same subject input + request.
//   A plan whose script used the request's stored Capsule subject (plan.subjectInput
//   "request", Phase G bundle) is recomputed from that stored subject. Any other plan
//   was computed from the workflow's own detection (the plan's subject) — recomputed
//   from it, with the stored subject left out (the older script ignores it).
// → { status: "match" | "differs" | "failed", differences: [paths], plans, layouts,
//     subjectInput: "stored" | "workflow-detection", storedSubject: "used" | "ignored" | "not sent" }
function shadowCompare(plan, request) {
    if (!plan || !Array.isArray(plan.plans)) return { status: "failed", differences: ["no plan"] };
    if ((plan.errors || []).length) return { status: "failed", differences: plan.errors.map((e) => "error: " + e) };
    if (!plan.subject || !plan.subject.boundingBox) return { status: "failed", differences: ["plan has no subject"] };
    const usedStored = plan.subjectInput === "request";
    let local;
    if (usedStored) local = pp().planPlacements(null, request);
    else {
        const detection = { boundingBox: Object.assign({ normalized: true }, plan.subject.boundingBox), focalPoint: Object.assign({ normalized: true }, plan.subject.focalPoint) };
        const withoutStored = Object.assign({}, request);
        delete withoutStored.subject;
        local = pp().planPlacements(detection, withoutStored);
    }
    local.engine = plan.engine; // the workflow script records which sources it ran — not computed locally
    const d = diff(plan, local, "plan", []);
    return { status: d.length ? "differs" : "match", differences: d, plans: plan.plans.length,
        subjectInput: usedStored ? "stored" : "workflow-detection",
        storedSubject: request && request.subject ? (usedStored ? "used" : "ignored") : "not sent",
        hostDependent: plan.plans.filter((p) => p.hostDependent).length,
        extension: plan.plans.reduce((a, p) => { const s = p.extension && p.extension.status; a[s] = (a[s] || 0) + 1; return a; }, {}) };
}

// ---------- Capsule inputs (Phase G: authoritative) ----------

// One capsule_subjects.json entry → what a request carries: the stored detection
// (request.subject) and the designer's edits (request.subjectOverrides).
function capsuleInputs(entry) {
    if (!entry || !entry.auto || !entry.auto.boundingBox) return { subject: null, overrides: null };
    const layouts = entry.layouts || {};
    return {
        subject: { boundingBox: entry.auto.boundingBox, focalPoint: entry.auto.focalPoint || null },
        overrides: entry.manual || Object.keys(layouts).length ? { all: entry.manual || null, layouts } : null,
    };
}

// ---------- applying plans (Phase G) ----------

const sameJson = (a, b) => lg().canonical(a === undefined ? null : a) === lg().canonical(b === undefined ? null : b);

// May Generate APPLY this stored workflow plan? Pure. Checks, in order:
//   the plan exists and the workflow computed it from the request's STORED Capsule
//   subject (never from its own detection); the photo has current Capsule data; same
//   placement mode; the photo is unchanged; the stored box and every adjustment are
//   still exactly what the plan was computed from; and the plan is identical, value
//   by value, to the plugin's own calculation from that stored data.
// The live page geometry (frame, text areas, red frame) is checked per page in
// InDesign before placing (render.js applyWorkflowPlan).
//   item: placement_plans.json item for (photo, Template Set)
//   ctx: { capsuleEntry, capsuleStatus (capsule.js entryStatus with the photo's
//          fingerprint), placementMode, fingerprint: { size, modified } }
// → { ok: true, batchId, receivedAt, byProduct: Map(productId → Map(pageNumber → layout plan)) }
//   | { ok: false, code, reason }
function verifyForApply(item, ctx) {
    const no = (code, reason) => ({ ok: false, code, reason });
    const c = ctx || {};
    if (!item) return no("no-plan", "no Creative Workflow plan for this photo and Template Set yet (Check Placement with Creative Workflow)");
    if (!item.plan || !item.request) return no("no-plan", item.lastError ? "the Creative Workflow run failed: " + item.lastError : "no Creative Workflow plan stored");
    const plan = item.plan, request = item.request;
    if (plan.subjectInput !== "request" || !request.subject) {
        return no("workflow-detection", "the plan was computed from the workflow's own subject detection, not your stored Capsule box");
    }
    if (!c.capsuleEntry || c.capsuleStatus === "missing" || c.capsuleStatus === "stale") {
        return no("capsule-missing", "no current Capsule data for this photo");
    }
    if (request.placementMode !== (c.placementMode === "frames" ? "frames" : "auto")) {
        return no("mode", `the plan was made for ${request.placementMode === "frames" ? "Custom Subject Frames" : "Auto Placement"}`);
    }
    const fps = item.fingerprints || request.fingerprints || null; // (before opaque ids, fingerprints were in the request)
    const was = fps && fps.image;
    const now = c.fingerprint;
    if (!was || !now || was.size !== now.size || String(was.modified) !== String(now.modified)) {
        return no("photo-changed", "the photo changed since the plan was made");
    }
    const cur = capsuleInputs(c.capsuleEntry);
    if (!cur.subject || !sameJson(pp().storedSubject(cur.subject), request.subject)) {
        return no("capsule-changed", "the stored Capsule box changed since the plan was made");
    }
    if (!sameJson(cur.overrides, request.subjectOverrides)) {
        return no("edits-changed", "your Capsule adjustments changed since the plan was made");
    }
    const sh = shadowCompare(plan, request);
    if (sh.status !== "match") {
        return no("differs", "the plan differs from the plugin's own calculation (" + (sh.differences || []).slice(0, 3).join(", ") + ")");
    }
    // opaque product ids → the plugin's products (stored mapping); older items used the real ids
    const realId = (pid) => (item.ids && item.ids.products ? item.ids.products[pid] : pid);
    const byProduct = new Map();
    for (const lp of plan.plans) {
        const pid = realId(lp.productId);
        if (!pid) return no("unknown-product", "the plan names a product that isn't in this request");
        if (!byProduct.has(pid)) byProduct.set(pid, new Map());
        byProduct.get(pid).set(lp.pageNumber, lp);
    }
    return { ok: true, batchId: item.batchId || null, receivedAt: item.receivedAt || null, byProduct };
}

// ---------- placement plan status (no API, no InDesign) ----------
// For the panel: which stored plans of one Template Set are still usable, and why not.
//   store: placement_plans.json; ctx: { templatePath, templateGeometry (current, read from the
//   saved template), placementMode, photos: [{ imagePath, capsuleEntry, capsuleStatus, fingerprint }] }
// → { state: "ready" | "outdated" | "missing", photos: [{ imagePath, state, reasons, changedLayouts }],
//     counts: { ready, outdated, missing }, changedLayouts: [layoutId], framesChanged, affected: [imagePath] }
// A photo is "outdated" when verifyForApply rejects its plan (Capsule data, photo, mode, values) or
// a layout it uses changed since the plan was made: page / image frame / text frames (any mode), its
// red frame (Custom Subject Frames only), a removed layout, or a layout added to the Template Set.
function planStatus(store, ctx) {
    const c = ctx || {};
    const frames = c.placementMode === "frames";
    const cur = layoutSignatures(c.templateGeometry);
    const out = { photos: [], counts: { ready: 0, outdated: 0, missing: 0 }, changedLayouts: [], framesChanged: false, affected: [] };
    const changedAll = new Set();
    for (const ph of c.photos || []) {
        const item = store && store.items ? store.items[storeKey(ph.imagePath, c.templatePath)] : null;
        const r = { imagePath: ph.imagePath, state: "ready", reasons: [], changedLayouts: [] };
        if (!item || !item.plan || !item.request) { r.state = "missing"; r.reasons.push(item && item.lastError ? "the last placement run failed" : "no placement plan yet"); }
        else {
            const v = verifyForApply(item, { capsuleEntry: ph.capsuleEntry, capsuleStatus: ph.capsuleStatus, placementMode: c.placementMode, fingerprint: ph.fingerprint });
            if (!v.ok) { r.state = v.code === "no-plan" ? "missing" : "outdated"; r.reasons.push(v.reason); }
            // layouts: stored signatures, or (plans stored before) the request's own layout geometry
            const stored = item.templateLayouts || null;
            const used = new Set();
            for (const p of item.request.products || []) for (const l of p.layouts || []) used.add(l.layoutId);
            for (const id of used) {
                const now = cur[id];
                let changed = !now, frameOnly = false;
                if (now && stored && stored[id]) {
                    if (stored[id].geo !== now.geo) changed = true;
                    else if (frames && stored[id].frame !== now.frame) { changed = true; frameOnly = true; }
                } else if (now) {
                    const rl = (item.request.products || []).map((p) => (p.layouts || []).find((l) => l.layoutId === id)).find(Boolean) || {};
                    const tl = (c.templateGeometry.layouts || []).find((l) => l.layoutId === id) || {};
                    if (lg().canonical(rl.canvas) !== lg().canonical(tl.canvas) || lg().canonical(rl.imageFrame && rl.imageFrame.rect) !== lg().canonical(tl.imageFrame && tl.imageFrame.rect)) changed = true;
                    else if (frames && lg().canonical((rl.subjectFrame && rl.subjectFrame.rect) || null) !== lg().canonical((tl.subjectFrame && tl.subjectFrame.rect) || null)) { changed = true; frameOnly = true; }
                }
                if (changed) { r.changedLayouts.push(id); changedAll.add(id); if (frameOnly) out.framesChanged = true; }
            }
            const added = Object.keys(cur).filter((id) => !used.has(id) && stored && !stored[id]);
            if (added.length) { r.changedLayouts.push(...added); added.forEach((id) => changedAll.add(id)); }
            if (r.changedLayouts.length) { if (r.state === "ready") r.state = "outdated"; r.reasons.push("layout changed: " + r.changedLayouts.join(", ")); }
        }
        out.counts[r.state]++;
        if (r.state !== "ready") out.affected.push(ph.imagePath);
        out.photos.push(r);
    }
    out.changedLayouts = [...changedAll];
    out.state = out.counts.outdated ? "outdated" : out.counts.missing ? "missing" : "ready";
    return out;
}

// ---------- store ----------

const storeKey = (imagePath, templatePath) => keyOf(imagePath) + "|" + keyOf(templatePath);

function emptyStore() {
    return { schema: WORKFLOW_PLACEMENT.storeSchema, version: WORKFLOW_PLACEMENT.storeVersion, salt: newSalt(), items: {} };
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
        requestHash: run.requestHash, request: run.request, ids: run.ids || null, fingerprints: run.fingerprints || null,
        templateLayouts: run.templateLayouts || null,
        plan: result.plan, batchId: meta.batchId || null, receivedAt: meta.now,
        shadow: Object.assign({ comparedAt: meta.now }, shadowCompare(result.plan, run.request)),
    };
    return store.items[k];
}

async function loadStore(outputPath, storage) {
    try {
        const st = storage || require("uxp").storage;
        const f = await st.localFileSystem.getEntryWithUrl("file:" + String(outputPath).replace(/\/+$/, "") + "/" + WORKFLOW_PLACEMENT.file);
        const j = JSON.parse(await f.read());
        if (j && j.schema === WORKFLOW_PLACEMENT.storeSchema && j.items) { if (!j.salt) j.salt = newSalt(); return j; }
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
            for (const r of job) fail(r, "Creative Workflow placement could not be started: " + String((e && e.message) || e));
            continue;
        }
        const t0 = now();
        let errors = 0, st = null;
        for (;;) {
            try { st = await deps.post("capsule-place-status", { jobId: started.jobId }); errors = 0; } catch (e) {
                if (++errors >= o.maxStatusErrors) { st = { error: "Creative Workflow status unavailable: " + String((e && e.message) || e) }; break; }
            }
            if (st && st.state === "done") break;
            progress({ phase: "place", done: doneRuns, total: ready.length, progress: st && st.progress, status: st && st.status });
            if (now() - t0 > o.timeoutMs) { st = { error: "Creative Workflow took too long — try again later" }; break; }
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

module.exports = { WORKFLOW_PLACEMENT, OPAQUE, disclosures, layoutSignatures, planStatus, assembleRuns, chunkRuns, shadowCompare, capsuleInputs, verifyForApply, storeKey, emptyStore, runStatus, recordResult, loadStore, saveStore, photoInfo, runPlacement };
