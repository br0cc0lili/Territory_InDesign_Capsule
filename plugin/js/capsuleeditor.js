// capsuleeditor.js — the "Edit Subject Placement" window ("Subject & Layout", Capsule mode).
//
// Shows the ORIGINAL product photo with
//   • the imported Capsule bounding box (dashed) and focal point (hollow)
//   • the box / focal point being edited (solid box with corner handles,
//     filled marker) — drag to move, drag a corner to resize, drag the marker
//   • exact values as numbers (0..1 shares of the photo), as a fallback to dragging
// and, on Preview Placement, one small diagram per layout made by the
// EXISTING placement (render.js previewPlacementForPage → placement.js):
// page, image frame, text areas, red subject frame, the placed photo and the
// subject. Nothing here changes an InDesign document — the panel saves the
// edit and regenerates (index.js).
//
// showCapsuleEditor(options) resolves with
//   { action: "apply_layout" | "apply_all", layoutId, values: { boundingBox, focalPoint } }
// or null (Cancel / Esc).
//
// Coordinates: the photo is shown scaled to fit maxWidth × maxHeight with its
// aspect kept; shares (0..1) map to preview pixels by × preview size — the
// same top-left convention as Capsule and the subject box.

/* global require, document, window */

const EDITOR = {
    maxWidth: 500,
    maxHeight: 330,
    windowWidth: 560,
    maxWindowHeight: 760,
    handlePx: 7,        // corner handle half-size for hit-testing
    focalPx: 7,         // focal marker radius for hit-testing
    minShare: 0.01,     // smallest box side (share of the photo)
    diagram: 150,       // Placement details diagram box (px)
};

// ---------- pure helpers (tested offline) ----------

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r6 = (v) => Math.round(v * 1e6) / 1e6; // the import's precision (capsule.js)

// Preview size that fits maxWidth × maxHeight with the photo's aspect.
function fitSize(pixelSize, maxWidth, maxHeight) {
    const w = pixelSize && pixelSize.width > 0 ? pixelSize.width : 4;
    const h = pixelSize && pixelSize.height > 0 ? pixelSize.height : 3;
    const s = Math.min((maxWidth || EDITOR.maxWidth) / w, (maxHeight || EDITOR.maxHeight) / h);
    return { width: Math.round(w * s), height: Math.round(h * s) };
}

// share box → preview pixels { left, top, width, height } (unrounded)
function boxToPreview(box, size) {
    return { left: box.x * size.width, top: box.y * size.height, width: box.width * size.width, height: box.height * size.height };
}

// preview pixels → share box (clamped to the photo)
function previewToBox(rect, size) {
    const x = clamp(rect.left / size.width, 0, 1), y = clamp(rect.top / size.height, 0, 1);
    return { x: r6(x), y: r6(y), width: r6(clamp(rect.width / size.width, 0, 1 - x)), height: r6(clamp(rect.height / size.height, 0, 1 - y)) };
}

function pointToPreview(p, size) { return { left: p.x * size.width, top: p.y * size.height }; }
function previewToPoint(px, size) { return { x: r6(clamp(px.left / size.width, 0, 1)), y: r6(clamp(px.top / size.height, 0, 1)) }; }

// What a press at preview point pt grabs: "focal" | "nw" | "ne" | "sw" | "se" | "move" | null.
function hitTest(pt, box, focal, size) {
    if (focal) {
        const f = pointToPreview(focal, size);
        if (Math.hypot(pt.left - f.left, pt.top - f.top) <= EDITOR.focalPx + 2) return "focal";
    }
    if (!box) return null;
    const b = boxToPreview(box, size), h = EDITOR.handlePx;
    const corners = { nw: [b.left, b.top], ne: [b.left + b.width, b.top], sw: [b.left, b.top + b.height], se: [b.left + b.width, b.top + b.height] };
    for (const [k, [x, y]] of Object.entries(corners)) if (Math.abs(pt.left - x) <= h && Math.abs(pt.top - y) <= h) return k;
    if (pt.left >= b.left && pt.left <= b.left + b.width && pt.top >= b.top && pt.top <= b.top + b.height) return "move";
    return null;
}

// The box after dragging by (dx, dy) shares from the start box.
//   mode "move": keeps the size, stays inside the photo
//   mode "nw"/"ne"/"sw"/"se": that corner follows, the opposite one stays;
//   never smaller than minShare, never outside the photo
function dragBox(start, mode, dx, dy) {
    const m = EDITOR.minShare;
    if (mode === "move") {
        return { x: r6(clamp(start.x + dx, 0, 1 - start.width)), y: r6(clamp(start.y + dy, 0, 1 - start.height)), width: start.width, height: start.height };
    }
    let x0 = start.x, y0 = start.y, x1 = start.x + start.width, y1 = start.y + start.height;
    if (mode === "nw" || mode === "sw") x0 = clamp(x0 + dx, 0, x1 - m); else x1 = clamp(x1 + dx, x0 + m, 1);
    if (mode === "nw" || mode === "ne") y0 = clamp(y0 + dy, 0, y1 - m); else y1 = clamp(y1 + dy, y0 + m, 1);
    return { x: r6(x0), y: r6(y0), width: r6(x1 - x0), height: r6(y1 - y0) };
}

