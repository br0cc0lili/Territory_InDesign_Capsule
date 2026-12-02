// Creates a NON-AI extension version from an existing Creative Workflow generation: the same pixels
// with the backend's seam matching applied (territory-app actions/image-extension/workflow-extension.js
// matchSeams — the exact function deployed to Stage). No AI call, no network.
//
//   node tools/dev/make-seam-version.js <generation metadata .json>            dry run: nothing is written
//   node tools/dev/make-seam-version.js <generation metadata .json> --write    writes vNNN+1 .jpg + .json
//
// - the source version is never changed (its checksums are verified before and after)
// - the new version goes into the SAME folder with the next free number; an existing file is never
//   overwritten
// - metadata = the source's (same planId / readableName / geometry, so "Use existing extension" finds it),
//   plus aiGeneration:false, generationMode:"seam_match", derivedFrom (source version + checksums) and
//   postProcess (function, commit, per-edge correction). The AI provenance (fireflyJobId / fireflyRequest)
//   stays the original Creative Workflow run.
// Needs the territory-app checkout (TERRITORY_APP_DIR, default ~/territory-app) for jimp + matchSeams.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const APP = process.env.TERRITORY_APP_DIR || path.join(os.homedir(), "territory-app");
const Jimp = require(path.join(APP, "node_modules/jimp"));
const xw = require(path.join(APP, "actions/image-extension/workflow-extension.js"));
const [metaPath, flag] = process.argv.slice(2);
if (!metaPath) { console.error("usage: node tools/dev/make-seam-version.js <metadata.json> [--write]"); process.exit(2); }
const write = flag === "--write";
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const pad3 = (n) => ("00" + n).slice(-3);

(async () => {
    const src = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (!src.valid || !src.generatedAssetPath || !fs.existsSync(src.generatedAssetPath)) throw new Error("source generation is not valid or its image is missing");
    if (src.aiGeneration === false) throw new Error("source is already a non-AI version — use the original generation");
    const before = { json: sha(metaPath), jpg: sha(src.generatedAssetPath) };
    const working = { source: src.workingSource, size: src.target, inset: src.inset };
    const img = await Jimp.read(src.generatedAssetPath);
    if (img.bitmap.width !== working.size.width || img.bitmap.height !== working.size.height) throw new Error("image size differs from the plan's working size");
    const stats = xw.matchSeams(img.bitmap, working);
    const bytes = await img.quality(95).getBufferAsync(Jimp.MIME_JPEG);

    const folder = path.dirname(src.generatedAssetPath);
    const base = src.readableName;
    let version = src.generationVersion + 1;
    const used = new Set(fs.readdirSync(folder));
    while (used.has(`${base}_v${pad3(version)}.jpg`) || used.has(`${base}_v${pad3(version)}.json`)) version++;
    const jpgPath = path.join(folder, `${base}_v${pad3(version)}.jpg`);
    const jsonPath = path.join(folder, `${base}_v${pad3(version)}.json`);
    let commit = "";
    try { commit = execFileSync("git", ["-C", APP, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(); } catch (e) {}

    const meta = Object.assign({}, src, {
        generatedAssetPath: jpgPath,
        generationVersion: version,
        generationMode: "seam_match",
        aiGeneration: false,
        cacheHit: false,
        valid: true,
        invalidReason: "",
        createdAt: new Date().toISOString(),
        derivedFrom: { planId: src.planId, generationVersion: src.generationVersion, asset: src.generatedAssetPath, assetSha256: before.jpg, metadataSha256: before.json },
        postProcess: { type: "seam-match", function: "territory-app actions/image-extension/workflow-extension.js matchSeams", commit, edges: stats,
            note: "Deterministic tonal matching of the generated pixels at the photo edges; photo pixels unchanged; no AI call." },
    });
    delete meta.metadataPath;
    delete meta.assetExists;

    const report = { mode: write ? "write" : "dry run", source: path.basename(metaPath), newVersion: version, newImage: path.basename(jpgPath), newMetadata: path.basename(jsonPath),
        planId: meta.planId, readableName: meta.readableName, aiGeneration: meta.aiGeneration, generationMode: meta.generationMode, edges: stats, imageBytes: bytes.length };
    if (write) {
        if (fs.existsSync(jpgPath) || fs.existsSync(jsonPath)) throw new Error("target version exists — refusing to overwrite");
        fs.writeFileSync(jpgPath, bytes, { flag: "wx" });
        fs.writeFileSync(jsonPath, JSON.stringify(meta, null, 2), { flag: "wx" });
        report.written = true;
    }
    const after = { json: sha(metaPath), jpg: sha(src.generatedAssetPath) };
    report.sourceUnchanged = before.json === after.json && before.jpg === after.jpg;
    console.log(JSON.stringify(report, null, 1));
    if (!report.sourceUnchanged) process.exit(1);
})().catch((e) => { console.error("ERROR " + e.message); process.exit(1); });
