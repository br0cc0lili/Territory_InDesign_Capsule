// productgeometry.js — PRODUCT GEOMETRY JSON (schema "posterbatch.product-geometry", version 1).
//
// PURE (no InDesign). The template geometry (layoutgeometry.js, from the
// prepared Template Set) is static: canvas, frames, red subject frames, ids.
// What depends on each product's copy is the area its text actually uses —
// Auto Placement keeps the subject clear of exactly that area. render.js
// measures it the way Generate does (same functions, same order: Data Merge
// placeholders unbound, the footer page removed when DANIS ADD ON is empty,
// setHeadlineText → fitHeadlineToFrame → setFooterText → textAvoidBounds),
// on a disposable copy, before any image is placed; this module turns those
// measurements into the product geometry and decides when they are stale.
//
// Coordinates and units: exactly as layoutgeometry.js — pt (= px at the 72 dpi
// export), origin the page's top-left, rect { x, y, width, height } rounded to
// 0.001 pt, normalized = rect ÷ the layout's canvas (not clamped).
//
// Identity and caching
//   productId     the plugin's own product identity: the product INDD's base
//                 name (render.js buildInddFileName — derived from the headline,
//                 the product key of the Excel sheet). A new headline is a new
//                 product, as in Generate.
//   contentHash   the copy that is measured (headline, subline, footer text and
//                 whether the footer page applies) + the template geometryHash +
//                 MEASUREMENT_VERSION. The copy itself is not stored.
//   A cached product entry is current while its contentHash is unchanged;
//   a template change (geometryHash) re-measures every product of it, a copy
//   change only that product.

const PRODUCT_GEOMETRY = {
    schema: "posterbatch.product-geometry",
    schemaVersion: 1,
    measurementVersion: 1, // bump when the measurement (render.js) changes
    units: "pt",
    origin: "page-top-left",
    measurement: "render.js prepareProductDocument → fillPageText (setHeadlineText, fitHeadlineToFrame, setFooterText) → measureTextAreas (textAvoidBounds), as in Generate, before the image is placed",
};

let _lg = null;
function lg() {
    if (_lg) return _lg;
    for (const p of ["./layoutgeometry.js", "./js/layoutgeometry.js"]) {
        try { const m = require(p); if (m && m.toRect) return (_lg = m); } catch (e) {}
    }
    throw new Error("Could not load layoutgeometry.js");
}

// Hash of what the measurement depends on (not stored in clear).
//   copy: { headline, subline (null = the template's own subline), footer, footerApplies }
function contentHash(copy, templateGeometryHash) {
    const c = copy || {};
    return lg().fnv1a(lg().canonical({
        v: PRODUCT_GEOMETRY.measurementVersion,
        headline: String(c.headline || ""),
        subline: c.subline === null || c.subline === undefined ? { template: true } : String(c.subline),
        footer: String(c.footer || ""),
        footerApplies: !!c.footerApplies,
        template: templateGeometryHash || "",
    }));
}

function isCurrent(entry, hash) {
    return !!entry && entry.contentHash === hash && Array.isArray(entry.layouts);
}

// One product (measured by render.js measureProductText) → product entry.
//   templateGeometry: layoutgeometry.js JSON of the same Template Set
//   measured: { pages: [{ productPage, templatePage, layout, measured: { pageBounds, areas, headline, footer } }], errors, reports }
function buildProductEntry({ templateGeometry, productId, contentHash: hash, imagePath, measured }) {
    const tg = templateGeometry;
    const m = measured || { pages: [], errors: [] };
    const warnings = [];
    const layouts = [];
    const measuredTemplatePages = new Set();
    for (const p of m.pages || []) {
        measuredTemplatePages.add(p.templatePage);
        const tl = (tg.layouts || []).find((l) => l.pageIndex === p.templatePage);
        const where = `${productId} page ${p.productPage + 1}`;
        if (!tl) { warnings.push(`${where}: no template layout for template page ${p.templatePage + 1}`); continue; }
        const mp = p.measured || {};
        const pb = mp.pageBounds;
        const lw = [];
        if (!pb || pb.length !== 4) { warnings.push(`${where}: page bounds not measured`); continue; }
        const canvas = tl.canvas;
        const pageW = Math.round((pb[3] - pb[1]) * 1000) / 1000, pageH = Math.round((pb[2] - pb[0]) * 1000) / 1000;
        if (Math.abs(pageW - canvas.width) > 0.01 || Math.abs(pageH - canvas.height) > 0.01) lw.push(`page size ${pageW}x${pageH} differs from the template layout ${canvas.width}x${canvas.height}`);
        const textAvoidBounds = [];
        for (const a of mp.areas || []) {
            if (a.bounds === null || a.bounds === undefined) { lw.push(`the ${a.role} shows no text — no avoid area (as in Generate)`); continue; }
            const rect = lg().toRect(a.bounds, pb);
            if (!rect) { lw.push(`the ${a.role} text area could not be measured`); continue; }
            textAvoidBounds.push({ role: a.role, frameId: a.frameId != null ? String(a.frameId) : null, rect, normalized: lg().normalize(rect, canvas), trimmedToText: !!a.trimmed });
        }
        const h = mp.headline, f = mp.footer;
        if (!h) lw.push("no headline frame measured");
        else {
            if (h.empty) lw.push("the headline is empty");
            if (h.overset) lw.push("the headline is overset (text doesn't fit the frame) — Generate reports this page as invalid");
            else if (h.brokenWord) lw.push("a word of the headline is broken across lines");
        }
        if (f && f.overset) lw.push("the footer is overset");
        const entry = {
            layoutId: tl.layoutId,
            layoutKey: tl.layoutKey,
            templatePageNumber: p.templatePage + 1,
            productPageNumber: p.productPage + 1,
            canvas,
            textAvoidBounds,
            text: {
                headline: h ? { fits: !!h.fits, overset: !!h.overset, brokenWord: !!h.brokenWord, empty: !!h.empty } : null,
                footer: f ? { overset: !!f.overset, empty: !!f.empty } : null,
            },
            subjectFrame: tl.subjectFrame ? { rect: tl.subjectFrame.rect, normalized: tl.subjectFrame.normalized } : null,
            warnings: lw,
        };
        entry.geometryHash = lg().fnv1a(lg().canonical({ layoutId: entry.layoutId, canvas, textAvoidBounds: textAvoidBounds.map((a) => ({ role: a.role, rect: a.rect, trimmedToText: a.trimmedToText })) }));
        layouts.push(entry);
    }
    const skippedLayouts = (tg.layouts || []).filter((l) => !measuredTemplatePages.has(l.pageIndex)).map((l) => ({
        layoutId: l.layoutId,
        reason: l.variant === "footer" && !(m.errors || []).length ? "footer page removed — DANIS ADD ON is empty (as in Generate)" : "not measured",
    }));
    for (const e of m.errors || []) warnings.push(String(e));
    return {
        productId,
        imagePath: imagePath || "",
        contentHash: hash,
        layouts,
        skippedLayouts,
        warnings,
        ok: !(m.errors || []).length && layouts.length > 0 && layouts.every((l) => !(l.text.headline && l.text.headline.overset)),
    };
}