function dragPoint(start, dx, dy) {
    return { x: r6(clamp(start.x + dx, 0, 1)), y: r6(clamp(start.y + dy, 0, 1)) };
}

// A typed value: a number in 0..1, else NaN.
function parseShare(text) {
    const s = String(text == null ? "" : text).trim().replace(",", ".");
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    const v = Number(s);
    return v >= 0 && v <= 1 ? v : NaN;
}

// The six fields → { values, errors }. The box must stay inside the photo.
function valuesFromFields(f) {
    const errors = [];
    const n = {};
    for (const k of ["x", "y", "width", "height", "fx", "fy"]) {
        n[k] = parseShare(f[k]);
        if (isNaN(n[k])) errors.push(`${k} must be a number from 0 to 1`);
    }
    if (!errors.length) {
        if (n.width < EDITOR.minShare || n.height < EDITOR.minShare) errors.push(`width and height must be at least ${EDITOR.minShare}`);
        if (n.x + n.width > 1.0001) errors.push("x + width must not exceed 1");
        if (n.y + n.height > 1.0001) errors.push("y + height must not exceed 1");
    }
    if (errors.length) return { values: null, errors };
    return { values: { boundingBox: { x: r6(n.x), y: r6(n.y), width: r6(Math.min(n.width, 1 - n.x)), height: r6(Math.min(n.height, 1 - n.y)) }, focalPoint: { x: r6(n.fx), y: r6(n.fy) } }, errors };
}

// Page geometry [top, left, bottom, right] → diagram pixels inside a box
// of maxPx: { scale, size: { width, height }, rect(bounds) → { left, top, width, height } }.
// The view spans the page plus anything sticking out of it (bleed frames).
function diagramTransform(pageBounds, extraBounds, maxPx) {
    const all = [pageBounds].concat((extraBounds || []).filter(Boolean));
    const t = Math.min(...all.map((b) => b[0])), l = Math.min(...all.map((b) => b[1]));
    const b = Math.max(...all.map((x) => x[2])), r = Math.max(...all.map((x) => x[3]));
    const scale = Math.min(maxPx / (r - l), maxPx / (b - t));
    return {
        scale,
        size: { width: Math.round((r - l) * scale), height: Math.round((b - t) * scale) },
        rect: (bb) => ({ left: (bb[1] - l) * scale, top: (bb[0] - t) * scale, width: (bb[3] - bb[1]) * scale, height: (bb[2] - bb[0]) * scale }),
    };
}

// One line for a preview diagram (existing placement numbers) — kept for the
// Placement Details (scale / fill / zoom stay out of the default view).
function previewSummary(pv) {
    const head = `${pv.layout.size} ${pv.layout.position}`;
    if (pv.kind === "fill") return `${head} · Fill (Content-Aware Fit)`;
    if (pv.kind === "zone") return `${head} · red frame · scale ×${pv.stats.scale}`;
    const s = pv.stats || {};
    return s.frameFill != null ? `${head} · fills ${Math.round(s.frameFill * 100)}% of the frame` + (s.zoom > 1 ? ` · ×${s.zoom}` : "") : `${head} · default placement`;
}

// PURE. "1200x1200" + "bottom" → "1200×1200 Bottom" (card / selector name).
function layoutName(layout) {
    const pos = String((layout && layout.position) || "");
    return `${String((layout && layout.size) || "").replace("x", "×")} ${pos.charAt(0).toUpperCase()}${pos.slice(1)}`.trim();
}

const within = (inner, outer, tol) => !!inner && !!outer && inner[0] >= outer[0] - tol && inner[1] >= outer[1] - tol && inner[2] <= outer[2] + tol && inner[3] <= outer[3] + tol;

