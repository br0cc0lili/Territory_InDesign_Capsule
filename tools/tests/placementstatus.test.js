// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// PLACEMENT PLAN STATUS after Custom Subject Frame edits (workflowplacement.js planStatus):
// moving a red frame outdates only the plans of the layouts whose frame moved — and only for
// Custom Subject Frames; Auto Placement plans and the stored subject detection stay valid.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const REPO = path.resolve(__dirname, "../..");
const wp = require(REPO + "/plugin/js/workflowplacement.js");
const { TEMPLATES, product, det, BOXES } = require(REPO + "/tools/tests/fixtures/placementmatrix.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;
const G = vm.runInContext("(function ($inputs) {\n" + fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-stored-subject.js", "utf8") + "\n})", vm.createContext({}));

const TPL = "/t/DANIS_DataMerge.indd";
const tg0 = JSON.parse(J(TEMPLATES.danis));
// add a red frame to the footer layout so a footer-only change can be tested
tg0.layouts.find((l) => l.layoutKey === "danis/1200x1200/footer").subjectFrame = { rect: { x: 300, y: 300, width: 600, height: 400 }, normalized: { x: 0.25, y: 0.25, width: 0.5, height: 0.333 } };
// photo A: a product WITHOUT the footer page; photo B: a product WITH it
const PA = "/p/a.jpg", PB = "/p/b.jpg";
const prods = (tg) => [Object.assign(product(tg, "D_short", 0.25, false), { imagePath: PA, contentHash: "fnv1a32:00000001" }), Object.assign(product(tg, "D_long", 0.95, true), { imagePath: PB, contentHash: "fnv1a32:00000002" })];
const PH = new Map([[PA, { pixelSize: { width: 1200, height: 800 }, format: "jpeg", fingerprint: { size: 1, modified: 1 } }], [PB, { pixelSize: { width: 1080, height: 1350 }, format: "jpeg", fingerprint: { size: 2, modified: 2 } }]]);
const capsule = { [PA]: { auto: det(BOXES[0]), manual: null, layouts: {} }, [PB]: { auto: det(BOXES[2]), manual: null, layouts: {} } };
const photos = () => [PA, PB].map((p) => ({ imagePath: p, capsuleEntry: capsule[p], capsuleStatus: "auto", fingerprint: PH.get(p).fingerprint }));
const subjectFor = (p) => wp.capsuleInputs(capsule[p]).subject, overridesFor = (p) => wp.capsuleInputs(capsule[p]).overrides;
function storeFor(tg, mode) {
    const st = wp.emptyStore();
    const runs = wp.assembleRuns([{ templatePath: TPL, templateGeometry: tg, productGeometry: { products: prods(tg) } }], PH, { placementMode: mode, idSalt: st.salt, subjectFor, overridesFor }).runs;
    for (const r of runs) wp.recordResult(st, r, { ok: true, plan: JSON.parse(G([det(BOXES[4]), J(r.request)])) }, { now: "t", batchId: "batch-" + mode });
    return { st, runs };
}
const status = (st, tg, mode) => wp.planStatus(st, { templatePath: TPL, templateGeometry: tg, placementMode: mode, photos: photos() });
const moved = (tg, key, dx) => { const t = JSON.parse(J(tg)); const l = t.layouts.find((x) => x.layoutKey === key); l.subjectFrame.rect.x += dx; t.geometryHash = "fnv1a32:changed"; return t; };

const F = storeFor(tg0, "frames"), A = storeFor(tg0, "auto");
const capsuleBefore = J(capsule);
let s = status(F.st, tg0, "frames");
ok(s.state === "ready" && s.counts.ready === 2, "unchanged template: every plan ready (Custom Subject Frames)");
ok(status(A.st, tg0, "auto").state === "ready", "unchanged template: every plan ready (Auto Placement)");

// red frame on the footer layout moved → only photo B (its product has the footer page)
const tgFooter = moved(tg0, "danis/1200x1200/footer", 40);
s = status(F.st, tgFooter, "frames");
const sa = s.photos.find((p) => p.imagePath === PA), sb = s.photos.find((p) => p.imagePath === PB);
ok(s.state === "outdated" && sb.state === "outdated" && J(sb.changedLayouts) === J(["danis/1200x1200/footer"]) && sa.state === "ready" && s.framesChanged && J(s.affected) === J([PB]),
    "footer red frame moved: only the plan using that layout is outdated (photo B); photo A (no footer page) stays ready");
ok(status(A.st, tgFooter, "auto").state === "ready", "the same frame move does not outdate Auto Placement plans (Auto ignores red frames)");

