// Phase F.3 — the published Subject Placement TEST workflow through the Workflow API.
//
//   node tools/workflow/placement-script/api-test.js --workflow <id>            read-only: definition check + request (no execution)
//   node tools/workflow/placement-script/api-test.js --workflow <id> --live     ONE batch, ONE image (only with approval)
//   node tools/workflow/placement-script/api-test.js --definition <file.json>   offline: mapping check on a saved definition
//
// Read-only part (GET /workflows?workflowId=…&scope=org, Stage OAuth S2S credential):
//   - refuses the Subject Detection workflow (2d69b6ea-…)
//   - required: an image input node (input-files / input-images), detect-focal-point,
//     a text input node, code-expression (Execute Script) whose expression is one of
//     our bundles (SHA-256 = execute-script.js or execute-script-optimized.js);
//     connections image → detect.image, detect.dimensions → script input-0,
//     text → script input-1 (or input-text). The Text Output node is canvas-only
//     (not in the published definition) — the plan is read from the script's output.
//   - prints the input mapping and the batch request (image URL as a placeholder)
// Live part (--live): synthetic-car.png → subject-upload-url → workflow-image-url (read URL,
//   storageType "external", deployed Stage actions) → POST /batch/execute (one run:
//   image node + text node content = input-text-request.json) → GET /batch/{id}/status until
//   done → GET Adobe's links.result.href (checked: run-workflow.adobe.io, this batch,
//   format=preview) → the code-expression node's output → compare-canvas-output.js →
//   the upload is deleted. No retry. Everything saved redacted in
//   tools/test-output/execute-script/api-test/<time>/.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "../../..");
const api = require(REPO + "/tools/workflow/workflowapi.js");
const CANVAS = REPO + "/tools/test-output/execute-script/canvas-test";
const DETECTION_WORKFLOW = "2d69b6ea-70a5-4119-b930-3d5e15ceff4e";
const HOST = "https://run-workflow.adobe.io";
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

function args(argv) {
    const o = { live: false };
    for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a === "--live") o.live = true; else if (a.startsWith("--")) o[a.slice(2)] = argv[++i]; }
    return o;
}
function readEnv(file) {
    const env = {};
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const m = /^([A-Za-z0-9_\-]+)=(.*)$/.exec(line); if (!m) continue;
        let v = m[2].trim().replace(/^['"]|['"]$/g, ""); if (/^\[.*\]$/.test(v)) { try { v = JSON.parse(v); } catch (e) {} }
        env[m[1]] = v;
    }
    return env;
}
const first = (v) => (Array.isArray(v) ? v[0] : v);

async function stageAuth(env) {
    const clientId = first(env.IMS_OAUTH_S2S_CLIENT_ID), orgId = first(env.IMS_OAUTH_S2S_ORG_ID);
    const scopes = Array.isArray(env.IMS_OAUTH_S2S_SCOPES) ? env.IMS_OAUTH_S2S_SCOPES.join(",") : String(env.IMS_OAUTH_S2S_SCOPES || "");
    const res = await fetch("https://ims-na1.adobelogin.com/ims/token/v3", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: first(env.IMS_OAUTH_S2S_CLIENT_SECRET), scope: scopes }) });
    const j = await res.json().catch(() => ({}));
    if (!j.access_token) throw new Error(`IMS token: HTTP ${res.status}`);
    return { status: res.status, headers: api.apiHeaders({ token: j.access_token, apiKey: clientId, orgId, userId: api.tokenClaims(j.access_token).userId }) };
}

