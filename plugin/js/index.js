// index.js — panel UI wiring for the Poster Batch Generator plugin.
// Ties together matcher.js (fuzzy match), datamerge.js (prepare the client
// template) and render.js (generate the product INDDs, export JPGs from
// them), entirely in-panel.
//
// Workflow: 1 Inputs (Excel, photos, output folder) → 2 Template (Prepare)
// → 3 Match, Generate & Review: "Generate All .indd" builds one INDD per
// product (no JPGs); each product can be opened, previewed (low-res JPGs)
// and committed individually; Commit (one / "Commit All Ready .indd") saves
// + checks INDDs and marks them Committed without exporting → 4 "Export All
// Committed Images" exports the final JPGs of every Committed product.
// MASS GENERATION + INDIVIDUAL EXCEPTION HANDLING.

/* global require, document, localStorage, location */
const uxp = require("uxp");
const fs = uxp.storage.localFileSystem;

// Each local module is required defensively: if one throws (e.g. a typo, or
// an environment where require("indesign") turns out not to behave as
// expected), we still want every OTHER button in the panel to keep working
// instead of the whole script aborting silently before any listener attaches.
let matcher = null, render = null, datamerge = null, subjectMod = null;
const loadErrors = [];
// Note: index.js is loaded via a plain <script src="js/index.js"> tag in
// index.html, so require()'s relative resolution here is anchored at the
// plugin root ("./"), not at this file's own "js/" folder — hence "./js/…".
try { matcher = require("./js/matcher.js"); } catch (e) { loadErrors.push("matcher.js: " + e); }
try { render = require("./js/render.js"); } catch (e) { loadErrors.push("render.js: " + e); }
try { datamerge = require("./js/datamerge.js"); } catch (e) { loadErrors.push("datamerge.js: " + e); }
// Choose Subject (bounding box): object detection + choices, and its window.
try { subjectMod = require("./js/subject.js"); } catch (e) { loadErrors.push("subject.js: " + e); }
// Capsule subject source: imported Adobe Capsule JSON + its editor window.
let capsuleMod = null, capsuleEditor = null, capsulePaste = null, workflowMod = null, placementMod = null;
try { capsuleMod = require("./js/capsule.js"); } catch (e) { loadErrors.push("capsule.js: " + e); }
try { capsuleEditor = require("./js/capsuleeditor.js"); } catch (e) { loadErrors.push("capsuleeditor.js: " + e); }
try { capsulePaste = require("./js/capsulepaste.js"); } catch (e) { loadErrors.push("capsulepaste.js: " + e); }
try { workflowMod = require("./js/workflowdetect.js"); } catch (e) { loadErrors.push("workflowdetect.js: " + e); }
try { placementMod = require("./js/workflowplacement.js"); } catch (e) { loadErrors.push("workflowplacement.js: " + e); }
let teamAuth = null; // "Sign in with Adobe" (only active when plugin/team.config.json exists)
try { teamAuth = require("./js/teamauth.js"); if (!teamAuth || typeof teamAuth.status !== "function") teamAuth = null; } catch (e) { loadErrors.push("teamauth.js: " + e); }
// Optional Auto Text Color palette reader — if it can't load, the palette row just stays empty.
let colorpalette = null;
try { colorpalette = require("./js/colorpalette.js"); } catch (e) { loadErrors.push("colorpalette.js: " + e); }

let excelEntry = null;
let photosEntry = null;
let outputEntry = null;
let manifestRows = [];
// The prepared template set: the <name>_DataMerge.indd from step 1. It
// decides the output type (DANIS or Service) for the whole run, so it holds
// ONE template — preparing another one replaces it.
let templatePaths = [];
// Matched row -> { inddPath, subType, exists } for the current template set
// and output folder (see refreshProducts).
let products = new Map();
// True while Prepare/Generate/Preview/Commit runs, so runs can't overlap.
let busy = false;

const el = {
    loadErrorBanner: document.getElementById("load-error-banner"),
    fontBanner: document.getElementById("font-banner"),
    btnReload: document.getElementById("btn-reload"),
    teamAuthBox: document.getElementById("team-auth"),
    teamAuthText: document.getElementById("team-auth-text"),
    btnTeamAuth: document.getElementById("btn-team-auth"),
    teamAuthCode: document.getElementById("team-auth-code"),
    btnTeamAuthCancel: document.getElementById("btn-team-auth-cancel"),
    btnDmPrepare: document.getElementById("btn-dm-prepare"),
    dmSummary: document.getElementById("dm-summary"),
    btnExcel: document.getElementById("btn-excel"),
    excelPath: document.getElementById("excel-path"),
    btnPhotos: document.getElementById("btn-photos"),
    photosPath: document.getElementById("photos-path"),
    btnMatch: document.getElementById("btn-match"),
    matchSummary: document.getElementById("match-summary"),
    resultsBody: document.getElementById("results"),
    templateList: document.getElementById("template-list"),
    btnOutput: document.getElementById("btn-output"),
    outputPath: document.getElementById("output-path"),
    btnPalette: document.getElementById("btn-palette"),
    palettePath: document.getElementById("palette-path"),
    paletteSwatches: document.getElementById("palette-swatches"),
    btnGenerate: document.getElementById("btn-generate"),
    btnCommitAll: document.getElementById("btn-commit-all"),
    btnExtendAll: document.getElementById("btn-extend-all"),
    btnExport: document.getElementById("btn-export"),
    statusCounts: document.getElementById("status-counts"),
    genProgress: document.getElementById("gen-progress"),
    genProgressFill: document.getElementById("gen-progress-fill"),
    genProgressLabel: document.getElementById("gen-progress-label"),
    genMessage: document.getElementById("gen-message"),
    exportMessage: document.getElementById("export-message"),
    progress: document.getElementById("progress"),
    progressFill: document.getElementById("progress-fill"),
    progressLabel: document.getElementById("progress-label"),
    activeProduct: document.getElementById("active-product"),
    activeName: document.getElementById("active-name"),
    modeAuto: document.getElementById("mode-auto"),
    modeFrames: document.getElementById("mode-frames"),
    framesActions: document.getElementById("frames-actions"),
    btnAddFrames: document.getElementById("btn-add-frames"),
    btnResetFrames: document.getElementById("btn-reset-frames"),
    btnSaveFrames: document.getElementById("btn-save-frames"),
    framesUnsaved: document.getElementById("frames-unsaved"),
    framesSummary: document.getElementById("frames-summary"),
    btnPlacementSource: document.getElementById("btn-placement-source"),
    btnCheckPlacement: document.getElementById("btn-check-placement"),
    spBadge: document.getElementById("sp-badge"),
    detectStatus: document.getElementById("detect-status"),
    btnOpenWorkflow: document.getElementById("btn-open-workflow"),
    btnOpenExtensionWorkflow: document.getElementById("btn-open-extension-workflow"),
    placementStatus: document.getElementById("placement-status"),
    placementStatusIcon: document.getElementById("placement-status-icon"),
    placementStatusTitle: document.getElementById("placement-status-title"),
    placementStatusText: document.getElementById("placement-status-text"),
    btnUpdatePlan: document.getElementById("btn-update-plan"),
    capsuleHeadline: document.getElementById("capsule-headline"),
    detailsToggle: document.getElementById("detect-details-toggle"),
    detailsChevron: document.getElementById("detect-details-chevron"),
    detailsLabel: document.getElementById("detect-details-label"),
    detailsBody: document.getElementById("detect-details"),
    detailsList: document.getElementById("detect-details-list"),
    advancedToggle: document.getElementById("advanced-toggle"),
    advancedChevron: document.getElementById("advanced-chevron"),
    advancedBody: document.getElementById("advanced-body"),
    placementSourceHint: document.getElementById("placement-source-hint"),
    capsuleActions: document.getElementById("capsule-actions"),
    btnCapsuleImport: document.getElementById("btn-capsule-import"),
    btnCapsulePaste: document.getElementById("btn-capsule-paste"),
    btnCapsuleWorkflow: document.getElementById("btn-capsule-workflow"),
    capsulePasteText: document.getElementById("capsule-paste-text"),
    capsulePasteStatus: document.getElementById("capsule-paste-status"),
    capsulePastePhoto: document.getElementById("capsule-paste-photo"),
    btnCapsulePasteImport: document.getElementById("btn-capsule-paste-import"),
    capsuleSummary: document.getElementById("capsule-summary"),
    capsuleMessage: document.getElementById("capsule-message"),
    activeActions: document.getElementById("active-actions"),
    activeStatus: document.getElementById("active-status"),
    dialog: document.getElementById("action-dialog"),
};

// ---------- remembered selections + product statuses ----------
//
// Kept in localStorage so they survive closing / reopening the panel. The
// ⟳ Reload button deliberately clears all of it (see resetPanel).

const STORE = {
    excel: "posterBatch.excelPath",
    photos: "posterBatch.photosPath",
    output: "posterBatch.outputPath",
    templates: "posterBatch.templatePaths",
    palette: "posterBatch.palette", // { path, selected: [swatch ids] } — Auto Text Color
    statuses: "posterBatch.inddStatuses",
    placementMode: "posterBatch.placementMode",
    placementSource: "posterBatch.placementSource", // "local" (default) | "workflow" (Phase G)
};

function remember(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}

function recall(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
}

// ---------- step 3: Subject Placement ----------
//   "auto"   — Auto Placement: centred in the free area, clear of the text
//   "frames" — Custom Subject Frames: the red frames in the template decide
function placementMode() {
    return recall(STORE.placementMode) === "frames" ? "frames" : "auto";
}

// Placement calculation (Phase G):
//   "local"    — placement.js in the plugin (the original behaviour)
//   "workflow" — Generate applies the stored Adobe Workflow placement plans
//                (placement_plans.json) where they verify against the Capsule data,
//                the photo, the plugin's own calculation and the live page; every
//                other page — and every Fill layout — is placed locally as before.
// ---------- step 3: placement status (Creative Workflow plans) ----------
// After Save Frame Changes (and Match, a mode / calculation switch, a subject change,
// Check / Update, Generate): are the stored Creative Workflow plans of the current
// Template Set still usable? workflowplacement.js planStatus — per layout and mode, from
// the saved template's geometry; no API call, the subject detection is never touched.
// States: ready · outdated (incl. no plan yet) · updating · updated · fallback (Generate
// placed pages with Local Placement). Local (plugin): only "Placement ready" after
// Save Frame Changes — Generate always uses the latest frames.
let placementState = { state: "hidden" };
let framesJustSaved = false;

// The saved template's layout geometry, re-read only when the file changed (fingerprint).
async function currentTemplateGeometry() {
    const p = templatePaths[0];
    if (!p || !render || typeof render.readLayoutGeometry !== "function") return null;
    let fp = null;
    try { fp = capsuleMod ? await capsuleMod.photoFingerprint(p) : null; } catch (e) {}
    const k = String(p).toLowerCase();
    const cached = layoutGeometries.get(k);
    const cfp = cached && cached.template && cached.template.fingerprint;
    if (cached && !cached.error && fp && cfp && cfp.size === fp.size && String(cfp.modified) === String(fp.modified)) return cached;
    const g = await render.readLayoutGeometry(p, { placementMode: placementMode() });
    if (g && !g.error) { layoutGeometries.set(k, g); try { await saveLayoutGeometries(); } catch (e) {} }
    return g;
}

// After the template's frames were saved / added / reset: re-read its geometry (the file's
// fingerprint can still show the old size / time right after the save).
function forgetTemplateGeometry() {
    if (templatePaths[0]) layoutGeometries.delete(String(templatePaths[0]).toLowerCase());
}

let statusRun = 0;
async function refreshPlacementStatus() {
    const run = ++statusRun;
    if (placementSource() !== "workflow") {
        placementState = framesJustSaved && placementMode() === "frames" ? { state: "ready", local: true } : { state: "hidden" };
        showPlacementStatus();
        return placementState;
    }
    if (!placementMod || !capsuleMod || !outputEntry || !templatePaths.length || !hasMatchedRows()) { placementState = { state: "hidden" }; showPlacementStatus(); return placementState; }
    if (busy) return placementState;
    let status = null;
    try {
        const tg = await currentTemplateGeometry();
        if (!tg || tg.error) throw new Error((tg && tg.error) || "template geometry unavailable");
        const store = await placementMod.loadStore(outputEntry.nativePath);
        if (!capsuleStore) await loadCapsule();
        const seen = new Set(), photos = [];
        for (const r of manifestRows) {
            if (r.status !== "matched" || !r.imagePath) continue;
            const key = capsuleMod.storeKey(r.imagePath);
            if (seen.has(key)) continue;
            seen.add(key);
            const entry = capsuleStore && capsuleStore.items ? capsuleStore.items[key] || null : null;
            let fp = null;
            try { fp = await capsuleMod.photoFingerprint(r.imagePath); } catch (e) {}
            photos.push({ imagePath: r.imagePath, capsuleEntry: entry, capsuleStatus: capsuleMod.entryStatus(entry, fp), fingerprint: fp });
        }
        status = placementMod.planStatus(store, { templatePath: templatePaths[0], templateGeometry: tg, placementMode: placementMode(), photos });
    } catch (e) {
        if (run !== statusRun) return placementState;
        placementState = { state: "unknown", reason: errorText(e) };
        showPlacementStatus();
        return placementState;
    }
    if (run !== statusRun) return placementState;
    const prev = placementState.state;
    placementState = { state: status.state === "ready" ? (prev === "updated" || prev === "updating" ? "updated" : "ready") : "outdated", status };
    showPlacementStatus();
    return placementState;
}

function showPlacementStatus() {
    if (!el.placementStatus) return;
    const st = placementState;
    const set = (cls, icon, title, text, button) => {
        for (const c of ["st-ready", "st-outdated", "st-updating", "st-updated", "st-fallback"]) setClass(el.placementStatus, c, c === cls);
        setClass(el.placementStatus, "hidden", false);
        el.placementStatusIcon.textContent = icon;
        el.placementStatusTitle.textContent = title;
        el.placementStatusText.textContent = text || "";
        setClass(el.btnUpdatePlan, "hidden", !button);
        el.btnUpdatePlan.disabled = busy;
    };
    if (st.state === "hidden" || st.state === "unknown") { setClass(el.placementStatus, "hidden", true); return; }
    if (st.state === "updating") return set("st-updating", "↻", "Updating placement plan…", st.text || "", false);
    if (st.state === "updated") return set("st-updated", "✓", "Placement plan updated", "", false);
    if (st.state === "ready") return set("st-ready", "✓", "Placement ready", st.local ? "Generate uses your latest frames." : "", false);
    if (st.state === "fallback") return set("st-fallback", "ⓘ", "Using Local Placement", st.text || "", true);
    // outdated (or no plan yet)
    const s = st.status || { counts: {}, photos: [] };
    const n = (s.counts.outdated || 0) + (s.counts.missing || 0), total = s.photos.length;
    const why = s.framesChanged ? "Your custom frames have changed. Subject detection is still valid."
        : (s.counts.missing === n ? "No Creative Workflow plan yet." : "The layout or subject data changed. Subject detection is still valid.");
    set("st-outdated", "↻", "Placement plan needs updating", `${why}${total > 1 ? ` (${n} of ${total} photos)` : ""}`, true);
}

// Update Placement Plan: only the photos whose plans are outdated or missing — from the saved
// subjects and the current frames (asks first; uses Adobe credits).
async function updatePlacementPlan() {
    const st = await refreshPlacementStatus();
    const affected = st.status ? st.status.affected : [];
    if (!affected.length) return;
    await checkPlacementWithWorkflow(null, null, { onlyPaths: affected, update: true });
    await refreshPlacementStatus();
}

// Before Generate with Creative Workflow plans: outdated / missing plans are never applied —
// the designer chooses: update them first, or generate with Local Placement for those photos.
// Returns true to generate.
async function confirmWorkflowPlans(rows) {
    if (placementSource() !== "workflow") return true;
    const st = await refreshPlacementStatus();
    if (!st.status) return true; // status unknown: Generate still checks every page and falls back locally (logged)
    const want = new Set((rows || []).filter((r) => r.imagePath).map((r) => String(r.imagePath).toLowerCase()));
    const bad = st.status.photos.filter((p) => p.state !== "ready" && want.has(String(p.imagePath).toLowerCase()));
    if (!bad.length) return true;
    const answer = await showDialog("Placement plan needs updating",
        `${bad.length} photo${bad.length === 1 ? " has" : "s have"} an outdated or missing Creative Workflow plan` +
        (st.status.framesChanged ? " (your custom frames changed)" : "") + ". Outdated plans are never applied.\n\n" +
        "Update the placement plan first (asks before sending), or generate now — every page whose plan is outdated is placed with Local Placement (pages with a valid plan still use it), and the log and summary say so.",
        [{ label: "Update Placement Plan…", value: "update" }, { label: "Generate with Local Placement", value: "local" }]);
    if (answer === "update") { await updatePlacementPlan(); return false; }
    return answer === "local";
}

// Step 3 → Advanced Options (Capsule JSON paste / import, placement calculation):
// collapsed by default; opened by the user, or when a paste needs the box.
let advancedOpen = false; // tracked here: UXP may report a class change late
function setAdvanced(open) {
    if (!el.advancedBody) return;
    advancedOpen = !!open;
    setClass(el.advancedBody, "hidden", !open);
    if (el.advancedChevron) el.advancedChevron.textContent = open ? "▾" : "▸";
}

// Header badge: the Creative Workflow connection (team sign-in or backend.config.json).
// Re-run on every sign-in state change; only the newest check may write the badge.
let workflowBadgeSeq = 0;
async function showWorkflowBadge() {
    if (!el.spBadge) return;
    const seq = ++workflowBadgeSeq;
    const sc = subjectMod && subjectMod.loadSubjectConfig ? await subjectMod.loadSubjectConfig() : { config: null, reason: "subject.js failed to load" };
    if (seq !== workflowBadgeSeq) return;
    el.spBadge.textContent = sc.config ? "Creative Workflow" : "Creative Workflow · not connected";
    setClass(el.spBadge, "pill-green", !!sc.config);
    if (!sc.config) el.spBadge.setAttribute("title", sc.reason);
    else el.spBadge.removeAttribute("title");
}

// Subject Detection status pill: "Not detected" / "2/3 detected" / "3/3 detected" (+ changed photos).
//   st: capsuleStatuses() Map, or null (not matched yet; stored = photos with data)
function showDetectStatus(st, stored) {
    if (!el.detectStatus) return;
    let text = "Not detected", cls = "";
    if (st && st.size) {
        let ok = 0, stale = 0;
        for (const v of st.values()) { if (v === "auto" || v === "manual") ok++; if (v === "stale") stale++; }
        if (stale) { text = `${stale} photo${stale === 1 ? "" : "s"} changed`; cls = "pill-amber"; }
        else if (ok === st.size) { text = `${ok}/${st.size} detected`; cls = "pill-green"; }
        else if (ok) { text = `${ok}/${st.size} detected`; cls = "pill-amber"; }
    } else if (stored) text = `${stored} photo${stored === 1 ? "" : "s"} with data`;
    el.detectStatus.textContent = text;
    setClass(el.detectStatus, "pill-green", cls === "pill-green");
    setClass(el.detectStatus, "pill-amber", cls === "pill-amber");
}

function placementSource() {
    return recall(STORE.placementSource) === "workflow" ? "workflow" : "local";
}

function showPlacementSource() {
    if (!el.btnPlacementSource) return;
    const wf = placementSource() === "workflow";
    el.btnPlacementSource.textContent = wf ? "Creative Workflow plans (verified)" : "Local (plugin)";
    el.placementSourceHint.textContent = wf
        ? "Generate uses the stored Creative Workflow plans (⋯ → Check Placement with Creative Workflow) only where they match your Capsule boxes and adjustments, the photo and the layout exactly. Other pages and Fill layouts are placed locally as before."
        : "";
}

// Controls drawn as <div role="button"> (step 3 Subject Detection): UXP adds its own chrome
// to native <button>s. .disabled is kept as a property (as on a button) + an is-disabled class.
function setControlDisabled(node, off) {
    if (!node) return;
    node.disabled = !!off;
    setClass(node, "is-disabled", !!off);
    try { node.setAttribute("aria-disabled", off ? "true" : "false"); } catch (e) {}
}
// Enter / Space on a focused div role="button" acts like a click.
function keyActivates(node) {
    if (!node) return;
    node.addEventListener("keydown", (e) => { if (e && (e.key === "Enter" || e.key === " ")) { if (e.preventDefault) e.preventDefault(); node.click(); } });
}

// classList.toggle(name, force) isn't reliable in every UXP version.
function setClass(node, name, on) {
    if (on) node.classList.add(name); else node.classList.remove(name);
}

function showPlacementMode() {
    if (!el.modeAuto) return;
    const frames = placementMode() === "frames";
    setClass(el.modeAuto, "mode-selected", !frames);
    setClass(el.modeFrames, "mode-selected", frames);
    setClass(el.framesActions, "hidden", !frames);
    if (!frames) el.framesSummary.textContent = "";
    else if (!el.framesSummary.textContent) {
        el.framesSummary.textContent = templatePaths.length ? "" : "Prepare the template in step 2 first.";
    }
}

function setPlacementMode(mode) {
    if (busy) return;
    remember(STORE.placementMode, mode === "frames" ? "frames" : "auto");
    el.framesSummary.textContent = "";
    framesJustSaved = false;
    showPlacementMode();
    updateButtons();
    refreshPlacementStatus();
}

// UXP Entry for a remembered path, or null if it's gone.
async function entryFor(path) {
    if (!path) return null;
    try { return await fs.getEntryWithUrl("file:" + path); } catch (e) { return null; }
}

// ---------- product status model ----------
//
// Per product INDD (keyed by its path):
//   status "ready"  — the latest check found no warnings
//          "review" — the latest check found warnings (empty image frame,
//                     text that doesn't fit its frame, …) — fix, then Preview
//          "failed" — generation failed (an older INDD may still be on disk)
//   committedAt — set by Commit: the INDD was saved + checked and approved
//                 (no JPGs exported). Cleared by Generate / Regenerate, or
//                 when a later Preview finds warnings.
//   exportedAt  — set by "Export All Committed" once its final JPGs exist.
//                 Cleared by a new Commit (which re-queues it for export).
//   acknowledgedWarnings / acknowledgedAt — the exact warning texts the
//                 designer accepted with "Acknowledge & Commit" (a Commit
//                 never counts as a fix or a review by itself). Shown as grey
//                 notices while they are still the product's warnings; any
//                 other warning stays amber and keeps the product out of
//                 Export until it is recommitted. Cleared with committedAt
//                 (Generate / Regenerate / Image Extension / Hide / Show —
//                 anything that changes the output). Preview, Details and a
//                 cancelled Recommit keep both: they don't change the output.
//                 A Commit made before acknowledgements existed has none, so
//                 its warnings still need review (the Commit time is kept).
//   commitFile  — { path, sha256, size, modified, at }: fingerprint of the saved
//                 INDD, taken right after Commit's own save. Re-checked on every
//                 refresh (size + modification time; content hash when they
//                 differ) and always by content hash before Export.
//   commitFileChanged — set when the INDD no longer matches: Needs Review, held
//                 back from Export until recommitted (the Commit time is kept).
//                 A Commit without commitFile (made before file checks) can't be
//                 verified and is held back the same way. Cleared with committedAt.
//   seenFile    — { path, sha256, size, modified }: the INDD version last read
//                 from disk (cache for the quick size + time check).
//   contrastFile — { sha256, size, modified, at, apca }: the saved INDD version
//                 Auto Text Color last measured (APCA), fingerprinted right after
//                 Generate / Image Extension saved it — kept in this store, not
//                 in the INDD (no circularity). apca:false = no APCA evaluation
//                 stored (Auto Text Color off) — nothing to validate.
//   contrastReview — { sha256, at }: "Reviewed manually" — the designer
//                 confirmed the contrast of exactly that INDD version at Commit.
//                 Never an APCA pass; void as soon as the file changes again.
// contrastState(): measured · reviewed · stale (changed after the APCA check) ·
//   unknown (no record: made before contrast tracking) · none. Commit needs an
//   explicit review for stale / unknown; Export only takes measured / reviewed / none.
// Flow: Not generated → Ready / Review → Committed → Exported.
// Checks happen on Generate, Preview and Commit. An INDD on disk with no
// record is "Unchecked" and is NOT treated as Ready.

let statuses = recall(STORE.statuses) || {};

function statusKey(inddPath) {
    return String(inddPath).toLowerCase();
}

function getStatus(inddPath) {
    return statuses[statusKey(inddPath)] || null;
}

function setStatus(inddPath, patch) {
    const key = statusKey(inddPath);
    // Regenerate, Image Extension, Hide / Show, a new warning, … clear
    // committedAt — never carry the old acknowledgement forward.
    if (patch && patch.committedAt === null && !("acknowledgedWarnings" in patch)) {
        patch = Object.assign({}, patch, { acknowledgedWarnings: null, acknowledgedAt: null, commitFile: null, commitFileChanged: null });
    }
    statuses[key] = Object.assign({}, statuses[key] || {}, patch, { updatedAt: new Date().toISOString() });
    remember(STORE.statuses, statuses);
}

// Bookkeeping from file checks (seenFile, commitFileChanged, a voided review):
// stored without touching updatedAt — that marks the last real status change.
function setStatusQuiet(inddPath, patch) {
    const key = statusKey(inddPath);
    statuses[key] = Object.assign({}, statuses[key] || {}, patch);
    remember(STORE.statuses, statuses);
}

// "ready" | "review" | "committed" | "exported" | "failed" | "unchecked" | "not-generated" | "no-asset"
function rowState(rec) {
    if (rec.status !== "matched") return "no-asset";
    const p = products.get(rec);
    if (!p) return "not-generated";
    const s = getStatus(p.inddPath);
    if (s && s.status === "failed") return "failed";
    if (!p.exists) return "not-generated";
    if (!s) return "unchecked";
    if (s.exportedAt) return "exported";
    if (s.committedAt) return "committed";
    return s.status === "review" ? "review" : "ready";
}