// PURE. One designer-facing status for a layout preview (previewPlacementForPage
// result) — the planner's decisions are not changed, only summarised:
//   { level: "review" | "extension" | "info" | "ready", label, text }
// Never "Ready" while a blocking warning is open. Filling an edge-to-edge
// layout (subject bigger than / off the red frame) is expected — shown as
// information, not as an error — unless the subject really leaves the image frame.
// ctx.fullImageChosen: the designer set the box to (nearly) the whole photo
// themselves — the red frame not being used is then intended, not a problem.
function layoutStatus(pv, ctx) {
    const st = primaryLayoutStatus(pv, ctx);
    const also = [];
    const covered = pv && pv.graphicBounds && pv.frameBounds ? within(pv.frameBounds, pv.graphicBounds, 0.5) : true;
    const needsExt = !covered || ((pv && pv.notes) || []).some((x) => /doesn't cover the whole image frame/.test(x));
    if (needsExt && st.label !== "Extension needed") also.push("Extension needed");
    if (pv && pv.subjectRect && pv.frameBounds && !within(pv.subjectRect, pv.frameBounds, 0.5) && st.label !== "Subject may be cropped") also.push("Subject may be cropped");
    if (((pv && pv.warnings) || []).some((x) => /resolution is too low/.test(x)) && st.label !== "Low resolution") also.push("Low resolution");
    return Object.assign(st, { also });
}
function primaryLayoutStatus(pv, ctx) {
    const w = (pv && pv.warnings) || [], n = (pv && pv.notes) || [];
    const has = (re, list) => (list || w).some((x) => re.test(x));
    if (pv && pv.error) return { level: "review", label: "Needs review", text: String(pv.error) };
    if (has(/no subject box/)) return { level: "review", label: "No subject box", text: "The original default placement is used." };
    if (has(/covers the whole photo/)) return ctx && ctx.fullImageChosen
        ? { level: "info", label: "Full-image subject", text: "The red frame isn't used for a full-image subject." }
        : { level: "review", label: "Red frame not used", text: "The detected subject covers the whole photo, so the red frame isn't used." };
    if (has(/outside the image frame/)) return { level: "review", label: "Needs review", text: "The red frame lies outside the image frame — normal placement is used." };
    if (has(/resolution is too low/)) return { level: "review", label: "Low resolution", text: "The photo's resolution is too low to fill the red frame — the subject is shown smaller." };
    if (pv && pv.subjectRect && pv.frameBounds && !within(pv.subjectRect, pv.frameBounds, 0.5)) {
        return { level: "review", label: "Subject may be cropped", text: "Part of the subject lies outside the image frame." };
    }
    const covered = pv && pv.graphicBounds && pv.frameBounds ? within(pv.frameBounds, pv.graphicBounds, 0.5) : true;
    if (!covered || has(/doesn't cover the whole image frame/, n)) {
        return { level: "extension", label: "Extension needed", text: "The photo doesn't cover the whole image frame — Image Extension can fill the rest." };
    }
    if (has(/bigger than the red frame|outside the red frame/)) {
        return { level: "info", label: "Fills edge to edge", text: "The subject is larger than the red frame; this layout is filled edge to edge (expected)." };
    }
    if (pv && pv.kind === "fill") return { level: "info", label: "Content-Aware Fill", text: "InDesign's Content-Aware Fit decides the crop — no preview of the crop." };
    return { level: "ready", label: "Ready", text: pv && pv.kind === "zone" ? "The subject fits this layout's red frame." : "The subject fits this layout." };
}

// PURE. The selected layout's red Template Target Frame on the PHOTO, in photo
// shares { x, y, width, height } — projected through the placed photo
// (graphicBounds) of the same preview, i.e. where the current placement puts
// the red frame over the photo. null without a red frame / placed photo.
function zoneOnPhoto(pv) {
    if (!pv || !pv.zone || !pv.zone.bounds || !pv.graphicBounds) return null;
    const [t, l, b, r] = pv.graphicBounds, [zt, zl, zb, zr] = pv.zone.bounds;
    const W = r - l, H = b - t;
    if (!(W > 0 && H > 0)) return null;
    return { x: (zl - l) / W, y: (zt - t) / H, width: (zr - zl) / W, height: (zb - zt) / H };
}

// PURE. A (nearly) whole-photo box: same limit as capsule.js isWholePhotoBox.
const WHOLE_PHOTO_SPAN = 0.95;
function isWholeBox(b) { return !!b && b.width >= WHOLE_PHOTO_SPAN && b.height >= WHOLE_PHOTO_SPAN; }
function sameBox(a, b) { return !!a && !!b && ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) < 1e-6); }

// PURE. The one short line the subject box itself may need, for the box as it is
// NOW (not the import-time list): a detected full-image box → grey
// "Full-image subject detected"; a box the designer set that way → nothing.
// Edge contact and the focal point don't change the placement → no line.
function subjectNote(box, autoBox) {
    return isWholeBox(box) && sameBox(box, autoBox) ? { cls: "detail-muted", text: "Full-image subject detected" } : null;
}

