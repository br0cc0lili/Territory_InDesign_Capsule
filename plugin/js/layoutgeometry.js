// layoutgeometry.js — LAYOUT GEOMETRY JSON (schema "posterbatch.layout-geometry", version 1).
//
// PURE (no InDesign): turns what render.js collectLayoutGeometry() reads
// from a prepared Template Set (<client>_DataMerge.indd) into a stable,
// versioned data contract, and back into the page shape the existing
// placement preview uses. The reading itself reuses render.js's own template
// discovery (planPages / describePage, the <<MainImage>> / <<Headline>> /
// <<Footer>> frames that Prepare names from the client's "Image" / "text" /
// "footer" layers, textAvoidBounds, subjectzone.js) — there is no second
// discovery system, and placement.js is not involved or changed.
//
// COORDINATES
//   units   "pt" — InDesign points (1/72 in). The JPG export renders at
//           72 dpi (render.js FINAL_RESOLUTION), so 1 pt = 1 px of the
//           exported layout: canvas.width × canvas.height pt = the JPG's
//           pixel size. Image pixels are NOT layout units: how a photo's
//           pixels map onto the frame is the placement's job.
//   origin  the PAGE's top-left corner; x to the right, y down. Native
//           InDesign bounds ([top, left, bottom, right], read in points
//           whatever the document's own units or ruler origin) minus the
//           page's own top-left — so spreads, facing pages and the ruler
//           origin don't matter.
//   rect    { x, y, width, height } (pt, rounded to 0.001 pt)
//   normalized  { x, y, width, height } = rect / canvas size (6 decimals).
//           NOT clamped: a frame bleeding past the page has x < 0 or
//           x + width > 1. Back to points: x_pt = x × canvas.width, etc.
//   native  [top, left, bottom, right] in points as InDesign reports them
//           (document coordinates) — for tracing only.
//   Rotated / sheared frames: InDesign's geometricBounds = the axis-aligned
//           box around the frame; the angle is reported and a diagnostic
//           says so (the plugin's placement uses the same box).
//
// IDENTIFIERS
//   layoutId   "<subType>/<WxH>/<variant>", "-2", "-3"… for a second same
//              layout (the same rule as the JPG names) — unique per template
//   layoutKey  "<subType>/<WxH>/<variant>" = capsule.js layoutId (per-layout
//              subject edits) — not unique when a template repeats a layout
//   Two pages of the same size are distinct layouts with their own geometry.
//
// DETERMINISM: the same unchanged template gives the same JSON except
// "generatedAt" (and "placementMode", the panel setting it was read with).
// "geometryHash" (FNV-1a over canonical JSON) covers only the page geometry —
// see geometryHash(): the same layout re-prepared, re-saved, saved in other
// units or another ruler origin keeps its hash; any moved frame changes it.

const LAYOUT_GEOMETRY = {
    schema: "posterbatch.layout-geometry",
    schemaVersion: 1,
    units: "pt",
    origin: "page-top-left",
    axes: "x right, y down",
    exportPxPerPt: 1,
    nativeDecimals: 3,
    normalizedDecimals: 6,
    angleTolerance: 0.01,
};

const round = (v, d) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    const f = Math.pow(10, d);
    const r = Math.round(n * f) / f;
    return r === 0 ? 0 : r; // no -0
};

// [top, left, bottom, right] (document coords) → page-relative rect in pt.
function toRect(bounds, pageBounds) {
    if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every((v) => Number.isFinite(Number(v)))) return null;
    const [t, l, b, r] = bounds.map(Number);
    const [pt, pl] = pageBounds.map(Number);
    const d = LAYOUT_GEOMETRY.nativeDecimals;
    return { x: round(l - pl, d), y: round(t - pt, d), width: round(r - l, d), height: round(b - t, d) };
}

function normalize(rect, canvas) {
    if (!rect) return null;
    const d = LAYOUT_GEOMETRY.normalizedDecimals;
    return { x: round(rect.x / canvas.width, d), y: round(rect.y / canvas.height, d),
        width: round(rect.width / canvas.width, d), height: round(rect.height / canvas.height, d) };
}

// Page-relative rect (pt) → [top, left, bottom, right] on a page at (0, 0).
function rectToBounds(rect) {
    return [rect.y, rect.x, rect.y + rect.height, rect.x + rect.width];
}

// How far a rect sticks out of the page (pt), or null when inside.
function beyondPage(rect, canvas) {
    const e = 0.001;
    const out = { top: round(Math.max(0, -rect.y), 3), left: round(Math.max(0, -rect.x), 3),
        bottom: round(Math.max(0, rect.y + rect.height - canvas.height), 3), right: round(Math.max(0, rect.x + rect.width - canvas.width), 3) };
    return out.top > e || out.left > e || out.bottom > e || out.right > e ? out : null;
}