// Warnings Generate derives from its INPUTS (Capsule data, subject placement,
// photo resolution, a subject change after an extension): the INDD can't show
// them, so the page check behind Preview / Commit / Export can't find them
// again. They are kept with the product (inputWarnings) and added to every
// later check (render.exportFromIndds carriedWarnings, Extend, Hide / Show),
// so Generate, Preview, Commit and Export agree on the warning state.
const INPUT_WARNING = /Missing Detection Data|before the subject change|red subject frame|subject is bigger|part of the subject|busy image|covers the whole photo|resolution|\bppi\b/i;
function inputWarnings(s) {
    if (!s) return [];
    const list = Array.isArray(s.inputWarnings) ? s.inputWarnings.slice() : (s.warnings || []).filter((w) => INPUT_WARNING.test(w));
    // the subject status says Missing Detection Data → the warnings say it too
    const c = s.subject && s.subject.capsule;
    if (c && (c.status === "missing" || c.status === "stale") && !list.some((w) => /Missing Detection Data/.test(w)) && render && render.capsuleMissingWarning) {
        const w = String(render.capsuleMissingWarning({ capsule: c }) || "").replace(/^WARNING /, "");
        if (w) list.push(w);
    }
    return list;
}
function withInputWarnings(checkWarnings, s) {
    const out = (checkWarnings || []).slice();
    for (const w of inputWarnings(s)) if (out.indexOf(w) === -1) out.push(w);
    return out;
}

// PURE. The product's current warnings split into those acknowledged at its
// Commit (same text, still committed) and those still open.
function reviewSplit(s) {
    const warnings = (s && s.warnings) || [];
    const ack = s && (s.committedAt || s.exportedAt) && Array.isArray(s.acknowledgedWarnings) ? s.acknowledgedWarnings : [];
    return { acknowledged: warnings.filter((w) => ack.indexOf(w) !== -1), open: warnings.filter((w) => ack.indexOf(w) === -1) };
}

// What the product list shows (rowState + acknowledgement):
//   committed / exported            — no warnings
//   committed-ack / exported-ack    — every warning acknowledged at Commit (green + grey notices)
//   committed-review / exported-review — a warning nobody acknowledged: shown
//       as Needs Review (amber) with the earlier Commit as a grey history line,
//       and held back from Export until recommitted
function displayState(state, s) {
    if (state === "ready" && contrastState(s) === "stale") return "review"; // old APCA scores: not Ready
    if (state !== "committed" && state !== "exported") return state;
    if (commitFileIssue(s) || contrastNeedsReview(s)) return state + "-review";
    const { acknowledged, open } = reviewSplit(s);
    return open.length ? state + "-review" : acknowledged.length ? state + "-ack" : state;
}

// Why a Commit can't be trusted as is: "changed" (the INDD changed after
// Commit), "unreadable" (it can't be read now), "unverified" (no fingerprint:
// committed before file checks) — "" when its file record is fine.
function commitFileIssue(s) {
    if (!s || !(s.committedAt || s.exportedAt)) return "";
    if (s.commitFileChanged) return "changed";
    if (!s.commitFile || !s.commitFile.sha256) return "unverified";
    if (fileIssues.has(String(s.commitFile.path || "").toLowerCase())) return "unreadable";
    if (s.seenFile && s.seenFile.sha256 && s.seenFile.sha256 !== s.commitFile.sha256) return "changed";
    return "";
}

// PURE. Is the stored APCA result valid for the INDD version on disk (seenFile)?
//   "measured" — Auto Text Color measured exactly this version
//   "reviewed" — the designer reviewed exactly this version by hand (not an APCA pass)
//   "stale"    — APCA results exist, but the file changed after they were measured
//   "unknown"  — no record of which version was measured (made before contrast tracking)
//   "none"     — no APCA evaluation stored (Auto Text Color off): nothing to validate
function contrastState(s) {
    if (!s) return "unknown";
    const cur = s.seenFile && s.seenFile.sha256;
    const cf = s.contrastFile;
    if (cf && cf.apca === false) return "none";
    if (cf && cur && cf.sha256 === cur) return "measured";
    if (s.contrastReview && cur && s.contrastReview.sha256 === cur) return "reviewed";
    return cf ? "stale" : "unknown";
}
function contrastNeedsReview(s) {
    const c = contrastState(s);
    return c === "stale" || c === "unknown";
}

// PURE. The contrast line of a product: stale (amber) or reviewed by hand (grey).
function contrastLine(s) {
    const c = contrastState(s);
    if (c === "stale") return ["detail-warning", "⚠ Contrast not re-measured — the .indd changed after the last APCA check"];
    if (c === "reviewed") return ["detail-muted", `Contrast reviewed manually ${shortTime(s.contrastReview.at)} (not an APCA measurement)`];
    return null;
}

// ---------- committed file integrity ----------

// PURE. SHA-256 of bytes (Uint8Array) → hex. Plain JS (no Web Crypto in UXP).
const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
function sha256Hex(bytes) {
    const n = bytes.length, total = ((n + 9 + 63) >> 6) << 6;
    const m = new Uint8Array(total);
    m.set(bytes); m[n] = 0x80;
    const dv = new DataView(m.buffer);
    dv.setUint32(total - 8, Math.floor(n / 0x20000000)); dv.setUint32(total - 4, (n * 8) >>> 0);
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const W = new Uint32Array(64);
    for (let off = 0; off < total; off += 64) {
        for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
        for (let i = 16; i < 64; i++) {
            const a = W[i - 15], b = W[i - 2];
            const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
            const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
            W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
        }
        let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const t1 = (h + S1 + ((e & f) ^ (~e & g)) + SHA256_K[i] + W[i]) | 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
            h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
        }
        H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    return Array.from(H, (x) => x.toString(16).padStart(8, "0")).join("");
}

// The INDD's fingerprint now: { path, size, modified, sha256? } — null when it
// is missing or can't be read. withHash: read the whole file and hash it.
async function inddFingerprint(path, withHash) {
    try {
        const entry = await fs.getEntryWithUrl("file:" + path);
        const meta = await entry.getMetadata();
        const out = { path, size: Number(meta.size) || 0, modified: meta.dateModified ? new Date(meta.dateModified).getTime() : 0 };
        if (withHash) out.sha256 = sha256Hex(new Uint8Array(await entry.read({ format: uxp.storage.formats.binary })));
        return out;
    } catch (e) {
        return null;
    }
}

// Committed INDDs that can't be read right now (kept in memory only: may be temporary).
const fileIssues = new Set();

// Records what an INDD looks like on disk now (fp from inddFingerprint with
// hash): a committed product whose INDD no longer matches its Commit gets
// commitFileChanged; a manual contrast review of an older version is voided.
// Quiet (updatedAt unchanged). Returns true when the product's state changed.
function observeFile(inddPath, fp) {
    const s = getStatus(inddPath) || {};
    const patch = {};
    if (!s.seenFile || s.seenFile.sha256 !== fp.sha256 || s.seenFile.size !== fp.size || s.seenFile.modified !== fp.modified) patch.seenFile = fp;
    if ((s.committedAt || s.exportedAt) && s.commitFile && s.commitFile.sha256 && fp.sha256 !== s.commitFile.sha256 && !s.commitFileChanged) patch.commitFileChanged = new Date().toISOString();
    if (s.contrastReview && s.contrastReview.sha256 !== fp.sha256) patch.contrastReview = null; // the file changed again
    if (!Object.keys(patch).length) return false;
    const before = contrastState(s) + "|" + commitFileIssue(s);
    setStatusQuiet(inddPath, patch);
    const after = getStatus(inddPath);
    return before !== contrastState(after) + "|" + commitFileIssue(after);
}

// Re-checks products' INDDs on disk: committed ones against their Commit
// fingerprint, measured / reviewed ones against their contrast record.
// Quick (size + modification time vs the last version seen) unless they
// differ or fullHash (Export): then the content hash decides. Reads only —
// never writes the INDD. Returns how many products changed state.
async function checkCommitFiles(recs, fullHash) {
    let changed = 0;
    for (const rec of recs) {
        const p = products.get(rec);
        const s = p && getStatus(p.inddPath);
        if (!s) continue;
        const committed = !!((s.committedAt || s.exportedAt) && s.commitFile && s.commitFile.sha256 && !s.commitFileChanged);
        const tracked = committed || !!(s.contrastFile && s.contrastFile.apca) || !!s.contrastReview;
        if (!tracked) continue;
        const key = String(p.inddPath).toLowerCase();
        const was = fileIssues.has(key);
        const quick = fullHash ? null : await inddFingerprint(p.inddPath, false);
        if (quick && s.seenFile && quick.size === s.seenFile.size && quick.modified === s.seenFile.modified) {
            fileIssues.delete(key);
            if (was) changed++;
            continue;
        }
        const now = await inddFingerprint(p.inddPath, true);
        if (!now) { if (committed) { fileIssues.add(key); if (!was) changed++; } continue; }
        fileIssues.delete(key);
        if (was) changed++;
        if (observeFile(p.inddPath, now)) changed++;
    }
    return changed;
}

// After Generate / Image Extension saved an INDD: fingerprint the final file
// as the version its contrast was measured on (apca: Auto Text Color ran).
// measured=false (e.g. an extension applied without Auto Text Color): only the
// version on disk is recorded — older APCA results then count as stale.
async function recordContrastFile(inddPath, measured, apca) {
    const fp = await inddFingerprint(inddPath, true);
    if (!fp) return;
    const s = getStatus(inddPath) || {};
    const patch = { seenFile: fp };
    if (measured) { patch.contrastFile = Object.assign({}, fp, { at: new Date().toISOString(), apca: !!apca }); patch.contrastReview = null; }
    else if (s.contrastReview && s.contrastReview.sha256 !== fp.sha256) patch.contrastReview = null;
    setStatusQuiet(inddPath, patch);
}


// ---------- restore ----------

async function restoreSelections() {
    excelEntry = await entryFor(recall(STORE.excel));
    if (excelEntry) el.excelPath.textContent = excelEntry.name;
    photosEntry = await entryFor(recall(STORE.photos));
    if (photosEntry) el.photosPath.textContent = photosEntry.nativePath;
    outputEntry = await entryFor(recall(STORE.output));
    await restorePalette();
    const paths = recall(STORE.templates) || [];
    templatePaths = [];
    // One template set; older versions may have stored several — keep the last.
    for (const p of paths.slice(-1)) if (await entryFor(p)) templatePaths.push(p);
    showContext();
    showPlacementMode();
    await loadCapsule();
    refreshCapsuleSummary();
    updateButtons();
}

// ---------- context line (template set + output) and buttons ----------

function templateTypeOf(path) {
    try { return render ? render.typeOfTemplate(path) : null; } catch (e) { return null; }
}

function showContext() {
    if (templatePaths.length) {
        const t = templateTypeOf(templatePaths[0]);
        const label = t && render ? render.typeFolder(t) : "?";
        el.templateList.textContent = `${label} (${templatePaths[0].split("/").pop()})`;
    } else {
        el.templateList.textContent = "None yet — open the client template and prepare it";
    }
    if (outputEntry) {
        // The folder the user picked (step 1); JPGs go to output/<type>/ in it.
        el.outputPath.textContent = outputEntry.nativePath;
    } else {
        el.outputPath.textContent = "No folder selected";
    }
}

function hasMatchedRows() {
    return manifestRows.some((r) => r.status === "matched");
}

function readyRows() {
    return manifestRows.filter((r) => rowState(r) === "ready");
}

function committedRows() {
    return manifestRows.filter((r) => rowState(r) === "committed");
}

// Committed products Export may take: none with a warning nobody acknowledged.
function exportableRows() {
    return committedRows().filter((r) => displayState("committed", getStatus(products.get(r).inddPath)) !== "committed-review");
}

function updateButtons() {
    if (el.btnCheckPlacement) el.btnCheckPlacement.disabled = busy || !templatePaths.length;
    if (el.btnAddFrames) {
        const noFrames = busy || !templatePaths.length || placementMode() !== "frames";
        el.btnAddFrames.disabled = noFrames;
        el.btnResetFrames.disabled = noFrames;
        el.btnSaveFrames.disabled = noFrames;
    }
    el.btnMatch.disabled = busy || !(excelEntry && photosEntry);
    el.btnGenerate.disabled = busy || !(hasMatchedRows() && outputEntry && templatePaths.length);
    el.btnCommitAll.disabled = busy || readyRows().length === 0;
    el.btnExtendAll.disabled = busy || !outputEntry || extendableRows().length === 0;
    el.btnExport.disabled = busy || !outputEntry || exportableRows().length === 0;
    el.btnDmPrepare.disabled = busy || !excelEntry;
    if (el.btnCapsuleImport) el.btnCapsuleImport.disabled = busy || !outputEntry;
    if (el.btnCapsulePaste) el.btnCapsulePaste.disabled = busy;
    if (el.btnCapsuleWorkflow) setControlDisabled(el.btnCapsuleWorkflow, busy || !outputEntry);
    if (el.btnCapsulePasteImport) updatePasteState(true);
}

function setBusy(on) {
    busy = on;
    if (!on) hideProgress();
    updateButtons();
    renderTable();
}

function setTemplate(path) {
    templatePaths = [path];
    remember(STORE.templates, templatePaths);
    showContext();
    // New template set: the step 3 hint starts over.
    if (el.framesSummary) el.framesSummary.textContent = "";
    showPlacementMode();
}

function showFontBanner(message) {
    el.fontBanner.textContent = "⚠ " + message;
    el.fontBanner.classList.remove("banner-hidden");
}

// require("indesign").app can still be undefined right after the panel
// shows (the bridge is mid-attach). Polls until it's there, so the first real
// call (font check, Prepare, Generate) doesn't fail on a missing app.
const NOT_READY = "InDesign isn't responding to the plugin. Close any open InDesign " +
    "dialog, then close and reopen this panel (Window menu) and try again.";

// "Error: Error: …" otherwise — String(e) already starts with "Error:".
function errorText(e) {
    return "Error: " + String((e && e.message) || e).replace(/^Error:\s*/, "");
}

async function waitForInDesign(timeoutMs = 10000) {
    for (let waited = 0; waited <= timeoutMs; waited += 100) {
        try {
            if (require("indesign").app) return true;
        } catch (e) {}
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
}

// ---------- progress + messages ----------
//
// Two places, each next to its action:
//   generate — below the product table (Generate All, Regenerate):
//              "Generating 6 / 10 — Product"
//   export   — step 4 (Export All Ready, row Preview / Commit):
//              "Exporting 23 / 87 — Product" / "Previewing 1 / 1 — Product"
// The progress shows only while a run is going; afterwards a short result
// replaces it. No idle text.

const channels = {
    generate: { box: el.genProgress, fill: el.genProgressFill, label: el.genProgressLabel, message: el.genMessage },
    export: { box: el.progress, fill: el.progressFill, label: el.progressLabel, message: el.exportMessage },
};

// A meaningful success / warning / error only; "" hides it.
function setMessage(text, channel) {
    const node = (channel || channels.export).message;
    node.textContent = text || "";
    if (text) node.classList.add("has-message");
    else node.classList.remove("has-message");
}

function startProgress(channel, verb, label) {
    setMessage("", channel);
    channel.verb = verb;
    channel.box.classList.remove("progress-hidden");
    channel.fill.style.width = "0%";
    channel.label.textContent = label;
}

// Progress callback for render.js: "<verb> 6 / 10 — Product".
function progressTo(channel) {
    return (done, total, message) => {
        const pct = total ? Math.round((done / total) * 100) : 0;
        channel.fill.style.width = pct + "%";
        const product = String(message || "").split(" — ")[0];
        channel.label.textContent = `${channel.verb} ${done} / ${total} — ${product}`;
    };
}

function hideProgress() {
    for (const ch of Object.values(channels)) ch.box.classList.add("progress-hidden");
}

// Short result: one headline line, then at most a few problems (the log
// files have the rest).
function summarize(headline, result, channel, extraLine) {
    const lines = [headline];
    if (extraLine) lines.push(extraLine);
    // generation_log.csv problems / archiving (runGenerate → recordGenerationRun)
    const rec = result && result.logRecord;
    if (rec && rec.error) lines.push("⚠ " + rec.error);
    else if (rec && rec.archived) lines.push(`Log: the earlier generation_log.csv rows (${rec.reason}) were moved to logs/${rec.archived}`);
    const failures = (result && result.failures) || [];
    for (const f of failures.slice(0, 5)) lines.push(`✗ ${f.headline} — ${f.message}`);
    if (failures.length > 5) lines.push(`…and ${failures.length - 5} more — see the log.`);
    setMessage(lines.join("\n"), channel);
}

// ---------- modal dialog (⋯ More menu, confirmations) ----------
//
// UXP panels have no reliable dropdown menus or window.confirm(), so both use
// one <dialog>. Resolves with the clicked button's value, or null (Cancel /
// Esc) — but only once the modal has FULLY closed: UXP refuses to open a
// second modal while the first is still closing, which is why ⋯ → Regenerate
// (whose confirmation is a second dialog) used to do nothing.
// The UXP modal window does not grow with its content, and InDesign keeps the
// window size of a <dialog> element from its first showing — reusing one
// element made later, longer dialogs clip their text and hide their buttons.
// So every dialog is a FRESH copy of the #action-dialog template, sized
// explicitly (element style + uxpShowModal size) from a conservative
// estimate (≈ 46 characters per 18 px line, 34 px per button, 96 px for an
// input box), and removed after it closes. The text wraps to the window's
// real width, and the body scrolls if the estimate is ever short.
const DIALOG_WIDTH = 440;
const PRODUCT_DIALOG_WIDTH = 460;

// Window height of the Product settings dialog (original plugin proportions;
// collapsed groups — the body scrolls when one is opened, the footer stays).
function productDialogSize(entries) {
    const lines = (s, per) => Math.max(1, Math.ceil(String(s || "").length / per));
    let h = 44;
    for (const e of entries || []) {
        if (e.pdHeader) h += lines(e.pdHeader.title, 52) * 18 + 6;
        else if (e.pdSummary) h += e.pdSummary.rows.length * 19 + e.pdSummary.alerts.length * 18 + 4;
        else if (e.pdPrimary) h += 40;
        else if (e.pdSection) h += 18 + lines(e.pdSection.desc, 64) * 17 + (e.pdSection.action ? 38 : 0) + (e.pdSection.note ? 16 : 0) + (e.pdSection.more ? (e.pdSection.more.open ? 26 + e.pdSection.more.items.length * 34 : 24) : 0);
        else if (e.pdFooter) h += 50;
    }
    return { width: PRODUCT_DIALOG_WIDTH, height: Math.max(240, Math.min(700, h)) };
}

function dialogSize(message, buttonCount, hasInput, entries) {
    const lines = String(message || "").split("\n")
        .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 46)), 0);
    // Product-actions entries: headings, status lines, prompt box, details toggle;
    // compact entries (section, row, more, footer — collapsed groups count
    // closed: the body scrolls when one is opened).
    let extra = 0, plainButtons = buttonCount;
    for (const e of entries || []) {
        if (e.header) { extra += 24; plainButtons--; }
        else if (e.status) { extra += e.status.length * 18 + 6; plainButtons--; }
        else if (e.prompt) { extra += 70; plainButtons--; }
        else if (e.details) { extra += 34; plainButtons--; }
        else if (e.section) { extra += 26; plainButtons--; }
        else if (e.row) { extra += 32; plainButtons--; }
        else if (e.more) { extra += 22; plainButtons--; }
        else if (e.footer) { extra += 34; plainButtons -= 2; } // + the close button, which sits in the footer
    }
    const height = (message ? 70 + lines * 18 : 60) + plainButtons * 34 + extra + (hasInput ? 96 : 0);
    return { width: DIALOG_WIDTH, height: Math.min(780, height) };
}

