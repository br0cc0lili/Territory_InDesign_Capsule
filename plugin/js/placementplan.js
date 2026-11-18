// placementplan.js — PLACEMENT PLAN (schema "posterbatch.placement-plan", version 1).
//
// PURE (no InDesign, no Photoshop): the placement the plugin's Generate makes
// for one photo on each product layout — as data, so it can be computed
// outside InDesign (Adobe Workflow Builder "Execute Script", Photoshop) and
// checked against the plugin.
//
// NOTHING IS RE-IMPLEMENTED: the decisions and numbers come from the original
// modules, unchanged:
//   placement.js       getLayoutPolicy / resolvePlacementPolicy /
//                      planImagePlacement / planZonePlacement (all pure)
//   previewPlacementForPage (below) — moved here verbatim from render.js
//                      (render.js now delegates to it): the decisions
//                      placeProductImage makes (red frame → extend → fill),
//                      proven equal to Generate's placed graphics in InDesign
//   capsule.js         parseCapsuleJson (validates the Detect Focal Point JSON),
//                      subjectFromEntry (subject result, whole-photo rule,
//                      per-layout edits)
//   layoutgeometry.js / productgeometry.js   toPlacementPage (page shape)
//   imageextension.js  calculateRequiredExpansion / convertExpansionToSourcePixels
//                      (extension requirement, as Generate's coverage analysis)
//
// Coordinates: page-relative points, origin the page's top-left (layout
// geometry rules; 1 pt = 1 px of the 72 dpi export). Bounds keep the plugin's
// convention [top, left, bottom, right] (InDesign geometricBounds, the
// preview's graphicBounds); rects { x, y, width, height } are added.

/* global require */

const PLACEMENT_PLAN = {
    schema: "posterbatch.placement-plan",
    requestSchema: "posterbatch.placement-request",
    schemaVersion: 1,
    plannerVersion: 1,
    units: "pt",
    origin: "page-top-left",
};

// Sibling modules (UXP: "./x.js" or "./js/x.js"; the Execute Script bundle
// provides them under the same names).
const _libs = {};
function lib(name) {
    if (_libs[name]) return _libs[name];
    const errors = [];
    for (const p of ["./" + name + ".js", "./js/" + name + ".js"]) {
        try { return (_libs[name] = require(p)); } catch (e) { errors.push(String(e)); }
    }
    throw new Error("Could not load " + name + ".js (" + errors.join("; ") + ")");
}

