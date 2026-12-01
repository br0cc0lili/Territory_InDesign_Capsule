// Read-only Runtime fingerprint (run from the app folder: uses its .env via the aio CLI).
//   node runtime-baseline.js <out.json>      → writes the fingerprint, prints a summary
//   node runtime-baseline.js <out.json> <before.json> → also compares with an earlier fingerprint
// Stores only names, versions, timestamps, limits, annotation/parameter NAMES and SHA-256 hashes
// of code / parameters / annotations. Never stores or prints parameter values, keys or code.
const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const sha = (v) => crypto.createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v === undefined ? null : v)).digest("hex");
// `aio rt action get` prints the name on the first line, then JSON: parse from the first [ or {.
const aio = (args) => {
    const txt = execFileSync("aio", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    const i = txt.search(/^\s*[[{]/m);
    return JSON.parse(i < 0 ? txt : txt.slice(i));
};
const sortObj = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o).sort().reduce((a, k) => (a[k] = sortObj(o[k]), a), {}) : Array.isArray(o) ? o.map(sortObj) : o);
const kv = (arr) => (arr || []).map((p) => ({ key: p.key, init: !!p.init })).sort((a, b) => a.key.localeCompare(b.key));
const annNames = (arr) => (arr || []).map((a) => a.key).sort();

const out = process.argv[2];
const list = aio(["rt", "action", "list", "--json", "-l", "50"]);
const actions = {};
for (const a of list) {
    const pkg = a.namespace.split("/")[1] || "";
    const full = pkg ? `${pkg}/${a.name}` : a.name;
    const d = aio(["rt", "action", "get", full]);
    const exec = d.exec || {};
    actions[full] = {
        version: d.version, updated: d.updated, kind: exec.kind, binary: exec.binary,
        codeSha256: exec.code ? sha(exec.code) : null,
        components: exec.components || null, // sequences: list of action names (not secret)
        limits: d.limits,
        annotationNames: annNames(d.annotations), annotationsSha256: sha(sortObj(d.annotations || [])),
        parameterNames: kv(d.parameters), parametersSha256: sha(sortObj(d.parameters || [])),
    };
}
const packages = {};
for (const p of aio(["rt", "package", "list", "--json"])) {
    const d = aio(["rt", "package", "get", p.name]);
    packages[p.name] = {
        version: d.version, updated: d.updated, publish: d.publish, binding: d.binding && Object.keys(d.binding).length ? "yes" : "no",
        annotationNames: annNames(d.annotations), annotationsSha256: sha(sortObj(d.annotations || [])),
        parameterNames: kv(d.parameters), parametersSha256: sha(sortObj(d.parameters || [])),
        actions: (d.actions || []).map((x) => x.name).sort(),
    };
}
const fp = { capturedAt: new Date().toISOString(), actionCount: Object.keys(actions).length, actions, packages };
fs.writeFileSync(out, JSON.stringify(fp, null, 2) + "\n");
console.log(`actions: ${fp.actionCount} (list limit 50${fp.actionCount >= 50 ? " — LIMIT REACHED, list may be incomplete" : ""})`);
for (const [n, p] of Object.entries(packages)) console.log(`package ${n}: ${p.actions.length} actions, parameters: [${p.parameterNames.map((x) => x.key).join(", ")}], annotations: [${p.annotationNames.join(", ")}], binding: ${p.binding}`);
console.log("territory-capsule present: " + (Object.keys(actions).some((k) => k.startsWith("territory-capsule/")) || !!packages["territory-capsule"]));
if (process.argv[3]) {
    const before = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
    const diffs = [];
    const cmp = (kind, a, b) => {
        for (const n of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (n.startsWith("territory-capsule")) continue;
            if (!a[n] || !b[n]) { diffs.push(`${kind} ${n}: ${a[n] ? "removed" : "added"}`); continue; }
            for (const k of Object.keys(a[n])) if (JSON.stringify(a[n][k]) !== JSON.stringify(b[n][k])) diffs.push(`${kind} ${n}: ${k} changed`);
        }
    };
    cmp("action", before.actions, actions); cmp("package", before.packages, packages);
    console.log(diffs.length ? "DIFFERENCES vs before (existing entities):\n  " + diffs.join("\n  ") : "existing actions and packages: identical to before");
}