// options.input: { label, placeholder } — adds an optional multi-line text
// box; the promise then resolves with { value, text } instead of the value.
function showDialog(title, message, buttons, options) {
    const input = options && options.input;
    const dlg = el.dialog.cloneNode(true);
    dlg.removeAttribute("id");
    document.body.appendChild(dlg);
    const native = typeof dlg.uxpShowModal === "function";
    const titleNode = dlg.querySelector(".dialog-title");
    // UXP shows the title in the window's title bar; don't repeat it.
    titleNode.textContent = native ? "" : title;
    titleNode.style.display = native ? "none" : "";
    dlg.querySelector(".dialog-message").textContent = message || "";
    dlg.querySelector(".dialog-message").style.display = message ? "" : "none";
    let textBox = null;
    const inputBox = dlg.querySelector(".dialog-input");
    if (input) {
        dlg.querySelector(".dialog-input-label").textContent = input.label || "";
        textBox = dlg.querySelector(".dialog-input-text");
        textBox.setAttribute("placeholder", input.placeholder || "");
        inputBox.style.display = "";
    } else {
        inputBox.style.display = "none";
    }
    const buttonBox = dlg.querySelector(".dialog-buttons");
    buttonBox.innerHTML = "";
    const product = !!(options && options.variant === "product");
    const size = product ? productDialogSize(buttons) : dialogSize(message, buttons.length + 1, !!input, buttons);
    dlg.style.width = size.width + "px";
    dlg.style.height = size.height + "px";
    return new Promise((resolve) => {
        let chosen = null;
        let text = "";
        let settled = false;
        const settle = () => {
            if (settled) return;
            settled = true;
            setTimeout(() => {
                try { dlg.remove(); } catch (e) {}
                resolve(input || (options && options.withText) ? { value: chosen, text } : chosen);
            }, 100);
        };
        let inlineBox = null; // an inline prompt box (Product actions)
        const closeLabel = (options && options.closeLabel) || "Cancel";
        // One button (full-width in the plain list, compact in rows / groups).
        //   b.cw: runs a Creative Workflow (may use credits) → marked + tooltip
        //   b.primary: the section's main action (filled)
        const makeButton = (b, compact) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = b.label;
            const cls = [];
            if (b.danger) cls.push("danger");
            if (compact) cls.push("dialog-compact");
            if (b.primary) cls.push("dialog-primary");
            if (b.cw) cls.push("dialog-cw");
            if (cls.length) btn.className = cls.join(" ");
            if (b.title || b.cw) btn.setAttribute("title", b.title || "Runs a Creative Workflow — may use credits");
            btn.addEventListener("click", () => {
                chosen = b.value;
                if (textBox) text = String(textBox.value || "").trim();
                if (inlineBox) text = String(inlineBox.value || "").trim();
                try { dlg.close(b.value || "cancel"); } catch (e) { settle(); }
            });
            if (!b.cw) return btn;
            const wrap = document.createElement("div"); // button + "Creative Workflow · credits" tag
            wrap.className = "dialog-cw-wrap";
            const tag = document.createElement("span");
            tag.className = "dialog-cw-tag";
            tag.textContent = "Creative Workflow · uses credits";
            wrap.appendChild(btn);
            wrap.appendChild(tag);
            return wrap;
        };
        const detailsToggle = (textValue, into) => { // collapsed details; toggling doesn't close the dialog
            const box = document.createElement("div");
            box.className = "dialog-details";
            box.textContent = textValue;
            box.style.display = "none";
            const toggle = document.createElement("button");
            toggle.type = "button";
            toggle.className = "dialog-details-toggle";
            toggle.textContent = "View details ▸";
            toggle.addEventListener("click", () => {
                const open = box.style.display === "none";
                box.style.display = open ? "" : "none";
                toggle.textContent = open ? "Hide details ▾" : "View details ▸";
            });
            into.appendChild(toggle);
            return box;
        };
        const footerClose = (buttons || []).some((b) => b && b.footer);
        if (product) renderProduct(); else
        for (const b of buttons.concat(footerClose ? [] : [{ label: closeLabel, value: null }])) {
            if (b.section) { // compact section heading with an optional note on the right
                const h = document.createElement("div");
                h.className = "dialog-section";
                const name = document.createElement("span");
                name.className = "dialog-section-name";
                name.textContent = b.section;
                h.appendChild(name);
                if (b.note) {
                    const note = document.createElement("span");
                    note.className = "dialog-section-note " + (b.noteClass || "");
                    note.textContent = b.note;
                    h.appendChild(note);
                }
                buttonBox.appendChild(h);
                continue;
            }
            if (b.row) { // compact buttons side by side (wrap on narrow windows)
                const row = document.createElement("div");
                row.className = "dialog-row";
                for (const x of b.row) row.appendChild(makeButton(x, true));
                buttonBox.appendChild(row);
                continue;
            }
            if (b.more) { // collapsed group of compact buttons ("Advanced ▸", "More ▸")
                const box = document.createElement("div");
                box.className = "dialog-row dialog-more-body";
                box.style.display = b.more.open ? "" : "none";
                for (const x of b.more.items) box.appendChild(makeButton(x, true));
                const toggle = document.createElement("button");
                toggle.type = "button";
                toggle.className = "dialog-details-toggle dialog-more-toggle";
                const label = () => `${b.more.label} ${box.style.display === "none" ? "▸" : "▾"}` + (b.more.hint ? ` · ${b.more.hint}` : "");
                toggle.textContent = label();
                toggle.addEventListener("click", () => { box.style.display = box.style.display === "none" ? "" : "none"; toggle.textContent = label(); });
                buttonBox.appendChild(toggle);
                buttonBox.appendChild(box);
                continue;
            }
            if (b.footer) { // footer: links on the left, details toggle + Close on the right
                const foot = document.createElement("div");
                foot.className = "dialog-footer";
                for (const x of b.footer) {
                    const link = makeButton(x, true);
                    link.classList.add("dialog-link");
                    foot.appendChild(link);
                }
                const spacer = document.createElement("span");
                spacer.className = "dialog-footer-spacer";
                foot.appendChild(spacer);
                const details = b.details ? detailsToggle(b.details, foot) : null;
                const close = makeButton({ label: closeLabel, value: null }, true);
                close.classList.add("dialog-link");
                foot.appendChild(close);
                buttonBox.appendChild(foot);
                if (details) buttonBox.appendChild(details);
                continue;
            }
            if (b.header) { // a small group heading, not a button (⋯ More actions)
                const h = document.createElement("div");
                h.className = "dialog-group";
                h.textContent = b.header;
                buttonBox.appendChild(h);
                continue;
            }
            if (b.status) { // short "Subject ✓ Detected" style lines
                for (const [cls, text] of b.status) {
                    const line = document.createElement("div");
                    line.className = "dialog-status " + (cls || "");
                    line.textContent = text;
                    buttonBox.appendChild(line);
                }
                continue;
            }
            if (b.prompt) { // optional text box inside the button list
                const lab = document.createElement("div");
                lab.className = "dialog-input-label";
                lab.textContent = b.prompt.label || "";
                inlineBox = document.createElement("textarea");
                inlineBox.className = "dialog-input-text";
                inlineBox.setAttribute("rows", "2");
                inlineBox.setAttribute("maxlength", "1024");
                inlineBox.setAttribute("placeholder", b.prompt.placeholder || "");
                buttonBox.appendChild(lab);
                buttonBox.appendChild(inlineBox);
                continue;
            }
            if (b.details) { // collapsed by default; toggling doesn't close the dialog
                buttonBox.appendChild(detailsToggle(b.details, buttonBox));
                continue;
            }
            buttonBox.appendChild(makeButton(b, false));
        }
        // Product settings (variant "product"): scrolling body + fixed footer, in
        // the original plugin's look — native buttons, small grey group headings,
        // amber warnings, no decorative icons (status glyphs are text).
        function renderProduct() {
            dlg.classList.add("pd");
            const form = dlg.querySelector(".dialog-body");
            for (const n of [titleNode, dlg.querySelector(".dialog-message"), inputBox, buttonBox]) n.style.display = "none";
            const act = (b) => { chosen = b.value; try { dlg.close(b.value || "cancel"); } catch (e) { settle(); } };
            const mk = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
            const credit = "Runs a Creative Workflow — may use credits";
            const nb = (b, cls) => {
                const n = mk("button", cls || "", b.label);
                n.setAttribute("type", "button");
                if (b.cw || b.title) n.setAttribute("title", b.title || credit);
                n.addEventListener("click", () => act(b));
                return n;
            };
            const toggle = (label, box, open) => {
                const t = mk("button", "pd-toggle");
                t.setAttribute("type", "button");
                const set = (o) => { box.style.display = o ? "" : "none"; t.textContent = `${label} ${o ? "▾" : "▸"}`; };
                set(!!open);
                t.addEventListener("click", () => set(box.style.display === "none"));
                return t;
            };
            const GLYPH = { ok: ["✓", "detail-ok"], warn: ["⚠", "detail-warning"], error: ["✗", "detail-error"], info: ["·", "detail-muted"] };
            const scroll = mk("div", "pd-scroll"), foot = mk("div", "pd-footer");
            let detailsBox = null;
            for (const e of buttons) {
                if (e.pdHeader) {
                    scroll.appendChild(mk("div", "pd-title", e.pdHeader.title));
                } else if (e.pdSummary) {
                    for (const r of e.pdSummary.rows) {
                        const g = GLYPH[r.icon] || GLYPH.info;
                        const row = mk("div", "pd-row");
                        row.appendChild(mk("span", "pd-glyph " + g[1], g[0]));
                        row.appendChild(mk("span", "pd-label", r.label));
                        if (r.meta) row.appendChild(mk("span", "pd-meta", r.meta));
                        scroll.appendChild(row);
                    }
                    for (const [cls, txt] of e.pdSummary.alerts) scroll.appendChild(mk("div", "pd-alert " + (cls || "detail-warning"), txt)); // Review warnings / errors: always visible
                } else if (e.pdPrimary) {
                    const row = mk("div", "pd-actions");
                    for (const b of e.pdPrimary) row.appendChild(nb(b));
                    scroll.appendChild(row);
                } else if (e.pdSection) {
                    const s = e.pdSection;
                    const sec = mk("div", "pd-section");
                    sec.appendChild(mk("div", "pd-heading", s.title));
                    sec.appendChild(mk("div", "pd-desc" + (s.descClass === "warn" ? " detail-warning" : ""), s.desc));
                    if (s.action) {
                        const row = mk("div", "pd-actions");
                        row.appendChild(nb(s.action));
                        sec.appendChild(row);
                    }
                    if (s.note) sec.appendChild(mk("div", "pd-hint", s.note));
                    if (s.more && s.more.items.length) {
                        const box = mk("div", "pd-more");
                        for (const it of s.more.items) {
                            const row = mk("div", "pd-more-row");
                            if (it.group) {
                                row.appendChild(mk("span", "pd-group-label", it.group + ":"));
                                for (const x2 of it.items) row.appendChild(nb(x2));
                            } else {
                                row.appendChild(nb(it));
                                if (it.cw) row.appendChild(mk("span", "pd-credits", "Creative Workflow · uses credits"));
                            }
                            box.appendChild(row);
                        }
                        sec.appendChild(toggle(s.more.label, box, s.more.open));
                        sec.appendChild(box);
                    }
                    scroll.appendChild(sec);
                } else if (e.pdFooter) {
                    for (const l of e.pdFooter.links) foot.appendChild(nb(l));
                    if (e.pdFooter.details) {
                        // one element per line: UXP doesn't wrap long lines of "pre-line" text (it clips them)
                        detailsBox = mk("div", "pd-details");
                        for (const line of String(e.pdFooter.details).split("\n")) detailsBox.appendChild(mk("div", "pd-details-line", line));
                        foot.appendChild(toggle("Details", detailsBox, !!e.pdFooter.detailsOpen));
                    }
                    foot.appendChild(mk("span", "pd-spacer"));
                    foot.appendChild(nb({ label: closeLabel, value: null }));
                }
            }
            if (detailsBox) scroll.appendChild(detailsBox);
            form.appendChild(scroll);
            form.appendChild(foot);
        }
        dlg.addEventListener("close", settle, { once: true });
        try {
            if (native) dlg.uxpShowModal({ title: (options && options.windowTitle) || title, resize: "both", size }).then(settle, settle);
            else dlg.showModal();
        } catch (e) {
            settle();
        }
    });
}

// ---------- step 3: Subject Placement handlers ----------

if (el.advancedToggle) {
    setAdvanced(false);
    el.advancedToggle.addEventListener("click", () => setAdvanced(!advancedOpen));
}
if (el.btnCheckPlacement) el.btnCheckPlacement.addEventListener("click", async () => { await checkPlacementWithWorkflow(null, null); refreshPlacementStatus(); });
if (el.btnUpdatePlan) el.btnUpdatePlan.addEventListener("click", () => updatePlacementPlan());
showWorkflowBadge();

if (el.btnPlacementSource) {
    showPlacementSource();
    el.btnPlacementSource.addEventListener("click", () => {
        if (busy) return;
        remember(STORE.placementSource, placementSource() === "workflow" ? "local" : "workflow");
        showPlacementSource();
        refreshPlacementStatus();
    });
}

if (el.modeAuto) {
    el.modeAuto.addEventListener("click", () => setPlacementMode("auto"));
    el.modeFrames.addEventListener("click", () => setPlacementMode("frames"));
    el.btnAddFrames.addEventListener("click", () => addFrames(false));
    el.btnSaveFrames.addEventListener("click", saveFrames);
    el.btnResetFrames.addEventListener("click", async () => {
        const go = await showDialog("Reset Frames?",
            "Every layout gets a new default red frame — frames you moved or resized are replaced.",
            [{ label: "Reset Frames", value: "go", danger: true }]);
        if (go === "go") await addFrames(true);
    });
}

// Draws default red subject frames in the Template Set (keeps existing ones
// unless reset), opens the template in front so they can be adjusted.
async function addFrames(reset) {
    if (!render || !templatePaths.length) return;
    setBusy(true);
    el.framesSummary.textContent = reset ? "Replacing the red frames…" : "Adding red frames to the template…";
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        const r = await render.addDefaultSubjectFrames(templatePaths[0], { reset });
        const added = r.pages.filter((p) => p.action !== "kept").length;
        const kept = r.pages.length - added;
        const lines = [
            added ? `✓ ${added} red frame${added === 1 ? "" : "s"} ${reset ? "replaced" : "added"} in ${r.name}` : `✓ Every layout of ${r.name} already has a red frame`,
        ];
        if (kept && added) lines.push(`${kept} layout${kept === 1 ? "" : "s"} kept ${kept === 1 ? "its" : "their"} frame`);
        const onParent = r.pages.filter((p) => p.onParent).length;
        if (onParent) lines.push(`⚠ ${onParent} frame${onParent === 1 ? " is" : "s are"} on a parent (master) page — change ${onParent === 1 ? "it" : "them"} there`);
        lines.push("Move or resize them in InDesign, then Save Frame Changes.");
        if (r.hadEdits) lines.push("The template had other unsaved changes, so it wasn't saved — check it, then click Save Frame Changes.");
        else if (!r.saved) lines.push("⚠ The template couldn't be saved — press Cmd+S in InDesign.");
        el.framesSummary.textContent = lines.join("\n");
    } catch (e) {
        el.framesSummary.textContent = errorText(e);
    } finally {
        setBusy(false);
    }
    forgetTemplateGeometry();
    refreshPlacementStatus();
}

// "Save Frame Changes": saves the open template so the next Generate /
// Regenerate uses the moved red frames (Generate reads the template from disk).
async function saveFrames() {
    if (!render || !templatePaths.length) return;
    setBusy(true);
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        const r = await render.saveTemplate(templatePaths[0]);
        const name = templatePaths[0].split("/").pop();
        el.framesSummary.textContent = !r.open
            ? `${name} isn't open in InDesign — nothing to save. Click Add Default Frames to open it with its red frames.`
            : r.saved ? "✓ Frame changes saved." : "✓ The red frames are up to date.";
        if (r.open) framesJustSaved = true;
    } catch (e) {
        el.framesSummary.textContent = "Couldn't save the template: " + errorText(e) + " — press Cmd+S in InDesign.";
    } finally {
        setBusy(false);
        pollTemplateFrames();
    }
    forgetTemplateGeometry();
    await refreshPlacementStatus(); // subject detection untouched; only plans of changed layouts become outdated
}

// Every second (Custom Subject Frames only): warn while the template has
// unsaved changes, so moved frames aren't forgotten.
function pollTemplateFrames() {
    if (!el.framesUnsaved || !render || typeof render.templateState !== "function") return;
    let unsaved = false;
    if (!busy && placementMode() === "frames" && templatePaths.length) {
        try { unsaved = render.templateState(templatePaths[0]).modified; } catch (e) {}
    }
    setClass(el.framesUnsaved, "hidden", !unsaved);
    setClass(el.btnSaveFrames, "btn-attention", unsaved);
}

setInterval(pollTemplateFrames, 1000);

// ---------- step 3: subject detection (Capsule data) ----------
//
// The subject box comes from the stored Capsule data (capsule.js,
// <output>/capsule_subjects.json): Detect with Adobe Workflow, pasted or
// imported Capsule JSON, plus the designer's adjustments (Capsule Editor).
// The SAME placement runs on it (Auto Placement or Custom Subject Frames above).

let capsuleStore = null; // capsule.js store of the output folder, or null

async function loadCapsule() {
    capsuleStore = null;
    if (!capsuleMod || !outputEntry) return null;
    try { capsuleStore = await capsuleMod.loadCapsuleStore(outputEntry.nativePath); } catch (e) { capsuleStore = null; }
    return capsuleStore;
}

function capsuleEntryFor(rec) {
    return capsuleStore && rec && rec.imagePath ? capsuleStore.items[capsuleMod.storeKey(rec.imagePath)] || null : null;
}

function matchedPhotos() {
    return manifestRows.filter((r) => r.status === "matched" && r.imagePath).map((r) => r.imagePath);
}

// "A6 Avant/car_01.jpg" — enough to tell photos apart in a list.
function photoLabel(path) {
    return String(path || "").split("/").slice(-2).join("/");
}