// FNV-1a 32-bit over a string → "fnv1a32:xxxxxxxx" (determinism check, not security).
function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return "fnv1a32:" + h.toString(16).padStart(8, "0");
}

// JSON with object keys sorted (arrays keep their order).
function canonical(v) {
    if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
    if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
    return JSON.stringify(v === undefined ? null : v);
}

// Hash of the GEOMETRY only: page-relative rects, normalized values, roles,
// layers, variants, subject frames, diagnostics. Left out: InDesign's internal
// frame ids, the native document coordinates (they depend on the ruler
// origin), the file fingerprint, the time and the panel's placement mode — so
// re-preparing or re-saving the same layout gives the same hash.
function geometryHash(template, layouts) {
    const strip = (v) => {
        if (Array.isArray(v)) return v.map(strip);
        if (v && typeof v === "object") {
            const o = {};
            for (const k of Object.keys(v)) if (["id", "frameId", "native", "placementMode", "frame"].indexOf(k) === -1) o[k] = strip(v[k]);
            return o;
        }
        return v;
    };
    const t = Object.assign({}, template, { name: undefined, documentUnits: undefined, rulerOrigin: undefined, facingPages: undefined });
    return fnv1a(canonical({ template: strip(t), layouts: strip(layouts) }));
}

// One frame record (raw from render.js) → schema entry + diagnostics.
//   raw: { id, name, role, layer, type, bounds, rotation, shear, inGroup, layerVisible, layerLocked, itemVisible, onParentPage }
function frameEntry(raw, page, canvas, diag, where) {
    const rect = toRect(raw.bounds, page.bounds);
    if (!rect) { diag("error", "frame-unreadable", `${where}: the ${raw.role || "frame"} ${raw.name || ""} has no readable bounds`, raw); return null; }
    if (!(rect.width > 0) || !(rect.height > 0)) diag("error", "frame-empty", `${where}: the ${raw.role} frame ${raw.name || raw.id} has no area`, raw);
    const rotation = round(raw.rotation || 0, 3), shear = round(raw.shear || 0, 3);
    const entry = {
        id: raw.id != null ? String(raw.id) : null,
        name: raw.name || "",
        role: raw.role,
        layer: raw.layer || "",
        rect,
        normalized: normalize(rect, canvas),
        native: (raw.bounds || []).map((v) => round(v, LAYOUT_GEOMETRY.nativeDecimals)),
        rotation,
        shear,
        inGroup: !!raw.inGroup,
        beyondPage: beyondPage(rect, canvas),
    };
    if (Math.abs(rotation) > LAYOUT_GEOMETRY.angleTolerance || Math.abs(shear) > LAYOUT_GEOMETRY.angleTolerance) {
        diag("warning", "frame-rotated", `${where}: the ${raw.role} frame ${entry.name || entry.id} is rotated ${rotation}° / sheared ${shear}° — its rect is the axis-aligned box around it (the placement uses the same box)`, raw);
    }
    if (raw.layerVisible === false || raw.itemVisible === false) {
        diag("warning", "frame-hidden", `${where}: the ${raw.role} frame ${entry.name || entry.id} is hidden (${raw.layerVisible === false ? `layer "${raw.layer}" hidden` : "item hidden"}) — Generate still uses it`, raw);
    }
    if (raw.layerLocked) diag("info", "frame-locked", `${where}: the ${raw.role} frame ${entry.name || entry.id} is on a locked layer — read normally`, raw);
    if (raw.inGroup) diag("info", "frame-in-group", `${where}: the ${raw.role} frame ${entry.name || entry.id} is inside a group — its own bounds are used`, raw);
    if (raw.onParentPage) diag("info", "frame-parent-page", `${where}: the ${raw.role} ${entry.name || entry.id} comes from the parent (master) page`, raw);
    if (entry.beyondPage && raw.role !== "image") {
        diag("warning", "frame-beyond-page", `${where}: the ${raw.role} frame ${entry.name || entry.id} extends past the page (${JSON.stringify(entry.beyondPage)} pt)`, raw);
    }
    return entry;
}

