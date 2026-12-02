// Offline regression test (Node, no network). Run: node tools/tests/run.js
// tools/workflow/placement-script/api-test.js checkDefinition / batchBody: the
// published Subject Placement TEST workflow must have exactly the expected nodes
// and connections, and the Execute Script must be one of our bundles, before
// any execution; the batch request maps image and text to their node ids.
const path = require("path");
const fs = require("fs");
const REPO = path.resolve(__dirname, "../..");
const { checkDefinition, batchBody, knownBundles } = require(REPO + "/tools/workflow/placement-script/api-test.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;

const bundles = knownBundles();
const optimized = fs.readFileSync(REPO + "/tools/workflow/placement-script/bundles/execute-script-optimized.js", "utf8");
const def = (o) => {
    const x = Object.assign({ expression: optimized, textPort: "input-1", extra: false, textType: "input-text", noDetectLink: false }, o || {});
    const actions = [
        { actionId: "node-img", actionType: "input-files", parameters: { files: [] } },
        { actionId: "node-det", actionType: "detect-focal-point", parameters: {} },
        { actionId: "node-txt", actionType: x.textType, parameters: { text: "" } },
        { actionId: "node-scr", actionType: "code-expression", parameters: { runtime: "js", expression: x.expression, outputType: "text", timeoutMs: 300000 } },
    ].concat(x.extra ? [{ actionId: "node-rb", actionType: "remove-background", parameters: {} }] : []);
    const connections = [
        { connectionSource: "node-img", sourcePort: "outputs", connectionTarget: "node-det", targetPort: "image" },
        x.noDetectLink ? null : { connectionSource: "node-det", sourcePort: "dimensions", connectionTarget: "node-scr", targetPort: "input-0" },
        { connectionSource: "node-txt", sourcePort: "outputs", connectionTarget: "node-scr", targetPort: x.textPort },
    ].filter(Boolean);
    return { workflowId: "11111111-2222-3333-4444-555555555555", workflow: { actions, connections } };
};

const good = checkDefinition(def(), bundles);
ok(good.ok && good.bundle === "execute-script-optimized.js" && J(good.mapping) === J({ image: "node-img", imageType: "input-files", detect: "node-det", text: "node-txt", textType: "input-text", textParams: ["text"], textPort: "input-1", script: "node-scr" }),
    "expected TEST workflow → ok; mapping image / text / script node ids; expression = the optimised bundle");
ok(checkDefinition(def({ expression: require(REPO + "/tools/workflow/placement-script/build.js").build().script }), bundles).bundle === "execute-script.js", "the full bundle is recognised too");
ok(checkDefinition(def({ textPort: "input-text" }), bundles).ok, "text on input-text accepted");
const edited = checkDefinition(def({ expression: optimized + " " }), bundles);
ok(!edited.ok && edited.problems.some((p) => /not one of our bundles/.test(p)), "an edited / truncated script → refused (SHA-256 differs)");
const extra = checkDefinition(def({ extra: true }), bundles);
ok(!extra.ok && extra.problems.some((p) => /other runnable nodes.*remove-background/.test(p)), "an extra processing node (e.g. Remove Background) → refused before any credits are spent");
const noLink = checkDefinition(def({ noDetectLink: true }), bundles);
ok(!noLink.ok && noLink.problems.some((p) => /dimensions → Execute Script input-0/.test(p)), "Detect Focal Point not connected to input-0 → refused");
const wrongPort = checkDefinition(def({ textPort: "input-0" }), bundles);
ok(!wrongPort.ok && wrongPort.problems.some((p) => /text input → Execute Script/.test(p)), "text connected to the wrong port → refused");
const noText = checkDefinition(def({ textType: "input-files" }), bundles);
ok(!noText.ok && noText.problems.some((p) => /text input: 0 node/.test(p)), "no text input node → refused");

const body = batchBody("11111111-2222-3333-4444-555555555555", good.mapping, "https://x.blob.core.windows.net/p.png?sig", '{"schema":"posterbatch.placement-request"}');
ok(J(body) === J({ workflow: { workflowId: "11111111-2222-3333-4444-555555555555", inputs: [[
    { node_id: "node-img", content: [{ presignedUrl: "https://x.blob.core.windows.net/p.png?sig", storageType: "external" }] },
    { node_id: "node-txt", content: '{"schema":"posterbatch.placement-request"}' }]] } }),
    "batch request: ONE run — image node with the presigned URL (external), text node with the request as text (API spec BatchNodeInputContentText)");
console.log(f ? `${f} FAILED` : "all passed");
process.exit(f ? 1 : 0);
