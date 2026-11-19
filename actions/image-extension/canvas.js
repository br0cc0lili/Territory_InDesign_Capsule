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
 */

const DEFAULT_CANVAS = { width: 2048, height: 2048 };
const MAX_CANVAS_SIDE = 4096;

const round2 = (n) => Math.round(n * 100) / 100;
const isSide = (n) => Number.isInteger(n) && n >= 64 && n <= MAX_CANVAS_SIDE;

/** { width, height } if c is a usable canvas size, else null. */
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
function canvasQuality(plan, canvas, requiredPxPerPt) {
    const fit = fitCanvas(plan.working, canvas);
    const generatedScale = Math.min(1, fit.k.x, fit.k.y);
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
 *   deps:   { createMasterExtensionPlan, requiredPxPerPt, allowLarge }
 * Returns [{ master, pages, quality, blocked: "" | reason }].
 */
function splitGroupsForCanvas(groups, canvas, deps) {
    const fits = (m) => m.eligibility.eligible || (deps.allowLarge && m.eligibility.overridable);
    const out = [];
    for (const g of groups) {
        const q = canvasQuality(g.master, canvas, deps.requiredPxPerPt);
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
                const tq = canvasQuality(trial, canvas, deps.requiredPxPerPt);
                if (!tq.ok) continue;
                s.pages.push(p); s.master = trial; s.quality = tq;
                placed = true;
                break;
            }
            if (!placed) {
                const m = deps.createMasterExtensionPlan([p]);
                const mq = canvasQuality(m, canvas, deps.requiredPxPerPt);
                subs.push({ master: m, pages: [p], quality: mq, blocked: mq.ok ? "" : mq.reason });
            }
        }
        out.push(...subs);
    }
    return out;
}

module.exports = { DEFAULT_CANVAS, MAX_CANVAS_SIDE, validCanvas, workingProblem, fitCanvas, workingToCanvas, canvasQuality, splitGroupsForCanvas };
