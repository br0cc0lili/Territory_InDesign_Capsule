// Recreates / updates the disposable "Poster Batch Capsule TEST" plugin from this
// checkout's plugin/ folder, in a stable folder OUTSIDE any Git repository.
//
//   node tools/dev/sync-test-plugin.js [destFolder]
//   default dest: <parent of this repo>/Territory_Capsule_TEST_Plugin
//
// - copies plugin/ (index.html, css/, js/, backend.config.example.json, workflow.config.json)
// - manifest.json: same as plugin/manifest.json, but its own id / name / label, so it
//   loads next to the production "Poster Batch" plugin without touching it
// - NEVER copies or overwrites backend.config.json: the Stage connection (baseUrl +
//   plugin key) lives only in the dest folder (not in Git). Without it the panel still
//   loads; Adobe Workflow features then say the backend is not configured.
// Load / reload it with UXP Developer Tools: Add Plugin → <dest>/manifest.json → Load.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const REPO = path.resolve(__dirname, "../..");
const SRC = path.join(REPO, "plugin");
const DEST = path.resolve(process.argv[2] || path.join(REPO, "..", "Territory_Capsule_TEST_Plugin"));
const TEST = { id: "com.bertelsmann.posterbatch.capsuletest", name: "Poster Batch Capsule TEST" };

if (DEST.startsWith(REPO + path.sep)) throw new Error("dest must be outside the repository (backend.config.json must never be committed)");
function copyDir(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
        if (e.name === "backend.config.json" || e.name === ".DS_Store") continue;
        const a = path.join(from, e.name), b = path.join(to, e.name);
        if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
    }
}
for (const sub of ["css", "js"]) { fs.rmSync(path.join(DEST, sub), { recursive: true, force: true }); copyDir(path.join(SRC, sub), path.join(DEST, sub)); }
for (const f of ["index.html", "backend.config.example.json", "workflow.config.json"]) if (fs.existsSync(path.join(SRC, f))) fs.copyFileSync(path.join(SRC, f), path.join(DEST, f));
const m = JSON.parse(fs.readFileSync(path.join(SRC, "manifest.json"), "utf8"));
m.id = TEST.id;
m.name = TEST.name;
for (const ep of m.entrypoints || []) if (ep.label) ep.label.default = TEST.name;
fs.writeFileSync(path.join(DEST, "manifest.json"), JSON.stringify(m, null, 4));
const hasConfig = fs.existsSync(path.join(DEST, "backend.config.json"));
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12);
console.log(`TEST plugin synced → ${DEST}`);
console.log(`  id ${m.id} · version ${m.version} · index.js ${sha(path.join(DEST, "js/index.js"))} (repo ${sha(path.join(SRC, "js/index.js"))})`);
console.log(`  backend.config.json: ${hasConfig ? "present (kept, not in Git)" : "MISSING — Adobe Workflow features will report 'backend not configured'"}`);
