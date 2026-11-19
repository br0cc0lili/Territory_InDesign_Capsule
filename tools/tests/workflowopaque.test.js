// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// OPAQUE IDENTIFIERS in workflow placement requests (workflowplacement.js):
// nothing sent to Adobe identifies a product or photo; plans still map back to the right
// product, photo and layout; the placement values are unchanged; validation, caching and
// stale-plan detection still work; the send guard refuses a request with sensitive text.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const REPO = path.resolve(__dirname, "../..");
const wp = require(REPO + "/plugin/js/workflowplacement.js");
const pp = require(REPO + "/plugin/js/placementplan.js");
const { TEMPLATES, product, det, BOXES } = require(REPO + "/tools/tests/fixtures/placementmatrix.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;
const G = vm.runInContext("(function ($inputs) {\n" + fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-stored-subject.js", "utf8") + "\n})", vm.createContext({}));

// three products share one photo with a non-English name; two products have the same headline
// (Generate names them …_Fahrradträger and …_Fahrradträger_2); a second photo for one product
const PHOTO = "/Kunden/Herbst 2026/Fahrradträger Übersicht – Ä.jpg";
const PHOTO2 = "/Kunden/Herbst 2026/Dachbox_ß.png";
const ID = { a: "Danis_Herbst_2026_Fahrradträger", b: "Danis_Herbst_2026_Fahrradträger_2", c: "Danis_Herbst_2026_Dachbox mit Zubehör", s: "Service_Herbst_2026_Fahrradträger" };
const withPhoto = (tg, id, frac, footer, img) => Object.assign(product(tg, id, frac, footer), { imagePath: img, contentHash: "fnv1a32:" + id.length.toString(16).padStart(8, "0") });
const T = [
    { templatePath: "/Kunden/Vorlagen/DANIS_Kunde_Herbst_DataMerge.indd", templateGeometry: TEMPLATES.danis, productGeometry: { products: [
        withPhoto(TEMPLATES.danis, ID.a, 0.25, false, PHOTO), withPhoto(TEMPLATES.danis, ID.b, 0.95, true, PHOTO), withPhoto(TEMPLATES.danis, ID.c, 0.5, true, PHOTO2)] } },
    { templatePath: "/Kunden/Vorlagen/SERVICE_Kunde_Herbst_DataMerge.indd", templateGeometry: TEMPLATES.service, productGeometry: { products: [withPhoto(TEMPLATES.service, ID.s, 0.5, false, PHOTO)] } },
];
const PHOTOS = new Map([[PHOTO.toLowerCase(), { pixelSize: { width: 3000, height: 2000 }, format: "jpeg", fingerprint: { size: 11, modified: 1 } }],
    [PHOTO2.toLowerCase(), { pixelSize: { width: 1080, height: 1350 }, format: "png", fingerprint: { size: 22, modified: 2 } }]]);
const STORED = { [PHOTO.toLowerCase()]: det(BOXES[0]), [PHOTO2.toLowerCase()]: det(BOXES[2]) };
const EDITS = { [PHOTO.toLowerCase()]: { all: null, layouts: { "danis/1200x1200/up": { boundingBox: { x: 0.1, y: 0.4, width: 0.4, height: 0.3 }, focalPoint: null } } }, [PHOTO2.toLowerCase()]: null };
const HEADLINES = ["Fahrradträger für die Anhängerkupplung", "Dachbox mit Zubehör"];
const SALT = "0123456789abcdef0123456789abcdef";
const opts = { idSalt: SALT, placementMode: "auto", subjectFor: (p) => STORED[p.toLowerCase()], overridesFor: (p) => EDITS[p.toLowerCase()], sensitiveTerms: () => HEADLINES };
const A = wp.assembleRuns(T, PHOTOS, opts);

// ---------- 1. nothing identifying is sent ----------
ok(A.runs.length === 3 && A.skipped.length === 0, "3 runs: shared photo × DANIS (2 products), second photo × DANIS, shared photo × SERVICE");
const shared = A.runs.find((r) => r.imagePath === PHOTO && r.subType === "danis");
ok(J(shared.request.products.map((p) => p.productId)) === J(["P01", "P02"]) && J(shared.ids.products) === J({ P01: ID.a, P02: ID.b }) && /^I[0-9a-f]{8}$/.test(shared.request.image.id) && shared.ids.image === shared.request.image.id,
    "shared photo: products P01 / P02 (duplicate headline → two products), opaque photo id; mapping kept locally");
