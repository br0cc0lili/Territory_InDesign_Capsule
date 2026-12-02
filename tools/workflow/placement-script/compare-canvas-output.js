// Compares the Execute Script output copied from the Workflow Builder canvas with
// the plan computed locally from the SAME detection (the one the canvas run used).
//   node tools/workflow/placement-script/compare-canvas-output.js <canvas-output.json>
// <canvas-output.json>: the Text Output content, saved as a file (the placement plan JSON).
// The detection is taken from the canvas plan's "subject" (Detect Focal Point's box and
// focal point after capsule.js validation), the request from
// tools/test-output/execute-script/canvas-test/input-text-request.json. Every value of
// every plan is compared; differences are listed by path — nothing is tolerated silently.
const fs = require("fs");
const path = require("path");
const REPO = path.resolve(__dirname, "../../..");
const pp = require(REPO + "/plugin/js/placementplan.js");
const { build } = require("./build.js");

function diff(a, b, p, out) {
    if (out.length > 50) return out;
    if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || (a === null) !== (b === null)) { out.push(`${p}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); return out; }
    if (a && typeof a === "object") {
        const keys = new Set(Object.keys(a).concat(Object.keys(b)));
        for (const k of keys) diff(a[k], b[k], `${p}.${k}`, out);
        return out;
    }
    if (a !== b) out.push(`${p}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
    return out;
}

const file = process.argv[2];
if (!file) { console.log("usage: node compare-canvas-output.js <canvas-output.json>"); process.exit(2); }
const actual = JSON.parse(fs.readFileSync(file, "utf8"));
const request = JSON.parse(fs.readFileSync(REPO + "/tools/test-output/execute-script/canvas-test/input-text-request.json", "utf8"));
if (actual.errors && actual.errors.length) console.log("canvas plan errors: " + actual.errors.join("; "));
if (!actual.subject || !actual.subject.boundingBox) { console.log("FAIL the canvas output has no subject — nothing to compare"); process.exit(1); }
const detection = {
    boundingBox: Object.assign({ normalized: true }, actual.subject.boundingBox),
    focalPoint: Object.assign({ normalized: true }, actual.subject.focalPoint),
};
const expected = pp.planPlacements(detection, request);
expected.engine = { bundle: "placement-plan.execute-script", sources: build().hashes };
const d = diff(actual, expected, "plan", []);
const enginesMatch = JSON.stringify(actual.engine) === JSON.stringify(expected.engine);
console.log(`detection used by the canvas run: box ${JSON.stringify(actual.subject.boundingBox)} focal ${JSON.stringify(actual.subject.focalPoint)}`);
console.log(`bundle sources ${enginesMatch ? "= this checkout" : "DIFFER from this checkout"}`);
console.log(`${actual.plans ? actual.plans.length : 0} plans in the canvas output, ${expected.plans.length} expected`);
if (d.length) { console.log("FAIL differences:\n  " + d.join("\n  ")); process.exit(1); }
console.log("PASS the canvas plan equals the local plan for the same detection (every value)");
