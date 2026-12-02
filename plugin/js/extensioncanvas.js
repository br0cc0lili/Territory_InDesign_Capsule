/* eslint-disable */ // shared verbatim with the backend (4-space plugin style)
/*
 * Image Extension through the Creative Workflow — the FIXED workflow canvas. PURE (no I/O).
 *
 * The SAME file is used by the plugin (plugin/js/extensioncanvas.js) and by the
 * backend (territory-app actions/image-extension/canvas.js); an offline test keeps
 * both copies byte-identical, so both sides always compute the same geometry.
 *
 * The Expand Image node of the Creative Workflow has a FIXED output size (its
 * Width / Height settings — the "canvas", e.g. 2048 x 2048). A plan's working
 * target (plan.working from imageextension.js: source + inset = size) is fitted
 * uniformly into that canvas and centred:
 *   base image: the source scaled into sourceRect, neutral grey everywhere else
 *   mask:       black over sourceRect (keep), white everywhere else (generate)
 * After the run the backend maps the canvas back to exactly working.size (the
 * source rectangle lands exactly on working.inset), so the plugin's existing
 * size check and apply math (checkGeneratedSize / computeExtensionCanvasBounds
 * on plan.working) stay unchanged.
 *
 * Quality: when the working target is larger than the canvas (fit scale < 1),
 * the generated area has fewer real pixels than the plan asked for. canvasQuality()
 * measures that against the output resolution the layouts need; a plan that would
 * fall below it is never generated silently (see splitGroupsForCanvas).
 *
 * TILES (planTiles): a backend that supports tiling never shrinks the target. A target
 * larger than the canvas is split into canvas-sized tiles (overlapping, row by row);
 * each tile is ONE workflow run at fit scale >= 1, and everything already known
 * (the source and the tiles generated before it) is protected in its mask, so each
 * tile continues the previous ones. Tiles with nothing left to generate are skipped.
 * The plugin learns from the probe whether the backend tiles (canvasQuality option).
 */

const DEFAULT_CANVAS = { width: 2048, height: 2048 };
const MAX_CANVAS_SIDE = 3999; // Firefly Expand: "The maximum size for the output images is 3999px by 3999px"

const round2 = (n) => Math.round(n * 100) / 100;
const isSide = (n) => Number.isInteger(n) && n >= 64 && n <= MAX_CANVAS_SIDE;

/** { width, height } if c is a usable canvas size (integer sides 64–3999 px), else null. */
function validCanvas(c) {
    if (!c || !isSide(c.width) || !isSide(c.height)) return null;
    return { width: c.width, height: c.height };
}

/** Problem with a working request ("" = usable): integer sizes, source + inset = size. */
function workingProblem(working) {
    const w = working || {};
    const s = w.source || {}, z = w.size || {}, i = w.inset || {};
    const pos = (n) => Number.isInteger(n) && n > 0;
    const nonNeg = (n) => Number.isInteger(n) && n >= 0;
    if (![s.width, s.height, z.width, z.height].every(pos)) return "invalid working sizes";
    if (!["top", "right", "bottom", "left"].every((k) => nonNeg(i[k]))) return "invalid inset";
    if (s.width + i.left + i.right !== z.width || s.height + i.top + i.bottom !== z.height) return "source + inset doesn't match the requested size";
    return "";
}

/**
 * Where a working target goes on the canvas.
 *   working: { source, inset, size } (plan.working)
 *   canvas:  { width, height }
 * Returns {
 *   canvas, scale,                      uniform fit factor (canvas px per working px, before rounding)
 *   target:     { x, y, width, height } the working target area on the canvas (centred)
 *   sourceRect: { x, y, width, height } the source on the canvas (integer px)
 *   k:          { x, y }                exact canvas px per working px of the source rectangle
 *   canvasWorking: { source, inset, size } the canvas described like plan.working
 * }
 */
function fitCanvas(working, canvas) {
    const bad = workingProblem(working);
    if (bad) throw new Error(bad);
    const c = validCanvas(canvas);
    if (!c) throw new Error("invalid canvas size");
    const z = working.size, s0 = working.source, i = working.inset;
    const scale = Math.min(c.width / z.width, c.height / z.height);
    const tw = Math.min(c.width, Math.round(z.width * scale));
    const th = Math.min(c.height, Math.round(z.height * scale));
    const ox = Math.floor((c.width - tw) / 2);
    const oy = Math.floor((c.height - th) / 2);
    const sourceRect = {
        x: ox + Math.round(i.left * scale),
        y: oy + Math.round(i.top * scale),
        width: Math.max(1, Math.round(s0.width * scale)),
        height: Math.max(1, Math.round(s0.height * scale)),
    };
    // never outside the canvas (rounding only)
    sourceRect.width = Math.min(sourceRect.width, c.width - sourceRect.x);
    sourceRect.height = Math.min(sourceRect.height, c.height - sourceRect.y);
    return {
        canvas: c,
        scale,
        target: { x: ox, y: oy, width: tw, height: th },
        sourceRect,
        k: { x: sourceRect.width / s0.width, y: sourceRect.height / s0.height },
        canvasWorking: {
            source: { width: sourceRect.width, height: sourceRect.height },
            inset: { top: sourceRect.y, left: sourceRect.x, bottom: c.height - sourceRect.y - sourceRect.height, right: c.width - sourceRect.x - sourceRect.width },
            size: { width: c.width, height: c.height },
        },
    };
}

