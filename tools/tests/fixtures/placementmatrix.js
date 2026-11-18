// Shared test matrix for the workflow placement plan (placementplan.test.js,
// placementplan-optimized.test.js): synthetic Service + DANIS template geometry,
// products with short / long text areas, photos, subject boxes, overrides.
// (Not a test file itself — no ".test.js".)
const path = require("path");
const REPO = path.resolve(__dirname, "../../..");
const lg = require(REPO + "/plugin/js/layoutgeometry.js");
const pgm = require(REPO + "/plugin/js/productgeometry.js");

const frame = (role, b) => ({ id: role.length, name: role, role, layer: role, bounds: b, rotation: 0, shear: 0 });
const tpage = (index, size, variant, w, h, o) => ({ index, name: String(index + 1), bounds: [0, 0, h, w], generatable: true, variant, size, known: !!o.known,
    problems: [], notes: [], zone: o.zone ? { bounds: o.zone, via: "name", count: 1 } : null, pasteboard: [], image: frame("image", o.image || [0, 0, h, w]),
    headline: frame("headline", o.headline), footer: o.footer ? frame("footer", o.footer) : null, avoid: [], otherText: [] });
const TEMPLATES = {
    service: lg.buildLayoutGeometry({ template: { name: "SERVICE_M_DataMerge.indd", subType: "service" }, pages: [
        tpage(0, "250x250", "thumbnail", 250, 250, { known: true, headline: [180, 15, 235, 235] }),
        tpage(1, "800x600", "up", 800, 600, { known: true, headline: [40, 40, 140, 760] }),                                   // landscape
        tpage(2, "1080x1920", "bottom", 1080, 1920, { known: true, headline: [1500, 60, 1800, 1020] }),                        // portrait, Fill
        tpage(3, "1200x1200", "up", 1200, 1200, { known: true, headline: [60, 60, 300, 1140], zone: [400, 300, 1100, 900] }),  // square + red frame
        tpage(4, "1200x1200", "bottom", 1200, 1200, { known: true, headline: [900, 60, 1140, 1140], zone: [1300, 1300, 1500, 1500] }), // red frame outside
        tpage(5, "1000x700", "bottom", 1000, 700, { image: [-9, -9, 709, 1009], headline: [520, 50, 680, 950] }),              // unknown, bleeding frame
        tpage(6, "778x333", "bottom", 777.5, 333.25, { headline: [220, 40, 320, 700] }),                                        // unknown, non-integer
    ] }),
    danis: lg.buildLayoutGeometry({ template: { name: "DANIS_M_DataMerge.indd", subType: "danis" }, pages: [
        tpage(0, "1200x1200", "up", 1200, 1200, { known: true, headline: [60, 60, 400, 1140], zone: [200, 200, 1000, 1000] }),
        tpage(1, "1200x1200", "footer", 1200, 1200, { known: true, headline: [820, 60, 1080, 1140], footer: [1100, 60, 1180, 1140] }),
        tpage(2, "1080x1920", "bottom", 1080, 1920, { headline: [1450, 60, 1820, 1020] }),                                      // unknown for DANIS → geometry fallback
        tpage(3, "1920x1080", "up", 1920, 1080, { headline: [40, 100, 260, 1800] }),                                            // landscape, unknown
    ] }),
};
// product text areas: short / long headline (real measurements would come from measureProductGeometry)
const area = (b, frac) => [b[0], b[1], b[0] + (b[2] - b[0]) * frac, b[1] + (b[3] - b[1]) * frac];
function product(tg, id, frac, withFooter) {
    const pages = tg.layouts.filter((l) => withFooter || l.variant !== "footer").map((l, k) => {
        const hb = lg.rectToBounds(l.textFrames.find((t) => t.role === "headline").rect);
        const fr = l.textFrames.find((t) => t.role === "footer");
        const areas = [{ role: "headline", frameId: 1, bounds: area(hb, frac), trimmed: true }].concat(fr ? [{ role: "footer", frameId: 2, bounds: area(lg.rectToBounds(fr.rect), 0.4), trimmed: true }] : []);
        return { productPage: k, templatePage: l.pageIndex, layout: {}, measured: { pageBounds: [0, 0, l.canvas.height, l.canvas.width], areas,
            headline: { fits: true, brokenWord: false, overset: false, empty: false }, footer: fr ? { overset: false, empty: false } : null } };
    });
    return pgm.buildProductEntry({ templateGeometry: tg, productId: id, contentHash: "fnv1a32:00000000", measured: { pages, errors: [] } });
}
const PHOTOS = [{ width: 3000, height: 2000 }, { width: 1080, height: 1350 }, { width: 1000, height: 1000 }, { width: 300, height: 200 }];
const BOXES = [
    { name: "centre", b: { x: 0.35, y: 0.3, width: 0.3, height: 0.35 }, fp: { x: 0.5, y: 0.5 } },
    { name: "touching right/bottom edge", b: { x: 0.067434, y: 0.299543, width: 0.932566, height: 0.700457 }, fp: { x: 0.533717, y: 0.649771 } },
    { name: "touching left/top edge", b: { x: 0, y: 0, width: 0.4, height: 0.5 }, fp: { x: 0.2, y: 0.25 } },
    { name: "whole photo", b: { x: 0.01, y: 0.01, width: 0.97, height: 0.98 }, fp: { x: 0.5, y: 0.5 } },
    { name: "tiny", b: { x: 0.6, y: 0.7, width: 0.05, height: 0.04 }, fp: { x: 0.62, y: 0.72 } },
];
const det = (bx) => ({ focalPoint: Object.assign({ normalized: true }, bx.fp), boundingBox: Object.assign({ normalized: true }, bx.b), metadata: { uncertaintyScore: 0.2, sourceName: "sample.jpeg" } });
const OVERRIDES = [null, { all: { boundingBox: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 }, focalPoint: null }, layouts: { "danis/1200x1200/up": { boundingBox: { x: 0.1, y: 0.5, width: 0.3, height: 0.3 }, focalPoint: { x: 0.2, y: 0.6 } } } }];


module.exports = { TEMPLATES, product, PHOTOS, BOXES, det, OVERRIDES };