const sensitive = [].concat(Object.values(ID), HEADLINES, ["Fahrradträger", "Übersicht", "Dachbox", "Kunden", "Herbst 2026", "DANIS_Kunde", "SERVICE_Kunde", ".jpg", "_ß"]);
const leaked = [];
for (const r of A.runs) { const txt = J(r.request); for (const s of sensitive) if (txt.indexOf(s) !== -1) leaked.push(s); }
ok(leaked.length === 0, "no product id, headline, photo / template / folder name, umlaut or ß in any request" + (leaked.length ? ": " + [...new Set(leaked)].join(", ") : ""));
ok(A.runs.every((r) => r.request.fingerprints === undefined && r.fingerprints && r.fingerprints.image && Object.keys(r.fingerprints.products).every((k) => Object.values(ID).includes(k))),
    "fingerprints (photo, template geometry, product copy) only in the local run, keyed by the real products");
ok(A.runs.every((r) => r.request.products.every((p) => p.warnings.length === 0 && p.layouts.every((l) => !l.pageName))), "no product warnings, no template page names in requests");

// ---------- 2. the simulated workflow → plans map back to the right product, photo and layout ----------
const store = wp.emptyStore();
for (const r of A.runs) wp.recordResult(store, r, { ok: true, plan: JSON.parse(G([det(BOXES[4]), J(r.request)])) }, { now: "t", batchId: "batch-0af4149c-test" });
let mapped = 0, layoutsOk = 0, valuesSame = 0, total = 0;
for (const r of A.runs) {
    const it = store.items[wp.storeKey(r.imagePath, r.templatePath)];
    const v = wp.verifyForApply(it, { capsuleEntry: { auto: STORED[r.imagePath.toLowerCase()], manual: null, layouts: (EDITS[r.imagePath.toLowerCase()] || {}).layouts || {} },
        capsuleStatus: "manual", placementMode: "auto", fingerprint: PHOTOS.get(r.imagePath.toLowerCase()).fingerprint });
    if (!v.ok) { console.log("   " + r.imagePath + ": " + v.reason); continue; }
    // the same calculation with the REAL identifiers (as before opaque ids)
    const tpl = T.find((t) => t.templatePath === r.templatePath);
    const realReq = pp.buildPlacementRequest({ templateGeometry: tpl.templateGeometry, productEntries: tpl.productGeometry.products.filter((p) => r.productIds.includes(p.productId)),
        image: { id: path.basename(r.imagePath), pixelSize: PHOTOS.get(r.imagePath.toLowerCase()).pixelSize, format: PHOTOS.get(r.imagePath.toLowerCase()).format },
        placementMode: "auto", subjectOverrides: EDITS[r.imagePath.toLowerCase()], subject: STORED[r.imagePath.toLowerCase()] });
    const realPlan = pp.planPlacements(null, realReq);
    for (const pid of r.productIds) {
        const pages = v.byProduct.get(pid);
        const prod = tpl.productGeometry.products.find((p) => p.productId === pid);
        if (pages) mapped++;
        if (pages && J([...pages.keys()].sort()) === J(prod.layouts.map((l) => l.productPageNumber).sort()) && [...pages.values()].every((lp) => prod.layouts.some((l) => l.layoutId === lp.layoutId && l.productPageNumber === lp.pageNumber))) layoutsOk++;
        for (const lp of pages ? pages.values() : []) {
            total++;
            const rp = realPlan.plans.find((x) => x.productId === pid && x.layoutId === lp.layoutId);
            const strip = (x) => J(Object.assign({}, x, { productId: null }));
            if (rp && strip(rp) === strip(lp)) valuesSame++;
        }
    }
}
ok(mapped === 4 && layoutsOk === 4, `every plan maps back to the right product (incl. the duplicate headline) and its own layouts / pages (${layoutsOk}/4 products)`);
ok(total > 0 && valuesSame === total, `placement values identical to the calculation with the real identifiers (${valuesSame}/${total} layout plans)`);