// red frame on the "up" layout moved → both photos (both products use it), nothing else listed
s = status(F.st, moved(tg0, "danis/1200x1200/up", 25), "frames");
ok(s.counts.outdated === 2 && s.photos.every((p) => J(p.changedLayouts) === J(["danis/1200x1200/up"])), "up red frame moved: both plans outdated, changed layout = danis/1200x1200/up only");

// image frame / page geometry change → every mode
const tgImage = JSON.parse(J(tg0)); tgImage.layouts.find((l) => l.layoutKey === "danis/1080x1920/bottom").imageFrame.rect.width -= 10;
ok(status(A.st, tgImage, "auto").state === "outdated" && status(F.st, tgImage, "frames").state === "outdated", "image frame changed: outdated in Auto Placement too");

// layout removed / added
const tgRemoved = JSON.parse(J(tg0)); tgRemoved.layouts = tgRemoved.layouts.filter((l) => l.layoutKey !== "danis/1920x1080/up");
ok(status(A.st, tgRemoved, "auto").photos.every((p) => p.state === "outdated" && p.changedLayouts.includes("danis/1920x1080/up")), "a layout removed from the Template Set: outdated");
const tgAdded = JSON.parse(J(tg0)); tgAdded.layouts.push(Object.assign(JSON.parse(J(tg0.layouts[3])), { layoutId: "danis/1920x1080/up-2", pageIndex: 9 }));
ok(status(A.st, tgAdded, "auto").state === "outdated", "a layout added to the Template Set: outdated (products get a new page)");

// subject data: never changed by the status; an adjustment outdates only that photo's plan
ok(J(capsule) === capsuleBefore, "the status never changes the stored subject detection (pure)");
capsule[PA] = Object.assign({}, capsule[PA], { manual: { boundingBox: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 }, focalPoint: null } });
s = status(F.st, tg0, "frames");
ok(s.photos.find((p) => p.imagePath === PA).state === "outdated" && /adjustments changed/.test(s.photos.find((p) => p.imagePath === PA).reasons[0]) && s.photos.find((p) => p.imagePath === PB).state === "ready",
    "a Capsule adjustment outdates only that photo's plan");
capsule[PA] = { auto: det(BOXES[0]), manual: null, layouts: {} };
ok(status(F.st, tg0, "auto").state === "outdated", "plans made for Custom Subject Frames are not used for Auto Placement (mode)");

// missing plans, and plans stored before the layout signatures existed
const empty = wp.emptyStore();
ok(status(empty, tg0, "frames").state === "missing" && status(empty, tg0, "frames").counts.missing === 2, "no stored plans: missing");
const legacy = JSON.parse(J(F.st)); for (const it of Object.values(legacy.items)) delete it.templateLayouts;
s = status(legacy, tgFooter, "frames");
ok(s.photos.find((p) => p.imagePath === PB).state === "outdated" && s.photos.find((p) => p.imagePath === PA).state === "ready", "plans stored before layout signatures: frame change detected from the stored request");

// Update Placement Plan: only the affected photo is recomputed; the other plan is kept untouched
{
    const st = JSON.parse(J(F.st));
    const before = J(st.items[wp.storeKey(PA, TPL)]);
    const sNow = status(st, tgFooter, "frames");
    const runs = wp.assembleRuns([{ templatePath: TPL, templateGeometry: tgFooter, productGeometry: { products: prods(tgFooter) } }], PH, { placementMode: "frames", idSalt: st.salt, subjectFor, overridesFor }).runs
        .filter((r) => sNow.affected.includes(r.imagePath));
    for (const r of runs) wp.recordResult(st, r, { ok: true, plan: JSON.parse(G([det(BOXES[4]), J(r.request)])) }, { now: "t2", batchId: "batch-update" });
    const after = status(st, tgFooter, "frames");
    ok(runs.length === 1 && runs[0].imagePath === PB && after.state === "ready" && J(st.items[wp.storeKey(PA, TPL)]) === before && st.items[wp.storeKey(PB, TPL)].batchId === "batch-update",
        "update: 1 run (photo B) from the stored subject + new frame → every plan ready; photo A's plan unchanged");
    const lp = st.items[wp.storeKey(PB, TPL)].plan.plans.find((p) => p.layoutKey === "danis/1200x1200/footer");
    ok(lp && J(lp.zoneBounds) === J([300, 340, 700, 940]) && st.items[wp.storeKey(PB, TPL)].plan.subjectInput === "request", "the updated plan uses the moved frame and the stored subject");
}
console.log(f ? `${f} FAILED` : "all passed");
process.exit(f ? 1 : 0);