// The whole document → Layout Geometry JSON.
//   raw (render.js collectLayoutGeometry):
//     { template: { name, subType, pageCount, documentUnits: { horizontal, vertical }, rulerOrigin, facingPages, fingerprint },
//       pages: [ { index, name, bounds, generatable, variant, size, known, policy, problems: [], notes: [],
//                  image, headline, footer, otherText: [], avoid: [ { role, bounds, trimmed } ],
//                  zone: { bounds, via, count } | null, pasteboard: [ { name, role } ] } ],
//       problems: [], notes: [] }
//   options: { placementMode: "auto" | "frames", generatedAt }
function buildLayoutGeometry(raw, options) {
    const opts = options || {};
    const t = raw.template || {};
    const diagnostics = [];
    const layouts = [];
    const skippedPages = [];
    const seen = {};
    const pages = (raw.pages || []).slice().sort((a, b) => a.index - b.index);
    for (const p of pages) {
        const pageNumber = p.index + 1;
        const where = `page ${pageNumber}${p.size ? " (" + p.size + ")" : ""}`;
        const ld = [];
        const diag = (level, code, message, frame) => {
            const d = { level, code, page: pageNumber, message };
            if (frame && (frame.id != null || frame.name)) d.frame = frame.name || String(frame.id);
            ld.push(d);
        };
        for (const m of p.problems || []) diag("error", "template-structure", m);
        for (const name of p.pasteboard || []) diag("warning", "frame-on-pasteboard", `${where}: ${name} lies on the pasteboard, not on the page — ignored (as in Generate)`);
        if (!p.generatable) {
            skippedPages.push({ pageNumber, pageName: p.name || "", reason: (p.problems || []).length ? "structural problem" : "no placeholders", diagnostics: ld });
            diagnostics.push(...ld);
            continue;
        }
        const pb = (p.bounds || []).map(Number);
        const canvas = { width: round(pb[3] - pb[1], 3), height: round(pb[2] - pb[0], 3) };
        if (!(canvas.width > 0 && canvas.height > 0)) {
            diag("error", "page-unreadable", `${where}: the page size can't be read`);
            skippedPages.push({ pageNumber, pageName: p.name || "", reason: "page size unreadable", diagnostics: ld });
            diagnostics.push(...ld);
            continue;
        }
        const page = { bounds: pb };
        const key = [t.subType, p.size, p.variant].map((v) => String(v || "").toLowerCase()).join("/");
        seen[key] = (seen[key] || 0) + 1;
        const layoutId = seen[key] === 1 ? key : `${key}-${seen[key]}`;
        if (seen[key] > 1) diag("info", "layout-repeated", `${where}: a second ${p.size} ${p.variant} layout — layoutId ${layoutId}`);

        const image = p.image ? frameEntry(p.image, page, canvas, diag, where) : null;
        if (!image) diag("error", "no-image-frame", `${where}: no readable <<MainImage>> frame`);
        const textFrames = [p.headline, p.footer].filter(Boolean).map((f) => frameEntry(f, page, canvas, diag, where)).filter(Boolean);
        const footer = textFrames.find((f) => f.role === "footer") || null;
        const textAvoidBounds = (p.avoid || []).map((a) => {
            const rect = toRect(a.bounds, pb);
            return rect ? { role: a.role, frameId: a.frameId != null ? String(a.frameId) : null, rect, normalized: normalize(rect, canvas), trimmedToText: !!a.trimmed } : null;
        }).filter(Boolean);
        for (const a of p.avoid || []) if (a.bounds === null) diag("info", "text-empty", `${where}: the ${a.role} frame shows no text — no avoid area (as in Generate)`);
        const otherTextFrames = (p.otherText || []).map((f) => frameEntry(f, page, canvas, () => {}, where)).filter(Boolean);
        if (otherTextFrames.length) diag("info", "other-text-frames", `${where}: ${otherTextFrames.length} other text frame(s) (${otherTextFrames.map((f) => f.layer || "?").join(", ")}) — not avoided by the current placement, listed for information`);
        if (image && textFrames.length) {
            for (const tf of textFrames) {
                const a = image.rect, b = tf.rect;
                if (!(b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y)) {
                    diag("info", "text-outside-image", `${where}: the ${tf.role} frame doesn't overlap the image frame`);
                }
            }
        }
        let subjectFrame = null;
        if (p.zone && p.zone.bounds) {
            const rect = toRect(p.zone.bounds, pb);
            subjectFrame = { rect, normalized: normalize(rect, canvas), via: p.zone.via || "", count: p.zone.count || 1 };
            if ((p.zone.count || 1) > 1) diag("warning", "subject-frame-multiple", `${where}: ${p.zone.count} red subject frames — the largest is used (as in Generate)`);
            if (image) {
                const a = image.rect, b = rect;
                if (!(b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y)) {
                    diag("warning", "subject-frame-outside", `${where}: the red subject frame lies outside the image frame — Generate uses normal placement there`);
                }
            }
        }
        for (const m of p.notes || []) if (!/new layout|red subject frames/.test(m)) diag("info", "template-note", m);
        layouts.push({
            layoutId,
            layoutKey: key,
            pageIndex: p.index,
            pageNumber,
            pageName: p.name || "",
            size: p.size,
            variant: p.variant,
            known: !!p.known,
            policy: p.policy || null,
            canvas,
            imageFrame: image,
            textFrames,
            textAvoidBounds,
            footerBounds: footer ? { rect: footer.rect, normalized: footer.normalized } : null,
            otherTextFrames,
            placementMode: opts.placementMode === "frames" ? "frames" : "auto",
            subjectFrame,
            diagnostics: ld,
        });
        diagnostics.push(...ld);
    }
    for (const m of raw.problems || []) if (!pages.some((p) => (p.problems || []).indexOf(m) !== -1)) diagnostics.push({ level: "error", code: "template-structure", page: null, message: m });

    const template = {
        name: t.name || "",
        subType: t.subType || "",
        pageCount: t.pageCount != null ? t.pageCount : pages.length,
        documentUnits: t.documentUnits || null,
        rulerOrigin: t.rulerOrigin || null,
        facingPages: t.facingPages != null ? !!t.facingPages : null,
    };
    const out = {
        schema: LAYOUT_GEOMETRY.schema,
        schemaVersion: LAYOUT_GEOMETRY.schemaVersion,
        units: LAYOUT_GEOMETRY.units,
        origin: LAYOUT_GEOMETRY.origin,
        axes: LAYOUT_GEOMETRY.axes,
        exportPxPerPt: LAYOUT_GEOMETRY.exportPxPerPt,
        template: Object.assign({}, template, { fingerprint: t.fingerprint || null }),
        // geometry only: not the panel's placement mode, not the file fingerprint, not the time
        geometryHash: geometryHash(template, layouts),
        generatedAt: opts.generatedAt || new Date().toISOString(),
        layouts,
        skippedPages,
        diagnostics,
        ok: !diagnostics.some((d) => d.level === "error") && layouts.length > 0,
    };
    return out;
}