// Step 3 run messages (detection, import, paste, Check Placement): the first line is
// shown under the Detect button; the whole text (one line per photo) is in the
// collapsed detection details.
function setCapsuleMessage(text) {
    if (!el.capsuleMessage) return;
    el.capsuleMessage.textContent = text || "";
    setClass(el.capsuleMessage, "has-message", !!text);
    if (el.capsuleHeadline) {
        const lines = String(text || "").split("\n").filter((l) => l.trim());
        el.capsuleHeadline.textContent = lines.length ? lines[0] + (lines.length > 1 ? `  (+${lines.length - 1} more — see details)` : "") : "";
        setClass(el.capsuleHeadline, "sp-warn", /⚠|✗|failed|could not|couldn't/i.test(lines.join(" ")));
    }
    showDetailsToggle();
}

// "View detection details (N)": one line per matched photo + the last run's full message.
let detailsOpen = false; // tracked here: UXP may report a class change late
let detailsCount = 0;
function setDetails(open) {
    if (!el.detailsBody) return;
    detailsOpen = !!open;
    setClass(el.detailsBody, "hidden", !open);
    if (el.detailsChevron) el.detailsChevron.textContent = open ? "▾" : "▸";
}
function showDetailsToggle() {
    if (!el.detailsToggle) return;
    const hasRun = !!(el.capsuleMessage && el.capsuleMessage.textContent);
    setClass(el.detailsToggle, "hidden", !detailsCount && !hasRun);
    if (el.detailsLabel) el.detailsLabel.textContent = detailsCount ? `View detection details (${detailsCount})` : "View details";
    if (!detailsCount && !hasRun) setDetails(false);
}

// Capsule status of every matched photo: Map(storeKey → "auto"|"manual"|"missing"|"stale").
async function capsuleStatuses(rows) {
    const out = new Map();
    for (const rec of rows || []) {
        if (rec.status !== "matched" || !rec.imagePath) continue;
        const key = capsuleMod.storeKey(rec.imagePath);
        if (out.has(key)) continue;
        const entry = capsuleEntryFor(rec);
        const fp = entry ? await capsuleMod.photoFingerprint(rec.imagePath) : null;
        out.set(key, capsuleMod.entryStatus(entry, fp));
    }
    return out;
}

async function refreshCapsuleSummary() {
    if (!el.capsuleSummary) return;
    const summary = (text, warn) => { el.capsuleSummary.textContent = text; setClass(el.capsuleSummary, "sp-warn", !!warn); };
    const detectLabel = (allDone) => { if (el.btnCapsuleWorkflow) el.btnCapsuleWorkflow.textContent = allDone ? "Re-detect Subjects" : "Detect with Creative Workflow"; };
    const details = (lines) => { if (el.detailsList) el.detailsList.textContent = lines.join("\n"); detailsCount = lines.length; showDetailsToggle(); };
    if (!capsuleMod) { summary("capsule.js failed to load — see the banner above.", true); return; }
    if (!outputEntry) { summary("Select the output folder (step 1) first — the subject data is saved there."); detectLabel(false); details([]); return; }
    if (!capsuleStore) await loadCapsule();
    if (capsuleStore && capsuleStore.error) { summary("⚠ " + capsuleStore.error, true); return; }
    const stored = capsuleStore ? Object.keys(capsuleStore.items).length : 0;
    if (!hasMatchedRows()) {
        showDetectStatus(null, stored);
        fillPastePhotos(null);
        detectLabel(false);
        details([]);
        summary(stored ? `${stored} subject${stored === 1 ? "" : "s"} saved — Match (step 4) to check them` : "Automatically detect subjects in your images.");
        return;
    }
    const st = await capsuleStatuses(manifestRows);
    const n = { auto: 0, manual: 0, missing: 0, stale: 0 };
    for (const v of st.values()) n[v]++;
    const ok = n.auto + n.manual;
    const attention = n.missing + n.stale;
    // compact: details (which photo, why) are in "View detection details"
    if (!ok && !n.stale) summary("No subjects detected yet.");
    else if (attention) summary(`${attention} image${attention === 1 ? "" : "s"} may need review`, true);
    else summary(`${ok} subject${ok === 1 ? "" : "s"} detected successfully`);
    detectLabel(st.size > 0 && ok === st.size);
    // details: one line per photo (warnings first), with the products using it
    const byKey = new Map();
    for (const r of manifestRows) {
        if (r.status !== "matched" || !r.imagePath) continue;
        const k = capsuleMod.storeKey(r.imagePath);
        if (!byKey.has(k)) byKey.set(k, { path: r.imagePath, names: [] });
        byKey.get(k).names.push(r.headline);
    }
    const word = { auto: "✓ detected", manual: "✓ detected · adjusted", missing: "⚠ Missing Detection Data", stale: "⚠ photo changed since detection (re-detect, or ⋯ → Keep Capsule Data)" };
    const lines = [...byKey.entries()].map(([k, v]) => ({ st: st.get(k), text: `${word[st.get(k)] || st.get(k)} — ${photoLabel(v.path)} (${v.names.join(", ")})` }))
        .sort((a, b) => (a.st === "missing" || a.st === "stale" ? 0 : 1) - (b.st === "missing" || b.st === "stale" ? 0 : 1)).map((x) => x.text);
    details(lines);
    showDetectStatus(st, stored);
    fillPastePhotos(st);
    if (placementSource() === "workflow") refreshPlacementStatus(); // subject data changed → plans may be outdated
}

// Step 3 → Open Workflow ↗: the published Subject Detection workflow in Workflow Builder,
// in the default browser. The address comes from plugin/workflow.config.json
// (subjectDetection.builderUrl — copied from Workflow Builder; no keys there). Opening
// it runs nothing: no detection, no execution, no credits.
// Step 4 → Open Workflow ↗ (under Extend All Images in Creative Workflow): the published
// Image Extension workflow, from workflow.config.json imageExtension.openWorkflow — same
// rules. Opening it runs nothing: no extension, no execution, no credits.
let detectionWorkflowLink = null; // { url, workflowId } | { reason }
let extensionWorkflowLink = null; // same shape
// One workflow link from its config entry: https on adobe.com, its workflowId parameter
// must match workflowId. → { url, workflowId, name } | { reason }
function workflowLinkFrom(sd, key) {
    const url = String((sd && sd.builderUrl) || "").trim();
    const host = ((/^https:\/\/([^\/?#:@]+)(?::\d+)?(?:[\/?#]|$)/i.exec(url) || [])[1] || "").toLowerCase(); // (no URL class needed)
    if (!url) return { reason: `Set ${key}.builderUrl in plugin/workflow.config.json (copy the workflow's address from Workflow Builder).` };
    if (!/^https:\/\//i.test(url) || !/(^|\.)adobe\.com$/i.test(host)) return { reason: `workflow.config.json: ${key}.builderUrl must be an https address on adobe.com.` };
    if (sd.workflowId && /[?&]workflowId=/i.test(url) && !new RegExp("[?&]workflowId=" + String(sd.workflowId).replace(/[^0-9a-f-]/gi, "") + "(&|#|$)", "i").test(url))
        return { reason: `workflow.config.json: ${key}.builderUrl opens a different workflow than workflowId.` };
    return { url, workflowId: sd.workflowId || "", name: sd.name || "" };
}
function showWorkflowLink(button, link, runsNothing) {
    if (!button) return;
    setControlDisabled(button, !link.url);
    button.setAttribute("title", link.url
        ? `Open Workflow ↗ — ${link.name || "the published Creative Workflow"} in Workflow Builder, in your browser. Runs nothing — ${runsNothing}, no credits.`
        : link.reason);
}
async function loadWorkflowLinks() {
    try {
        const folder = await require("uxp").storage.localFileSystem.getPluginFolder();
        const cfg = JSON.parse(await (await folder.getEntry("workflow.config.json")).read());
        detectionWorkflowLink = workflowLinkFrom((cfg && (cfg.openWorkflow || cfg.subjectDetection)) || {}, "openWorkflow"); // (subjectDetection: earlier name)
        extensionWorkflowLink = workflowLinkFrom((cfg && cfg.imageExtension && cfg.imageExtension.openWorkflow) || {}, "imageExtension.openWorkflow");
    } catch (e) {
        detectionWorkflowLink = extensionWorkflowLink = { reason: "plugin/workflow.config.json is missing or not valid JSON." };
    }
    showWorkflowLink(el.btnOpenWorkflow, detectionWorkflowLink, "no detection");
    showWorkflowLink(el.btnOpenExtensionWorkflow, extensionWorkflowLink, "no extension");
    return detectionWorkflowLink;
}

async function openExtensionWorkflow() {
    if (!extensionWorkflowLink) await loadWorkflowLinks();
    const link = extensionWorkflowLink;
    if (!link.url) { setMessage(link.reason, channels.generate); return; }
    try {
        await require("uxp").shell.openExternal(link.url, "Open the Image Extension Creative Workflow in Workflow Builder");
    } catch (e) {
        setMessage("Couldn't open the browser: " + errorText(e), channels.generate);
    }
}

async function openDetectionWorkflow() {
    const link = detectionWorkflowLink || await loadWorkflowLinks();
    if (!link.url) { setCapsuleMessage(link.reason); return; }
    try {
        await require("uxp").shell.openExternal(link.url, "Open the Creative Workflow in Workflow Builder");
    } catch (e) {
        setCapsuleMessage("Couldn't open the browser: " + errorText(e));
    }
}

if (el.btnOpenWorkflow) { el.btnOpenWorkflow.addEventListener("click", () => openDetectionWorkflow()); keyActivates(el.btnOpenWorkflow); }
if (el.btnOpenExtensionWorkflow) { el.btnOpenExtensionWorkflow.addEventListener("click", () => openExtensionWorkflow()); keyActivates(el.btnOpenExtensionWorkflow); }
if (el.btnOpenWorkflow || el.btnOpenExtensionWorkflow) loadWorkflowLinks();
if (el.detailsToggle) el.detailsToggle.addEventListener("click", () => setDetails(!detailsOpen));

if (el.btnCapsuleImport) {
    el.btnCapsuleImport.addEventListener("click", () => importCapsuleFiles());
    if (el.btnCapsulePaste) el.btnCapsulePaste.addEventListener("click", () => pasteFromClipboard());
    if (el.btnCapsuleWorkflow) { el.btnCapsuleWorkflow.addEventListener("click", () => detectWithWorkflow(null)); /* it checks busy / output folder itself */ keyActivates(el.btnCapsuleWorkflow); }
    if (el.capsulePasteText) {
        el.capsulePasteText.addEventListener("input", () => updatePasteState());
        el.capsulePasteText.addEventListener("change", () => updatePasteState());
        el.capsulePastePhoto.addEventListener("change", () => updatePasteState());
        el.btnCapsulePasteImport.addEventListener("click", () => importPasted());
    }
}

// Before Generate / Regenerate in Capsule mode: photos without valid
// Capsule data are named, and only placed (with the original default
// placement, marked Review / Missing Detection Data) when the designer says
// so. Returns true to go on.
async function confirmCapsuleCoverage(rows) {
    if (!capsuleMod) {
        const go = await showDialog("Missing Detection Data", "capsule.js failed to load, so no Capsule data can be used. " +
            "Products would be placed with the original default placement and marked Review.",
            [{ label: "Continue with Default Placement", value: "go", danger: true }]);
        return go === "go";
    }
    await loadCapsule();
    const st = await capsuleStatuses(rows);
    const byStatus = (s) => (rows || []).filter((r) => r.status === "matched" && r.imagePath && st.get(capsuleMod.storeKey(r.imagePath)) === s);
    const missing = byStatus("missing"), stale = byStatus("stale");
    if (!missing.length && !stale.length) return true;
    const list = (rs) => rs.slice(0, 8).map((r) => `• ${r.headline} — ${photoLabel(r.imagePath)}`).join("\n") + (rs.length > 8 ? `\n…and ${rs.length - 8} more` : "");
    const lines = [];
    if (capsuleStore && capsuleStore.error) lines.push("⚠ " + capsuleStore.error + "\n");
    if (missing.length) lines.push(`${missing.length} product${missing.length === 1 ? " has" : "s have"} no Capsule JSON for the photo:\n${list(missing)}`);
    if (stale.length) lines.push(`${stale.length} photo${stale.length === 1 ? "" : "s"} changed after the Capsule JSON was imported:\n${list(stale)}`);
    lines.push("\nYou can continue with the original plugin's default placement (no subject box). These products are marked Review — Missing Detection Data. The backend API is not used.");
    const answer = await showDialog("Missing Detection Data", lines.join("\n\n"), [
        { label: "Detect with Creative Workflow…", value: "workflow" },
        { label: "Import Capsule JSON Files…", value: "import" },
        { label: "Continue with Default Placement", value: "go", danger: true },
    ]);
    if (answer === "workflow") { await detectWithWorkflow(null); return false; }
    if (answer === "import") { await importCapsuleFiles(); return false; }
    return answer === "go";
}

async function pickJsonFiles(multiple) {
    const picked = await fs.getFileForOpening({ allowMultiple: !!multiple, types: ["json"] });
    if (!picked) return [];
    return Array.isArray(picked) ? picked : (typeof picked.length === "number" && !picked.nativePath ? Array.from(picked) : [picked]);
}

// The matched photos; when Match hasn't run yet, matches first (same as the
// Match button). null (with a message in step 3) when there are none.
async function ensureMatchedPhotos() {
    let photos = matchedPhotos();
    if (!photos.length && excelEntry && photosEntry && matcher) {
        setCapsuleMessage("Matching products to photos first…");
        setBusy(true);
        try {
            manifestRows = await matcher.buildManifest(excelEntry, photosEntry);
            await refreshProducts();
        } catch (e) {
            setCapsuleMessage("Match failed: " + errorText(e));
            return null;
        } finally {
            setBusy(false);
        }
        setCapsuleMessage("");
        await refreshCapsuleSummary();
        photos = matchedPhotos();
    }
    if (!photos.length) {
        setCapsuleMessage(excelEntry && photosEntry ? "No product could be matched to a photo — check the Excel file and the photos folder (step 1)."
            : "Select the Excel file and the photos folder (step 1) first, so the plugin knows which photo each product uses.");
        return null;
    }
    return photos;
}

// Step 3 → Import JSON Files…: several JSONs at once, each paired
// with a matched photo by FILE NAME only (car_01.json → car_01.jpg). Nothing
// ambiguous, unmatched or duplicated is imported; the pairing is confirmed first.
async function importCapsuleFiles() {
    if (!capsuleMod) { setCapsuleMessage("capsule.js failed to load — see the banner above."); return; }
    if (!outputEntry) { setCapsuleMessage("Select the output folder (step 1) first — Capsule data is saved there."); return; }
    const photos = await ensureMatchedPhotos();
    if (!photos) return;
    let files;
    try { files = await pickJsonFiles(true); } catch (e) { setCapsuleMessage(errorText(e)); return; }
    if (!files.length) return;
    await loadCapsule();
    if (capsuleStore && capsuleStore.error) { setCapsuleMessage("⚠ " + capsuleStore.error + " — nothing imported."); return; }
    const m = capsuleMod.matchJsonFilesToPhotos(files.map((x) => x.nativePath), photos);
    const name = (p) => String(p).split("/").pop();
    const lines = [];
    if (m.matched.length) lines.push(`${m.matched.length} file${m.matched.length === 1 ? "" : "s"} match a photo:\n` +
        m.matched.slice(0, 10).map((x) => `• ${name(x.json)} → ${photoLabel(x.photo)}`).join("\n") + (m.matched.length > 10 ? `\n…and ${m.matched.length - 10} more` : ""));
    const skipped = [];
    for (const j of m.unmatched) skipped.push(`• ${name(j)} — no matched photo with that name`);
    for (const a of m.ambiguous) skipped.push(`• ${name(a.json)} — ${a.photos.length} photos have that name (use ⋯ → Paste / Import Capsule JSON per product)`);
    for (const d of m.duplicates) skipped.push(`• ${d.jsons.map(name).join(" + ")} — several files for ${photoLabel(d.photo)}`);
    if (skipped.length) lines.push("Not imported:\n" + skipped.join("\n"));
    if (!m.matched.length) {
        await showDialog("Import Capsule JSON", lines.join("\n\n") || "No file matched a photo.", []);
        return;
    }
    const st = new Map();
    for (const x of m.matched) st.set(x.photo, capsuleMod.entryStatus(capsuleStore.items[capsuleMod.storeKey(x.photo)], null));
    const replacing = m.matched.filter((x) => st.get(x.photo) !== "missing").length;
    const withEdits = m.matched.filter((x) => st.get(x.photo) === "manual").length;
    if (replacing) lines.push(`${replacing} photo${replacing === 1 ? " already has" : "s already have"} Capsule data — it will be replaced` +
        (withEdits ? `; ${withEdits} of them ${withEdits === 1 ? "has" : "have"} your adjustments.` : "."));
    const buttons = withEdits
        ? [{ label: "Import — Keep My Adjustments", value: "keep" }, { label: "Import — Discard My Adjustments", value: "drop", danger: true }]
        : [{ label: `Import ${m.matched.length} File${m.matched.length === 1 ? "" : "s"}`, value: "keep" }];
    const answer = await showDialog("Import Capsule JSON", lines.join("\n\n"), buttons);
    if (answer !== "keep" && answer !== "drop") return;
    const done = [], failed = [], notes = [];
    for (const x of m.matched) {
        const r = await capsuleMod.importFile(capsuleStore, x.photo, x.json, answer === "keep");
        if (r.ok) { done.push(x); for (const w of r.warnings) notes.push(`${photoLabel(x.photo)}: ${w}`); }
        else failed.push(`✗ ${name(x.json)}: ${r.errors.join("; ")}`);
    }
    try {
        if (done.length) await capsuleMod.saveCapsuleStore(capsuleStore);
    } catch (e) {
        setCapsuleMessage("Couldn't save the Capsule data: " + errorText(e));
        await loadCapsule();
        return;
    }
    setCapsuleMessage([`✓ Imported ${done.length} Capsule JSON file${done.length === 1 ? "" : "s"}` +
        (failed.length ? ` · ✗ ${failed.length} rejected` : "") + (done.length ? " — Generate (or ⋯ → Regenerate .indd) to apply." : "")]
        .concat(failed.slice(0, 5), notes.slice(0, 5).map((n) => "Note — " + n), skipped.length ? [`${skipped.length} file(s) not imported (see the list before).`] : []).join("\n"));
    await refreshCapsuleSummary();
    renderTable();
}

// Before new Capsule data replaces a photo's data: true = keep the
// designer's adjustments, false = discard them, null = Cancel.
async function confirmReplaceCapsule(imagePath) {
    const old = capsuleStore && capsuleStore.items[capsuleMod.storeKey(imagePath)];
    if (!old) return true;
    const edited = capsuleMod.entryStatus(old, null) === "manual";
    const answer = await showDialog("Replace Capsule data?",
        `${photoLabel(imagePath)} already has Capsule data (from ${old.auto.sourceFile || "an earlier import"}).` +
        (edited ? "\n\nYou adjusted the box or focal point for this photo." : ""),
        edited ? [{ label: "Replace — Keep My Adjustments", value: "keep" }, { label: "Replace — Discard My Adjustments", value: "drop", danger: true }]
            : [{ label: "Replace", value: "keep" }]);
    if (answer !== "keep" && answer !== "drop") return null;
    return answer === "keep";
}

// ---------- Step 3 → Detect with Adobe Workflow ----------
// The published Adobe Workflow (Detect Focal Point) runs on the photos the
// plugin already has, through the team backend (workflowdetect.js): no second
// upload by the designer, no Capsule page, no copy & paste. Results are stored
// through capsule.js importText — the same validation and capsule_subjects.json
// as an imported file. Runs only when the designer asks (never on Generate).
//   rec: one product (⋯ menu) or null (all matched photos)

function workflowSay(rec, text) {
    if (rec) setMessage(text, channels.generate); else setCapsuleMessage(text);
}

async function detectWithWorkflow(rec) {
    const say = (t) => workflowSay(rec, t);
    if (!capsuleMod || !workflowMod) { say("capsule.js / workflowdetect.js failed to load — see the banner above."); return; }
    if (!outputEntry) { say("Select the output folder (step 1) first — Capsule data is saved there."); return; }
    if (busy) return;
    const paths = rec ? (rec.imagePath ? [rec.imagePath] : []) : await ensureMatchedPhotos();
    if (!paths || !paths.length) return;
    const sc = subjectMod && subjectMod.loadSubjectConfig ? await subjectMod.loadSubjectConfig() : { config: null, reason: "subject.js failed to load" };
    if (!sc.config) { say("Creative Workflow detection needs the team backend connection" + teamConnectionHint() + ": " + sc.reason + ". You can still paste or import Capsule JSON."); return; }
    await loadCapsule();
    if (capsuleStore && capsuleStore.error) { say("⚠ " + capsuleStore.error + " — nothing detected."); return; }

    // which photos: without data / changed by default; all on request
    const unique = [];
    const seen = new Set();
    for (const p of paths) { const k = capsuleMod.storeKey(p); if (!seen.has(k)) { seen.add(k); unique.push(p); } }
    const statusOf = new Map();
    for (const p of unique) {
        const entry = capsuleStore.items[capsuleMod.storeKey(p)];
        statusOf.set(p, capsuleMod.entryStatus(entry, entry ? await capsuleMod.photoFingerprint(p) : null));
    }
    const pending = unique.filter((p) => ["missing", "stale"].includes(statusOf.get(p)));
    const withData = unique.filter((p) => ["auto", "manual"].includes(statusOf.get(p)));
    const n = (k, w) => `${k} photo${k === 1 ? "" : "s"}${w ? " " + w : ""}`;
    const lines = [
        "The photos are sent to the team backend and the published Creative Workflow (Detect Focal Point) runs once per photo. Detection uses Adobe credits; the uploaded copies are deleted afterwards.",
        [pending.length ? n(pending.length, "without data or changed") : "", withData.length ? n(withData.length, "already with Capsule data") : ""].filter(Boolean).join(" · "),
        withData.length ? "Re-detecting replaces the stored subject boxes of those photos. For photos with your adjustments you are asked whether to keep or discard them." : "",
    ];
    const buttons = [];
    if (pending.length) buttons.push({ label: `Detect ${n(pending.length)}`, value: "pending" });
    if (withData.length) buttons.push({ label: rec ? "Re-detect This Photo" : `Re-detect All ${n(unique.length)}`, value: "all", danger: !pending.length });
    // Shadow mode: the workflow's placement plans, checked against the plugin's own (nothing in InDesign changes)
    if (placementMod && templatePaths.length) buttons.push({ label: "Check Placement…", value: "placement" });
    if (unique.length > workflowMod.WORKFLOW_DETECT.maxPhotos) { say(`At most ${workflowMod.WORKFLOW_DETECT.maxPhotos} photos per detection — detect per product (⋯) or in smaller sets.`); return; }
    const scope = await showDialog("Detect with Creative Workflow", lines.filter(Boolean).join("\n\n"), buttons);
    if (scope === "placement") { await checkPlacementWithWorkflow(rec, sc); return; }
    if (scope !== "pending" && scope !== "all") return;
    const targets = scope === "all" ? unique : pending;
    let keep = true;
    const edited = targets.filter((p) => { const e = capsuleStore.items[capsuleMod.storeKey(p)]; return e && capsuleMod.entryStatus(e, null) === "manual"; });
    if (edited.length) {
        const a = await showDialog("Replace Capsule data?", `${n(edited.length)} ${edited.length === 1 ? "has" : "have"} your adjustments (box or focal point):\n` +
            edited.slice(0, 8).map((p) => "• " + photoLabel(p)).join("\n") + (edited.length > 8 ? `\n…and ${edited.length - 8} more` : ""),
            [{ label: "Detect — Keep My Adjustments", value: "keep" }, { label: "Detect — Discard My Adjustments", value: "drop", danger: true }]);
        if (a !== "keep" && a !== "drop") return;
        keep = a === "keep";
    }

    setBusy(true);
    let run;
    try {
        const deps = Object.assign(workflowMod.createDeps(sc.config, fetch, require("uxp").storage), {
            fingerprint: (p) => capsuleMod.photoFingerprint(p),
            onProgress: (pr) => {
                if (pr.phase === "upload") say(`Creative Workflow: uploading photo ${Math.min(pr.done + 1, pr.total)} of ${pr.total}…`);
                else {
                    const g = pr.progress || {};
                    say(`Creative Workflow: detecting — ${(g.completed || 0) + (g.failed || 0)} of ${pr.total} done${pr.status ? " (" + pr.status + ")" : ""}…`);
                }
            },
        });
        run = await workflowMod.detectPhotos(targets, deps);
    } catch (e) {
        setBusy(false);
        say("Creative Workflow detection failed: " + errorText(e));
        return;
    }
    setBusy(false);

    // store: through capsule.js (same validation as a file); a photo changed during the run is not stored
    await loadCapsule();
    const label = workflowMod.workflowLabel() + (run.batchId ? " · " + run.batchId.slice(-8) : "");
    const done = [], failed = [], notes = [];
    for (const r of run.results) {
        const who = manifestRows.filter((x) => x.status === "matched" && x.imagePath && capsuleMod.storeKey(x.imagePath) === capsuleMod.storeKey(r.imagePath)).map((x) => x.headline);
        const name = (who.length ? who.slice(0, 2).join(", ") + " — " : "") + photoLabel(r.imagePath);
        if (!r.ok) { failed.push(`✗ ${name}: ${r.error}`); continue; }
        if (!workflowMod.sameFingerprint(r.fingerprint, await capsuleMod.photoFingerprint(r.imagePath))) {
            failed.push(`✗ ${name}: the photo changed during detection — detect it again`);
            continue;
        }
        const imp = await capsuleMod.importText(capsuleStore, r.imagePath, JSON.stringify(r.detection), label, keep);
        if (!imp.ok) { failed.push(`✗ ${name}: ${imp.errors.join("; ")}`); continue; }
        done.push(`✓ ${name}`);
        for (const w of imp.warnings) notes.push(`Note — ${photoLabel(r.imagePath)}: ${w}`);
    }
    if (done.length) {
        try { await capsuleMod.saveCapsuleStore(capsuleStore); } catch (e) {
            await loadCapsule();
            say("Couldn't save the Capsule data: " + errorText(e));
            return;
        }
    }
    const head = `Creative Workflow: ✓ ${done.length} detected` + (failed.length ? ` · ✗ ${failed.length} not detected` : "") +
        (done.length ? " — ⋯ → Edit Subject Placement to check, Generate (or ⋯ → Regenerate .indd) to apply." : "") +
        (failed.length ? " Paste or import Capsule JSON for the photos that failed." : "");
    say([head].concat(done.slice(0, 12), failed.slice(0, 12), notes.slice(0, 6)).join("\n"));
    await refreshCapsuleSummary();
    renderTable();
}

// ---------- Adobe Workflow placement — SHADOW MODE (workflowplacement.js) ----------
// The published placement workflow computes the placement plans for each photo
// (its products, every layout); the plugin checks every value against its own
// calculation and stores the result in <output>/placement_plans.json.
// InDesign placement is NOT changed — Generate keeps using placement.js.
//   rec: one product (⋯ menu) → its photo; null → every matched photo
//   sc: loadSubjectConfig() result (asked again when null)
async function checkPlacementWithWorkflow(rec, sc, opts) {
    const o = opts || {};
    const say = (t) => workflowSay(rec, t);
    if (!placementMod || !workflowMod || !capsuleMod || !render || !render.measureProductGeometry) { say("workflowplacement.js / render.js failed to load — see the banner above."); return; }
    if (!outputEntry) { say("Select the output folder (step 1) first."); return; }
    if (!templatePaths.length) { say("Prepare the template in step 2 first — the placement needs its layouts."); return; }
    if (busy) return;
    if (!sc) sc = subjectMod && subjectMod.loadSubjectConfig ? await subjectMod.loadSubjectConfig() : { config: null, reason: "subject.js failed to load" };
    if (!sc.config) { say("Creative Workflow placement needs the team backend connection" + teamConnectionHint() + ": " + sc.reason); return; }
    const photos = o.onlyPaths ? o.onlyPaths.slice() : rec ? (rec.imagePath ? [rec.imagePath] : []) : await ensureMatchedPhotos();
    if (!photos || !photos.length) return;
    const rows = manifestRows.filter((r) => r.status === "matched" && r.imagePath);
    await loadCapsule();
    setBusy(true);
    let runs, skipped, templates, planStore = null;
    try {
        say("Creative Workflow placement: measuring the layouts with each product's copy…");
        const cache = await loadProductGeometries();
        templates = await render.measureProductGeometry(rows, templatePaths, { cache, placementMode: placementMode() });
        for (const t of templates) cache[String(t.templatePath).toLowerCase()] = t.productGeometry;
        try { await saveProductGeometries(cache); } catch (e) {}
        const info = await placementMod.photoInfo(photos, (p) => capsuleMod.photoFingerprint(p));
        // the STORED Capsule data is the placement input (Phase G): the box + focal point as
        // request.subject, the designer's edits as overrides
        const inputs = (p) => placementMod.capsuleInputs(capsuleStore && capsuleStore.items[capsuleMod.storeKey(p)]);
        // what must never be sent: the headlines of the products using the photo (product ids,
        // file and template names are checked by workflowplacement.js itself)
        const headlinesOf = (p) => rows.filter((x) => String(x.imagePath).toLowerCase() === String(p).toLowerCase()).map((x) => x.headline);
        planStore = await placementMod.loadStore(outputEntry.nativePath); // its salt keys the opaque photo ids
        ({ runs, skipped } = placementMod.assembleRuns(templates, info, { placementMode: placementMode(),
            overridesFor: (p) => inputs(p).overrides, subjectFor: (p) => inputs(p).subject, sensitiveTerms: headlinesOf, idSalt: planStore.salt }));
        const wanted = new Set(photos.map((p) => String(p).toLowerCase()));
        runs = runs.filter((r) => wanted.has(String(r.imagePath).toLowerCase()));
        // only the photos this run is about (an update of some photos doesn't read the others' sizes)
        skipped = skipped.filter((s) => !s.imagePath || wanted.has(String(s.imagePath).toLowerCase()));
    } catch (e) {
        setBusy(false);
        say("Creative Workflow placement: the geometry could not be measured — " + errorText(e));
        return;
    }
    setBusy(false);
    if (!runs.length) { say("Creative Workflow placement: nothing to send" + (skipped.length ? " — " + skipped.map((s) => `${photoLabel(s.imagePath)}: ${s.reason}`).slice(0, 5).join("; ") : "")); return; }
    const nPhotos = new Set(runs.map((r) => String(r.imagePath).toLowerCase())).size;
    const go = await showDialog(o.update ? "Update Placement Plan" : "Check Placement with Creative Workflow",
        `${nPhotos} photo${nPhotos === 1 ? "" : "s"} · ${runs.length} workflow run${runs.length === 1 ? "" : "s"} (photo × Template Set) · ` +
        `${runs.reduce((a, r) => a + r.request.products.reduce((b, p) => b + p.layouts.length, 0), 0)} product layouts\n\n` +
        (o.update ? "The placement is recalculated from your saved subjects (boxes, focal points, adjustments) and the current frames — no new subject detection is stored. " : "") +
        "The published placement workflow computes the placement of every layout from your stored Capsule boxes and adjustments; the plugin compares each value with its own calculation and stores the plans. " +
        "Nothing in InDesign changes now. With Placement calculation set to Creative Workflow plans, Generate applies the verified plans. " +
        "Uses Adobe credits (the published workflow still runs its own detection step internally; its result is not used); the uploaded copies are deleted afterwards.",
        [{ label: `Send ${runs.length} Run${runs.length === 1 ? "" : "s"}`, value: "go" }]);
    if (go !== "go") return;
    if (o.update) { placementState = { state: "updating", text: `${runs.length} run${runs.length === 1 ? "" : "s"}` }; showPlacementStatus(); }
    setBusy(true);
    let results;
    try {
        const deps = Object.assign(workflowMod.createDeps(sc.config, fetch, require("uxp").storage), {
            fingerprint: (p) => capsuleMod.photoFingerprint(p),
            onProgress: (pr) => say(pr.phase === "upload" ? `Creative Workflow placement: uploading photo ${Math.min(pr.done + 1, pr.total)} of ${pr.total}…`
                : `Creative Workflow placement: ${pr.done} of ${pr.total} runs done${pr.status ? " (" + pr.status + ")" : ""}…`),
        });
        results = await placementMod.runPlacement(runs, deps);
    } catch (e) {
        setBusy(false);
        say("Creative Workflow placement failed: " + errorText(e));
        return;
    }
    setBusy(false);
    const store = await placementMod.loadStore(outputEntry.nativePath);
    if (planStore && planStore.salt && store.salt !== planStore.salt) store.salt = planStore.salt; // the salt the requests were made with
    const now = new Date().toISOString();
    const lines = [];
    const n = { match: 0, differs: 0, failed: 0 };
    for (const res of results) {
        const item = placementMod.recordResult(store, res.run, res, { now, batchId: res.batchId });
        const who = rows.filter((x) => String(x.imagePath).toLowerCase() === String(res.run.imagePath).toLowerCase()).map((x) => x.headline).slice(0, 2).join(", ");
        const where = `${who ? who + " — " : ""}${photoLabel(res.run.imagePath)} · ${res.run.subType}`;
        if (!res.ok) { n.failed++; lines.push(`✗ ${where}: ${res.error}`); continue; }
        const sh = item.shadow;
        const usable = sh.subjectInput === "stored" ? " — usable by Generate" : " — computed from the workflow's own detection: comparison only, never applied";
        if (sh.status === "match") { n.match++; lines.push(`✓ ${where}: ${sh.plans} layout plan${sh.plans === 1 ? "" : "s"} identical to the plugin` + (sh.hostDependent ? ` (${sh.hostDependent} Fill — InDesign Content-Aware Fit)` : "") + usable); }
        else { n[sh.status === "failed" ? "failed" : "differs"]++; lines.push(`⚠ ${where}: ${sh.status === "failed" ? "plan not usable" : "differs from the plugin"} — ${sh.differences.slice(0, 3).join(", ")}`); }
    }
    try { await placementMod.saveStore(outputEntry.nativePath, store); } catch (e) { lines.push("Couldn't save placement_plans.json: " + errorText(e)); }
    say([`Creative Workflow placement: ✓ ${n.match} identical` + (n.differs ? ` · ⚠ ${n.differs} differ` : "") + (n.failed ? ` · ✗ ${n.failed} failed` : "") +
        " — nothing placed yet" + (placementSource() === "workflow" ? "; Generate will apply the verified plans." : " (Placement calculation: Local).")].concat(lines.slice(0, 15), skipped.slice(0, 5).map((s) => `– ${photoLabel(s.imagePath)}: ${s.reason}`)).join("\n"));
}

// ---------- Step 3 → Paste Capsule JSON (the box under the button) ----------
// The JSON copied from the Capsule workflow's Preview node. Pasted text has no
// file name, so the photo is never guessed: the designer chooses it in the
// list ("Choose the photo…" until then) before Import for This Photo.

// The photo list: one entry per matched photo, with its products and status.
//   st: capsuleStatuses() Map, or null (not matched yet)
function fillPastePhotos(st) {
    const sel = el.capsulePastePhoto;
    if (!sel || !capsuleMod) return;
    const current = pasteSelectedPhoto();
    const choices = [];
    const seen = new Set();
    for (const r of st ? manifestRows : []) {
        if (r.status !== "matched" || !r.imagePath) continue;
        const key = capsuleMod.storeKey(r.imagePath);
        if (seen.has(key)) continue;
        seen.add(key);
        const names = manifestRows.filter((x) => x.status === "matched" && x.imagePath && capsuleMod.storeKey(x.imagePath) === key).map((x) => x.headline).filter(Boolean);
        const status = st.get(key) || "missing";
        choices.push({ imagePath: r.imagePath, label: (names.length ? names.slice(0, 2).join(", ") + (names.length > 2 ? ` +${names.length - 2}` : "") + " — " : "") +
            photoLabel(r.imagePath) + (status === "missing" ? " · no data" : status === "stale" ? " · photo changed" : " · has data") });
    }
    sel.innerHTML = "";
    const add = (value, label) => {
        const o = document.createElement("option");
        o.setAttribute("value", value);
        o.textContent = label;
        sel.appendChild(o);
    };
    add("", choices.length ? "Choose the photo this JSON was made from…" : "No matched photos yet — Match (step 4) first");
    for (const c of choices) add(c.imagePath, c.label);
    try { sel.value = choices.some((c) => c.imagePath === current) ? current : ""; } catch (e) {}
    updatePasteState(true);
}

function pasteSelectedPhoto() {
    try { return el.capsulePastePhoto ? String(el.capsulePastePhoto.value || "") : ""; } catch (e) { return ""; }
}

// Status line + Import button. A valid paste before Match runs Match (once),
// so the photo list fills. noMatch: don't start Match (from setBusy etc.).
let pasteMatching = false;
function updatePasteState(noMatch) {
    if (!el.capsulePasteText || !capsuleMod || !capsulePaste) return null;
    const state = capsulePaste.pasteState(el.capsulePasteText.value, capsuleMod.parseCapsuleJson, capsuleMod.cleanPastedText);
    const photo = pasteSelectedPhoto();
    let text = capsulePaste.pasteStatusText(state);
    if (state.ok && !photo && hasMatchedRows()) text += "\n→ Choose the photo it was made from, then Import for This Photo.";
    el.capsulePasteStatus.textContent = text;
    el.capsulePasteStatus.className = "paste-status" + (state.ok ? " paste-ok" : state.empty ? "" : " paste-bad");
    el.btnCapsulePasteImport.disabled = busy || !outputEntry || !state.ok || !photo;
    if (!noMatch && state.ok && !hasMatchedRows() && !pasteMatching && !busy && excelEntry && photosEntry) {
        pasteMatching = true;
        ensureMatchedPhotos().finally(() => { pasteMatching = false; });
    }
    return state;
}

// Paste Capsule JSON: the clipboard into the box (⌘V in the box works too).
async function pasteFromClipboard() {
    if (!capsulePaste || !el.capsulePasteText) return;
    setAdvanced(true);
    let text = "";
    try { text = await capsulePaste.readClipboardText(); } catch (e) {
        setCapsuleMessage("Couldn't read the clipboard — click in the box below and press ⌘V.");
        return;
    }
    if (!String(text || "").trim()) { setCapsuleMessage("The clipboard is empty — click Copy on the Capsule workflow's Preview node first."); return; }
    setCapsuleMessage("");
    el.capsulePasteText.value = text;
    updatePasteState();
    try { el.capsulePasteText.focus(); } catch (e) {}
}

// Import for This Photo
async function importPasted() {
    if (!capsuleMod || !capsulePaste) { setCapsuleMessage("capsule.js / capsulepaste.js failed to load — see the banner above."); return; }
    if (!outputEntry) { setCapsuleMessage("Select the output folder (step 1) first — Capsule data is saved there."); return; }
    const state = updatePasteState(true);
    if (!state || !state.ok) return;
    const imagePath = pasteSelectedPhoto();
    if (!imagePath) { setCapsuleMessage("Choose the photo this JSON was made from."); return; }
    await loadCapsule();
    if (capsuleStore && capsuleStore.error) { setCapsuleMessage("⚠ " + capsuleStore.error + " — nothing imported."); return; }
    const keep = await confirmReplaceCapsule(imagePath);
    if (keep === null) return;
    const r = await capsuleMod.importText(capsuleStore, imagePath, capsuleMod.cleanPastedText(el.capsulePasteText.value), capsuleMod.pastedLabel(), keep);
    if (!r.ok) {
        await loadCapsule(); // drop the unsaved in-memory change
        setCapsuleMessage("✗ The pasted JSON was not imported:\n• " + r.errors.join("\n• "));
        return;
    }
    try { await capsuleMod.saveCapsuleStore(capsuleStore); } catch (e) {
        setCapsuleMessage("Couldn't save the Capsule data: " + errorText(e));
        await loadCapsule();
        return;
    }
    const users = manifestRows.filter((x) => x.status === "matched" && x.imagePath && capsuleMod.storeKey(x.imagePath) === capsuleMod.storeKey(imagePath));
    const anyIndd = users.some((x) => { const p = products.get(x); return p && p.exists; });
    setCapsuleMessage([`✓ Capsule data pasted for ${photoLabel(imagePath)}` + (users.length ? ` (${users.map((x) => x.headline).join(", ")})` : "") +
        (anyIndd ? " — ⋯ → Edit Subject Placement to check it, Regenerate .indd to apply it." : " — check it with ⋯ → Edit Subject Placement; applied on Generate.")]
        .concat(r.warnings.map((w) => "Note — " + w)).join("\n"));
    el.capsulePasteText.value = "";
    try { el.capsulePastePhoto.value = ""; } catch (e) {}
    await refreshCapsuleSummary();
    updatePasteState(true);
    renderTable();
}

// ⋯ → Paste Capsule JSON: selects this product's photo in the step 3 box.
async function pasteForRow(rec) {
    setAdvanced(true);
    await refreshCapsuleSummary();
    try { el.capsulePastePhoto.value = rec.imagePath; } catch (e) {}
    updatePasteState(true);
    try { el.capsulePasteText.focus(); } catch (e) {}
    setMessage(`Paste the Capsule JSON into the box in step 3 — ${photoLabel(rec.imagePath)} (${rec.headline}) is selected there.`, channels.generate);
}

// ⋯ → Import Capsule JSON File…: one JSON for THIS product's photo. A file named
// differently from the photo is only used after an explicit confirmation.
async function importCapsuleForRow(rec) {
    if (!capsuleMod) { setMessage("capsule.js failed to load — see the banner above.", channels.generate); return; }
    if (!outputEntry) { setMessage("Select the output folder (step 1) first — Capsule data is saved there.", channels.generate); return; }
    let files;
    try { files = await pickJsonFiles(false); } catch (e) { setMessage(errorText(e), channels.generate); return; }
    if (!files.length) return;
    const jsonPath = files[0].nativePath;
    const jsonName = String(jsonPath).split("/").pop();
    if (capsuleMod.baseName(jsonPath) !== capsuleMod.baseName(rec.imagePath)) {
        const go = await showDialog("Use this JSON for this photo?",
            `The file "${jsonName}" is named differently from the photo "${photoLabel(rec.imagePath)}".\n\n` +
            "Only continue if this JSON was made from this exact photo — a box from another photo would place the product wrongly.",
            [{ label: "Use for This Photo", value: "go", danger: true }]);
        if (go !== "go") return;
    }
    await loadCapsule();
    if (capsuleStore && capsuleStore.error) { setMessage("⚠ " + capsuleStore.error + " — nothing imported.", channels.generate); return; }
    const keep = await confirmReplaceCapsule(rec.imagePath);
    if (keep === null) return;
    const r = await capsuleMod.importFile(capsuleStore, rec.imagePath, jsonPath, keep);
    if (!r.ok) {
        await loadCapsule(); // drop the unsaved in-memory change
        setMessage(`✗ ${jsonName} was not imported:\n• ` + r.errors.join("\n• "), channels.generate);
        return;
    }
    try { await capsuleMod.saveCapsuleStore(capsuleStore); } catch (e) {
        setMessage("Couldn't save the Capsule data: " + errorText(e), channels.generate);
        await loadCapsule();
        return;
    }
    const p = products.get(rec);
    setMessage([`✓ Capsule data imported for ${rec.headline} (${jsonName})` +
        (p && p.exists ? " — ⋯ → Edit Subject Placement to check it, Regenerate .indd to apply it." : " — applied on Generate.")]
        .concat(r.warnings.map((w) => "Note — " + w)).join("\n"), channels.generate);
    await refreshCapsuleSummary();
    renderTable();
}

// ⋯ → Keep Capsule Data for Changed Photo
async function acceptChangedPhotoRow(rec) {
    await loadCapsule();
    if (!capsuleEntryFor(rec)) return;
    const go = await showDialog("Keep Capsule data?",
        `${photoLabel(rec.imagePath)} changed after its Capsule JSON was imported. Keep the data only if the photo still shows the product at the same place (e.g. it was only re-saved).`,
        [{ label: "Keep Data for the Changed Photo", value: "go", danger: true }]);
    if (go !== "go") return;
    capsuleMod.acceptChangedPhoto(capsuleStore, rec.imagePath, await capsuleMod.photoFingerprint(rec.imagePath));
    try { await capsuleMod.saveCapsuleStore(capsuleStore); } catch (e) { setMessage("Couldn't save the Capsule data: " + errorText(e), channels.generate); return; }
    setMessage(`✓ Capsule data kept for ${rec.headline} — Regenerate .indd to apply it.`, channels.generate);
    await refreshCapsuleSummary();
    renderTable();
}

// Image Extension results on a product (any page, shown or hidden).
function hasExtensionResults(s) {
    const image = (s && s.image) || {};
    return !!image.extension || EXTENDED.indexOf(image.status) !== -1 || image.status === "extension_hidden" || (image.versions || []).length > 0;
}

const EXTENSION_AFTER_SUBJECT_CHANGE = "Extension results from before the subject change exist — extend again or validate them before Commit";

// ⋯ → Edit Subject Placement…: the editor window, then (on Apply) save the
// edit and rebuild the affected product INDDs with the EXISTING Regenerate.
async function editSubjectRow(rec) {
    if (!capsuleMod || !capsuleEditor || !render) { setMessage("capsule.js / capsuleeditor.js failed to load — see the banner above.", channels.generate); return; }
    if (!templatePaths.length) { setMessage("Prepare the template first (step 2) — the preview needs its layouts.", channels.generate); return; }
    await loadCapsule();
    const entry = capsuleEntryFor(rec);
    const status = capsuleMod.entryStatus(entry, entry ? await capsuleMod.photoFingerprint(rec.imagePath) : null);
    if (status === "missing") { setMessage(`${rec.headline}: paste the Capsule JSON in step 3 or import it (⋯ → Import Capsule JSON File…).`, channels.generate); return; }
    if (status === "stale") {
        const a = await showDialog("Photo changed", `${photoLabel(rec.imagePath)} changed after its Capsule JSON was imported.`,
            [{ label: "Import New JSON…", value: "import" }, { label: "Keep Data for the Changed Photo…", value: "keep" }]);
        if (a === "import") await importCapsuleForRow(rec);
        if (a === "keep") await acceptChangedPhotoRow(rec);
        return;
    }
    const p = products.get(rec);
    let pixelSize = entry.pixelSize;
    if (!pixelSize) { try { pixelSize = (await capsuleMod.photoHeaderInfo(rec.imagePath)).pixelSize; } catch (e) {} }
    if (!pixelSize) { setMessage(`${rec.headline}: the photo's pixel size can't be read (JPG / PNG / WebP only).`, channels.generate); return; }
    let geometry;
    setBusy(true);
    startProgress(channels.generate, "Reading", `Reading the layouts of ${rec.headline}…`);
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        geometry = await render.readPlacementGeometry(p && p.exists ? p.inddPath : "", templatePaths[0]);
    } catch (e) {
        setMessage("Couldn't read the layouts: " + errorText(e), channels.generate);
        return;
    } finally {
        setBusy(false);
    }
    // One entry per real page (two pages may share a layout id — size + variant — and then share subject edits).
    const layouts = geometry.pages.map((pg) => ({ layoutId: pg.layoutId, page: pg.page, label: `${pg.layout.size} ${pg.layout.position} (page ${pg.page})` }));
    const edited = Object.keys(entry.layouts || {});
    const currentLayoutId = (layouts.find((l) => edited.indexOf(l.layoutId) !== -1) || layouts[0] || {}).layoutId || "";
    const framesMode = placementMode() === "frames";
    const subjectFor = (v) => ({ box: v.boundingBox, source: "capsule-manual", wholePhoto: capsuleMod.isWholePhotoBox(v.boundingBox),
        focalPoint: v.focalPoint, capsule: { boxSource: "edited" } });
    const info = [
        `Photo: ${photoLabel(rec.imagePath)} (${pixelSize.width} × ${pixelSize.height} px) · imported from ${entry.auto.sourceFile || "Capsule JSON"}` +
            (entry.auto.importedAt ? ` on ${shortTime(entry.auto.importedAt)}` : ""),
        status === "manual" ? `Adjusted${edited.length ? ` (layout-specific: ${edited.join(", ")})` : ""} — Reset to Capsule Detection brings back the imported values.` : "As imported from Capsule.",
    ];
    const geometryCheck = { source: geometry.source, mismatches: geometry.mismatches || [], unverified: geometry.unverified || [],
        verified: geometry.verified !== false, unverifiedReason: geometry.unverifiedReason || "", templateUnusable: !!geometry.templateUnusable, templateNewer: !!geometry.templateNewer, templateName: geometry.templateName || "" };
    const result = await capsuleEditor.showCapsuleEditor({
        title: `Edit Subject Placement — ${rec.headline}`,
        productName: rec.headline, status, notes: (entry.auto.warnings || []).slice(),
        imagePath: rec.imagePath, pixelSize,
        auto: { boundingBox: entry.auto.boundingBox, focalPoint: entry.auto.focalPoint },
        current: capsuleMod.effectiveValues(entry, currentLayoutId),
        info, layouts, currentLayoutId,
        preview: (v) => geometry.pages.map((pg) => Object.assign({ layoutId: pg.layoutId, page: pg.page }, render.previewPlacementForPage(pg, subjectFor(v), pixelSize, framesMode))),
        geometryCheck,
        previewNote: (geometry.source === "product" ? "Layouts of the generated product INDD (saved version)." : "Layouts of the Template Set — text areas from its placeholder text; generate the product for its real text.") +
            ` Placement: ${framesMode ? "Custom Subject Frames" : "Auto Placement"}.`,
    });
    if (!result) return;
    await applyCapsuleEdit(rec, result, layouts, geometryCheck);
}

// Saves an editor result and (if the designer agrees) regenerates every
// product that uses this photo — with the existing Regenerate warnings plus
// what would be lost: completed (Committed / Exported) artwork and Image
// Extension results made for the old placement. The Template Set is never changed.
async function applyCapsuleEdit(rec, result, layouts, geometryCheck) {
    const key = capsuleMod.storeKey(rec.imagePath);
    const affected = manifestRows.filter((r) => r.status === "matched" && r.imagePath && capsuleMod.storeKey(r.imagePath) === key);
    const existing = affected.filter((r) => products.get(r) && products.get(r).exists);
    const sharing = result.layoutId ? (layouts || []).filter((l) => l.layoutId === result.layoutId) : [];
    const layoutLabel = !result.layoutId ? "" : sharing.length > 1
        ? `${sharing[0].label.replace(/\s*\(page \d+\)$/, "")} — pages ${sharing.map((l) => l.page).join(", ")} (they share this layout, so all of them change)`
        : ((sharing[0] || { label: result.layoutId }).label);
    const names = (rs) => rs.slice(0, 6).map((r) => r.headline).join(", ") + (rs.length > 6 ? ` …(+${rs.length - 6})` : "");
    const completed = existing.filter((r) => { const s = getStatus(products.get(r).inddPath); return !!(s && (s.committedAt || s.exportedAt)); });
    const extended = existing.filter((r) => hasExtensionResults(getStatus(products.get(r).inddPath)));
    if (!(await stopIfUnsaved(existing))) return;
    const open = [];
    for (const r of existing) if ((await render.inddOpenState(products.get(r).inddPath)).open) open.push(r);
    const lines = [`Subject change for ${photoLabel(rec.imagePath)} — ${result.action === "apply_layout" ? `layout ${layoutLabel} only` : "all layouts"}.`,
        `Products using this photo: ${names(affected)}.`];
    const tn = geometryCheck && capsuleEditor.templateApplyNote ? capsuleEditor.templateApplyNote(geometryCheck) : null;
    if (tn && tn.warn) lines.push(`⚠ ${tn.text}. Save & Regenerate rebuilds the INDD from the current template; Save Only keeps the current INDD.`);
    else if (tn) lines.push(`${tn.text}.`);
    if (existing.length) lines.push("Regenerating will replace the current INDD and may discard manual edits.");
    if (completed.length) lines.push(`⚠ Completed artwork: ${names(completed)} ${completed.length === 1 ? "is" : "are"} Committed / Exported. Regenerating sends ${completed.length === 1 ? "it" : "them"} back for review — commit and export again. JPGs already exported are not deleted.`);
    if (extended.length) lines.push(`⚠ Image Extension results exist for ${names(extended)}. They were made for the old placement: the regenerated INDD starts without them — extend again (or check Use Existing Extension) before Commit.`);
    if (open.length) lines.push(`Open in InDesign (no unsaved changes): ${names(open)} — closed first.`);
    if (existing.length) lines.push("A copy of every INDD that is replaced is kept in InDesign/_backup/<date_time>/ in the output folder.");
    lines.push("The Template Set is not changed. Save Only keeps the INDDs as they are until the next Generate / Regenerate.");
    const answer = await showDialog("Apply subject change?", lines.join("\n\n"), [
        { label: existing.length ? "Save & Regenerate" : "Save & Generate", value: "go", danger: existing.length > 0 },
        { label: "Save Only", value: "save" },
    ]);
    if (answer !== "go" && answer !== "save") { setMessage(`${rec.headline}: subject change discarded — nothing saved.`, channels.generate); return; }
    await loadCapsule();
    try {
        if (!capsuleMod.saveEdit(capsuleStore, rec.imagePath, result.values, result.layoutId || "")) throw new Error("no Capsule data for this photo");
        await capsuleMod.saveCapsuleStore(capsuleStore);
    } catch (e) {
        setMessage("Couldn't save the subject change: " + errorText(e), channels.generate);
        await loadCapsule();
        return;
    }
    await refreshCapsuleSummary();
    if (answer === "save") {
        setMessage(`✓ Subject change saved for ${photoLabel(rec.imagePath)} — applied on the next Generate / Regenerate .indd.`, channels.generate);
        renderTable();
        return;
    }
    let backup = null;
    try {
        backup = await render.backupIndds(existing.map((r) => products.get(r).inddPath), outputEntry.nativePath);
    } catch (e) {
        setMessage(`✓ Subject change saved, but NOT regenerated: the backup of the current INDD(s) failed (${errorText(e)}).`, channels.generate);
        renderTable();
        return;
    }
    try {
        // closeIndd refuses an INDD that got unsaved changes since the check above.
        for (const r of open) await render.closeIndd(products.get(r).inddPath);
        const extendedPaths = extended.map((r) => products.get(r).inddPath.toLowerCase());
        const res = await runGenerate(affected, `Applying the subject change to ${affected.length} product(s)…`, "apply_subject_change");
        for (const g of res.generated) {
            if (extendedPaths.indexOf(String(g.inddPath).toLowerCase()) === -1) continue;
            const s = getStatus(g.inddPath) || {};
            setStatus(g.inddPath, { status: "review", warnings: (s.warnings || []).concat([EXTENSION_AFTER_SUBJECT_CHANGE]),
                inputWarnings: inputWarnings(s).concat([EXTENSION_AFTER_SUBJECT_CHANGE]) });
        }
        renderTable();
        if (res.generated.length === 1) { try { await render.openIndd(res.generated[0].inddPath); } catch (e) {} }
        summarize(res.generated.length ? `✓ Subject change applied — regenerated ${res.generated.length} INDD(s)` +
            (extended.length ? " · ⚠ re-check Image Extension" : "") : "✗ Regenerate failed", res, channels.generate,
            backup && backup.copied.length ? `Previous INDD(s) backed up to ${backup.folder}` : "");
    } catch (e) {
        setMessage(`✓ Subject change saved, but NOT regenerated: ${errorText(e)}`, channels.generate);
    }
}

// ---------- init ----------

// ---------- Team sign-in (teamauth.js) ----------
// Shown only in builds with plugin/team.config.json. On open the panel restores and re-checks the
// last Adobe session by itself (no browser, no click): "Checking Adobe session…" → "Territory ·
// Connected". The one small button changes with the state: Sign in with Adobe / Reconnect /
// Cancel (while the browser is open) / Use another account / Retry / Sign out.
function teamConnectionHint() {
    return teamAuth && teamAuth.status().configured ? "" : " (plugin/backend.config.json)";
}
let teamAuthAction = null;
function renderTeamAuth(st) {
    if (!el.teamAuthText || !el.btnTeamAuth) return;
    const v = teamAuth.accountView(st);
    el.teamAuthText.textContent = v.text;
    el.teamAuthText.title = v.title || v.text;
    el.teamAuthText.classList.toggle("team-auth-warn", !!v.warn);
    teamAuthAction = v.action;
    el.btnTeamAuth.textContent = v.button || "";
    el.btnTeamAuth.classList.toggle("team-auth-hidden", !v.button);
    el.btnTeamAuth.disabled = !v.button;
    if (el.teamAuthCode) {
        const wasHidden = el.teamAuthCode.classList.contains("team-auth-hidden");
        el.teamAuthCode.classList.toggle("team-auth-hidden", !v.input);
        if (!v.input) el.teamAuthCode.value = "";
        else if (wasHidden || v.warn) { el.teamAuthCode.value = ""; try { el.teamAuthCode.focus(); } catch (e) {} }
    }
    if (el.btnTeamAuthCancel) el.btnTeamAuthCancel.classList.toggle("team-auth-hidden", !v.cancel);
}
function confirmTeamCode() {
    if (teamAuth && el.teamAuthCode && teamAuthAction === "confirmCode") teamAuth.submitCode(el.teamAuthCode.value);
}
async function initTeamAuth() {
    if (!teamAuth || !el.teamAuthBox) return;
    teamAuth.configure({ sha256Hex });
    const c = await teamAuth.loadConfig().catch(() => null);
    if (!c) return; // no team.config.json: earlier backend.config.json connection, no account line
    el.teamAuthBox.classList.remove("team-auth-hidden");
    // The step 3 badge follows the sign-in too (it was only checked at panel start).
    let lastState = null;
    teamAuth.onChange((st) => {
        renderTeamAuth(st);
        if (st && st.state !== lastState) { lastState = st.state; showWorkflowBadge(); }
    });
    renderTeamAuth(Object.assign(teamAuth.status(), c.error ? { message: c.error } : {}));
    if (c.error) { el.btnTeamAuth.disabled = true; return; }
    teamAuth.start().catch(() => {}); // restore + server check in the background; never opens a browser
}
if (el.btnTeamAuth) el.btnTeamAuth.addEventListener("click", async () => {
    if (!teamAuth) return;
    try {
        if (teamAuthAction === "cancel") teamAuth.cancelSignIn();
        else if (teamAuthAction === "confirmCode") confirmTeamCode();
        else if (teamAuthAction === "signOut") await teamAuth.signOut();
        else if (teamAuthAction === "retry") await teamAuth.refreshAccount();
        else if (teamAuthAction === "switchAccount") await teamAuth.signIn(undefined, { switchAccount: true });
        else if (teamAuthAction === "signIn") await teamAuth.signIn();
    } catch (e) { /* shown in the account line */ }
});
if (el.btnTeamAuthCancel) el.btnTeamAuthCancel.addEventListener("click", () => { if (teamAuth) teamAuth.cancelSignIn(); });
if (el.teamAuthCode) el.teamAuthCode.addEventListener("keydown", (e) => { if (e && e.key === "Enter") confirmTeamCode(); });

async function init() {
    if (loadErrors.length) {
        el.loadErrorBanner.textContent = "⚠ Plugin module load error(s):\n" + loadErrors.join("\n");
        el.loadErrorBanner.classList.remove("banner-hidden");
    }
    await initTeamAuth().catch(() => {});
    await restoreSelections();
    if (!render) return; // font check needs render.js; skip if it failed to load

    if (!(await waitForInDesign())) {
        showFontBanner(NOT_READY);
        return;
    }
    const fontCheck = render.checkAudiFont();
    if (!fontCheck.ok) showFontBanner(fontCheck.message);
}

// ---------- Reload = full reset ----------
//
// Returns the panel to a clean start, as if just opened: forgets every
// selection (Excel / CSV, photos, template set, output folder), the matched
// rows, all product statuses, counts, progress and messages — including
// what's stored in localStorage to restore them. Files on disk (INDDs, JPGs,
// output) are NOT touched. After the reset, inputs must be selected and
// Match run again.
//
// The in-memory reset happens first, so the panel is clean even if
// location.reload() doesn't reload it; the reload then re-runs the scripts.
// The panel is already visible after a reload, so its show() callback may not
// fire again — the flag makes the reloaded script run init() itself.
const RELOAD_FLAG = "posterBatch.reloading";

function resetPanel() {
    for (const key of Object.values(STORE)) {
        try { localStorage.removeItem(key); } catch (e) {}
    }
    excelEntry = photosEntry = outputEntry = null;
    palette = null;
    paletteSelected = [];
    paletteExpanded = false;
    renderPalette();
    manifestRows = [];
    templatePaths = [];
    products = new Map();
    statuses = {};
    activeRec = null;
    el.excelPath.textContent = "No file selected";
    el.photosPath.textContent = "No folder selected";
    for (const node of [el.dmSummary, el.matchSummary, el.statusCounts]) {
        node.textContent = "";
    }
    for (const ch of Object.values(channels)) {
        setMessage("", ch);
        ch.fill.style.width = "0%";
        ch.label.textContent = "";
    }
    hideProgress();
    el.resultsBody.innerHTML = "";
    showContext();
    if (el.framesSummary) el.framesSummary.textContent = "";
    showPlacementMode();
    capsuleStore = null;
    if (el.capsuleSummary) el.capsuleSummary.textContent = "";
    if (el.detailsList) el.detailsList.textContent = "";
    detailsCount = 0;
    if (el.btnCapsuleWorkflow) el.btnCapsuleWorkflow.textContent = "Detect with Creative Workflow";
    showDetectStatus(null, 0);
    setCapsuleMessage("");
    updateButtons();
}

el.btnReload.addEventListener("click", () => {
    if (busy) {
        setMessage("A run is still in progress — wait for it to finish, then reload.");
        return;
    }
    resetPanel();
    remember(RELOAD_FLAG, true);
    try { location.reload(); } catch (e) {}
});

// ---------- step 1: inputs ----------

el.btnExcel.addEventListener("click", async () => {
    let entry;
    try {
        entry = await fs.getFileForOpening({ types: ["xlsx"] });
    } catch (e) {
        el.excelPath.textContent = errorText(e);
        return;
    }
    if (!entry) return;
    excelEntry = entry;
    remember(STORE.excel, entry.nativePath);
    el.excelPath.textContent = entry.name;
    updateButtons();
});

el.btnPhotos.addEventListener("click", async () => {
    let entry;
    try {
        entry = await fs.getFolder();
    } catch (e) {
        el.photosPath.textContent = errorText(e);
        return;
    }
    if (!entry) return;
    photosEntry = entry;
    remember(STORE.photos, entry.nativePath);
    el.photosPath.textContent = entry.nativePath;
    updateButtons();
});

// ---------- step 1: color palette (optional, Auto Text Color) ----------
//
// An .ase palette; the selected swatches are the ONLY colours Auto Text
// Color may use for Headline/Subline. No palette or nothing selected → the
// template's own text colours are kept. Everything after this is automatic
// (render.js, per page, on the final composition).

let palette = null;          // { path, name, swatches } (colorpalette.js)
let paletteSelected = [];    // selected swatch ids
let paletteExpanded = false; // all swatches shown, or the first few
const PALETTE_VISIBLE = 5;

function rememberPalette() {
    remember(STORE.palette, palette ? { path: palette.path, selected: paletteSelected } : null);
}

// The selected swatches, for render.js ({ swatches } or null).
function textColorOptions() {
    if (!palette || !colorpalette) return null;
    const swatches = colorpalette.selectedSwatches(palette, paletteSelected);
    return swatches.length ? { swatches } : null;
}

function renderPalette() {
    el.paletteSwatches.innerHTML = "";
    if (!palette) {
        el.btnPalette.textContent = "Select Color Palette…";
        el.palettePath.textContent = "Optional — template text colours are kept";
        return;
    }
    el.btnPalette.textContent = "Change…";
    const n = paletteSelected.length;
    // "none selected" must not read like "these are in use": the swatches
    // below are only SHOWN until clicked (a selected one gets a blue border).
    el.palettePath.textContent = `${palette.name} · ${n ? n + " selected (blue border)" : "none selected — click the colours Auto Text Color may use; until then template colours are kept"}`;
    const list = paletteExpanded ? palette.swatches : palette.swatches.slice(0, PALETTE_VISIBLE);
    for (const sw of list) {
        const b = document.createElement("div");
        b.className = "swatch" + (paletteSelected.indexOf(sw.id) !== -1 ? " selected" : "");
        b.style.backgroundColor = sw.hex;
        b.title = sw.name;
        b.addEventListener("click", () => {
            const i = paletteSelected.indexOf(sw.id);
            if (i === -1) paletteSelected.push(sw.id); else paletteSelected.splice(i, 1);
            rememberPalette();
            renderPalette();
        });
        el.paletteSwatches.appendChild(b);
    }
    const hidden = palette.swatches.length - PALETTE_VISIBLE;
    if (hidden > 0) {
        const more = document.createElement("div");
        more.className = "swatch-more";
        more.textContent = paletteExpanded ? "less" : `+${hidden}`;
        more.title = paletteExpanded ? "Show fewer swatches" : "Show all swatches";
        more.addEventListener("click", () => { paletteExpanded = !paletteExpanded; renderPalette(); });
        el.paletteSwatches.appendChild(more);
    }
}

async function loadPaletteFrom(path, selected) {
    palette = await colorpalette.loadPalette(path);
    const ids = new Set(palette.swatches.map((x) => x.id));
    paletteSelected = (selected || []).filter((id) => ids.has(id));
    rememberPalette();
    renderPalette();
}

async function restorePalette() {
    const saved = recall(STORE.palette);
    if (!saved || !saved.path || !colorpalette || !(await entryFor(saved.path))) { renderPalette(); return; }
    try { await loadPaletteFrom(saved.path, saved.selected); } catch (e) { palette = null; renderPalette(); }
}

el.btnPalette.addEventListener("click", async () => {
    if (!colorpalette) { el.palettePath.textContent = "colorpalette.js failed to load — see the banner above."; return; }
    let entry;
    try {
        entry = await fs.getFileForOpening({ types: ["ase"] });
    } catch (e) {
        el.palettePath.textContent = errorText(e);
        return;
    }
    if (!entry) return;
    try {
        await loadPaletteFrom(entry.nativePath, []);
    } catch (e) {
        palette = null;
        renderPalette();
        el.palettePath.textContent = "Couldn't read the palette: " + errorText(e) + " — template text colours are kept";
    }
});

// ---------- step 2: template (prepare) ----------

el.btnDmPrepare.addEventListener("click", async () => {
    if (!datamerge) {
        el.dmSummary.textContent = "datamerge.js failed to load — see the banner above.";
        return;
    }
    // Same Excel file as Match (step 1).
    const source = excelEntry;
    setBusy(true);
    el.dmSummary.textContent = "Saving a working copy and preparing it…";

    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        // Data Merge only reads CSV/TXT: convert the Excel first. The photos
        // folder (step 1) fills @MainImage only if it's chosen already —
        // preparing the template never requires it.
        let csvPath = source.nativePath;
        if (/\.xlsx$/i.test(source.name)) {
            el.dmSummary.textContent = "Converting Excel to a Data Merge CSV…";
            const conv = await datamerge.excelToDataSource(source, photosEntry);
            csvPath = conv.csvPath;
            el.dmSummary.textContent = "Saving a working copy and preparing it…";
        }
        const result = await datamerge.prepareActiveDocument(csvPath);
        // The prepared copy becomes the template set Generate renders from.
        if (result.saved) {
            setTemplate(result.copyPath);
            await refreshProducts();
        }
        // Short, user-facing summary: one line per page. A page that failed
        // also shows what went wrong; full details stay out of the panel.
        const pageLines = result.pages.map((pg) => {
            if (pg.ok) return `✓ Page ${pg.page}` + (pg.zone ? " · red subject frame ▣" : "");
            const problems = pg.notes.filter((n) => n.startsWith("⚠")).map((n) => "    " + n.replace(/^⚠\s*/, ""));
            return [`⚠ Page ${pg.page}`].concat(problems).join("\n");
        });
        if (!result.saved) pageLines.push("⚠ The template couldn't be saved — press Cmd+S in InDesign.");
        // Layouts are discovered from the template itself — no fixed set.
        if (result.saved && render) {
            try {
                const t = await render.detectTemplateLayouts(result.copyPath);
                if (t.problems.length) pageLines.unshift("⚠ Template structure: " + t.problems.join("; "));
                else pageLines.unshift(t.detected);
                const line = await keepLayoutGeometry(result.copyPath, t.geometry);
                if (line) pageLines.splice(1, 0, line);
            } catch (e) {
                pageLines.push("Layouts not checked: " + errorText(e));
            }
        }
        el.dmSummary.textContent = pageLines.join("\n");
    } catch (e) {
        el.dmSummary.textContent = errorText(e);
    } finally {
        setBusy(false);
    }
});

// ---------- Layout Geometry JSON (Layout Reader, layoutgeometry.js) ----------
// Read automatically with the layout detection after Prepare (same template
// copy, nothing changed) and kept per Template Set: in memory, and in
// <output folder>/layout_geometry.json when an output folder is selected.
// Not used by Generate (placement reads the pages itself, as before) — it is
// the data contract for the future workflow placement step.
const LAYOUT_GEOMETRY_FILE = "layout_geometry.json";
const layoutGeometries = new Map(); // template path (lower case) → geometry JSON

async function saveLayoutGeometries() {
    if (!outputEntry) return false;
    const storage = require("uxp").storage;
    const path = outputEntry.nativePath.replace(/\/+$/, "") + "/" + LAYOUT_GEOMETRY_FILE;
    let doc = { schema: "posterbatch.layout-geometry-store", version: 1, templates: {} };
    try {
        const old = JSON.parse(await (await storage.localFileSystem.getEntryWithUrl("file:" + path)).read());
        if (old && old.templates) doc = old;
    } catch (e) {}
    for (const [k, g] of layoutGeometries) doc.templates[k] = g;
    const f = await storage.localFileSystem.createEntryWithUrl("file:" + path, { overwrite: true });
    await f.write(JSON.stringify(doc, null, 1));
    return true;
}

// Returns the summary line for step 2 ("" when there is nothing to say).
async function keepLayoutGeometry(templatePath, geometry) {
    if (!geometry) return "";
    if (geometry.error) return "⚠ Layout geometry not read: " + geometry.error;
    layoutGeometries.set(String(templatePath).toLowerCase(), geometry);
    let saved = false;
    try { saved = await saveLayoutGeometries(); } catch (e) {}
    const errors = geometry.diagnostics.filter((d) => d.level === "error").length;
    const warnings = geometry.diagnostics.filter((d) => d.level === "warning").length;
    return `${errors ? "⚠" : "✓"} Layout geometry: ${geometry.layouts.length} layout${geometry.layouts.length === 1 ? "" : "s"} read` +
        (errors || warnings ? ` · ${errors ? errors + " error" + (errors === 1 ? "" : "s") : ""}${errors && warnings ? ", " : ""}${warnings ? warnings + " warning" + (warnings === 1 ? "" : "s") : ""}` : "") +
        (saved ? "" : " (kept until an output folder is selected)");
}

// Development only (UXP Developer Tools console): read a Template Set's
// geometry on demand —  await posterBatchDebug.layoutGeometry("/path/X_DataMerge.indd")
// (default: the first Template Set). Read-only.
globalThis.posterBatchDebug = Object.assign(globalThis.posterBatchDebug || {}, {
    async layoutGeometry(path) {
        const p = path || templatePaths[0];
        if (!p || !render) return null;
        const g = await render.readLayoutGeometry(p, { placementMode: placementMode() });
        layoutGeometries.set(String(p).toLowerCase(), g);
        try { await saveLayoutGeometries(); } catch (e) {}
        return g;
    },
    layoutGeometries: () => Object.fromEntries(layoutGeometries),
    // Product geometry: every matched product × Template Set, measured with the
    // product's real copy before placement (render.js measureProductGeometry).
    // Cached in <output folder>/product_geometry.json — products whose copy is
    // unchanged are reused. Read-only for the templates.
    async productGeometry(options) {
        if (!render || !templatePaths.length || !hasMatchedRows()) return null;
        const cache = await loadProductGeometries();
        const res = await render.measureProductGeometry(manifestRows, templatePaths, Object.assign({ cache, placementMode: placementMode() }, options || {}));
        for (const r of res) cache[String(r.templatePath).toLowerCase()] = r.productGeometry;
        try { await saveProductGeometries(cache); } catch (e) {}
        return res;
    },
});

const PRODUCT_GEOMETRY_FILE = "product_geometry.json";

async function loadProductGeometries() {
    if (!outputEntry) return {};
    try {
        const storage = require("uxp").storage;
        const f = await storage.localFileSystem.getEntryWithUrl("file:" + outputEntry.nativePath.replace(/\/+$/, "") + "/" + PRODUCT_GEOMETRY_FILE);
        const j = JSON.parse(await f.read());
        return j && j.templates ? j.templates : {};
    } catch (e) { return {}; }
}

async function saveProductGeometries(templates) {
    if (!outputEntry) return false;
    const storage = require("uxp").storage;
    const f = await storage.localFileSystem.createEntryWithUrl("file:" + outputEntry.nativePath.replace(/\/+$/, "") + "/" + PRODUCT_GEOMETRY_FILE, { overwrite: true });
    await f.write(JSON.stringify({ schema: "posterbatch.product-geometry-store", version: 1, templates }, null, 1));
    return true;
}

// ---------- step 1: output folder ----------

el.btnOutput.addEventListener("click", async () => {
    let entry;
    try {
        entry = await fs.getFolder();
    } catch (e) {
        el.outputPath.textContent = errorText(e);
        return;
    }
    if (!entry) return;
    outputEntry = entry;
    remember(STORE.output, entry.nativePath);
    showContext();
    await refreshProducts();
    await loadCapsule(); // Capsule data lives in the output folder
    setCapsuleMessage("");
    await refreshCapsuleSummary();
    renderTable();
    updateButtons();
});

// Where each matched product's INDD lives for the current template set and
// output folder, and whether it's on disk — so INDDs generated earlier (or
// before a Reload) show up with their remembered status.
async function refreshProducts() {
    products = new Map();
    if (!render || !outputEntry || !templatePaths.length) return;
    for (const rec of manifestRows) {
        if (rec.status !== "matched") continue;
        let found;
        // same naming as Generate (two rows with one name → -2), so every row maps to its own INDD
        try { found = render.inddPathFor(rec, templatePaths[0], outputEntry.nativePath, manifestRows); } catch (e) { continue; }
        products.set(rec, {
            inddPath: found.inddPath,
            subType: found.subType,
            exists: await render.pathExists(found.inddPath),
        });
    }
    // Committed INDDs changed outside the plugin since their Commit (reopen / reload / rematch).
    await checkCommitFiles([...products.keys()], false);
}

el.btnMatch.addEventListener("click", async () => {
    if (!matcher) {
        el.matchSummary.textContent = "matcher.js failed to load — see the banner above.";
        return;
    }
    setBusy(true);
    el.matchSummary.textContent = "Matching…";
    el.resultsBody.innerHTML = "";

    try {
        manifestRows = await matcher.buildManifest(excelEntry, photosEntry);
        await refreshProducts();
    } catch (e) {
        el.matchSummary.textContent = errorText(e);
    } finally {
        setBusy(false);
    }
    await refreshCapsuleSummary();
});

// ---------- product table ----------

const STATE_LABEL = {
    "ready": ["✓ Ready", "status-ready"],
    "committed": ["✓ Committed", "status-ready"],
    "committed-ack": ["✓ Committed", "status-ready"],
    "committed-review": ["⚠ Needs Review", "status-review"],
    "exported": ["✓ Exported", "status-ready"],
    "exported-ack": ["✓ Exported", "status-ready"],
    "exported-review": ["⚠ Needs Review", "status-review"],
    "review": ["⚠ Needs Review", "status-review"],
    "failed": ["Failed", "status-failed"],
    "unchecked": ["Unchecked", "status-muted"],
    "not-generated": ["Not generated", "status-muted"],
    "no-asset": ["No asset", "status-muted"],
};

// Button labels, shared by the product list, the "Working in" bar and ⋯.
const LABEL = {
    open: "Open .indd",
    preview: "Preview Image Batch",
    commit: "Commit .indd",
    recommit: "Recommit .indd",
    more: "⋯",
    extend: "Extend Image",
    reextend: "Re-extend Image",
    useExisting: "Use Existing Extension",
    hide: "Hide Extension",
    show: "Show Extension",
};

function div(className, text) {
    const d = document.createElement("div");
    if (className) d.className = className;
    if (text) d.textContent = text;
    return d;
}

function button(label, onClick, title) {
    const btn = document.createElement("button");
    btn.className = "btn-small";
    btn.textContent = label;
    btn.disabled = busy;
    if (title) btn.title = title;
    btn.addEventListener("click", onClick);
    return btn;
}

// "2026-10-13 14:20" — readable without relying on toLocaleString in UXP.
function shortTime(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Image Extension status of a product (worst page). The image warnings are
// shown by this line instead of the generic warning list.
const IMAGE_WARNING = /image (doesn't cover|needs review)|image \+ extension|image extension|Image check unavailable/i;
const EXTENDED = ["extended", "extended_cached", "re_extended"];
function versionText(image) {
    const v = (image.versions || []).map((x) => "v" + String(x.version).padStart(3, "0"));
    return v.length ? ` (${v.join(", ")})` : "";
}
// One short line per product; details live in ⋯ More actions and the logs.
function imageLine(image) {
    switch (image.status) {
        case "not_required": return ["detail-muted", "Image ✓ Covered"];
        case "extension_available":
        case "extension_required":
        case "awaiting_user":
        case "skipped": return ["detail-warning", "Image ↗ Extension available"];
        case "extending": return ["detail-muted", "Image ⟳ Extending…"];
        case "extended":
        case "extended_cached": return ["detail-muted", "Image ✓ Extended"];
        case "re_extended": return ["detail-muted", "Image ↻ Re-extended"];
        case "extension_hidden": return ["detail-warning", "Image ◌ Extension hidden"];
        case "needs_review": return ["detail-warning", image.overridable
            ? "Image ⚠ Large gap — Extend Image by hand (over the auto limit)" : "Image ⚠ Needs review"];
        default: return ["detail-error", "Image ✗ Check failed"];
    }
}

// Pages that still need an extension (for "Image ↗ 5 pages need extension").
function pagesNeedingExtension(s) {
    const image = (s && s.image) || {};
    if (typeof image.pages === "number" && image.pages > 0 && !image.extension) return image.pages;
    return ((s && s.warnings) || []).filter((w) => /image doesn't cover its frame/.test(w)).length;
}

// Bounding-box (subject) result of the last Generate — status only.
//   Subject ✓ Chosen: Car + Person | Subject ⚠ Whole photo — use Choose Subject |
//   Subject ✓ Detected | Subject — Default placement   (+ "· red frame" when used)
//   Subject ✓ In red frame | Subject ✓ Auto-centred | Subject — Busy photo, normal placement |
//   Subject — Default placement
function subjectLine(s) {
    const subj = s && s.subject;
    if (!subj) return null;
    const c = subj.capsule;
    if (c && (c.status === "missing" || c.status === "stale")) {
        return ["detail-warning", c.status === "stale" ? "Subject ⚠ Missing Detection Data — photo changed since the Capsule import"
            : "Subject ⚠ Missing Detection Data — default placement"];
    }
    const line = originalSubjectLine(subj);
    if (c && line) line[1] += c.status === "manual" ? " · Capsule (adjusted)" : " · Capsule";
    return line;
}

// The subject line with its review state: Missing Detection Data acknowledged at
// Commit → grey (like the other notices), otherwise amber. [line, isDetection]
function subjectLineFor(s) {
    const line = subjectLine(s);
    const detection = !!(line && /Missing Detection Data/.test(line[1]));
    if (detection && reviewSplit(s).acknowledged.some((w) => /Missing Detection Data/.test(w)) && !reviewSplit(s).open.some((w) => /Missing Detection Data/.test(w))) line[0] = "detail-muted";
    return [line, detection];
}

// The original plugin's subject status line (any subject source).
function originalSubjectLine(subj) {
    if (subj.inFrame) return ["detail-muted", "Subject ✓ In red frame"];
    // Custom Subject Frames chosen, but no frame could be used for this product.
    if (subj.mode === "frames" && subj.zones) {
        return ["detail-warning", subj.wholePhoto
            ? "Subject — Red frame not used: busy photo (adjust by hand if needed)"
            : "Subject — Red frame not used: no subject found" + (subj.reason ? ` (${String(subj.reason).slice(0, 60)})` : "")];
    }
    if (subj.wholePhoto) {
        return [subj.mode === "frames" && subj.zones ? "detail-warning" : "detail-muted",
            "Subject — Busy photo, normal placement (adjust by hand if needed)"];
    }
    return subj.detected ? ["detail-muted", "Subject ✓ Auto-centred"] : ["detail-muted", "Subject — Default placement"];
}

// Capsule mode: the stored Capsule data changed after this INDD was made
// (imported for a photo that had none, or edited) → "Regenerate to apply".
function capsulePendingLine(rec, s) {
    if (!capsuleMod || !s || !s.subject || !s.updatedAt) return null;
    const entry = capsuleEntryFor(rec);
    if (!entry || !entry.auto) return null;
    const changed = [entry.auto.importedAt, entry.manual && entry.manual.editedAt]
        .concat(Object.values(entry.layouts || {}).map((l) => l.editedAt)).filter(Boolean).some((t) => t > s.updatedAt);
    return changed ? ["detail-warning", "Subject ↻ Capsule data changed — Regenerate .indd to apply"] : null;
}

// Which Image Extension controls a product shows.
function extensionControls(s) {
    const image = (s && s.image) || {};
    const st = image.status;
    // needs_review + overridable: only over the automatic limit — still
    // extendable by hand (after a warning, see extendRow).
    const extend = st === "extension_available" || st === "extension_required" || st === "skipped" || st === "awaiting_user" ||
        (st === "needs_review" && !!image.overridable);
    // An extension is on the INDD (also when only some pages are extended).
    const hasExt = !!image.extension || EXTENDED.indexOf(st) !== -1 || st === "extension_hidden";
    return {
        extend,
        reextend: hasExt && !extend, // same dialog — one button is enough
        hide: hasExt && st !== "extension_hidden",
        show: st === "extension_hidden",
    };
}

// PURE. The earlier Commit / Export of a product whose current warnings were
// not all acknowledged (grey: history, not the current state) — null otherwise.
function commitHistoryLine(state, s) {
    const d = displayState(state, s);
    if (d !== "committed-review" && d !== "exported-review") return null;
    const issue = commitFileIssue(s);
    if (issue) {
        const what = { changed: "the .indd was changed after Commit", unreadable: "the .indd can't be read",
            unverified: "no file record (committed before file checks)" }[issue];
        return ["detail-muted", d === "exported-review" ? `Exported ${shortTime(s.exportedAt)} — ${what}; Recommit .indd before exporting again`
            : `Committed ${shortTime(s.committedAt)} — ${what}; not exported until you Recommit .indd`];
    }
    if (contrastNeedsReview(s)) return ["detail-muted", d === "exported-review" ? `Exported ${shortTime(s.exportedAt)} — contrast not verified for this file version; Recommit .indd before exporting again`
        : `Committed ${shortTime(s.committedAt)} — contrast not verified for this file version; not exported until you Recommit .indd`];
    if (d === "committed-review") return ["detail-muted", `Committed ${shortTime(s.committedAt)} — warnings not acknowledged; not exported until you Recommit .indd`];
    if (d === "exported-review") return ["detail-muted", `Exported ${shortTime(s.exportedAt)} — warnings not acknowledged since; Recommit .indd before exporting again`];
    return null;
}

// PURE. The image line, grey instead of amber when its warnings were
// acknowledged at Commit (and no new image warning came up).
function imageLineFor(s) {
    const line = imageLine(s.image);
    const split = reviewSplit(s);
    if (line[0] === "detail-warning" && split.acknowledged.some((w) => IMAGE_WARNING.test(w)) && !split.open.some((w) => IMAGE_WARNING.test(w))) line[0] = "detail-muted";
    return line;
}

// Short status lines under a product name: image status, an error, or a
// count of other warnings. The full text is in ⋯ More actions.
function detailLines(rec, state, s) {
    const lines = [];
    if (rec.status !== "matched") {
        lines.push(["detail-muted", rec.notes || "No image matched this row"]);
        return lines;
    }
    if (state === "unchecked") lines.push(["detail-muted", "Existing .indd — not checked yet"]);
    if (s && s.error) lines.push(["detail-error", "✗ " + String(s.error).split(" — ")[0].slice(0, 80)]);
    const image = s && s.image;
    if (image) lines.push(imageLineFor(s));
    let skipDetection = false;
    if (s && s.subject && s.subject.mode === "frames" && s.subject.zones && !s.subject.inFrame) {
        const [line, detection] = subjectLineFor(s);
        if (line) lines.push(line);
        skipDetection = detection;
    }
    // Capsule data imported / edited after this INDD was generated.
    const pending = capsulePendingLine(rec, s);
    if (pending) lines.push(pending);
    lines.push(...warningSummary(s, { skipDetection }));
    const contrast = contrastLine(s);
    if (contrast) lines.push(contrast);
    const history = commitHistoryLine(state, s);
    if (history) lines.push(history);
    return lines;
}

// Warnings grouped by what the designer has to do, one short line per group
// with a count (page-level texts stay in ⋯ → View details):
//   ✗ technical failure (red) · ⚠ design / readability review (yellow) ·
//   ⚠ quality note (muted — not an error). Image coverage warnings are left
//   out: the Image line already says it.
const WARNING_GROUPS = [
    { test: /MainImage frame is empty/i, cls: "detail-error", text: "✗ Image missing", notice: "missing-image notice" },
    { test: /Missing Detection Data/i, cls: "detail-warning", text: "⚠ Missing Detection Data", notice: "detection notice" },
    { test: /before the subject change/i, cls: "detail-warning", text: "⚠ Re-check image extension (subject changed)", notice: "extension notice" },
    { test: /low text contrast/i, cls: "detail-warning", text: "⚠ Low text contrast", notice: "contrast notice" },
    { test: /doesn't fit its frame|broken across lines/i, cls: "detail-warning", text: "⚠ Text doesn't fit", notice: "text-fit notice" },
    { test: /red subject frame|subject is bigger|part of the subject|busy image|covers the whole photo/i, cls: "detail-warning", text: "⚠ Subject placement", notice: "placement notice" },
    { test: /resolution|\bppi\b/i, cls: "detail-muted", text: "⚠ Low effective resolution", notice: "resolution notice" },
];

// Open warnings: one amber (or red / muted) line per group with a count.
// Warnings acknowledged at Commit: one grey line for all of them —
// "4 contrast notices, 1 text-fit notice · acknowledged" (third element { acknowledged: true }:
// the product list adds "View details"). The texts themselves are unchanged.
// options.skipDetection: the subject line already shows Missing Detection Data.
function warningSummary(s, options) {
    const image = s && s.image;
    const skipDetection = !!(options && options.skipDetection);
    const shown = (w) => !(image && IMAGE_WARNING.test(w)) && !(s.subject && s.subject.wholePhoto && /covers the whole photo/.test(w)) &&
        !(skipDetection && /Missing Detection Data/.test(w));
    const split = reviewSplit(s);
    const group = (list) => {
        const counts = new Map();
        let other = 0;
        for (const w of list.filter(shown)) {
            const g = WARNING_GROUPS.find((x) => x.test.test(w));
            if (g) counts.set(g, (counts.get(g) || 0) + 1); else other++;
        }
        return { counts, other };
    };
    const lines = [];
    // Pages whose Firefly request failed (last Extend), while still not covered.
    const failed = Number((s && s.extendFailed) || 0);
    if (failed && image && ["extension_available", "extension_required", "needs_review", "failed"].indexOf(image.status) !== -1) {
        lines.push(["detail-error", `✗ Image extension failed · ${failed}`]);
    }
    const open = group(split.open);
    const stale = contrastState(s) === "stale";
    for (const g of WARNING_GROUPS) if (open.counts.has(g)) lines.push([g.cls, `${g.text} · ${open.counts.get(g)}` + (stale && g.notice === "contrast notice" ? " (old scores — measured before the file changed)" : "")]);
    if (open.other) lines.push(["detail-warning", `⚠ Other warnings · ${open.other}`]);
    // all acknowledged groups on ONE grey line (one "View details")
    const ack = group(split.acknowledged);
    const notice = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
    const parts = WARNING_GROUPS.filter((g) => ack.counts.has(g)).map((g) => notice(ack.counts.get(g), g.notice));
    if (ack.other) parts.push(notice(ack.other, "other notice"));
    if (parts.length) lines.push(["detail-muted", parts.join(", ") + " · acknowledged", { acknowledged: true }]);
    return lines;
}

// Short status for the Product actions dialog:
//   Subject ✓ Detected | Subject — Default placement
//   Image ↗ Extension available · 5 pages · 4 plans | Image ✓ Extended · 5 pages
function productStatusLines(s, state) {
    const out = [];
    const [subj, detection] = subjectLineFor(s);
    if (subj) out.push(subj);
    const image = s && s.image;
    if (image) {
        const [cls, text] = imageLineFor(s);
        const extendedPages = (image.versions || []).length;
        const need = pagesNeedingExtension(s);
        const plans = (image.plans || []).length;
        let counts = "";
        if (extendedPages && image.status !== "extension_available") counts = `${extendedPages} page${extendedPages === 1 ? "" : "s"}`;
        else if (need) counts = `${need} page${need === 1 ? "" : "s"}` + (plans ? ` · ${plans} plan${plans === 1 ? "" : "s"}` : "");
        out.push([cls, counts ? `${text} · ${counts}` : text]);
    }
    // same review / acknowledgement lines as the product list, plus the Commit state
    const history = state ? commitHistoryLine(state, s) : null;
    const d = state ? displayState(state, s) : "";
    const done = d === "committed" || d === "committed-ack" ? `Committed ${shortTime(s.committedAt)}` : d === "exported" || d === "exported-ack" ? `Exported ${shortTime(s.exportedAt)}` : "";
    const contrast = contrastLine(s);
    return out.concat(warningSummary(s, { skipDetection: detection }), contrast ? [contrast] : [], history ? [history] : done ? [["detail-muted", done]] : []);
}

// Page-level details for "View details" (collapsed): readable, without plan
// ids or pixel numbers — those stay in the logs.
function productDetailText(rec, p, s) {
    const out = [p.inddPath.split("/").pop()];
    if (rec.imagePath) out.push("Photo: " + rec.imagePath.split("/").pop());
    if (s && s.subject && !s.subject.detected && s.subject.reason) out.push("Subject: " + s.subject.reason);
    const c = s && s.subject && s.subject.capsule;
    if (c && c.status !== "missing" && c.status !== "stale") {
        out.push(`Capsule: ${c.file || "imported"} · box ${c.boxSource === "auto" ? "as imported" : "adjusted"} · focal point ${c.focalSource === "auto" ? "as imported" : "adjusted"} (not used by placement)` +
            (c.edges && c.edges.length ? ` · box touches the photo's ${c.edges.join(" / ")} edge` : "") +
            (c.layoutEdits && c.layoutEdits.length ? ` · layout-specific: ${c.layoutEdits.join(", ")}` : ""));
    }
    const split = reviewSplit(s);
    if (split.acknowledged.length) {
        out.push(`Acknowledged at Commit${s.acknowledgedAt ? " " + shortTime(s.acknowledgedAt) : ""}: ${split.acknowledged.length} warning${split.acknowledged.length === 1 ? "" : "s"} (marked ✓ below — not fixed, accepted as they are)`);
    }
    const cs = contrastState(s);
    if (cs === "stale") out.push("Contrast: the .indd changed after the last APCA check — the contrast scores below are OLD (not re-measured). Regenerate / Re-extend to re-measure, or review it at Commit.");
    else if (cs === "reviewed") out.push(`Contrast: reviewed manually ${shortTime(s.contrastReview.at)} for this file version — not an APCA measurement.`);
    else if (cs === "unknown" && s) out.push("Contrast: no record of an APCA check for this file version (made before contrast tracking) — Commit asks for a review.");
    for (const w of ((s && s.warnings) || []).slice(0, 8)) {
        out.push((split.acknowledged.indexOf(w) !== -1 ? "✓ " : "• ") + (cs === "stale" && /low text contrast/i.test(w) ? "(old score) " : "") + String(w)
            .replace(/\s*—\s*extension required.*$/i, "")
            .replace(/\s*\(?plan EXT_[0-9a-f]{8}\)?/gi, "")
            .replace(/[,;]?\s*[+−-]?\d+(\.\d+)?\s*px/gi, ""));
    }
    if (s && s.error) out.push("✗ " + s.error);
    if (s && s.exportedAt) out.push("Exported " + shortTime(s.exportedAt));
    else if (s && s.committedAt) out.push("Committed " + shortTime(s.committedAt));
    return out.join("\n");
}

// The product list: one block per Excel row / photo folder —
//   line 1: product name · status
//   then  : detail lines (image, warnings, errors, commit time)
//   last  : actions (Open .indd · Preview Image Batch · Commit .indd · ⋯),
//           wrapping onto more lines in a narrow panel.
function renderTable() {
    el.resultsBody.innerHTML = "";
    for (const rec of manifestRows) {
        const row = div("product-row " + (rec.status === "matched" ? "row-matched" : "row-skipped") +
            (activeRec === rec ? " row-active" : ""));
        const state = rowState(rec);
        const p = products.get(rec);
        const s = p ? getStatus(p.inddPath) : null;

        const head = div("product-head");
        head.appendChild(div("product-name", rec.headline || "(no headline)"));
        const [label, cls] = STATE_LABEL[displayState(state, s)];
        head.appendChild(div("product-status " + cls, label));
        row.appendChild(head);

        for (const [cls2, text, extra] of detailLines(rec, state, s)) {
            const line = row.appendChild(div("product-detail " + cls2, text));
            if (extra && extra.acknowledged) {
                // "4 contrast notices · acknowledged · View details" → Product settings, Details open
                const sep = document.createElement("span");
                sep.textContent = " · ";
                line.appendChild(sep);
                const link = document.createElement("span");
                link.className = "product-detail-link";
                link.textContent = "View details";
                link.addEventListener("click", () => { if (!busy) productActions(rec, { details: true }); });
                line.appendChild(link);
            }
        }

        if (rec.status === "matched") {
            const actions = div("product-actions");
            const hasIndd = !!(p && p.exists);
            const open = button(LABEL.open, () => openRow(rec), p ? p.inddPath : "");
            // Commit again = save + check again, new Commit time, back in the Export queue.
            const commit = s && s.committedAt
                ? button(LABEL.recommit, () => commitRow(rec), "Save + check this .indd again and commit it again — it goes back into the Export queue (no JPG export here)")
                : button(LABEL.commit, () => commitRow(rec), "Save + check this .indd and mark it Committed (no JPG export — that's step 4)");
            open.disabled = busy || !hasIndd;
            commit.disabled = busy || !hasIndd;
            actions.appendChild(open);
            actions.appendChild(commit);
            const more = button(LABEL.more, () => moreMenu(rec), "More actions");
            more.disabled = busy || !p;
            actions.appendChild(more);
            row.appendChild(actions);
        }
        el.resultsBody.appendChild(row);
    }
    renderActiveProduct();
    updateCounts();
}

// ---------- the product INDD the designer is working in ----------
//
// When InDesign's front document is one of the product INDDs, its row is
// highlighted and its actions (Preview · Commit · ⋯) appear in the bottom
// bar — no need to find it in a long table. Polled once a second (cheap; no
// reliable document-activation event in this UXP DOM), skipped during runs.

let activeRec = null;

function renderActiveProduct() {
    el.activeActions.innerHTML = "";
    el.activeStatus.innerHTML = "";
    if (!activeRec || !products.get(activeRec)) {
        el.activeProduct.classList.add("hidden");
        return;
    }
    const rec = activeRec;
    const p = products.get(rec);
    const s = getStatus(p.inddPath);
    el.activeName.textContent = rec.headline;
    const subj = subjectLine(s);
    if (subj) el.activeStatus.appendChild(div(subj[0], subj[1]));
    const c = extensionControls(s);
    if (s && s.image) {
        const need = c.extend ? pagesNeedingExtension(s) : 0;
        el.activeStatus.appendChild(need
            ? div("detail-warning", `Image ↗ ${need} page${need === 1 ? "" : "s"} need${need === 1 ? "s" : ""} extension`)
            : div(...imageLine(s.image)));
    }
    // Inline: the one image action that applies now; the rest is in ⋯.
    if (c.extend) el.activeActions.appendChild(button(LABEL.extend, () => extendWithPrompt(rec, "extend"))); // prompt + confirmation, then extendRow
    if (c.hide) el.activeActions.appendChild(button(LABEL.hide, () => toggleExtension(rec, false), "Turn the extension off to see the original layout"));
    if (c.show) el.activeActions.appendChild(button(LABEL.show, () => toggleExtension(rec, true)));
    el.activeActions.appendChild(button(LABEL.more, () => moreMenu(rec), "More actions"));
    el.activeProduct.classList.remove("hidden");
}

function pollActiveDocument() {
    if (busy || !render || !products.size) return;
    const path = String(render.activeDocumentPath() || "").toLowerCase();
    let found = null;
    if (path) {
        for (const [rec, p] of products) {
            if (p.inddPath.toLowerCase() === path) { found = rec; break; }
        }
    }
    if (found !== activeRec) {
        activeRec = found;
        renderTable();
    }
}

setInterval(pollActiveDocument, 1000);

// "10 rows · 10 matched · 10 existing INDDs found" — the INDD count only once
// a template set and output folder say where to look.
function updateMatchSummary() {
    if (!manifestRows.length) return;
    const matched = manifestRows.filter((r) => r.status === "matched").length;
    const parts = [`${manifestRows.length} rows`, `${matched} matched`];
    if (outputEntry && templatePaths.length) {
        const existing = [...products.values()].filter((p) => p.exists).length;
        parts.push(`${existing} existing INDD${existing === 1 ? "" : "s"} found`);
    }
    el.matchSummary.textContent = parts.join(" · ");
}

function updateCounts() {
    const n = { ready: 0, review: 0, committed: 0, exported: 0, failed: 0, unchecked: 0, "not-generated": 0 };
    for (const rec of manifestRows) {
        const st = rowState(rec);
        // a committed product with unacknowledged warnings counts as Need Review
        const d = (st === "committed" || st === "exported") ? displayState(st, getStatus(products.get(rec).inddPath)) : st;
        const key = /-review$/.test(d) ? "review" : st;
        if (key in n) n[key]++;
    }
    const parts = [`${n.ready} Ready`, `${n.review} Need Review`];
    if (n.committed) parts.push(`${n.committed} Committed`);
    if (n.exported) parts.push(`${n.exported} Exported`);
    if (n.failed) parts.push(`${n.failed} Failed`);
    if (n.unchecked) parts.push(`${n.unchecked} Unchecked`);
    if (n["not-generated"]) parts.push(`${n["not-generated"]} Not generated`);
    el.statusCounts.textContent = manifestRows.length ? parts.join(" · ") : "";
    updateMatchSummary();
    updateButtons();
}

// ---------- generate (all / one product) ----------

// New image status from a fresh check, keeping what the check can't know:
// the flavour of "extended" (cached / re-extended), versions, plans, and a
// needs_review / skipped decision while the image still doesn't cover.
function mergeImageStatus(old, fresh) {
    const keep = (extra) => Object.assign({}, fresh, {
        versions: fresh.versions || (old && old.versions) || null,
        plans: fresh.plans || (old && old.plans) || null,
    }, extra || {});
    if (!old) return keep();
    // Remember the flavour while hidden, restore it when shown again.
    const flavour = EXTENDED.indexOf(old.status) !== -1 ? old.status : old.extendedAs;
    if (fresh.status === "extension_hidden") return keep({ extendedAs: flavour || "extended" });
    if (fresh.status === "extended" && flavour) return keep({ status: flavour });
    if (fresh.status === "extension_available" && !fresh.extension &&
        ["needs_review", "skipped", "failed"].indexOf(old.status) !== -1) {
        return keep({ status: old.status, text: old.text, overridable: !!old.overridable, maxRatio: old.maxRatio || 0 });
    }
    return keep();
}

// Records a generateIndds() result in the status store.
function recordGeneration(result) {
    for (const g of result.generated) {
        setStatus(g.inddPath, {
            status: g.warnings.length ? "review" : "ready",
            warnings: g.warnings.map((w) => w.replace(/^WARNING /, "")),
            inputWarnings: g.warnings.map((w) => w.replace(/^WARNING /, "")).filter((w) => INPUT_WARNING.test(w)),
            error: "",
            committedAt: null,
            exportedAt: null,
            image: g.image || null,
            subject: g.subject || null,
            extendFailed: 0,
        });
    }
    for (const f of result.failed) {
        // An INDD that's open in InDesign was not touched — keep its status.
        if (/is open in InDesign/.test(f.error)) continue;
        setStatus(f.inddPath, { status: "failed", error: f.error, warnings: [] });
    }
}

// runType: "generate" (Generate All) | "regenerate" (one product, ⋯) |
// "apply_subject_change" (Edit Subject Placement → Save & Regenerate).
// Every run is ADDED to generation_log.csv (with run_id + run_type) and
// catalogued in generation_history.csv — see render.recordGenerationRun.
async function runGenerate(rows, title, runType) {
    setBusy(true);
    startProgress(channels.generate, "Generating", title);
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        const result = await render.generateIndds(rows, templatePaths, outputEntry.nativePath,
            progressTo(channels.generate), { placementMode: placementMode(), textColor: textColorOptions(),
                placementSource: placementSource(), allRows: manifestRows });
        try {
            result.logRecord = await render.recordGenerationRun(outputEntry.nativePath, result, runType || "generate", rows.map((r) => r.headline));
        } catch (e) {
            // Never fail a generation because of its log — but say so.
            result.logRecord = { error: "generation_log.csv could not be written: " + errorText(e) };
        }
        recordGeneration(result);
        // the version each generated INDD's contrast was measured on (after its final save)
        for (const g of result.generated) await recordContrastFile(g.inddPath, true, !!g.textColor);
        await refreshProducts();
        const wp = result.workflowPlacement;
        if (wp && wp.active && wp.fallbackPages) { placementState = { state: "fallback", text: `${wp.fallbackPages} page${wp.fallbackPages === 1 ? "" : "s"} placed with Local Placement (plan outdated or missing).` }; showPlacementStatus(); }
        return result;
    } finally {
        setBusy(false);
    }
}

el.btnGenerate.addEventListener("click", async () => {
    if (!render) {
        setMessage("render.js failed to load — see the banner above.", channels.generate);
        return;
    }
    // Generate All replaces existing INDDs — including any manual edits.
    await refreshProducts();
    // Capsule mode: photos without Capsule data only with an explicit OK.
    if (!(await confirmCapsuleCoverage(manifestRows))) return;
    if (!(await confirmWorkflowPlans(manifestRows))) return;
    const existing = [...products.values()].filter((p) => p.exists).length;
    if (existing) {
        const go = await showDialog("Generate All .indd",
            `${existing} product INDD(s) already exist and will be replaced — manual edits in them will be lost.\n\n` +
            "To rebuild just one product, use its ⋯ → Regenerate .indd instead.",
            [{ label: "Replace and Generate All .indd", value: "go", danger: true }]);
        if (go !== "go") return;
    }
    try {
        const result = await runGenerate(manifestRows, "Generating INDDs…", "generate");
        // Image Extension (phases 1–2): one record per page — frame / graphic
        // bounds, detected underfill, source-pixel expansion, status.
        await render.writeLog([JSON.stringify(result.imageChecks || [], null, 2)],
            outputEntry.nativePath + "/image_extension_log.json");
        await render.writeLog([result.imageReport || ""], outputEntry.nativePath + "/image_extension_log.txt");
        const review = result.generated.filter((g) => g.warnings.length).length;
        const toExtend = result.generated.filter((g) => g.image && g.image.status === "extension_available").length;
        const extendPages = (result.imageChecks || []).filter((r) => r.status === "extension_required").length;
        summarize(`✓ Generated ${result.generated.length} INDD(s)` +
            (review ? ` · ⚠ ${review} need review` : "") +
            (result.failed.length ? ` · ✗ ${result.failed.length} failed` : "") +
            (toExtend ? ` · ↗ ${toExtend} product(s) can be extended — use Extend Image` : "") +
            (extendPages ? ` (${extendPages} page(s); one shared Creative Workflow generation per product on Extend)` : "") +
            workflowPlacementText(result.workflowPlacement) +
            " — logs: generation_log.csv, image_extension_log.txt / .json", result, channels.generate,
            (result.templates || []).map((t) => t.detected).join("\n"));
    } catch (e) {
        setMessage(errorText(e), channels.generate);
    }
});

// " · Creative Workflow plans: N page(s), M local" for the Generate summary ("" = Local).
function workflowPlacementText(wp) {
    if (!wp) return "";
    if (!wp.active) return " · Creative Workflow plans unavailable — local placement";
    return ` · Creative Workflow plans: ${wp.appliedPages} page(s)` + (wp.fillPages ? ` · ${wp.fillPages} Fill (Content-Aware Fit)` : "") +
        (wp.fallbackPages ? ` · ⚠ ${wp.fallbackPages} with Local Placement (plan outdated or missing — see generation_log.csv)` : "");
}

// ---------- per-product actions ----------

function itemFor(rec) {
    const p = products.get(rec);
    return p ? { rec, subType: p.subType, inddPath: p.inddPath } : null;
}

async function openRow(rec) {
    const p = products.get(rec);
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        await render.openIndd(p.inddPath);
    } catch (e) {
        setMessage(errorText(e), channels.generate);
    }
}

// Runs exportFromIndds() for one or more products and records the outcome.
// Runs exportFromIndds() for one or more products in one of three modes and
// records the outcome:
//   "preview" — temporary low-res JPGs (step 4 area)
//   "commit"  — save + check, mark Committed, NO JPGs (step 3 area)
//   "export"  — final JPGs of Committed products, mark Exported (step 4 area)
//   acknowledge: "commit" only — the warning texts the designer accepted in
//                "Acknowledge & Commit" (recorded only if still found now)
// Final export passes each product's acknowledged warnings: any other warning
// found now keeps that product out (render.exportFromIndds → unacknowledged).
//   contrastReviewed: "commit" only — the designer confirmed "I reviewed the
//                contrast in the current document" (stored as Reviewed manually
//                for the fingerprinted version; required when contrast is stale / unknown)
// Two items for the same INDD are processed once (result.duplicates).
async function runExport(items, mode, title, skipIfWarnings, acknowledge, contrastReviewed) {
    const seenPaths = new Set(), duplicates = [];
    items = items.filter((i) => { const k = String(i.inddPath).toLowerCase(); if (seenPaths.has(k)) { duplicates.push(i); return false; } seenPaths.add(k); return true; });
    const channel = mode === "commit" ? channels.generate : channels.export;
    const verb = { preview: "Previewing", commit: "Committing", export: "Exporting" }[mode];
    setBusy(true);
    startProgress(channel, verb, title);
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        const result = await render.exportFromIndds(items, outputEntry.nativePath, progressTo(channel), {
            preview: mode === "preview",
            checkOnly: mode === "commit",
            skipIfWarnings: !!skipIfWarnings,
            acknowledged: mode === "export" ? Object.fromEntries(items.map((i) => [i.inddPath, ((getStatus(i.inddPath) || {}).acknowledgedWarnings) || []])) : null,
            carriedWarnings: Object.fromEntries(items.map((i) => [i.inddPath, inputWarnings(getStatus(i.inddPath))])),
            saveOpenEdits: [], // never: Commit saves only through Save & Review (render.saveOpenDocument), before its checks
        });
        result.duplicates = duplicates;
        // Commit: fingerprint each committed INDD AFTER exportFromIndds saved it.
        const prints = {};
        if (mode === "commit") {
            for (const o of result.items) {
                if (o.error) continue;
                prints[o.inddPath] = await inddFingerprint(o.inddPath, true);
                const fp = prints[o.inddPath];
                if (fp && fp.sha256) observeFile(o.inddPath, fp);
                // stale / unknown contrast: no Commit without an explicit manual review
                o.contrast = contrastState(getStatus(o.inddPath));
                if (o.committed && fp && fp.sha256 && (o.contrast === "stale" || o.contrast === "unknown") && !contrastReviewed) {
                    o.committed = false;
                    o.needsContrastReview = true;
                }
            }
        }
        const now = new Date().toISOString();
        for (const o of result.items) {
            if (o.error && !o.warnings.length) continue; // couldn't check (or refused: open with unsaved changes) — keep the old status
            const patch = { status: o.warnings.length ? "review" : "ready", warnings: o.warnings, error: "" };
            // Image coverage (original + extension) re-checked on every page.
            const old = getStatus(o.inddPath);
            if (o.image) patch.image = mergeImageStatus(old && old.image, o.image);
            // Preview and a Commit check that doesn't commit (skipped for
            // warnings / cancelled Recommit) keep the earlier Commit and its
            // acknowledgement: the output didn't change. A warning nobody
            // acknowledged shows as Needs Review and keeps it out of Export.
            if (mode === "commit" && o.committed) {
                const ack = o.warnings.filter((w) => (acknowledge || []).indexOf(w) !== -1);
                patch.committedAt = now;
                patch.exportedAt = null;
                patch.acknowledgedWarnings = ack.length ? ack : null;
                patch.acknowledgedAt = ack.length ? now : null;
                const fp = prints[o.inddPath];
                patch.commitFile = fp && fp.sha256 ? Object.assign({}, fp, { at: now }) : null; // unreadable → unverified → not exportable
                if (fp && fp.sha256 && contrastReviewed && (o.contrast === "stale" || o.contrast === "unknown")) patch.contrastReview = { sha256: fp.sha256, at: now };
                patch.commitFileChanged = null;
                fileIssues.delete(String(o.inddPath).toLowerCase());
            }
            if (mode === "export" && o.exported) patch.exportedAt = now;
            setStatus(o.inddPath, patch);
        }
        return result;
    } finally {
        setBusy(false);
    }
}

async function previewRow(rec) {
    const item = itemFor(rec);
    try {
        const result = await runExport([item], "preview", `Previewing ${rec.headline}…`);
        if (await checkCommitFiles([rec], false)) renderTable();
        const o = result.items[0];
        let opened = "";
        if (o.folder) {
            try {
                // "" = opened; otherwise an error text (e.g. permission denied).
                opened = await uxp.shell.openPath(o.folder, "Show the preview JPGs");
            } catch (e) {
                opened = String(e);
            }
        }
        const head = o.error ? `✗ Preview of ${rec.headline} failed`
            : o.warnings.length ? `⚠ Preview of ${rec.headline} — ${o.warnings.length} warning(s)`
            : `✓ Preview of ${rec.headline} — no warnings`;
        summarize(head, result, channels.export,
            [o.warnings.length ? "⚠ " + o.warnings.join("\n⚠ ") : "",
                opened ? `Couldn't open ${o.folder} automatically: ${opened}` : ""].filter(Boolean).join("\n"));
    } catch (e) {
        setMessage(errorText(e), channels.export);
    }
}

// Commit = save + check this INDD and mark it Committed. No JPGs (step 4).
async function commitRow(rec) {
    const item = itemFor(rec);
    try {
        // Unsaved changes → Save & Review: the open INDD is saved ONCE (never closed);
        // everything below then validates the SAVED file — fingerprint, warnings
        // (incl. carried ones), APCA validity — like any other Commit.
        let savedNow = false;
        const openState = await render.inddOpenState(item.inddPath);
        if (openState.open && openState.modified) {
            const go = await showDialog("Unsaved Changes",
                `${item.inddPath.split("/").pop()} has unsaved changes` + (openState.uncertain ? " (or an open document with the same name has)" : "") + ".\nSave them, then review before committing.",
                [{ label: "Save & Review", value: "go" }]);
            if (go !== "go") { setMessage(`Not committed — ${rec.headline}: unsaved changes left as they are (nothing saved).`, channels.generate); return; }
            savedNow = !!(await render.saveOpenDocument(item.inddPath)).saved;
        }
        // First pass refuses to commit a product with warnings / unverified contrast…
        let result = await runExport([item], "commit", `Committing ${rec.headline}…`, true);
        let o = result.items[0];
        const contrastCheck = o.contrast === "stale" || o.contrast === "unknown";
        if (!o.committed && !o.error && (o.warnings.length || contrastCheck)) {
            // …so the designer decides explicitly.
            // Compact confirmations without a details section; the warnings with their
            // scores are in Product settings → Details.
            const shown = o.warnings.slice();
            const n = shown.length;
            const before = getStatus(item.inddPath) || {};
            const recommit = !!before.committedAt;
            const plural = n === 1 ? "" : "s";
            const go = contrastCheck
                ? await showDialog("Contrast Not Verified",
                    "The text contrast hasn't been checked for this version.\nReview it visually before committing." +
                    (n ? `\n${n} warning${plural} will be acknowledged.` : ""),
                    [{ status: [["dialog-note", "Manual review does not count as an APCA check."]] },
                        { label: "Reviewed & Commit", value: "go" }])
                : await showDialog(recommit ? "Recommit with Warnings" : "Commit with Warnings",
                    `${n} warning${plural} will stay visible as notices.\nAcknowledging doesn't fix ${n === 1 ? "it" : "them"}.`,
                    [{ label: "Acknowledge & Commit", value: "go" }]);
            if (go !== "go") {
                const still = getStatus(item.inddPath);
                if (savedNow) { // the explicit save stays; no new Commit or acknowledgement
                    setMessage(`Saved, not committed — ${rec.headline}: review cancelled. The saved .indd needs review before Export.`, channels.generate);
                    return;
                }
                setMessage(still && still.committedAt ? `Not recommitted — ${rec.headline} keeps its earlier Commit` +
                    (displayState(rowState(rec), still).endsWith("-review") ? " (its warnings still need review before Export)." : " and acknowledgement.")
                    : `⚠ Not committed: ${rec.headline} needs review.`, channels.generate);
                return;
            }
            result = await runExport([item], "commit", `Committing ${rec.headline}…`, false, shown, contrastCheck);
            o = result.items[0];
        }
        // "failed" only for a real error — never for something that just needs review
        const head = o.committed ? `✓ Committed ${rec.headline} — ready for Export`
            : o.unsavedEdits ? `⚠ Not committed: ${rec.headline} — ${o.error}`
            : o.needsContrastReview ? `⚠ Not committed: ${rec.headline} — contrast not verified for this version`
            : !o.error && o.warnings.length ? `⚠ Not committed: ${rec.headline} needs review`
            : `✗ Commit of ${rec.headline} failed`;
        summarize(head + (savedNow && !o.committed ? " (the .indd was saved)" : ""), result, channels.generate);
    } catch (e) {
        setMessage(errorText(e), channels.generate);
    }
}

// ---------- Image Extension (per product, the designer's choice) ----------
//
// Nothing is generated or changed in an INDD without this choice:
//   no existing extension:  Extend image · Skip
//   existing extension:     Use existing extension · Re-extend image · Skip
// Extend image and Re-extend image both make NEW Firefly generation(s) — in
// the default consistent batch mode ONE master generation for the product,
// clipped by every eligible page (more only if one can't serve them all).
// No automatic reuse; every generation is a new version in generated_assets/.
// Only "Use existing extension" applies stored versions. The result appears
// on the INDD's extendImage layer; the original Image layer is never changed.
//   mode: "extend" (Extend Image) · "regenerate" (Re-extend Image) ·
//         "use_existing" (Use Existing Extension, no Firefly call)
//   prompt: optional Firefly prompt, typed in the Product actions dialog
// The prompt comes from extendWithPrompt() (Extend / Re-extend); Use Existing has none.
async function extendRow(rec, mode, prompt) {
    const p = products.get(rec);
    const s = getStatus(p.inddPath) || {};
    const previous = s.image || {};
    const choice = mode || "extend";
    prompt = choice === "use_existing" ? "" : String(prompt || "").slice(0, 1024); // Firefly's limit
    const item = itemFor(rec);
    if (!(await stopIfUnsaved([rec]))) return; // Extend saves the INDD — not with someone's unsaved edits in it
    // Over the automatic limit: say so and let the designer decide.
    if (choice !== "use_existing" && previous.status === "needs_review" && previous.overridable) {
        const pct = previous.maxRatio ? Math.round(previous.maxRatio * 100) : null;
        const go = await showDialog("Large extension",
            (pct ? `This photo needs about ${pct}% new image` : "This photo needs a lot of new image") +
            " — more than the 50% automatic limit. The Creative Workflow can still try, but the generated part may look less natural. " +
            "Check it before Commit.",
            [{ label: "Extend Anyway", value: "go" }]);
        if (go !== "go") return;
    }
    setBusy(true);
    setStatus(p.inddPath, { image: Object.assign({}, previous, { status: "extending" }) });
    startProgress(channels.generate, choice === "regenerate" ? "Re-extending" : "Extending", `Extending ${rec.headline}…`);
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        const result = await render.extendProductImage(item, outputEntry.nativePath, choice, progressTo(channels.generate),
                { prompt, allowLarge: true, textColor: textColorOptions() });
        try {
            await render.writeLog(result.logLines, outputEntry.nativePath + "/image_extension_apply_log.jsonl");
        } catch (e) {}
        setMessage(recordExtendResult(rec, previous, result, choice).join("\n"), channels.generate);
        if (result.saved) await recordContrastFile(p.inddPath, !!result.textColor, true);
    } catch (e) {
        setStatus(p.inddPath, { image: previous });
        setMessage(errorText(e), channels.generate);
    } finally {
        setBusy(false);
    }
}

// Stores an extendProductImage() result as the product's status (Ready when
// nothing else needs review) and returns the message lines for it.
function recordExtendResult(rec, previous, result, choice) {
    const p = products.get(rec);
    const failedPages = result.generations.filter((x) => x.error);
    // a new extension answers "re-check the extension after the subject change"
    const carried = inputWarnings(getStatus(p.inddPath)).filter((w) => w !== EXTENSION_AFTER_SUBJECT_CHANGE);
    const all = withInputWarnings(result.warnings, { inputWarnings: carried });
    setStatus(p.inddPath, {
        status: all.length ? "review" : "ready",
        warnings: all, inputWarnings: carried, error: "", committedAt: null, exportedAt: null,
        image: mergeImageStatus(previous, result.image),
        // for the row's "✗ Image extension failed · n" (real failures only —
        // not test-limit skips or "no stored extension" for Use Existing)
        extendFailed: failedPages.filter((x) => !/^skipped|no existing extension/i.test(String(x.error))).length,
    });
    const applied = result.pages.filter((x) => x.applied).length;
    const head = applied
        ? `✓ ${choice === "regenerate" ? "Re-extended" : "Extended"} ${rec.headline} — ${applied} page(s)` +
          (result.newGenerations ? ` · ${result.newGenerations} new Creative Workflow generation(s)` : " · existing extension, no Creative Workflow run") +
          (result.batchMode === "consistent" && result.units.length ? ` · ${result.units.length === 1 ? "1 shared master" : result.units.length + " masters"}` : "") +
          (result.newGenerations && result.prompt ? ` · prompt "${result.prompt}"` : "") +
          (result.warnings.length ? ` · ⚠ ${result.warnings.length} warning(s) — Review` : " · Ready")
        : `✗ ${rec.headline} was not extended`;
    return [head].concat(failedPages.map((x) => `✗ ${x.layout} (${x.planId}): ${x.error}`));
}

// ---------- Extend All Images ----------
//
// One deliberate click for every product whose image doesn't cover its frame
// yet (status "extension available"): the same Extend image as the product's
// own button, product after product — default consistent batch = one Firefly
// generation per product. Products already extended, skipped by the designer,
// needing review or without an INDD are left alone. The INDDs are opened in
// the background, saved and closed again (an INDD that is open stays open).
function extendableRows() {
    return manifestRows.filter((rec) => {
        const p = products.get(rec);
        if (!p || !p.exists) return false;
        const st = ((getStatus(p.inddPath) || {}).image || {}).status;
        return st === "extension_available" || st === "extension_required";
    });
}

el.btnExtendAll.addEventListener("click", async () => {
    const rows = extendableRows();
    if (!rows.length) return;
    const answer = await showDialog("Extend All Images in Creative Workflow",
        `${rows.length} product${rows.length === 1 ? "" : "s"} need${rows.length === 1 ? "s" : ""} image extension.`,
        [{ label: `Extend ${rows.length} product${rows.length === 1 ? "" : "s"}`, value: "go" }],
        { input: { label: "Prompt (optional)", placeholder: "e.g. wet asphalt road, evening light" } });
    if (answer.value !== "go") return;
    const prompt = answer.text.slice(0, 1024);
    setBusy(true);
    startProgress(channels.generate, "Extending", `Extending ${rows.length} product(s)…`);
    const lines = [];
    const log = [];
    let extended = 0, failed = 0;
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        for (let i = 0; i < rows.length; i++) {
            const rec = rows[i];
            const p = products.get(rec);
            const previous = (getStatus(p.inddPath) || {}).image || {};
            progressTo(channels.generate)(i, rows.length, rec.headline);
            setStatus(p.inddPath, { image: Object.assign({}, previous, { status: "extending" }) });
            renderTable();
            try {
                const result = await render.extendProductImage(itemFor(rec), outputEntry.nativePath, "extend", null,
                    { prompt, background: true, textColor: textColorOptions() });
                log.push(...result.logLines);
                const msg = recordExtendResult(rec, previous, result, "extend");
                if (result.saved) await recordContrastFile(p.inddPath, !!result.textColor, true);
                if (result.pages.some((x) => x.applied)) extended++; else failed++;
                lines.push(...msg.filter((l) => l.startsWith("✗")));
            } catch (e) {
                failed++;
                setStatus(p.inddPath, { image: previous });
                lines.push(`✗ ${rec.headline}: ${errorText(e)}`);
            }
            progressTo(channels.generate)(i + 1, rows.length, rec.headline);
        }
        try { await render.writeLog(log, outputEntry.nativePath + "/image_extension_apply_log.jsonl"); } catch (e) {}
        const ready = rows.filter((r) => rowState(r) === "ready").length;
        setMessage([`✓ Extended ${extended} of ${rows.length} product(s)` + (failed ? ` · ✗ ${failed} not extended` : "") +
            ` · ${ready} now Ready — log: image_extension_apply_log.jsonl`].concat(lines.slice(0, 8),
            lines.length > 8 ? [`…and ${lines.length - 8} more — see the log.`] : []).join("\n"), channels.generate);
    } catch (e) {
        setMessage(errorText(e), channels.generate);
    } finally {
        setBusy(false);
    }
});

// Show / Hide Extension: toggles the INDD's extendImage layer (the original
// Image layer is untouched either way). Hidden = the JPG would show the
// uncovered strip, so the product goes back to Review until shown again.
async function toggleExtension(rec, visible) {
    const p = products.get(rec);
    const old = (getStatus(p.inddPath) || {}).image;
    setBusy(true);
    try {
        if (!(await waitForInDesign())) throw new Error(NOT_READY);
        const result = await render.setExtensionVisible(itemFor(rec), visible);
        const all = withInputWarnings(result.warnings, getStatus(p.inddPath));
        setStatus(p.inddPath, {
            status: all.length ? "review" : "ready",
            warnings: all, committedAt: null, exportedAt: null,
            image: mergeImageStatus(old, result.image),
        });
        // the background changed, contrast was not re-measured → older APCA results are stale
        if (result.saved) await recordContrastFile(p.inddPath, false);
        setMessage(`${visible ? "Extension shown" : "Extension hidden"} — ${rec.headline}` +
            (result.saved ? "" : " (INDD has other unsaved edits — not saved; Commit saves it)"), channels.generate);
    } catch (e) {
        setMessage(errorText(e), channels.generate);
    } finally {
        setBusy(false);
    }
}

// ⋯ Product settings — ONE dialog for a product (mockup "Product settings"):
//   header (product name + "Product settings") · status summary (subject, image)
//   with Review warnings / errors right below · Preview + Regenerate INDD ·
//   SUBJECT PLACEMENT: Edit Placement + "Advanced options" (detect, check,
//   import Capsule data) · IMAGE EXTENSION: Re-extend / Extend + "More options"
//   (Use Existing, Hide / Show) · footer: Output folder · Details · Close.
// Creative Workflow actions are marked (cw) — they may use credits. Extend /
// Re-extend open the prompt + confirmation dialog directly (extendWithPrompt).

// PURE. The status summary from productStatusLines():
//   rows: [{ icon: "ok"|"warn"|"error"|"info", label, meta }] (subject, image)
//   alerts: [[cls, text]] — every other line (Review warnings, errors), shown as is
function productSummary(statusLines) {
    const rows = [], alerts = [];
    const icon = (sym) => (sym === "✓" || sym === "↻" ? "ok" : sym === "✗" ? "error" : sym === "⚠" || sym === "↗" || sym === "◌" ? "warn" : "info");
    for (const line of statusLines || []) {
        const m = /^(Subject|Image) (✓|⚠|↗|⟳|◌|✗|—|↻) (.*)$/.exec(String(line[1]));
        if (!m) { alerts.push(line); continue; }
        const [, kind, sym, rest] = m;
        if (kind === "Subject") {
            const adjusted = /\(adjusted\)/.test(rest);
            const text = rest.replace(/\s*·\s*Capsule( \(adjusted\))?$/, "");
            if (sym === "✓") rows.push({ icon: "ok", label: "Subject ready", meta: text + (adjusted ? " · adjusted" : "") });
            else if (sym === "⚠") rows.push({ icon: line[0] === "detail-muted" ? "info" : "warn", label: /photo changed/.test(text) ? "Photo changed" : "Subject data missing", meta: "Default placement" + (line[0] === "detail-muted" ? " · acknowledged" : "") });
            else rows.push({ icon: line[0] === "detail-warning" ? "warn" : "info", label: "Subject placed", meta: text.replace(/\s*\(adjust by hand if needed\)/, "") });
        } else {
            const parts = rest.split(" · ");
            const name = parts[0], count = (parts.find((p) => /\bpages?\b/.test(p)) || "");
            const label = { "Extended": "Image extended", "Re-extended": "Image re-extended", "Covered": "Image covers all frames", "Extension available": "Extension available",
                "Extending…": "Extending…", "Extension hidden": "Extension hidden" }[name] || name;
            const ic = icon(sym);
            rows.push({ icon: ic === "warn" && line[0] === "detail-muted" ? "info" : ic, label, meta: count }); // grey = acknowledged at Commit
        }
    }
    return { rows, alerts };
}

// PURE. The dialog's entries (showDialog, variant "product") for one product.
//   x.title: product name · x.exists: the product INDD exists
//   x.statusLines: productStatusLines() (summary + Review warnings / errors)
//   x.capsule: null | { status: "missing"|"stale"|"auto"|"manual", canCheckPlacement }
//   x.image: null | { controls: extensionControls(s), stored, status, pages }
//   x.details: productDetailText() (file, photo, Capsule file / time, all warnings)
function productDialogEntries(x) {
    const entries = [{ pdHeader: { title: x.title || "" } }];
    const sum = productSummary(x.statusLines);
    if (!x.exists && !sum.rows.length) sum.rows.push({ icon: "info", label: "INDD not generated yet", meta: "" });
    entries.push({ pdSummary: sum });
    entries.push({ pdPrimary: x.exists
        ? [{ label: "Preview", value: "preview" }, { label: "Regenerate .indd", value: "regenerate" }]
        : [{ label: "Generate .indd", value: "regenerate" }] });
    const cap = x.capsule;
    if (cap) {
        const cst = cap.status;
        // "…": opens its own confirmation before anything is sent
        // short labels (fit a narrow window); the note next to them says "Creative Workflow · uses credits"
        const detect = { label: cst === "missing" || cst === "stale" ? "Detect Subject…" : "Re-detect Subject…", value: "capsule_workflow", cw: true };
        const check = cap.canCheckPlacement ? { label: "Check Placement…", value: "capsule_place", cw: true } : null;
        const importGroup = { group: "Capsule JSON", items: [{ label: "Paste Capsule JSON (Step 3)", value: "capsule_paste" },
            { label: cst === "missing" ? "Import Capsule JSON File…" : "Re-import Capsule JSON File…", value: "capsule_import" }] };
        let desc = "Adjust the subject position and framing across layouts.", descClass = "", action, note = "";
        if (cst === "auto" || cst === "manual") action = { label: "Edit Subject Placement…", value: "capsule_edit" };
        else if (cst === "stale") { desc = "The photo changed after the Capsule import."; descClass = "warn"; action = { label: "Keep Capsule Data for Changed Photo…", value: "capsule_keep" }; }
        else { desc = "No Capsule subject data for this photo yet."; descClass = "warn"; action = detect; note = "Detection runs a Creative Workflow and uses credits."; }
        const advanced = [];
        if (action.value !== "capsule_workflow") advanced.push(detect);
        if (check) advanced.push(check);
        advanced.push(importGroup);
        entries.push({ pdSection: { title: "Subject placement", desc, descClass, action, note, more: { label: "Advanced options", items: advanced } } });
    }
    const img = x.image;
    if (img) {
        const c = img.controls || {};
        const n = img.pages || 0, pages = `${n} page${n === 1 ? "" : "s"}`;
        if (img.status === "extending") {
            entries.push({ pdSection: { title: "Image extension", desc: "Extending… — wait for the run to finish.", descClass: "" } });
        } else {
            let action = null;
            if (c.extend) action = { label: LABEL.extend + "…", value: "extend", cw: true };
            else if (img.stored) action = { label: LABEL.reextend + "…", value: "reextend", cw: true };
            const more = [];
            if (img.stored) more.push({ label: LABEL.useExisting, value: "use_existing" });
            if (c.hide) more.push({ label: LABEL.hide, value: "hide" });
            if (c.show) more.push({ label: LABEL.show, value: "show" });
            const st = img.status;
            const desc = st === "extension_hidden" ? "Extension hidden — the original layout is shown."
                : ["extended", "extended_cached", "re_extended"].indexOf(st) !== -1 ? `Background extended across ${pages}.`
                : st === "needs_review" ? "Needs more new image than the automatic limit — check before Commit."
                : c.extend ? `Extension available for ${n ? pages : "this product"}.` : "Image extension results are stored for this product.";
            if (action || more.length) {
                entries.push({ pdSection: { title: "Image extension", desc, descClass: st === "needs_review" || st === "extension_hidden" ? "warn" : "",
                    action, note: action ? "A new generation runs the Creative Workflow and uses credits." : "", more: more.length ? { label: "More options", items: more, open: !action } : null } });
            }
        }
    }
    entries.push({ pdFooter: { links: [{ label: "Open Output Folder", value: "output" }], details: x.details, detailsOpen: !!x.detailsOpen } });
    return entries;
}

async function productActions(rec, options) {
    const p = products.get(rec);
    await checkCommitFiles([rec], false); // reopening a product re-checks its committed INDD
    const s = getStatus(p.inddPath);
    const c = extensionControls(s);
    const image = (s && s.image) || {};
    const stored = (image.plans || []).some((x) => x.cachedVersion) || EXTENDED.indexOf(image.status) !== -1 ||
        image.status === "extension_hidden" || !!image.extension;
    // This photo's Capsule data (live status).
    let capsule = null;
    if (capsuleMod && rec.imagePath && outputEntry) {
        await loadCapsule();
        const entry = capsuleEntryFor(rec);
        const cst = capsuleMod.entryStatus(entry, entry ? await capsuleMod.photoFingerprint(rec.imagePath) : null);
        capsule = { status: cst, canCheckPlacement: !!(placementMod && templatePaths.length) };
    }
    const extendedPages = (image.versions || []).length;
    const entries = productDialogEntries({
        title: rec.headline, exists: p.exists, statusLines: productStatusLines(s, rowState(rec)), capsule,
        image: p.exists && s && s.image ? { controls: c, stored, status: image.status,
            pages: extendedPages && image.status !== "extension_available" ? extendedPages : pagesNeedingExtension(s) } : null,
        details: productDetailText(rec, p, s), detailsOpen: !!(options && options.details),
    });
    const choice = await showDialog(rec.headline, "", entries, { variant: "product", windowTitle: "Product settings", closeLabel: "Close" });
    if (choice === "capsule_workflow") await detectWithWorkflow(rec);
    if (choice === "capsule_place") await checkPlacementWithWorkflow(rec, null);
    if (choice === "capsule_paste") await pasteForRow(rec);
    if (choice === "capsule_import") await importCapsuleForRow(rec);
    if (choice === "capsule_edit") await editSubjectRow(rec);
    if (choice === "capsule_keep") await acceptChangedPhotoRow(rec);
    if (choice === "preview") await previewRow(rec);
    if (choice === "regenerate") await regenerateRow(rec);
    if (choice === "output") await openOutputFolder(p.subType);
    if (choice === "extend") await extendWithPrompt(rec, "extend");
    if (choice === "reextend") await extendWithPrompt(rec, "regenerate");
    if (choice === "use_existing") await extendRow(rec, "use_existing");
    if (choice === "hide") await toggleExtension(rec, false);
    if (choice === "show") await toggleExtension(rec, true);
}

// Extend / Re-extend Image: the optional prompt + confirmation (a Creative
// Workflow run that may use credits), then extendRow() — unchanged.
async function extendWithPrompt(rec, mode) {
    const again = mode === "regenerate";
    const answer = await showDialog(again ? LABEL.reextend : LABEL.extend,
        `${rec.headline}\n\n` + (again
            ? "Generates a NEW extension with the Creative Workflow — this may use credits. Earlier extensions stay stored (More → Use Existing Extension)."
            : "Generates the image extension with the Creative Workflow — this may use credits."),
        [{ label: again ? "Generate New Extension" : "Generate Extension", value: "go", cw: true }],
        { input: { label: "Prompt (optional)", placeholder: "e.g. wet asphalt road, evening light" } });
    if (!answer || answer.value !== "go") return;
    await extendRow(rec, mode, answer.text);
}

// Kept name for the ⋯ buttons.
const moreMenu = productActions;

// Product INDDs open in InDesign WITH unsaved changes are never closed or
// replaced: names them and returns false (the designer saves or closes them
// first). True when none of the rows' INDDs has unsaved changes.
async function stopIfUnsaved(rows) {
    const unsaved = [];
    for (const r of rows) {
        const p = products.get(r);
        if (p && p.exists && (await render.inddOpenState(p.inddPath)).modified) unsaved.push(r);
    }
    if (!unsaved.length) return true;
    await showDialog("Unsaved changes",
        `${unsaved.map((r) => products.get(r).inddPath.split("/").pop()).join(", ")} ${unsaved.length === 1 ? "is" : "are"} open in InDesign with unsaved changes.\n\n` +
        "Save (File → Save) or close " + (unsaved.length === 1 ? "it" : "them") + " yourself, then try again. Nothing was changed.", [], { closeLabel: "OK" });
    setMessage(`Nothing regenerated: ${unsaved.map((r) => r.headline).join(", ")} ha${unsaved.length === 1 ? "s" : "ve"} unsaved changes in InDesign.`, channels.generate);
    return false;
}

// Rebuilds ONE product's INDD, then opens it ("jumps" to it) in InDesign.
// An INDD that's open is closed first — only after the user confirmed that
// manual edits will be discarded, and never with unsaved changes: then
// nothing happens until the designer saves or closes it.
async function regenerateRow(rec) {
    const p = products.get(rec);
    if (p.exists && !(await stopIfUnsaved([rec]))) return;
    if (!(await confirmCapsuleCoverage([rec]))) return;
    if (!(await confirmWorkflowPlans([rec]))) return;
    const open = p.exists && (await render.inddOpenState(p.inddPath)).open;
    if (p.exists) {
        const go = await showDialog("Regenerate .indd?",
            "Regenerating will replace the current INDD and may discard manual edits. Continue?" +
            (open ? "\n\nThis INDD is open in InDesign (no unsaved changes) — it will be closed first." : ""),
            [{ label: "Regenerate", value: "go", danger: true }]);
        if (go !== "go") return;
    }
    try {
        if (open) await render.closeIndd(p.inddPath);
        const result = await runGenerate([rec], `Regenerating ${rec.headline}…`, "regenerate");
        if (result.generated.length) {
            await render.openIndd(result.generated[0].inddPath);
            summarize(`✓ Regenerated ${rec.headline} — opened in InDesign`, result, channels.generate);
        } else {
            summarize(`✗ Regenerate of ${rec.headline} failed`, result, channels.generate);
        }
    } catch (e) {
        setMessage(errorText(e), channels.generate);
    }
}

// Opens output/<type> — or, before anything was committed, the nearest
// folder that exists (output/, then the selected root).
async function openOutputFolder(subType) {
    const root = outputEntry.nativePath.replace(/\/+$/, "");
    const candidates = [render.outputFolderFor(root, subType), root + "/output", root];
    let folder = root;
    for (const c of candidates) {
        if (await render.pathExists(c)) { folder = c; break; }
    }
    let opened = "";
    try { opened = await uxp.shell.openPath(folder, "Show the output folder"); } catch (e) { opened = String(e); }
    if (opened) setMessage(`Couldn't open ${folder} automatically: ${opened}`, channels.export);
}

// ---------- step 3: Commit All Ready ----------

// Saves + checks every Ready (not yet committed) INDD and marks it Committed
// — no JPGs. A product with warnings now is skipped and marked Review.
el.btnCommitAll.addEventListener("click", async () => {
    const items = readyRows().map(itemFor).filter(Boolean);
    try {
        const result = await runExport(items, "commit", `Committing ${items.length} ready product(s)…`, true);
        const committed = result.items.filter((o) => o.committed).length;
        const contrast = result.items.filter((o) => !o.committed && o.needsContrastReview && !o.warnings.length).length;
        const toReview = result.items.filter((o) => !o.committed && o.warnings.length).length;
        const unsaved = result.items.filter((o) => !o.committed && o.unsavedEdits).length;
        const failed = result.items.filter((o) => !o.committed && !o.warnings.length && !o.needsContrastReview && !o.unsavedEdits).length;
        summarize(`✓ Committed ${committed} product(s)` +
            (toReview ? ` · ⚠ ${toReview} need review (skipped)` : "") +
            (contrast ? ` · ⚠ ${contrast} need a contrast review — commit ${contrast === 1 ? "it" : "them"} one by one` : "") +
            (unsaved ? ` · ⚠ ${unsaved} open with unsaved changes — commit ${unsaved === 1 ? "it" : "them"} one by one (Save & Review)` : "") +
            (failed ? ` · ✗ ${failed} failed` : "") +
            (committed ? " — ready for Export" : ""), result, channels.generate);
    } catch (e) {
        setMessage(errorText(e), channels.generate);
    }
});

// ---------- step 4: Export All Committed ----------

// Exports the final JPGs of every Committed product (they were checked and
// approved at Commit, so nothing is skipped for warnings here) and marks
// them Exported. To re-export a product after editing it: Commit it again.
el.btnExport.addEventListener("click", async () => {
    // Committed products with a warning nobody acknowledged stay out (their
    // Commit and any earlier JPGs are left as they are).
    // Every committed INDD is verified by content hash first; a changed,
    // unreadable or unverifiable one stays out — the others still export.
    const committed = committedRows();
    await checkCommitFiles(exportableRows(), true);
    const eligible = exportableRows();
    const held = { warnings: 0, changed: 0, unreadable: 0, unverified: 0, unsaved: 0, contrast: 0 };
    for (const r of committed) {
        if (eligible.indexOf(r) !== -1) continue;
        const st = getStatus(products.get(r).inddPath);
        held[commitFileIssue(st) || (contrastNeedsReview(st) ? "contrast" : "warnings")]++;
    }
    const items = eligible.map(itemFor).filter(Boolean);
    try {
        const result = await runExport(items, "export", `Exporting ${items.length} committed product(s)…`, false);
        const exported = result.items.filter((o) => o.exported).length;
        let refused = 0;
        for (const o of result.items) {
            if (o.exported) continue;
            if (o.unsavedEdits) { held.unsaved++; refused++; } else if (o.unacknowledged && o.unacknowledged.length) { held.warnings++; refused++; }
        }
        const heldCount = Object.values(held).reduce((a, b) => a + b, 0);
        const why = [held.warnings && `${held.warnings} with warnings not acknowledged`, held.changed && `${held.changed} changed after Commit`,
            held.unsaved && `${held.unsaved} open with unsaved changes`, held.unreadable && `${held.unreadable} .indd not readable`,
            held.unverified && `${held.unverified} without a file record`, held.contrast && `${held.contrast} contrast not verified`].filter(Boolean).join(", ");
        const failed = result.items.length - exported - refused;
        await render.writeLog(result.logLines, outputEntry.nativePath + "/export_log.csv");
        summarize(`✓ Exported ${exported} product(s)` +
            (heldCount ? ` · ⚠ ${heldCount} not exported — ${why} (Recommit .indd to review)` : "") +
            (result.duplicates && result.duplicates.length ? ` · ⚠ ${result.duplicates.length} duplicate reference(s) to the same .indd exported once` : "") +
            (failed ? ` · ✗ ${failed} failed` : "") +
            " — log: export_log.csv", result, channels.export);
    } catch (e) {
        setMessage(errorText(e), channels.export);
    }
});

// Registering entrypoints.setup() is what actually makes InDesign bind
// require("indesign")'s "app" — confirmed via Adobe community reports: without
// it, "app" can come back undefined indefinitely, not just briefly during a
// startup race. init() (which touches "app" via the font check) now runs from
// the panel's own show() lifecycle callback instead of unconditionally at
// script-load time.
let shown = false;
function initOnce() {
    if (shown) return;
    shown = true;
    init();
}
try {
    uxp.entrypoints.setup({
        panels: {
            posterBatchPanel: {
                show() { initOnce(); },
            },
        },
    });
} catch (e) {
    // setup() can only be registered once per plugin load; after a panel
    // Reload it may refuse — the bridge is already bound by then.
}
if (recall(RELOAD_FLAG)) {
    try { localStorage.removeItem(RELOAD_FLAG); } catch (e) {}
    initOnce();
}
