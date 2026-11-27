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
    windowWidth: 800,
    maxWindowHeight: 800,
    handlePx: 7,        // corner handle half-size for hit-testing
    focalPx: 7,         // focal marker radius for hit-testing
    minShare: 0.01,     // smallest box side (share of the photo)
    diagram: 112,       // Layout Navigator thumbnail box (px)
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
function layoutStatus(pv) {
    const st = primaryLayoutStatus(pv);
    const also = [];
    const covered = pv && pv.graphicBounds && pv.frameBounds ? within(pv.frameBounds, pv.graphicBounds, 0.5) : true;
    const needsExt = !covered || ((pv && pv.notes) || []).some((x) => /doesn't cover the whole image frame/.test(x));
    if (needsExt && st.label !== "Extension needed") also.push("Extension needed");
    if (pv && pv.subjectRect && pv.frameBounds && !within(pv.subjectRect, pv.frameBounds, 0.5) && st.label !== "Subject may be cropped") also.push("Subject may be cropped");
    if (((pv && pv.warnings) || []).some((x) => /resolution is too low/.test(x)) && st.label !== "Low resolution") also.push("Low resolution");
    return Object.assign(st, { also });
}
function primaryLayoutStatus(pv) {
    const w = (pv && pv.warnings) || [], n = (pv && pv.notes) || [];
    const has = (re, list) => (list || w).some((x) => re.test(x));
    if (pv && pv.error) return { level: "review", label: "Needs review", text: String(pv.error) };
    if (has(/no subject box/)) return { level: "review", label: "No subject box", text: "The original default placement is used." };
    if (has(/covers the whole photo/)) return { level: "review", label: "Needs review", text: "The subject box covers the whole photo, so the red frame is not used." };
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
//     layouts: [{ layoutId, label }]         the product's layouts
//     currentLayoutId,
//     preview(values) → [previewPlacementForPage results, one per layout] (sync)
//     previewNote: "" (e.g. text areas from the template)
//   }
// Window (mockup 2 "Subject & Layout"): header · status row · photo with
// overlays + Overlay Legend · Reset / Preview / current layout · Advanced
// Geometry (the six numbers, collapsed) · Layout Navigator (one card per
// layout from the EXISTING preview; a click only selects the layout) ·
// selected layout status + Placement details (collapsed) · fixed footer
// Cancel / Apply to Current Layout / Apply to All Relevant Layouts.
async function showCapsuleEditor(options) {
    const auto = options.auto;
    let box = Object.assign({}, (options.current || auto).boundingBox);
    let focal = Object.assign({}, (options.current || auto).focalPoint);
    let photo = { url: "" };
    try { photo = await photoUrl(options.imagePath); } catch (e) {}
    const pixelSize = options.pixelSize || photo.size;
    let size = fitSize(pixelSize);
    const layouts = options.layouts || [];

    const pressable = (n, fn) => {
        n.setAttribute("role", "button");
        n.setAttribute("tabindex", "0");
        n.addEventListener("click", fn);
        n.addEventListener("keydown", (e) => { if (e && (e.key === "Enter" || e.key === " ")) { try { e.preventDefault(); } catch (x) {} fn(); } });
        return n;
    };
    const btn = (label, onClick, cls) => pressable(el("div", "ce-btn " + (cls || ""), label), onClick);
    const disclosure = (label, body, open, onToggle) => {
        const t = el("div", "ce-disclosure");
        const set = (o) => { body.style.display = o ? "" : "none"; t.textContent = (o ? "▾  " : "▸  ") + label; if (onToggle) onToggle(o); };
        set(!!open);
        pressable(t, () => set(body.style.display === "none"));
        return { node: t, set };
    };

    const dlg = el("dialog", "picker-dialog capsule-dialog ce");
    const form = el("form", "picker-body ce-body");
    form.setAttribute("method", "dialog");
    dlg.appendChild(form);

    // header
    const header = el("div", "ce-header");
    const titles = el("div", "ce-titles");
    titles.appendChild(el("div", "ce-title", options.productName || options.title || "Edit Subject Placement"));
    titles.appendChild(el("div", "ce-subtitle", "Subject & Layout"));
    header.appendChild(titles);
    header.appendChild(btn("×", () => finish(null), "ce-close"));
    form.appendChild(header);

    const scroll = el("div", "ce-scroll");
    form.appendChild(scroll);

    // status row
    const statusRow = el("div", "ce-statusrow");
    statusRow.appendChild(el("span", "ce-status-icon", "✓"));
    statusRow.appendChild(el("span", "ce-status-label", options.status === "manual" ? "Subject adjusted" : "Subject detected"));
    statusRow.appendChild(el("span", "ce-status-source", "· Capsule"));
    statusRow.appendChild(el("span", "ce-spacer"));
    statusRow.appendChild(el("span", "ce-status-meta", `${layouts.length} layout${layouts.length === 1 ? "" : "s"}`));
    scroll.appendChild(statusRow);
    for (const n of options.notes || []) scroll.appendChild(el("div", "ce-note", "⚠ " + n));

    // photo + overlays | legend
    const main = el("div", "ce-main");
    const photoCol = el("div", "ce-photo-col");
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
    photoCol.appendChild(stage);
    main.appendChild(photoCol);

    const legend = el("div", "ce-legend capsule-legend");
    legend.appendChild(el("div", "ce-legend-title", "Overlay Legend"));
    const legendItem = (swatchCls, name, desc) => {
        const it = el("div", "ce-legend-item");
        it.appendChild(el("div", "ce-swatch " + swatchCls));
        const t = el("div", "ce-legend-text");
        t.appendChild(el("div", "ce-legend-name", name));
        t.appendChild(el("div", "ce-legend-desc", desc));
        it.appendChild(t);
        legend.appendChild(it);
        return it;
    };
    legendItem("ce-swatch-edit", "Active Subject Box", "Used for placement — drag it or its corners");
    legendItem("ce-swatch-auto", "Original Capsule Detection", "Imported subject area (reference)");
    const zoneLegend = legendItem("ce-swatch-zone", "Template Target Frame", "Selected layout's red frame, where the current placement puts it");
    legendItem("ce-swatch-focal", "Focal Point", "Saved reference point — doesn't move the placement (hollow: imported)");
    let overlaysOn = true;
    const overlayToggle = btn("Hide reference overlays", () => { overlaysOn = !overlaysOn; overlayToggle.textContent = overlaysOn ? "Hide reference overlays" : "Show reference overlays"; refresh(false); }, "ce-link");
    legend.appendChild(overlayToggle);
    main.appendChild(legend);
    scroll.appendChild(main);

    // controls: Reset · Preview · current layout
    const controls = el("div", "ce-controls");
    controls.appendChild(btn("Reset to Capsule Detection", () => { box = Object.assign({}, auto.boundingBox); focal = Object.assign({}, auto.focalPoint); refresh(true); renderPreview(); }, "ce-btn-secondary"));
    controls.appendChild(btn("Preview Placement", () => renderPreview(), "ce-btn-secondary"));
    const layoutRow = el("div", "ce-layout-row capsule-layout-row");
    layoutRow.appendChild(el("span", "ce-field-label", "Current layout"));
    const layoutSelect = document.createElement("select");
    layoutSelect.className = "capsule-select ce-select";
    for (const l of layouts) {
        const opt = document.createElement("option");
        opt.setAttribute("value", l.layoutId);
        opt.textContent = l.label;
        if (l.layoutId === options.currentLayoutId) opt.setAttribute("selected", "selected");
        layoutSelect.appendChild(opt);
    }
    layoutRow.appendChild(layoutSelect);
    try { if (options.currentLayoutId) layoutSelect.value = options.currentLayoutId; } catch (e) {}
    controls.appendChild(layoutRow);
    scroll.appendChild(controls);
    scroll.appendChild(el("div", "ce-hint", "Reset puts the box and focal point back to the imported Capsule values in this window — nothing is saved until you apply, and the template's red frames don't change."));

    // Advanced Geometry: the six numbers (collapsed)
    const geo = el("div", "ce-geo");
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

    // Layout Navigator
    const nav = el("div", "ce-nav");
    const navHead = el("div", "ce-nav-head");
    const navBody = el("div", "ce-nav-body");
    const navCount = el("span", "ce-nav-count", "");
    const navToggle = disclosure("Layout Navigator", navBody, true);
    navHead.appendChild(navToggle.node);
    navHead.appendChild(el("span", "ce-spacer"));
    navHead.appendChild(navCount);
    nav.appendChild(navHead);
    const previewBox = el("div", "capsule-previews");
    navBody.appendChild(previewBox);
    nav.appendChild(navBody);
    scroll.appendChild(nav);
    // the selected layout: status, short explanation, Placement details (collapsed)
    const selected = el("div", "ce-selected");
    scroll.appendChild(selected);
    // photo & Capsule details (collapsed)
    if ((options.info || []).length) {
        const infoBox = el("div", "ce-info");
        for (const line of options.info) infoBox.appendChild(el("div", "picker-hint", line));
        const infoToggle = disclosure("Photo & Capsule details", infoBox, false);
        scroll.appendChild(infoToggle.node);
        scroll.appendChild(infoBox);
    }

    // fixed footer
    const footer = el("div", "ce-footer picker-buttons");
    footer.appendChild(el("span", "ce-spacer"));
    footer.appendChild(btn("Cancel", () => finish(null), "ce-btn-secondary"));
    const btnLayout = btn("Apply to Current Layout", () => { if (!layouts.length) return; finish("apply_layout"); }, "ce-btn-secondary");
    if (!layouts.length) btnLayout.classList.add("ce-disabled");
    footer.appendChild(btnLayout);
    footer.appendChild(btn("Apply to All Relevant Layouts", () => finish("apply_all"), "ce-btn-primary"));
    form.appendChild(footer);

    function selectedLayoutId() {
        try { return String(layoutSelect.value || ""); } catch (e) { return ""; }
    }

    let lastResults = [];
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
        const pv = lastResults.find((x) => x.layoutId === selectedLayoutId());
        const z = zoneOnPhoto(pv);
        zoneBox.style.display = z && overlaysOn ? "" : "none";
        if (z) px(zoneBox, boxToPreview(z, size));
        zoneLegend.style.opacity = z ? "1" : "0.45";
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

    const LEVEL_ICON = { ready: "✓", extension: "↗", info: "i", review: "!" };
    // Layout Navigator + selected layout, from the EXISTING placement preview.
    // Selecting a card only changes the current layout (the target of "Apply
    // to Current Layout") — nothing is applied, regenerated or sent anywhere.
    function selectLayout(id) {
        try { layoutSelect.value = id; } catch (e) {}
        renderCards();
        refresh(false);
    }
    function renderPreview() {
        try { lastResults = options.preview({ boundingBox: box, focalPoint: focal }) || []; } catch (e) {
            lastResults = [];
            previewBox.innerHTML = "";
            previewBox.appendChild(el("div", "capsule-error", "Preview failed: " + String((e && e.message) || e)));
            selected.innerHTML = "";
            return;
        }
        renderCards();
        refresh(false);
    }
    function renderCards() {
        previewBox.innerHTML = "";
        selected.innerHTML = "";
        const current = selectedLayoutId();
        const grid = el("div", "capsule-grid ce-grid");
        let review = 0;
        for (const pv of lastResults) {
            const st = layoutStatus(pv);
            if (st.level === "review") review++;
            const card = el("div", "capsule-cell ce-card" + (pv.layoutId === current ? " capsule-cell-current ce-card-selected" : ""));
            const thumb = el("div", "ce-thumb");
            if (pv.pageBounds) {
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
                thumb.appendChild(d);
            }
            card.appendChild(thumb);
            card.appendChild(el("div", "capsule-cell-title ce-card-name", layoutName(pv.layout)));
            const sl = el("div", "ce-card-status ce-level-" + st.level);
            sl.appendChild(el("span", "ce-level-icon", LEVEL_ICON[st.level]));
            sl.appendChild(el("span", "", st.label));
            card.appendChild(sl);
            pressable(card, () => selectLayout(pv.layoutId));
            grid.appendChild(card);
        }
        previewBox.appendChild(grid);
        navCount.textContent = `${lastResults.length} layout${lastResults.length === 1 ? "" : "s"}` + (review ? ` · ${review} need${review === 1 ? "s" : ""} review` : "");
        if (options.previewNote) previewBox.appendChild(el("div", "ce-hint", options.previewNote + " Thumbnails are geometric previews from the same calculation as Generate, not rendered pages."));
        // selected layout
        const pv = lastResults.find((x) => x.layoutId === current);
        if (!pv) return;
        const st = layoutStatus(pv);
        const top = el("div", "ce-selected-top");
        top.appendChild(el("span", "ce-level-badge ce-level-" + st.level, LEVEL_ICON[st.level]));
        const txt = el("div", "ce-selected-text");
        const lab = (layouts.find((l) => l.layoutId === pv.layoutId) || {}).label;
        txt.appendChild(el("div", "ce-selected-title", layoutName(pv.layout) + " · " + st.label));
        txt.appendChild(el("div", "ce-selected-desc", st.text + ` Apply to Current Layout changes ${lab ? "this layout (" + lab + ")" : "this layout"} only.`));
        if (st.also.length) txt.appendChild(el("div", "ce-selected-also", "Also: " + st.also.join(" · ")));
        top.appendChild(txt);
        selected.appendChild(top);
        const det = el("div", "ce-details");
        for (const line of placementDetails(pv)) det.appendChild(el("div", "capsule-cell-note", line));
        const dt = disclosure("Show placement details", det, false);
        selected.appendChild(dt.node);
        selected.appendChild(det);
    }
    layoutSelect.addEventListener("change", () => { renderCards(); refresh(false); });

    // Fit the photo to the window width (narrow windows: no horizontal overflow).
    function fitToWidth() {
        let avail = 0;
        try { avail = Math.floor(photoCol.getBoundingClientRect().width || 0); } catch (e) {}
        const target = avail > 120 ? Math.min(EDITOR.maxWidth, avail) : EDITOR.maxWidth;
        const next = fitSize(pixelSize, target, EDITOR.maxHeight);
        if (next.width !== size.width || next.height !== size.height) { size = next; refresh(false); }
    }

    const height = Math.min(EDITOR.maxWindowHeight, 300 + size.height + 330);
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
    parseShare, valuesFromFields, diagramTransform, previewSummary, layoutName, layoutStatus, zoneOnPhoto, placementDetails, showCapsuleEditor,
};