// ---------- 3. caching and stale-plan detection ----------
ok(A.runs.every((r) => wp.runStatus(store, r) === "current"), "stored plans are current for the same products, photo and copy");
const B = wp.assembleRuns([T[0]], PHOTOS, Object.assign({}, opts, { onlyProductIds: new Set([ID.b]) }));
ok(wp.runStatus(store, B.runs[0]) === "stale" && B.runs[0].request.products[0].productId === "P01" && B.runs[0].ids.products.P01 === ID.b,
    "same opaque id for another product (subset) → stale (the mapping is part of the request hash)");
const PH2 = new Map(PHOTOS); PH2.set(PHOTO.toLowerCase(), Object.assign({}, PHOTOS.get(PHOTO.toLowerCase()), { fingerprint: { size: 11, modified: 9 } }));
ok(wp.runStatus(store, wp.assembleRuns(T, PH2, opts).runs.find((r) => r.imagePath === PHOTO)) === "stale", "photo changed → stale (local fingerprints)");
const it0 = store.items[wp.storeKey(shared.imagePath, shared.templatePath)];
const badMap = Object.assign({}, it0, { ids: { image: it0.ids.image, products: { P01: ID.a } } });
const vb = wp.verifyForApply(badMap, { capsuleEntry: { auto: STORED[PHOTO.toLowerCase()], manual: null, layouts: EDITS[PHOTO.toLowerCase()].layouts }, capsuleStatus: "manual", placementMode: "auto", fingerprint: { size: 11, modified: 1 } });
ok(!vb.ok && vb.code === "unknown-product", "a plan for an opaque id missing from the local mapping is never applied");
// an item stored before opaque ids (real ids, fingerprints in the request) still verifies
const legacyReq = Object.assign(pp.buildPlacementRequest({ templateGeometry: TEMPLATES.danis, productEntries: [T[0].productGeometry.products[2]], image: { id: "Dachbox_ß.png", pixelSize: { width: 1080, height: 1350 }, format: "png" },
    placementMode: "auto", subject: STORED[PHOTO2.toLowerCase()] }), { fingerprints: { image: { size: 22, modified: 2 } } });
const legacy = { imagePath: PHOTO2, request: legacyReq, plan: JSON.parse(G([det(BOXES[0]), J(legacyReq)])) };
const vl = wp.verifyForApply(legacy, { capsuleEntry: { auto: STORED[PHOTO2.toLowerCase()], manual: null, layouts: {} }, capsuleStatus: "auto", placementMode: "auto", fingerprint: { size: 22, modified: 2 } });
ok(vl.ok && vl.byProduct.has(ID.c), "plans stored before opaque ids (real ids) still verify and map");