// definition → { ok, problems, mapping, expressionSha, bundle }
function checkDefinition(def, bundles) {
    const actions = (def.workflow && def.workflow.actions) || [];
    const conns = (def.workflow && def.workflow.connections) || [];
    const problems = [];
    const byType = (re) => actions.filter((a) => re.test(String(a.actionType)));
    const image = byType(/^input-(files|images)$/), detect = byType(/^detect-focal-point$/), text = byType(/^input-text$|^text-input$|^input_text$/), code = byType(/^code-expression$/);
    for (const [label, list] of [["image input", image], ["Detect Focal Point", detect], ["text input", text], ["Execute Script", code]]) {
        if (list.length !== 1) problems.push(`${label}: ${list.length} node(s) — exactly 1 expected`);
    }
    const other = actions.filter((a) => [image, detect, text, code].every((l) => l.indexOf(a) === -1));
    if (other.length) problems.push("other runnable nodes (they would run and may cost credits): " + other.map((a) => `${a.actionType} ${a.actionId}`).join(", "));
    const has = (src, port, dst, ports) => src && dst && conns.some((c) => c.connectionSource === src.actionId && (!port || c.sourcePort === port) && c.connectionTarget === dst.actionId && ports.indexOf(c.targetPort) !== -1);
    if (image[0] && detect[0] && !has(image[0], null, detect[0], ["image"])) problems.push("missing connection image input → detect-focal-point.image");
    if (detect[0] && code[0] && !has(detect[0], "dimensions", code[0], ["input-0"])) problems.push("missing connection detect-focal-point.dimensions → Execute Script input-0");
    let textPort = null;
    if (text[0] && code[0]) {
        const c = conns.find((x) => x.connectionSource === text[0].actionId && x.connectionTarget === code[0].actionId);
        textPort = c ? c.targetPort : null;
        if (!c || ["input-1", "input-text"].indexOf(c.targetPort) === -1) problems.push("missing connection text input → Execute Script input-1 / input-text");
    }
    let expressionSha = null, bundle = null;
    if (code[0]) {
        const p = code[0].parameters || {};
        expressionSha = sha256(String(p.expression || ""));
        bundle = Object.keys(bundles).find((k) => bundles[k] === expressionSha) || null;
        if (!bundle) problems.push(`Execute Script expression (sha256 ${expressionSha.slice(0, 16)}…) is not one of our bundles — paste execute-script-optimized.js unchanged`);
        if (p.runtime !== "js" || p.outputType !== "text") problems.push(`Execute Script must be JavaScript with text output (runtime ${p.runtime}, outputType ${p.outputType})`);
    }
    return { ok: !problems.length, problems, expressionSha, bundle,
        mapping: { image: image[0] && image[0].actionId, imageType: image[0] && image[0].actionType, detect: detect[0] && detect[0].actionId,
            text: text[0] && text[0].actionId, textType: text[0] && text[0].actionType, textParams: text[0] ? Object.keys(text[0].parameters || {}) : [], textPort, script: code[0] && code[0].actionId } };
}

// SHA-256 of our two bundles, from the committed sources
function knownBundles() {
    return {
        "execute-script.js": sha256(require("./build.js").build().script),
        "execute-script-optimized.js": sha256(fs.readFileSync(path.join(__dirname, "bundles/execute-script-optimized.js"), "utf8")),
    };
}

function batchBody(workflowId, mapping, imageUrl, requestText) {
    return { workflow: { workflowId, inputs: [[
        { node_id: mapping.image, content: [{ presignedUrl: imageUrl, storageType: "external" }] },
        { node_id: mapping.text, content: requestText },
    ]] } };
}