// Structural check of a Layout Geometry JSON (e.g. before sending it on).
// Returns a list of problems ("" none).
function validateLayoutGeometry(g) {
    const errs = [];
    if (!g || g.schema !== LAYOUT_GEOMETRY.schema) return ["not a layout geometry document"];
    if (g.schemaVersion !== LAYOUT_GEOMETRY.schemaVersion) errs.push(`unsupported schemaVersion ${g.schemaVersion}`);
    if (g.units !== "pt" || g.origin !== "page-top-left") errs.push("units must be pt with a page-top-left origin");
    if (!Array.isArray(g.layouts)) return errs.concat(["layouts missing"]);
    const ids = new Set();
    const isRect = (r) => r && ["x", "y", "width", "height"].every((k) => Number.isFinite(r[k])) && r.width > 0 && r.height > 0;
    for (const l of g.layouts) {
        const w = `layout ${l.layoutId}`;
        if (ids.has(l.layoutId)) errs.push(`${w}: duplicate layoutId`);
        ids.add(l.layoutId);
        if (!l.canvas || !(l.canvas.width > 0 && l.canvas.height > 0)) errs.push(`${w}: invalid canvas`);
        if (!l.imageFrame || !isRect(l.imageFrame.rect)) errs.push(`${w}: invalid imageFrame`);
        const check = (r, n, label) => {
            if (!isRect(r)) { errs.push(`${w}: invalid ${label}`); return; }
            if (n) for (const [k, dim] of [["x", "width"], ["y", "height"], ["width", "width"], ["height", "height"]]) {
                if (Math.abs(n[k] * l.canvas[dim] - r[k]) > 0.01) errs.push(`${w}: ${label}.normalized.${k} doesn't match its rect`);
            }
        };
        if (l.imageFrame) check(l.imageFrame.rect, l.imageFrame.normalized, "imageFrame");
        for (const a of l.textAvoidBounds || []) check(a.rect, a.normalized, `textAvoidBounds(${a.role})`);
        for (const f of l.textFrames || []) check(f.rect, f.normalized, `textFrame(${f.role})`);
        if (l.subjectFrame) check(l.subjectFrame.rect, l.subjectFrame.normalized, "subjectFrame");
    }
    return errs;
}

// A layout → the page shape of render.js readPlacementGeometry / previewPlacementForPage,
// on a page at (0, 0): { layout, layoutId, page, frameBounds, pageBounds, avoid, zone }.
function toPlacementPage(l, subType) {
    return {
        layout: { subType, w: Math.round(l.canvas.width), h: Math.round(l.canvas.height), size: l.size, position: l.variant,
            key: `${subType}_${l.variant}`, pageName: l.pageName, known: l.known },
        layoutId: l.layoutKey,
        page: l.pageNumber,
        frameBounds: rectToBounds(l.imageFrame.rect),
        pageBounds: [0, 0, l.canvas.height, l.canvas.width],
        avoid: (l.textAvoidBounds || []).map((a) => rectToBounds(a.rect)),
        zone: l.subjectFrame ? { bounds: rectToBounds(l.subjectFrame.rect) } : null,
    };
}

module.exports = { LAYOUT_GEOMETRY, geometryHash, toRect, normalize, rectToBounds, beyondPage, fnv1a, canonical, buildLayoutGeometry, validateLayoutGeometry, toPlacementPage };