/**
 * Canvas position (px, continuous) of a working position (px, continuous). The
 * source rectangle maps EXACTLY onto working.inset .. inset + source.
 */
const TILE_OVERLAP = 512; // working px shared by neighbouring tiles (context for the next tile)

// Tile start positions along one axis: one tile when it fits, else evenly spread
// canvas-sized tiles overlapping by at least `overlap`.
function axisStarts(length, size, overlap) {
    if (length <= size) return [0];
    const o = Math.min(overlap, Math.floor(size / 4)); // small canvases: at most a quarter of the tile
    const n = Math.max(2, Math.ceil((length - o) / (size - o)));
    const out = [];
    for (let i = 0; i < n; i++) out.push(Math.round((length - size) * i / (n - 1)));
    return out;
}

// Does the union of rects cover the region completely? (exact: grid of all rect edges)
function rectsCover(region, rects) {
    const xs = [region.x, region.x + region.width], ys = [region.y, region.y + region.height];
    for (const r of rects) {
        for (const v of [r.x, r.x + r.width]) if (v > region.x && v < region.x + region.width) xs.push(v);
        for (const v of [r.y, r.y + r.height]) if (v > region.y && v < region.y + region.height) ys.push(v);
    }
    xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i++) {
        if (xs[i + 1] <= xs[i]) continue;
        for (let j = 0; j + 1 < ys.length; j++) {
            if (ys[j + 1] <= ys[j]) continue;
            const cx = (xs[i] + xs[i + 1]) / 2, cy = (ys[j] + ys[j + 1]) / 2;
            if (!rects.some((r) => cx > r.x && cx < r.x + r.width && cy > r.y && cy < r.y + r.height)) return false;
        }
    }
    return true;
}

/** The source rectangle in working px. */
function sourceRectOf(working) {
    return { x: working.inset.left, y: working.inset.top, width: working.source.width, height: working.source.height };
}

// Window starts along one axis covering the span [b0, b1) of what must be generated,
// inside [0, total): one window centred on the span (clamped, so it reaches as far
// into the known image as possible) when the span fits, else overlapping windows.
function spanStarts(b0, b1, size, total) {
    const span = b1 - b0;
    if (span <= size) return [Math.max(0, Math.min(total - size, Math.round(b0 - (size - span) / 2)))];
    return axisStarts(span, size, TILE_OVERLAP).map((s) => b0 + s);
}

/**
 * The workflow runs for one working target on this canvas, in order:
 * [{ x, y, width, height }] in working px. One tile (the whole target) when it fits
 * the canvas; else canvas-sized windows covering only the area that must be
 * generated (the target minus the source), each reaching into the source for
 * context, keeping only those that still have something to generate after the
 * source and the windows before them.
 */
function planTiles(working, canvas) {
    const bad = workingProblem(working);
    if (bad) throw new Error(bad);
    const c = validCanvas(canvas);
    if (!c) throw new Error("invalid canvas size");
    const z = working.size, i = working.inset;
    if (z.width <= c.width && z.height <= c.height) return [{ x: 0, y: 0, width: z.width, height: z.height }];
    const tw = Math.min(z.width, c.width), th = Math.min(z.height, c.height);
    // bounding box of the area to generate: full width if anything is above / below the source, else the side columns
    const bx0 = i.top > 0 || i.bottom > 0 || i.left > 0 ? 0 : z.width - i.right;
    const bx1 = i.top > 0 || i.bottom > 0 || i.right > 0 ? z.width : i.left;
    const by0 = i.left > 0 || i.right > 0 || i.top > 0 ? 0 : z.height - i.bottom;
    const by1 = i.left > 0 || i.right > 0 || i.bottom > 0 ? z.height : i.top;
    if (bx1 <= bx0 || by1 <= by0) return [];
    const known = [sourceRectOf(working)];
    const tiles = [];
    for (const y of spanStarts(by0, by1, th, z.height)) {
        for (const x of spanStarts(bx0, bx1, tw, z.width)) {
            const r = { x, y, width: tw, height: th };
            if (rectsCover(r, known)) continue;
            tiles.push(r);
            known.push(r);
        }
    }
    return tiles;
}

/**
 * One region (working px) fitted uniformly into the canvas, centred:
 * { canvas, scale, target: { x, y, width, height }, k: { x, y } } — k = canvas px per region px.
 */