// Template geometry + product entries → the product geometry document.
function buildProductGeometry(templateGeometry, products, options) {
    const tg = templateGeometry;
    return {
        schema: PRODUCT_GEOMETRY.schema,
        schemaVersion: PRODUCT_GEOMETRY.schemaVersion,
        measurementVersion: PRODUCT_GEOMETRY.measurementVersion,
        units: PRODUCT_GEOMETRY.units,
        origin: PRODUCT_GEOMETRY.origin,
        measurement: PRODUCT_GEOMETRY.measurement,
        templateGeometry: { name: tg.template && tg.template.name, subType: tg.template && tg.template.subType, geometryHash: tg.geometryHash,
            layoutIds: (tg.layouts || []).map((l) => l.layoutId) },
        generatedAt: (options && options.generatedAt) || new Date().toISOString(),
        products: products.slice().sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0)),
    };
}

// Generate's own record (render.js generated[].textGeometry) → the same entry
// as a measurement, for comparing both.
function entryFromGenerate(templateGeometry, productId, hash, imagePath, textGeometry) {
    return buildProductEntry({ templateGeometry, productId, contentHash: hash, imagePath,
        measured: { pages: (textGeometry && textGeometry.pages) || [], errors: [] } });
}

function validateProductGeometry(doc) {
    const errs = [];
    if (!doc || doc.schema !== PRODUCT_GEOMETRY.schema) return ["not a product geometry document"];
    if (doc.schemaVersion !== PRODUCT_GEOMETRY.schemaVersion) errs.push(`unsupported schemaVersion ${doc.schemaVersion}`);
    if (doc.units !== "pt" || doc.origin !== "page-top-left") errs.push("units must be pt with a page-top-left origin");
    const ids = new Set();
    for (const p of doc.products || []) {
        if (!p.productId || ids.has(p.productId)) errs.push(`duplicate or missing productId ${p.productId}`);
        ids.add(p.productId);
        if (!/^fnv1a32:[0-9a-f]{8}$/.test(String(p.contentHash || ""))) errs.push(`${p.productId}: invalid contentHash`);
        const lids = new Set();
        for (const l of p.layouts || []) {
            if (lids.has(l.layoutId)) errs.push(`${p.productId}: duplicate layout ${l.layoutId}`);
            lids.add(l.layoutId);
            if (doc.templateGeometry && doc.templateGeometry.layoutIds && doc.templateGeometry.layoutIds.indexOf(l.layoutId) === -1) errs.push(`${p.productId}: layout ${l.layoutId} not in the template geometry`);
            for (const a of l.textAvoidBounds || []) {
                const r = a.rect, n = a.normalized;
                if (!r || !(r.width > 0) || !(r.height > 0)) errs.push(`${p.productId} ${l.layoutId}: invalid ${a.role} rect`);
                else if (n && (Math.abs(n.x * l.canvas.width - r.x) > 0.01 || Math.abs(n.width * l.canvas.width - r.width) > 0.01 ||
                    Math.abs(n.y * l.canvas.height - r.y) > 0.01 || Math.abs(n.height * l.canvas.height - r.height) > 0.01)) errs.push(`${p.productId} ${l.layoutId}: ${a.role} normalized values don't match`);
            }
        }
    }
    return errs;
}

// A product layout → the page shape of render.js previewPlacementForPage, with
// the PRODUCT's text areas (page at (0, 0)); the rest from the template layout.
function toPlacementPage(templateLayout, productLayout, subType) {
    const page = lg().toPlacementPage(templateLayout, subType);
    page.avoid = (productLayout.textAvoidBounds || []).map((a) => lg().rectToBounds(a.rect));
    return page;
}

module.exports = { PRODUCT_GEOMETRY, contentHash, isCurrent, buildProductEntry, buildProductGeometry, entryFromGenerate, validateProductGeometry, toPlacementPage };