// PURE. The placement populateDocument + placeProductImage would make on one
// page for a subject result — computed with the SAME placement.js functions
// and the same decisions (red frame → extend → fill), without InDesign.
//   page: { layout, frameBounds, pageBounds, avoid, zone } (readPlacementGeometry)
//   subject: subject result (capsule.js) or null
//   pixelSize: { width, height } of the photo. placeImageInZone measures the
//     photo placed at 100% (pixels × 72 / ppi) and caps the scale at
//     ppi / 72 — the same as pixel size with a cap of 1.
//   framesMode: Custom Subject Frames
// Returns { kind: "zone"|"extend"|"fill", policyId, graphicBounds, subjectRect,
//           focal, stats, warnings, notes } (+ the page geometry).
function previewPlacementForPage(page, subject, pixelSize, framesMode) {
    const pl = lib("placement");
    const s = subject && typeof subject.forLayout === "function" ? subject.forLayout(page.layout) : subject;
    const sourceSize = { width: pixelSize.width, height: pixelSize.height };
    const out = { layout: page.layout, frameBounds: page.frameBounds, pageBounds: page.pageBounds, avoid: page.avoid || [],
        zone: page.zone || null, kind: "fill", policyId: "", graphicBounds: null, subjectRect: null, focal: null,
        stats: {}, warnings: [], notes: [], boxSource: s && s.capsule ? s.capsule.boxSource : "" };
    const zone = framesMode ? page.zone : null;
    const usableBox = s && s.box && (s.source === "chosen" || !s.wholePhoto) ? s.box : null;
    const box = usableBox || (s && s.box) || null;
    if (framesMode && !page.zone) out.notes.push("no red subject frame on this layout — Auto Placement used");
    if (zone && s && s.box && !usableBox) out.warnings.push("the subject box covers the whole photo, so the red subject frame is not used");
    if (!(s && s.box)) out.warnings.push("no subject box — the original default placement is used");
    let policy = pl.getLayoutPolicy(page.layout);
    if (!policy.known) policy = pl.resolvePlacementPolicy(page.layout, page.frameBounds, sourceSize);
    out.policyId = policy.id;
    const finish = (graphicBounds) => {
        out.graphicBounds = graphicBounds;
        if (graphicBounds && box) {
            const [t, l, b, r] = graphicBounds, w = r - l, h = b - t;
            out.subjectRect = [t + box.y * h, l + box.x * w, t + (box.y + box.height) * h, l + (box.x + box.width) * w];
            if (s.focalPoint) out.focal = { y: t + s.focalPoint.y * h, x: l + s.focalPoint.x * w };
        }
        return out;
    };
    if (zone && usableBox) {
        const plan = pl.planZonePlacement({ frameBounds: page.frameBounds, zoneBounds: zone.bounds, sourceSize, subjectBounds: box, policy, maxScale: 1 });
        if (plan) {
            out.kind = "zone";
            out.stats = { scale: plan.scale, gaps: plan.gaps };
            out.warnings.push(...plan.warnings);
            out.notes.push(...plan.notes);
            return finish(plan.graphicBounds);
        }
        out.warnings.push("the red subject frame lies outside the image frame — normal placement used");
    }
    if (policy.placementMode === "extend") {
        const plan = pl.planImagePlacement({ frameBounds: page.frameBounds, sourceSize, policy, subjectBounds: box, avoidBounds: page.avoid || null });
        out.kind = "extend";
        const sh = plan.subjectShift;
        if (sh) out.stats = { frameFill: sh.frameFill, fill: sh.fill, zoom: sh.zoom, overText: sh.overText };
        if (sh && sh.overText) out.notes.push("the product overlaps the text area to reach its size (existing rule)");
        return finish(plan.graphicBounds);
    }
    out.notes.push("Fill layout: InDesign's Content-Aware Fit decides the crop (original behaviour) — no preview of the crop");
    return out;
}