// ---------- 4. no plan reuse across runs or batches ----------
{
    const os = require("os");
    const BACKEND = process.env.TERRITORY_APP || path.join(os.homedir(), "territory-app");
    // two photos whose runs look alike: same Template Set, same product structure, same subject, same pixel size
    const P1 = "/Kunden/x/a.jpg", P2 = "/Kunden/y/b.jpg";
    const TT = [{ templatePath: "/t/DANIS.indd", templateGeometry: TEMPLATES.danis, productGeometry: { products: [withPhoto(TEMPLATES.danis, "Danis_A", 0.5, true, P1), withPhoto(TEMPLATES.danis, "Danis_B", 0.5, true, P2)] } }];
    const PH = new Map([[P1.toLowerCase(), { pixelSize: { width: 1200, height: 800 }, format: "jpeg", fingerprint: { size: 1, modified: 1 } }], [P2.toLowerCase(), { pixelSize: { width: 1200, height: 800 }, format: "jpeg", fingerprint: { size: 2, modified: 2 } }]]);
    const same = { placementMode: "auto", idSalt: SALT, subjectFor: () => det(BOXES[0]), overridesFor: () => null };
    const R = wp.assembleRuns(TT, PH, same).runs;
    const [r1, r2] = R;
    const strip = (q) => J(Object.assign({}, q, { image: Object.assign({}, q.image, { id: null }) }));
    ok(R.length === 2 && strip(r1.request) === strip(r2.request) && r1.request.image.id !== r2.request.image.id,
        "two runs that are otherwise identical still differ in their opaque photo id");
    const plan1 = JSON.parse(G([det(BOXES[3]), J(r1.request)])), plan2 = JSON.parse(G([det(BOXES[3]), J(r2.request)]));
    if (fs.existsSync(BACKEND + "/actions/capsule/placement.js")) {
        const { planProblems } = require(BACKEND + "/actions/capsule/placement.js");
        ok(planProblems(plan1, r1.request).length === 0 && planProblems(plan2, r1.request).some((e) => /image id differs/.test(e)),
            "backend validation: a plan returned for the other run of the job is rejected (image id differs)");
    } else console.log("SKIP backend validation check (territory-app not found)");
    const st = wp.emptyStore(); st.salt = SALT;
    wp.recordResult(st, r1, { ok: true, plan: plan2 }, { now: "t", batchId: "batch-1" }); // a swapped result
    const ent = { auto: det(BOXES[0]), manual: null, layouts: {} };
    const vs = wp.verifyForApply(st.items[wp.storeKey(P1, "/t/DANIS.indd")], { capsuleEntry: ent, capsuleStatus: "auto", placementMode: "auto", fingerprint: { size: 1, modified: 1 } });
    ok(!vs.ok && vs.code === "differs", "plugin: a plan for another request is never applied, even with identical placement data (" + (vs.reason || "") + ")");
    wp.recordResult(st, r1, { ok: true, plan: plan1 }, { now: "t", batchId: "batch-1" });
    wp.recordResult(st, r2, { ok: true, plan: plan2 }, { now: "t", batchId: "batch-2" });
    const v1 = wp.verifyForApply(st.items[wp.storeKey(P1, "/t/DANIS.indd")], { capsuleEntry: ent, capsuleStatus: "auto", placementMode: "auto", fingerprint: { size: 1, modified: 1 } });
    const crossed = wp.verifyForApply(st.items[wp.storeKey(P2, "/t/DANIS.indd")], { capsuleEntry: ent, capsuleStatus: "auto", placementMode: "auto", fingerprint: { size: 1, modified: 1 } });
    ok(v1.ok && J([...v1.byProduct.keys()]) === J(["Danis_A"]) && !crossed.ok && crossed.code === "photo-changed",
        "across batches: each stored plan maps only to its own photo's products; photo B's plan never verifies against photo A (fingerprint)");
    const otherSalt = wp.assembleRuns(TT, PH, Object.assign({}, same, { idSalt: "ffff" })).runs;
    const again = wp.assembleRuns(TT, PH, same).runs;
    ok(otherSalt[0].request.image.id !== r1.request.image.id && again[0].request.image.id === r1.request.image.id && wp.runStatus(st, again[0]) === "current",
        "photo ids stable within an output folder (same salt → plans stay current), unlinkable across output folders (other salt)");
    const fresh = wp.emptyStore();
    ok(/^[0-9a-f]{32}$/.test(fresh.salt) && fresh.salt !== wp.emptyStore().salt, "each new plan store gets its own random salt");
}

// ---------- 5. the send guard ----------
const C = wp.assembleRuns(T, PHOTOS, Object.assign({}, opts, { sensitiveTerms: () => ["footer page removed"] }));
ok(C.skipped.some((s) => /would contain product or file names — not sent/.test(s.reason)) && C.runs.length < A.runs.length,
    "a request containing a sensitive term is NOT sent (skipped with the reason)");
ok(J(wp.disclosures({ a: { b: ["xx Fahrradträger Übersicht xx"] } }, ["fahrradträger übersicht", "kurz"])) === J(["request.a.b.0"]) && wp.disclosures({ a: "auto" }, ["auto"]).length === 0,
    "disclosures(): case-insensitive in string values; terms under 8 characters ignored (request vocabulary)");

console.log(f ? `${f} FAILED` : "all passed");
process.exit(f ? 1 : 0);