function fitRegion(width, height, canvas) {
    const c = validCanvas(canvas);
    if (!c) throw new Error("invalid canvas size");
    if (!(width > 0 && height > 0)) throw new Error("invalid region");
    const scale = Math.min(c.width / width, c.height / height);
    const tw = Math.min(c.width, Math.max(1, Math.round(width * scale)));
    const th = Math.min(c.height, Math.max(1, Math.round(height * scale)));
    const target = { x: Math.floor((c.width - tw) / 2), y: Math.floor((c.height - th) / 2), width: tw, height: th };
    return { canvas: c, scale, target, k: { x: tw / width, y: th / height } };
}

function workingToCanvas(fit, working, x, y) {
    return {
        x: fit.sourceRect.x + (x - working.inset.left) * fit.k.x,
        y: fit.sourceRect.y + (y - working.inset.top) * fit.k.y,
    };
}

/**
 * Output quality of a plan generated on this canvas.
 *   plan.working.pxPerPt: source px per layout pt at the working scale (lowest page)
 *   requiredPxPerPt: what the final output needs (imageextension CONFIG.outputPxPerPt)
 * The generated pixels are made at canvas resolution: when the fit scale is below 1
 * the generated area only has pxPerPt x scale real px per pt.
 * Returns { ok, scale, generatedScale, effectivePxPerPt, requiredPxPerPt, reason }.
 */
function canvasQuality(plan, canvas, requiredPxPerPt, options) {
    const fit = fitCanvas(plan.working, canvas);
    const tiling = !!(options && options.tiling);
    const tiles = tiling ? planTiles(plan.working, canvas) : null;
    // tiling: every tile is generated at fit scale >= 1, so nothing is lost
    const generatedScale = tiling ? Math.min(1, ...tiles.map((r) => fitRegion(r.width, r.height, canvas).scale)) : Math.min(1, fit.k.x, fit.k.y);
    const pxPerPt = Number(plan.working.pxPerPt);
    const required = Number(requiredPxPerPt) || 0;
    const effective = pxPerPt * generatedScale;
    const ok = Number.isFinite(effective) && effective >= required - 1e-9;
    return {
        ok,
        scale: round2(fit.scale),
        generatedScale: round2(generatedScale),
        effectivePxPerPt: round2(effective),
        requiredPxPerPt: required,
        runs: tiling ? tiles.length : 1,
        reason: ok ? "" : `not generated: on the Creative Workflow canvas (${fit.canvas.width}×${fit.canvas.height} px) the new image area ` +
            `would only get ${round2(effective)} px/pt — the layout needs ${required} px/pt (working size ${plan.working.size.width}×${plan.working.size.height} px)`,
    };
}

/**
 * Master groups (imageextension.groupIntoMasterPlans) checked against the canvas.
 * A group whose master would lose output quality on the canvas is split into
 * smaller masters (greedy, input order — each smaller master needs a smaller
 * working target); a page that can't be generated at full quality even on its
 * own is returned blocked, with the reason. Groups that pass stay exactly as
 * they were (the same master plan, so master reuse across layouts is unchanged).
 *   groups: [{ master, pages: [{ plan, graphicBounds, ref }] }]
 *   deps:   { createMasterExtensionPlan, requiredPxPerPt, allowLarge, tiling }
 * Returns [{ master, pages, quality, blocked: "" | reason }].
 */
function splitGroupsForCanvas(groups, canvas, deps) {
    const fits = (m) => m.eligibility.eligible || (deps.allowLarge && m.eligibility.overridable);
    const out = [];
    for (const g of groups) {
        const q = canvasQuality(g.master, canvas, deps.requiredPxPerPt, deps);
        if (q.ok || g.pages.length === 1) {
            out.push({ master: g.master, pages: g.pages, quality: q, blocked: q.ok ? "" : q.reason });
            continue;
        }
        const subs = [];
        for (const p of g.pages) {
            let placed = false;
            for (const s of subs) {
                if (s.blocked) continue;
                const trial = deps.createMasterExtensionPlan(s.pages.concat([p]));
                if (!fits(trial)) continue;
                const tq = canvasQuality(trial, canvas, deps.requiredPxPerPt, deps);
                if (!tq.ok) continue;
                s.pages.push(p); s.master = trial; s.quality = tq;
                placed = true;
                break;
            }
            if (!placed) {
                const m = deps.createMasterExtensionPlan([p]);
                const mq = canvasQuality(m, canvas, deps.requiredPxPerPt, deps);
                subs.push({ master: m, pages: [p], quality: mq, blocked: mq.ok ? "" : mq.reason });
            }
        }
        out.push(...subs);
    }
    return out;
}

module.exports = { DEFAULT_CANVAS, MAX_CANVAS_SIDE, TILE_OVERLAP, validCanvas, workingProblem, fitCanvas, workingToCanvas, canvasQuality, splitGroupsForCanvas,
    planTiles, fitRegion, rectsCover, sourceRectOf };