// ---------- request (built by the plugin, one per photo) ----------
//
// Everything the calculation needs besides the detection — no InDesign:
//   image: { id, pixelSize: { width, height }, format: "jpeg"|"png"|"webp" }   (the photo's pixels; format for
//          Image Extension's eligibility check — imageextension.js readImagePixelSize gives both)
//   placementMode: "auto" | "frames"             (the panel setting)
//   subType, subjectOverrides: { all, layouts }  (the designer's Capsule edits, optional)
//   subject: { boundingBox, focalPoint, source: "capsule" } (optional, Phase G) — the
//          STORED Capsule detection (imported / pasted / detected earlier). When present
//          it is the authoritative placement input: the plan is computed from it, and
//          the workflow's own Detect Focal Point result is NOT used (plan.subjectInput
//          = "request"). Without it, the detection is used, exactly as before.
//   products: [{ productId, ok, warnings, layouts: [{ layoutId, layoutKey, size, variant, known,
//                pageName, canvas, imageFrame: { rect }, textAvoidBounds: [{ role, rect }] (the
//                PRODUCT's measured text), subjectFrame: { rect } | null }], skippedLayouts }]
// templateGeometry: layoutgeometry.js JSON; productEntries: productgeometry.js products
// (all for this photo; several products may share one photo).
function buildPlacementRequest({ templateGeometry, productEntries, image, placementMode, subjectOverrides, subject }) {
    const tg = templateGeometry;
    const products = (productEntries || []).map((p) => ({
        productId: p.productId,
        ok: !!p.ok,
        warnings: (p.warnings || []).slice(),
        skippedLayouts: (p.skippedLayouts || []).slice(),
        layouts: (p.layouts || []).map((pl) => {
            const tl = (tg.layouts || []).find((l) => l.layoutId === pl.layoutId);
            if (!tl) return { layoutId: pl.layoutId, error: "layout not in the template geometry" };
            return {
                layoutId: tl.layoutId, layoutKey: tl.layoutKey, pageNumber: pl.productPageNumber, pageName: tl.pageName,
                size: tl.size, variant: tl.variant, known: tl.known, canvas: tl.canvas,
                imageFrame: { rect: tl.imageFrame.rect },
                textAvoidBounds: (pl.textAvoidBounds || []).map((a) => ({ role: a.role, rect: a.rect })),
                subjectFrame: tl.subjectFrame ? { rect: tl.subjectFrame.rect } : null,
                textStatus: pl.text || null,
            };
        }),
    }));
    return Object.assign({
        schema: PLACEMENT_PLAN.requestSchema,
        schemaVersion: PLACEMENT_PLAN.schemaVersion,
        units: PLACEMENT_PLAN.units,
        origin: PLACEMENT_PLAN.origin,
        templateGeometryHash: tg.geometryHash,
        subType: tg.template && tg.template.subType,
        placementMode: placementMode === "frames" ? "frames" : "auto",
        image: { id: (image && image.id) || "", pixelSize: image && image.pixelSize, format: (image && image.format) || null },
        subjectOverrides: subjectOverrides || null,
        products,
    }, subject && subject.boundingBox ? { subject: storedSubject(subject) } : {});
}

// The stored Capsule detection as sent in a request (only the values placement uses).
function storedSubject(s) {
    const box = s.boundingBox, fp = s.focalPoint;
    return {
        source: "capsule",
        boundingBox: { x: box.x, y: box.y, width: box.width, height: box.height, normalized: true },
        focalPoint: fp ? { x: fp.x, y: fp.y, normalized: true } : null,
    };
}

function validateRequest(r) {
    const errs = [];
    if (!r || r.schema !== PLACEMENT_PLAN.requestSchema) return ["not a placement request"];
    if (r.schemaVersion !== PLACEMENT_PLAN.schemaVersion) errs.push(`unsupported request schemaVersion ${r.schemaVersion}`);
    if (r.units !== "pt" || r.origin !== "page-top-left") errs.push("units must be pt with a page-top-left origin");
    const px = r.image && r.image.pixelSize;
    if (!px || !(px.width > 0) || !(px.height > 0)) errs.push("image.pixelSize is required (the photo's pixels)");
    if (!Array.isArray(r.products) || !r.products.length) errs.push("no products");
    return errs;
}

// ---------- plan ----------

const r3 = (v) => (v == null || !isFinite(v) ? v : Math.round(v * 1000) / 1000);
const rectOf = (b) => (b ? { x: r3(b[1]), y: r3(b[0]), width: r3(b[3] - b[1]), height: r3(b[2] - b[0]) } : null);

// The policy exactly as previewPlacementForPage resolves it (for the record).
function resolvedPolicy(page, pixelSize) {
    const pl = lib("placement");
    let policy = pl.getLayoutPolicy(page.layout);
    if (!policy.known) policy = pl.resolvePlacementPolicy(page.layout, page.frameBounds, { width: pixelSize.width, height: pixelSize.height });
    return policy;
}

// One request layout → the page shape of previewPlacementForPage.
function pageFor(layout, subType) {
    const tl = { layoutId: layout.layoutId, layoutKey: layout.layoutKey, pageNumber: layout.pageNumber, pageName: layout.pageName,
        size: layout.size, variant: layout.variant, known: layout.known, canvas: layout.canvas, imageFrame: layout.imageFrame, subjectFrame: layout.subjectFrame };
    return lib("productgeometry").toPlacementPage(tl, { textAvoidBounds: layout.textAvoidBounds }, subType);
}