// PURE. Capsule import notes (stored with the data) → where they belong in the
// editor: edge contact / focal point outside / whole photo are information for
// "Photo & Capsule details" (the whole-photo case has its own live line);
// anything else stays visible as a short grey line.
function classifyImportNotes(notes) {
    const top = [], details = [];
    for (const n of notes || []) {
        if (/covers \(nearly\) the whole photo/.test(n)) continue;
        if (/touches the photo's|focal point lies outside/.test(n)) details.push("Capsule import: " + n);
        else top.push(n);
    }
    return { top, details };
}

// PURE. The editor's template line (geometry only — file times never count):
//   frames differ → amber "Template layout changed · Regenerate required";
//   the template can't rebuild this INDD (no readable layouts) → amber "Template not verified";
//   something couldn't be compared → grey "Template not verified" (never shown as a match,
//   but it doesn't make Preview or Apply unsafe: Save & Regenerate always builds from the template);
//   identical geometry (also a template only saved later) → nothing.
//   (a page whose layout is no longer in the template → "Template layout changed · Regenerate required";
//    frames that differ → "Layout differs from template · Regenerate recommended")
function templateUnsure(c) { return c.verified === false || (c.unverified || []).length > 0; }
const REQUIRED_TEXT = "Template layout changed · Regenerate required", RECOMMENDED_TEXT = "Layout differs from template · Regenerate recommended";
function mismatchText(ms) { return (ms || []).some((m) => m.structural) ? REQUIRED_TEXT : RECOMMENDED_TEXT; }
function templateLine(check) {
    const c = check || {};
    if ((c.mismatches || []).length) return { cls: "detail-warning", text: "⚠ " + mismatchText(c.mismatches) };
    if (c.templateUnusable) return { cls: "detail-warning", text: "⚠ Template not verified" };
    if (templateUnsure(c)) return { cls: "detail-muted", text: "Template not verified" };
    return null;
}

// PURE. The Apply dialog's template line: { text, warn } or null (same rules as templateLine).
// check: { mismatches, unverified, verified, templateUnusable }
function templateApplyNote(check) {
    const c = check || {};
    if ((c.mismatches || []).length) return { text: mismatchText(c.mismatches), warn: true };
    if (c.templateUnusable) return { text: "Template not verified", warn: true };
    if (templateUnsure(c)) return { text: "Template not verified · Preview may be approximate", warn: false };
    return null;
}
function templateMismatchText(check) { const n = templateApplyNote(check); return n ? n.text : ""; }

// PURE. The technical lines for "Placement details" (collapsed by default).
function placementDetails(pv) {
    const out = [previewSummary(pv)];
    const s = pv.stats || {};
    if (pv.policyId) out.push(`Policy: ${pv.policyId}`);
    if (s.scale != null) out.push(`Scale ×${s.scale}`);
    if (s.gaps) out.push(`Gaps: ${JSON.stringify(s.gaps)}`);
    if (s.frameFill != null) out.push(`Fills ${Math.round(s.frameFill * 100)}% of the frame` + (s.zoom ? ` · zoom ×${s.zoom}` : ""));
    if (pv.subjectRect) out.push(`Subject on the page: [${pv.subjectRect.map((v) => Math.round(v)).join(", ")}] pt`);
    if (pv.graphicBounds) out.push(`Placed photo: [${pv.graphicBounds.map((v) => Math.round(v)).join(", ")}] pt · image frame [${(pv.frameBounds || []).map((v) => Math.round(v)).join(", ")}] pt`);
    for (const x of pv.warnings || []) out.push("⚠ " + x);
    for (const x of pv.notes || []) out.push("· " + x);
    return out;
}

// ---------- window ----------

function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
}

function px(node, r) {
    node.style.left = Math.round(r.left) + "px";
    node.style.top = Math.round(r.top) + "px";
    if (r.width != null) node.style.width = Math.max(1, Math.round(r.width)) + "px";
    if (r.height != null) node.style.height = Math.max(1, Math.round(r.height)) + "px";
}

async function photoUrl(imagePath) {
    let picker = null;
    for (const p of ["./subjectpicker.js", "./js/subjectpicker.js"]) {
        try { picker = require(p); if (picker && picker.photoDataUrl) break; } catch (e) {}
    }
    if (!picker || !picker.photoDataUrl) return { url: "", reason: "photo preview unavailable" };
    return picker.photoDataUrl(imagePath);
}

