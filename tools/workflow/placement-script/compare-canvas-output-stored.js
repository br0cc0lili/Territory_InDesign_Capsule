// Checks the Execute Script output copied from the SubjectPlacement-StoredSubject-TEST
// canvas run (prepared by prepare-canvas-test-stored.js) against the local Placement
// Engine. Local only.
//   node tools/workflow/placement-script/compare-canvas-output-stored.js <canvas-output.json>
// Passes only if the script used the request's STORED Capsule subject (not Detect Focal
// Point's box), applied the per-layout adjustment, ran the current sources, and every value
// of every plan equals placementplan.js planPlacements for the same request.
const fs = require("fs");
const path = require("path");
const REPO = path.resolve(__dirname, "../../..");
const DIR = REPO + "/tools/test-output/execute-script/canvas-test-stored-subject";
const pp = require(REPO + "/plugin/js/placementplan.js");
const lg = require(REPO + "/plugin/js/layoutgeometry.js");

function diff(a, b, p, out) {
    if (out.length > 50) return out;
    if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || (a === null) !== (b === null)) { out.push(`${p}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); return out; }
    if (a && typeof a === "object") { for (const k of new Set(Object.keys(a).concat(Object.keys(b)))) diff(a[k], b[k], `${p}.${k}`, out); return out; }
    if (a !== b) out.push(`${p}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
    return out;
}

const file = process.argv[2];
if (!file) { console.log("usage: node compare-canvas-output-stored.js <canvas-output.json>"); process.exit(2); }
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const raw = fs.readFileSync(file, "utf8").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
const plan = JSON.parse(raw);
const req = JSON.parse(fs.readFileSync(DIR + "/input-text-request.json", "utf8"));
const wrong = JSON.parse(fs.readFileSync(DIR + "/wrong-plan-if-detection-used.json", "utf8"));
const cur = {};
for (const f of Object.keys((plan.engine && plan.engine.sources) || {})) cur[f] = lg.fnv1a(fs.readFileSync(REPO + "/plugin/js/" + f, "utf8"));
const srcDiff = Object.keys(cur).filter((f) => plan.engine.sources[f] !== cur[f]);
ok(Object.keys(cur).length === 6 && srcDiff.length === 0, "source hashes in the output = the current plugin sources" + (srcDiff.length ? " — differ: " + srcDiff.map((f) => `${f} ${plan.engine.sources[f]} vs ${cur[f]}`).join(", ") : ""));
ok((plan.errors || []).length === 0, "no errors" + ((plan.errors || []).length ? ": " + plan.errors.join("; ") : ""));
ok(plan.subjectInput === "request", plan.subjectInput === "request" ? "the script used the request's STORED Capsule subject (subjectInput \"request\")"
    : "the script did NOT use the stored subject — it is the old Execute Script (Detect Focal Point's box was used)");
const sb = plan.subject && plan.subject.boundingBox, st = req.subject.boundingBox;
ok(!!sb && ["x", "y", "width", "height"].every((k) => sb[k] === st[k]), `plan subject = stored box ${JSON.stringify(st)} (got ${JSON.stringify(sb)})`);
const local = Object.assign(pp.planPlacements(null, req), { engine: plan.engine });
const d = diff(plan, local, "plan", []);
ok(d.length === 0, `every value of all ${(plan.plans || []).length} plans = the local Placement Engine (per-layout adjustment included)` + (d.length ? "\n   " + d.slice(0, 15).join("\n   ") : ""));
const key = Object.keys(req.subjectOverrides.layouts)[0];
const adj = (plan.plans || []).filter((p) => p.layoutKey === key);
const other = (local.plans || []).filter((p) => p.layoutKey !== key);
ok(adj.length > 0 && adj.every((p) => p.boxSource === "layout") && other.every((p) => p.boxSource === "auto"), `per-layout adjustment applied on ${key} only (${adj.length} plan(s))`);
const sameAsWrong = JSON.stringify((plan.plans || []).map((p) => p.graphicBounds)) === JSON.stringify(wrong.plans.map((p) => p.graphicBounds));
if (sameAsWrong) console.log("NOTE the placements equal what the OLD script computes from Detect Focal Point's box");
console.log(fails ? `${fails} FAILED` : "all passed — the workflow uses the stored Capsule subject");
process.exit(fails ? 1 : 0);