// detection: the Detect Focal Point JSON (object or text); request: buildPlacementRequest().
// Returns the placement plan document (never throws for bad input: errors are reported).
function planPlacements(detection, request) {
    const out = {
        schema: PLACEMENT_PLAN.schema, schemaVersion: PLACEMENT_PLAN.schemaVersion, plannerVersion: PLACEMENT_PLAN.plannerVersion,
        units: PLACEMENT_PLAN.units, origin: PLACEMENT_PLAN.origin, boundsConvention: "[top, left, bottom, right]",
        image: request && request.image ? request.image : null, templateGeometryHash: request ? request.templateGeometryHash : null,
        placementMode: request ? request.placementMode : null, subject: null, plans: [], errors: [],
    };
    const reqErrors = validateRequest(request);
    if (reqErrors.length) { out.errors.push(...reqErrors); return out; }
    const capsule = lib("capsule");
    // Phase G: the request's stored Capsule subject, when sent, replaces the detection
    const stored = request.subject && request.subject.boundingBox ? request.subject : null;
    const input = stored ? { boundingBox: stored.boundingBox, focalPoint: stored.focalPoint } : detection;
    if (stored) out.subjectInput = "request";
    const parsed = capsule.parseCapsuleJson(typeof input === "string" ? input : JSON.stringify(input));
    if (!parsed.ok) { out.errors.push(...parsed.errors.map((e) => (stored ? "request.subject: " : "detection: ") + e)); return out; }
    // the same subject result the plugin uses (capsule.js), with the designer's edits if sent
    const ov = request.subjectOverrides || {};
    const entry = { auto: { boundingBox: parsed.detection.boundingBox, focalPoint: parsed.detection.focalPoint }, manual: ov.all || null, layouts: ov.layouts || {}, photo: null };
    const subject = capsule.subjectFromEntry(entry, null);
    out.subject = { boundingBox: subject.box, focalPoint: subject.focalPoint, wholePhoto: subject.wholePhoto, source: subject.source, notes: parsed.warnings };
    const pixelSize = request.image.pixelSize;
    const framesMode = request.placementMode === "frames";
    const ie = lib("imageextension");
    for (const product of request.products) {
        for (const layout of product.layouts) {
            const base = { productId: product.productId, layoutId: layout.layoutId, layoutKey: layout.layoutKey, pageNumber: layout.pageNumber };
            if (layout.error) { out.plans.push(Object.assign(base, { error: layout.error })); continue; }
            try {
                const page = pageFor(layout, request.subType);
                const pv = previewPlacementForPage(page, subject, pixelSize, framesMode);
                const policy = resolvedPolicy(page, pixelSize);
                const g = pv.graphicBounds;
                const plan = Object.assign(base, {
                    canvas: layout.canvas,
                    decision: pv.kind,                                   // "zone" | "extend" | "fill"
                    policy: { id: pv.policyId, placementMode: policy.placementMode, anchor: policy.anchor || null, known: !!policy.known },
                    frameBounds: pv.frameBounds, frame: rectOf(pv.frameBounds),
                    avoidBounds: pv.avoid, zoneBounds: pv.zone ? pv.zone.bounds : null,
                    graphicBounds: g || null, graphic: rectOf(g),        // where the WHOLE photo goes (pt)
                    subjectRect: pv.subjectRect, focal: pv.focal, boxSource: pv.boxSource,
                    stats: pv.stats, warnings: pv.warnings.slice(), notes: pv.notes.slice(),
                    hostDependent: null, transform: null, crop: null, extension: null,
                    productWarnings: product.ok ? [] : product.warnings,
                });
                if (g) {
                    const w = g[3] - g[1], h = g[2] - g[0];
                    const sx = w / pixelSize.width, sy = h / pixelSize.height;
                    // the photo, uniformly scaled, its top-left at (x, y) on the page
                    plan.transform = { scale: r3(sx), scaleY: r3(sy), x: r3(g[1]), y: r3(g[0]),
                        effectivePpi: r3(72 / sx), belowPrintPpi: 72 / sx < lib("placement").PLACEMENT_CONFIG.subject.printPpi };
                    // the part of the photo inside the image frame, in source pixels
                    const f = pv.frameBounds;
                    const t = Math.max(f[0], g[0]), l = Math.max(f[1], g[1]), b = Math.min(f[2], g[2]), r = Math.min(f[3], g[3]);
                    plan.crop = b > t && r > l ? { x: r3((l - g[1]) / sx), y: r3((t - g[0]) / sy), width: r3((r - l) / sx), height: r3((b - t) / sy) } : null;
                    // extension: Image Extension's own pure functions on the final placement, in the
                    // order of imageextension.js analyzeImageCoverage (which rounds the bounds to
                    // 0.01 pt first): overlap → underfill → allowed → source pixels → plan → eligibility
                    const allow = pv.kind === "extend" || (pv.kind === "zone" && policy.placementMode === "extend");
                    const r2 = (v) => Math.round(v * 100) / 100;
                    const fR = f.map(r2), gR = g.map(r2);
                    const d = ie.calculateRequiredExpansion(fR, gR);
                    const ext = { allowed: allow, required: d.needsExtension, overlaps: d.overlaps, missingPt: d.missing,
                        sourcePixels: null, status: "", reasons: [], autoEligible: null, overridable: null, working: null };
                    if (!d.overlaps) { ext.status = "needs_review"; ext.reasons.push("image doesn't overlap its frame at all"); }
                    else if (!d.needsExtension) ext.status = "not_required";
                    else if (!allow) { ext.status = "needs_review"; ext.reasons.push("automatic extension isn't allowed for this layout, but the image doesn't cover its frame"); }
                    else {
                        ext.sourcePixels = ie.convertExpansionToSourcePixels(d.missing, gR, pixelSize.width, pixelSize.height);
                        if (!request.image.format) { ext.status = "unknown"; ext.reasons.push("image.format missing — eligibility not checked"); }
                        else {
                            const xp = ie.createExtensionPlan({ sourcePath: request.image.id, sourceWidth: pixelSize.width, sourceHeight: pixelSize.height,
                                format: request.image.format, missingLayout: d.missing, graphicBounds: gR, expansionPixels: ext.sourcePixels.expansionPixels });
                            const el = ie.checkAutoExtensionEligibility(xp);
                            ext.autoEligible = el.eligible; ext.overridable = el.overridable; ext.working = xp.working; ext.target = xp.target; ext.ratio = xp.ratio;
                            ext.reasons.push(...el.reasons);
                            ext.status = el.eligible ? "extension_required" : "needs_review";
                        }
                    }
                    plan.extension = ext;
                } else {
                    // Fill layouts: InDesign Content-Aware Fit decides the crop (host-dependent)
                    plan.hostDependent = { kind: "content-aware-fit", exact: false,
                        reason: "placeImageFill: InDesign Content-Aware Fit (FitOptions.CONTENT_AWARE_FIT) chooses the crop — not reproducible outside InDesign",
                        frame: plan.frame };
                    plan.extension = { allowed: false, required: null, status: "host-dependent", reasons: ["Fill layout: Content-Aware Fit covers the frame in InDesign (Image Extension not allowed)"] };
                }
                out.plans.push(plan);
            } catch (e) {
                out.plans.push(Object.assign(base, { error: String((e && e.message) || e) }));
            }
        }
    }
    return out;
}

module.exports = { PLACEMENT_PLAN, previewPlacementForPage, buildPlacementRequest, storedSubject, validateRequest, planPlacements, pageFor, resolvedPolicy };