//   options: {
//     title, productName, status: "auto" | "manual", imagePath, pixelSize,
//     auto:    { boundingBox, focalPoint }   imported Capsule values
//     current: { boundingBox, focalPoint }   values to start from (edits in force)
//     info:    [lines]                       file, status, notes (→ "Photo & Capsule details")
//     notes:   [lines]                       Capsule import warnings (always visible)
//     layouts: [{ layoutId, page, label }]   one entry per real page (pages may share a layout id)
//     currentLayoutId,
//     preview(values) → [previewPlacementForPage results, one per layout page] (sync)
//     previewNote: "" (e.g. text areas from the template)
//     geometryCheck: { source, mismatches: [{ page, layoutId, reasons }], templateNewer, templateName }
//   }
// Window (original plugin look): status line · template warning (if any) ·
// photo with overlays + one-line legend · Current layout + its placement status ·
// Reset / Preview Placement · Advanced Geometry, Placement details, All layouts,
// Photo & Capsule details (collapsed) · fixed footer Apply / Apply All / Cancel.
async function showCapsuleEditor(options) {
    const auto = options.auto;
    let box = Object.assign({}, (options.current || auto).boundingBox);
    let focal = Object.assign({}, (options.current || auto).focalPoint);
    let photo = { url: "" };
    try { photo = await photoUrl(options.imagePath); } catch (e) {}
    const pixelSize = options.pixelSize || photo.size;
    let size = fitSize(pixelSize);
    // one entry per real page; key = layoutId + page (two pages may share a layout id)
    const layouts = (options.layouts || []).map((l, i) => Object.assign({ page: i + 1 }, l));
    const keyOf = (l) => `${l.layoutId}#${l.page}`;
    const check = options.geometryCheck || { mismatches: [] };
    const mismatchOf = (page) => (check.mismatches || []).find((m) => m.page === page);

    const nativeButton = (label, onClick, cls) => {
        const b = el("button", cls || "", label);
        b.setAttribute("type", "button");
        b.addEventListener("click", onClick);
        return b;
    };
    const disclosure = (label, body, open) => {
        const t = el("button", "ce-toggle");
        t.setAttribute("type", "button");
        const set = (o) => { body.style.display = o ? "" : "none"; t.textContent = `${label} ${o ? "▾" : "▸"}`; };
        set(!!open);
        t.addEventListener("click", () => set(body.style.display === "none"));
        return { node: t, set };
    };

    const dlg = el("dialog", "picker-dialog capsule-dialog ce");
    const form = el("form", "picker-body ce-body");
    form.setAttribute("method", "dialog");
    dlg.appendChild(form);
    const scroll = el("div", "ce-scroll");
    form.appendChild(scroll);

    // status line (+ Capsule notes, template warning) — always visible
    scroll.appendChild(el("div", "ce-status", `Subject ✓ ${options.status === "manual" ? "adjusted" : "detected"} · Capsule · ${layouts.length} layout${layouts.length === 1 ? "" : "s"}`));
    const importNotes = classifyImportNotes(options.notes);
    for (const n of importNotes.top) scroll.appendChild(el("div", "ce-note detail-muted", n));
    const boxNote = el("div", "ce-note detail-muted", "");
    boxNote.style.display = "none";
    scroll.appendChild(boxNote);
    const tl = templateLine(check);
    if (tl) scroll.appendChild(el("div", "ce-note " + tl.cls, tl.text));

    // photo + overlays
    const stage = el("div", "picker-stage capsule-stage");
    let img = null;
    if (photo.url) {
        img = el("img", "picker-photo");
        img.setAttribute("src", photo.url);
        img.addEventListener("error", () => { img.style.display = "none"; stage.classList.add("picker-stage-empty"); });
        stage.appendChild(img);
    } else {
        stage.classList.add("picker-stage-empty");
        stage.appendChild(el("div", "picker-noimage", photo.reason || "no photo preview — the boxes are to scale"));
    }
    const zoneBox = el("div", "ce-zone-box");
    const autoBox = el("div", "capsule-auto-box");
    const autoFocal = el("div", "capsule-auto-focal");
    const editBox = el("div", "capsule-edit-box");
    const handles = {};
    for (const k of ["nw", "ne", "sw", "se"]) { handles[k] = el("div", "capsule-handle"); editBox.appendChild(handles[k]); }
    const editFocal = el("div", "capsule-edit-focal");
    for (const n of [zoneBox, autoBox, autoFocal, editBox, editFocal]) stage.appendChild(n);
    scroll.appendChild(stage);
    const legendRow = el("div", "capsule-legend ce-legend");
    legendRow.appendChild(el("span", "", "Green: subject box used for placement — drag it or its corners · White dashed: imported Capsule detection · Red dashed: the selected layout's red frame, where the current placement puts it · Yellow: focal point (stored, doesn't move the placement). "));
    let overlaysOn = true;
    const overlayToggle = el("button", "ce-toggle ce-toggle-inline", "Hide reference overlays");
    overlayToggle.setAttribute("type", "button");
    overlayToggle.addEventListener("click", () => { overlaysOn = !overlaysOn; overlayToggle.textContent = overlaysOn ? "Hide reference overlays" : "Show reference overlays"; refresh(false); });
    legendRow.appendChild(overlayToggle);
    scroll.appendChild(legendRow);

    // current layout + its status
    const layoutRow = el("div", "capsule-layout-row ce-layout-row");
    layoutRow.appendChild(el("span", "capsule-field-label ce-field-label", "Current layout: "));
    const layoutSelect = document.createElement("select");
    layoutSelect.className = "capsule-select";
    const firstKey = (layouts.find((l) => l.layoutId === options.currentLayoutId) || layouts[0] || null);
    for (const l of layouts) {
        const opt = document.createElement("option");
        opt.setAttribute("value", keyOf(l));
        opt.textContent = l.label + (mismatchOf(l.page) ? " ⚠" : "");
        if (firstKey && keyOf(l) === keyOf(firstKey)) opt.setAttribute("selected", "selected");
        layoutSelect.appendChild(opt);
    }
    layoutRow.appendChild(layoutSelect);
    try { if (firstKey) layoutSelect.value = keyOf(firstKey); } catch (e) {}
    const statusChip = el("span", "ce-layout-status", "");
    layoutRow.appendChild(statusChip);
    scroll.appendChild(layoutRow);
    const statusText = el("div", "ce-layout-text", "");
    scroll.appendChild(statusText);

    // Reset · Preview Placement
    const actions = el("div", "picker-buttons ce-actions");
    actions.appendChild(nativeButton("Reset to Capsule Detection", () => { box = Object.assign({}, auto.boundingBox); focal = Object.assign({}, auto.focalPoint); refresh(true); renderPreview(); }));
    actions.appendChild(nativeButton("Preview Placement", () => { renderPreview(); detailsToggle.set(true); }));
    scroll.appendChild(actions);
    scroll.appendChild(el("div", "picker-hint", "Reset puts the box and focal point back to the imported Capsule values in this window — nothing is saved until you apply, and the template's red frames don't change."));

    // Advanced Geometry: the six numbers (collapsed)
    const geo = el("div", "ce-group");
    const fieldsRow = el("div", "capsule-fields");
    const fields = {};
    let fieldsDirty = false; // typed but not yet confirmed (Enter / Tab)
    for (const [k, label] of [["x", "Box X"], ["y", "Box Y"], ["width", "Width"], ["height", "Height"], ["fx", "Focal X"], ["fy", "Focal Y"]]) {
        const wrap = el("label", "capsule-field");
        wrap.appendChild(el("span", "capsule-field-label", label));
        const input = document.createElement("input");
        input.setAttribute("type", "text");
        input.className = "capsule-input";
        input.addEventListener("input", () => { fieldsDirty = true; });
        input.addEventListener("change", fromFields);
        wrap.appendChild(input);
        fieldsRow.appendChild(wrap);
        fields[k] = input;
    }
    geo.appendChild(fieldsRow);
    const state = el("div", "picker-summary");
    geo.appendChild(state);
    const geoToggle = disclosure("Advanced Geometry", geo, false);
    scroll.appendChild(geoToggle.node);
    scroll.appendChild(geo);
    const fieldError = el("div", "capsule-error");
    scroll.appendChild(fieldError);

    // Placement details (selected layout): its diagram + the planner's numbers (collapsed)
    const details = el("div", "ce-group capsule-previews");
    const detailsToggle = disclosure("Placement details", details, false);
    scroll.appendChild(detailsToggle.node);
    scroll.appendChild(details);
    // All layouts: one compact line per page (collapsed); a click selects that layout
    const allBox = el("div", "ce-group");
    const allToggle = disclosure(`All layouts (${layouts.length})`, allBox, false);
    scroll.appendChild(allToggle.node);
    scroll.appendChild(allBox);
    const infoLines = (options.info || []).concat(importNotes.details,
        check.verified === false && check.unverifiedReason ? ["Template not verified: " + check.unverifiedReason + "."] : [],
        (check.unverified || []).map((u) => `Template not verified — page ${u.page}: ${u.reasons.join("; ")}`),
        (check.mismatches || []).map((m) => `Page ${m.page} differs from the template: ${m.reasons.join("; ")}`));
    if (infoLines.length) {
        const infoBox = el("div", "ce-group");
        for (const line of infoLines) infoBox.appendChild(el("div", "picker-hint", line));
        const infoToggle = disclosure("Photo & Capsule details", infoBox, false);
        scroll.appendChild(infoToggle.node);
        scroll.appendChild(infoBox);
    }

    // fixed footer
    const footer = el("div", "picker-buttons ce-footer");
    const btnLayout = nativeButton("Apply to Current Layout", () => finish("apply_layout"));
    if (!layouts.length) btnLayout.disabled = true;
    footer.appendChild(btnLayout);
    footer.appendChild(nativeButton("Apply to All Relevant Layouts", () => finish("apply_all")));
    footer.appendChild(nativeButton("Cancel", () => finish(null)));
    form.appendChild(footer);

    function selectedLayout() {
        let v = "";
        try { v = String(layoutSelect.value || ""); } catch (e) {}
        return layouts.find((l) => keyOf(l) === v) || null;
    }
    function selectedLayoutId() { const l = selectedLayout(); return l ? l.layoutId : ""; }
    // the preview result of a layout page (by page; older callers without page: by order)
    const resultFor = (l) => !l ? null : (lastResults.find((r) => r.page === l.page && r.layoutId === l.layoutId) || lastResults[layouts.indexOf(l)] || null);

    let lastResults = [];
    let previewedBox = null; // the box the last preview ran with
    function refresh(updateFields) {
        stage.style.width = size.width + "px";
        stage.style.height = size.height + "px";
        if (img) { img.style.width = size.width + "px"; img.style.height = size.height + "px"; }
        px(autoBox, boxToPreview(auto.boundingBox, size));
        const af = pointToPreview(auto.focalPoint, size);
        px(autoFocal, { left: af.left - 5, top: af.top - 5 });
        const b = boxToPreview(box, size);
        px(editBox, b);
        const hs = EDITOR.handlePx - 2;
        px(handles.nw, { left: -hs, top: -hs }); px(handles.ne, { left: b.width - hs, top: -hs });
        px(handles.sw, { left: -hs, top: b.height - hs }); px(handles.se, { left: b.width - hs, top: b.height - hs });
        const f = pointToPreview(focal, size);
        px(editFocal, { left: f.left - 6, top: f.top - 6 });
        const z = zoneOnPhoto(resultFor(selectedLayout()));
        zoneBox.style.display = z && overlaysOn ? "" : "none";
        if (z) px(zoneBox, boxToPreview(z, size));
        autoBox.style.display = overlaysOn ? "" : "none";
        autoFocal.style.display = overlaysOn ? "" : "none";
        if (updateFields) {
            const v = { x: box.x, y: box.y, width: box.width, height: box.height, fx: focal.x, fy: focal.y };
            for (const k of Object.keys(fields)) fields[k].value = String(r6(v[k]));
            fieldError.textContent = "";
            fieldsDirty = false;
        }
        const sameBox = ["x", "y", "width", "height"].every((k) => Math.abs(box[k] - auto.boundingBox[k]) < 1e-6);
        const sameFocal = Math.abs(focal.x - auto.focalPoint.x) < 1e-6 && Math.abs(focal.y - auto.focalPoint.y) < 1e-6;
        state.textContent = `Box: ${sameBox ? "as imported" : "adjusted"} · Focal point: ${sameFocal ? "as imported" : "adjusted"}`;
        const bn = subjectNote(box, auto.boundingBox);
        boxNote.textContent = bn ? bn.text : "";
        boxNote.style.display = bn ? "" : "none";
    }

    function fromFields() {
        const raw = {};
        for (const k of Object.keys(fields)) raw[k] = fields[k].value;
        const r = valuesFromFields(raw);
        if (!r.values) { fieldError.textContent = "⚠ " + r.errors.join("; ") + " — not applied"; geoToggle.set(true); return; }
        box = r.values.boundingBox;
        focal = r.values.focalPoint;
        refresh(false);
        fieldError.textContent = "";
        fieldsDirty = false;
        renderPreview();
    }

    // dragging (mouse events; pointer events where UXP has them)
    let drag = null;
    function local(ev) {
        const r = stage.getBoundingClientRect();
        return { left: ev.clientX - r.left, top: ev.clientY - r.top };
    }
    function onDown(ev) {
        const pt = local(ev);
        const mode = hitTest(pt, box, focal, size);
        if (!mode) return;
        drag = { mode, from: pt, box: Object.assign({}, box), focal: Object.assign({}, focal) };
        try { ev.preventDefault(); } catch (e) {}
    }
    function onMove(ev) {
        if (!drag) return;
        const pt = local(ev);
        const dx = (pt.left - drag.from.left) / size.width, dy = (pt.top - drag.from.top) / size.height;
        if (drag.mode === "focal") focal = dragPoint(drag.focal, dx, dy);
        else box = dragBox(drag.box, drag.mode, dx, dy);
        refresh(true);
    }
    function onUp() {
        if (!drag) return;
        drag = null;
        renderPreview();
    }
    const usePointer = typeof window !== "undefined" && typeof window.PointerEvent === "function";
    stage.addEventListener(usePointer ? "pointerdown" : "mousedown", onDown);
    stage.addEventListener(usePointer ? "pointermove" : "mousemove", onMove);
    stage.addEventListener(usePointer ? "pointerup" : "mouseup", onUp);
    stage.addEventListener(usePointer ? "pointerleave" : "mouseleave", onUp);

    // the selected layout's status, from the EXISTING placement preview (same calculation as Generate)
    function statusOf(l) {
        const m = mismatchOf(l.page);
        if (m) return m.structural ? { level: "review", label: "Template changed", text: REQUIRED_TEXT + ".", also: [] }
            : { level: "review", label: "Layout differs", text: RECOMMENDED_TEXT + ".", also: [] };
        const pv = resultFor(l);
        const pb = previewedBox || box;
        return pv ? layoutStatus(pv, { fullImageChosen: isWholeBox(pb) && !sameBox(pb, auto.boundingBox) }) : { level: "info", label: "No preview", text: "", also: [] };
    }
    const LEVEL_CLASS = { ready: "detail-ok", extension: "detail-muted", info: "detail-muted", review: "detail-warning" };
    function renderPreview() {
        previewedBox = Object.assign({}, box);
        try { lastResults = options.preview({ boundingBox: box, focalPoint: focal }) || []; } catch (e) {
            lastResults = [];
            details.innerHTML = "";
            details.appendChild(el("div", "capsule-error", "Preview failed: " + String((e && e.message) || e)));
            return;
        }
        renderSelected();
        refresh(false);
    }
    function renderSelected() {
        const l = selectedLayout();
        details.innerHTML = "";
        allBox.innerHTML = "";
        statusChip.textContent = "";
        statusText.innerHTML = "";
        if (!l) return;
        const st = statusOf(l);
        statusChip.className = "ce-layout-status " + LEVEL_CLASS[st.level];
        statusChip.textContent = st.label;
        statusText.appendChild(el("div", "", st.text));
        if (st.also && st.also.length) statusText.appendChild(el("div", "detail-warning", "Also: " + st.also.join(" · ")));
        const sharing = layouts.filter((x) => x.layoutId === l.layoutId);
        statusText.appendChild(el("div", "detail-muted", sharing.length > 1
            ? `Pages ${sharing.map((x) => x.page).join(", ")} share this layout (same size and variant) — Apply to Current Layout changes all of them.`
            : "Apply to Current Layout changes this layout only."));
        // Placement details: the selected page's diagram + the planner's numbers
        const pv = resultFor(l);
        if (pv && pv.pageBounds) {
            const T = diagramTransform(pv.pageBounds, [pv.frameBounds, pv.graphicBounds], EDITOR.diagram);
            const d = el("div", "capsule-diagram");
            d.style.width = T.size.width + "px";
            d.style.height = T.size.height + "px";
            const add = (cls, bounds) => { if (!bounds) return; const n = el("div", cls); px(n, T.rect(bounds)); d.appendChild(n); };
            add("dg-page", pv.pageBounds);
            add("dg-graphic", pv.graphicBounds);
            add("dg-frame", pv.frameBounds);
            for (const a of pv.avoid || []) add("dg-text", a);
            if (pv.zone) add("dg-zone", pv.zone.bounds);
            add("dg-subject", pv.subjectRect);
            if (pv.focal) { const n = el("div", "dg-focal"); const r = T.rect([pv.focal.y, pv.focal.x, pv.focal.y, pv.focal.x]); px(n, { left: r.left - 3, top: r.top - 3 }); d.appendChild(n); }
            details.appendChild(d);
            details.appendChild(el("div", "capsule-legend", "Blue: placed photo · green: subject box · grey: text area · red dashed: red frame · outline: image frame. Same calculation as Generate."));
            for (const line of placementDetails(pv)) details.appendChild(el("div", "capsule-cell-note", line));
        }
        if (options.previewNote) details.appendChild(el("div", "picker-hint", options.previewNote));
        // All layouts: one line per page
        for (const x of layouts) {
            const s = statusOf(x);
            const row = el("button", "ce-layout-line" + (keyOf(x) === keyOf(l) ? " ce-layout-line-current" : ""), `${x.label} — ${s.label}`);
            row.setAttribute("type", "button");
            row.addEventListener("click", () => { try { layoutSelect.value = keyOf(x); } catch (e) {} renderSelected(); refresh(false); });
            allBox.appendChild(row);
        }
    }
    layoutSelect.addEventListener("change", () => { renderSelected(); refresh(false); });

    // Fit the photo to the window width (narrow windows: no horizontal overflow).
    function fitToWidth() {
        let avail = 0;
        try { avail = Math.floor(scroll.getBoundingClientRect().width || 0) - 28; } catch (e) {}
        const target = avail > 120 ? Math.min(EDITOR.maxWidth, avail) : EDITOR.maxWidth;
        const next = fitSize(pixelSize, target, EDITOR.maxHeight);
        if (next.width !== size.width || next.height !== size.height) { size = next; refresh(false); }
    }

    const height = Math.min(EDITOR.maxWindowHeight, 300 + size.height + 150);
    dlg.style.width = EDITOR.windowWidth + "px";
    dlg.style.height = height + "px";
    document.body.appendChild(dlg);
    refresh(true);
    renderPreview();
    try { if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("resize", fitToWidth); } catch (e) {}
    setTimeout(fitToWidth, 0);

    let result = null;
    let settled = false;
    let resolveEditor = null;
    const closed = new Promise((resolve) => { resolveEditor = resolve; });
    function done() {
        if (settled) return;
        settled = true;
        try { if (typeof window !== "undefined" && window.removeEventListener) window.removeEventListener("resize", fitToWidth); } catch (e) {}
        setTimeout(() => { try { dlg.remove(); } catch (e) {} resolveEditor(result); }, 100);
    }
    function finish(action) {
        if (action) {
            if (fieldsDirty) fromFields(); // a typed value not yet confirmed with Enter / Tab
            if (fieldError.textContent) return; // invalid numbers: stay open
            result = { action, layoutId: action === "apply_layout" ? selectedLayoutId() : "", values: { boundingBox: Object.assign({}, box), focalPoint: Object.assign({}, focal) } };
        } else {
            result = null;
        }
        try { dlg.close(action || "cancel"); } catch (e) { done(); }
    }
    dlg.addEventListener("close", done, { once: true });
    try {
        if (typeof dlg.uxpShowModal === "function") {
            dlg.uxpShowModal({ title: options.title || "Edit Subject Placement", resize: "both", size: { width: EDITOR.windowWidth, height } }).then(done, done);
        } else {
            dlg.showModal();
        }
    } catch (e) {
        done();
    }
    return closed;
}

module.exports = {
    EDITOR, fitSize, boxToPreview, previewToBox, pointToPreview, previewToPoint, hitTest, dragBox, dragPoint,
    parseShare, valuesFromFields, diagramTransform, previewSummary, layoutName, layoutStatus, zoneOnPhoto, placementDetails, templateMismatchText, templateApplyNote, templateLine, subjectNote, classifyImportNotes, isWholeBox, showCapsuleEditor,
};