async function main() {
    const o = args(process.argv.slice(2));
    const bundles = knownBundles();
    const requestText = fs.readFileSync(CANVAS + "/input-text-request.json", "utf8");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDir = REPO + "/tools/test-output/execute-script/api-test/" + stamp;
    fs.mkdirSync(outDir, { recursive: true });
    const save = (n, d) => fs.writeFileSync(path.join(outDir, n), JSON.stringify(api.redact(d), null, 2));

    let def, workflowId = o.workflow;
    if (o.definition) {
        def = JSON.parse(fs.readFileSync(o.definition, "utf8"));
        workflowId = workflowId || def.workflowId;
    } else {
        if (!workflowId) throw new Error("--workflow <id> required");
        if (workflowId === DETECTION_WORKFLOW) throw new Error("refusing the Subject Detection workflow — use the separate TEST workflow");
        var env = readEnv(path.join(os.homedir(), "territory-app/.env"));
        var auth = await stageAuth(env);
        console.log(`IMS token: HTTP ${auth.status}`);
        const res = await fetch(`${HOST}/workflows?workflowId=${encodeURIComponent(workflowId)}&scope=org`, { headers: auth.headers });
        def = await res.json().catch(() => null);
        console.log(`GET /workflows?workflowId=${workflowId}&scope=org: HTTP ${res.status}`);
        if (res.status !== 200 || !def) throw new Error("workflow definition not readable");
        save("0-definition.json", def);
    }
    if (workflowId === DETECTION_WORKFLOW) throw new Error("refusing the Subject Detection workflow");
    console.log(`workflow ${workflowId} · ${JSON.stringify((def.workflow && def.workflow.metadata && def.workflow.metadata.name) || def.name || "")} · published ${def.publishedDate || "?"} · source ${def.workflowSource || "?"}`);
    const chk = checkDefinition(def, bundles);
    console.log("nodes: " + ((def.workflow && def.workflow.actions) || []).map((a) => `${a.actionType} (${a.actionId})`).join(" · "));
    console.log("mapping: " + JSON.stringify(chk.mapping));
    const ui = (def.uiGraph && def.uiGraph.nodes) || [];
    console.log(`canvas (uiGraph): ${ui.map((n) => n.type).join(", ") || "—"} · Text Output node on the canvas: ${ui.some((n) => n.type === "preview-text") ? "yes (canvas-only, not run by the API — the plan is read from the script's output)" : "no"}`);
    console.log(`Execute Script expression = ${chk.bundle || "UNKNOWN"} (sha256 ${chk.expressionSha && chk.expressionSha.slice(0, 16)}…)`);
    if (!chk.ok) { console.log("✗ definition check failed:\n  • " + chk.problems.join("\n  • ")); return 1; }
    console.log(`✓ definition check passed — request text ${Buffer.byteLength(requestText)} bytes on ${chk.mapping.text}`);
    const preview = batchBody(workflowId, chk.mapping, "<presigned read URL of synthetic-car.png>", "<input-text-request.json, " + Buffer.byteLength(requestText) + " bytes>");
    save("1-request.preview.json", preview);
    console.log("batch request:\n" + JSON.stringify(preview, null, 1));
    if (!o.live) { console.log("read-only — no execution. Run again with --live only after approval."); return 0; }

    // ---------- LIVE: one batch, one image ----------
    const ns = first(env.AIO_runtime_namespace), key = first(env.PLUGIN_SHARED_KEY);
    const stage = async (action, body) => {
        const r = await fetch(`https://${ns}.adobeio-static.net/api/v1/web/territory-app/${action}`, { method: "POST", headers: { "Content-Type": "application/json", "x-plugin-key": key }, body: JSON.stringify(body) });
        const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${action}: HTTP ${r.status} ${j.error || ""}`); return j;
    };
    const png = fs.readFileSync(CANVAS + "/synthetic-car.png");
    let storagePath = "";
    try {
        const up = await stage("subject-upload-url", { contentType: "image/png" });
        storagePath = up.storagePath;
        const put = await fetch(up.uploadUrl, { method: "PUT", headers: up.uploadHeaders, body: png });
        console.log(`upload ${storagePath}: PUT HTTP ${put.status}`);
        if (!put.ok) throw new Error("upload failed");
        const rd = await stage("workflow-image-url", { storagePath });
        const body = batchBody(workflowId, chk.mapping, rd.readUrl, requestText);
        save("2-request.json", body);
        let res = await fetch(`${HOST}/batch/execute`, { method: "POST", headers: auth.headers, body: JSON.stringify(body) });
        const ex = await res.json().catch(() => ({}));
        save("3-execute-response.json", { httpStatus: res.status, body: ex });
        console.log(`POST /batch/execute: HTTP ${res.status} ${ex.batchId || JSON.stringify(api.redact(ex)).slice(0, 300)}`);
        if (res.status !== 202 || !ex.batchId) return 1;
        const t0 = Date.now(); let st = null;
        while (Date.now() - t0 < 15 * 60 * 1000) {
            await new Promise((r) => setTimeout(r, 5000));
            res = await fetch(`${HOST}/batch/${encodeURIComponent(ex.batchId)}/status`, { headers: auth.headers });
            st = await res.json().catch(() => ({}));
            console.log(`  status ${Math.round((Date.now() - t0) / 1000)}s: HTTP ${res.status} ${st.status} ${JSON.stringify(st.assets || {})}`);
            if (res.status !== 200 || api.isTerminal(st.status)) break;
        }
        save("4-status.json", st);
        const href = ex.links && ex.links.result && ex.links.result.href;
        let u = null; try { u = new URL(href); } catch (e) {}
        if (!u || u.hostname !== "run-workflow.adobe.io" || u.pathname.indexOf(ex.batchId) === -1) { console.log("✗ unexpected result link — not followed"); return 1; }
        res = await fetch(u.toString(), { headers: auth.headers });
        const view = await res.json().catch(() => null);
        save("5-result-view.json", view);
        console.log(`GET links.result.href (${u.pathname}${u.search}): HTTP ${res.status}`);
        const run = view && Array.isArray(view.outputs) ? view.outputs.find((x) => Number(x.asset_index) === 0) : null;
        const node = run && (run.outputs || []).find((x) => x.node_id === chk.mapping.script);
        console.log(`run: ${run ? run.status : "none"} · script node: ${node ? node.status + " · content " + typeof node.content : "no output"}`);
        if (!node) return 1;
        const text = typeof node.content === "string" ? node.content : JSON.stringify(node.content);
        fs.writeFileSync(path.join(outDir, "api-output.json"), text);
        try {
            console.log(execFileSync(process.execPath, [path.join(__dirname, "compare-canvas-output.js"), path.join(outDir, "api-output.json")], { encoding: "utf8" }).trim());
            return 0;
        } catch (e) {
            console.log(String(e.stdout || e.message).trim());
            return 1;
        }
    } finally {
        if (storagePath) { try { const d = await stage("workflow-image-url", { storagePath, op: "delete" }); console.log(`upload ${d.deleted ? "deleted" : "already gone"}`); } catch (e) { console.log("could not delete " + storagePath); } }
        console.log("saved (redacted): " + outDir);
    }
}

if (require.main === module) main().then((c) => process.exit(c || 0), (e) => { console.log("✗ " + e.message); process.exit(1); });
module.exports = { checkDefinition, batchBody, knownBundles };
