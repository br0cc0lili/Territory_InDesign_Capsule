// subject.js — the TEAM BACKEND CONNECTION for subject detection and placement.
//
// Subject boxes come from Adobe Workflow Subject Detection (workflowdetect.js),
// pasted / imported Capsule JSON and the designer's adjustments (capsule.js,
// capsuleeditor.js); placement plans from the Adobe Workflow placement workflow
// (workflowplacement.js). Both reach Adobe through the territory-app actions;
// this module only reads that connection from plugin/backend.config.json.
// (The earlier automatic detection through the backend API and the paused
// "Choose Subject" object picker were removed — the Capsule data is the only
// subject source.)

/* global require */

// Connection from plugin/backend.config.json (the same file Image Extension
// uses): { config: { baseUrl, pluginKey } | null, reason }. Off when the file
// is missing or "enabled": false.
// Team sign-in (teamauth.js): used when plugin/team.config.json exists; otherwise
// the earlier backend.config.json connection. Module-relative path first, then root.
function teamAuthModule() {
    for (const p of ["./teamauth.js", "./js/teamauth.js"]) {
        try { const m = require(p); if (m && typeof m.backendConfig === "function") return m; } catch (e) {}
    }
    return null;
}

async function loadSubjectConfig() {
    const team = teamAuthModule();
    if (team) {
        const t = await team.backendConfig();
        if (t) return t;
    }
    try {
        const folder = await require("uxp").storage.localFileSystem.getPluginFolder();
        const cfg = JSON.parse(await (await folder.getEntry("backend.config.json")).read());
        if (!cfg || cfg.enabled === false) return { config: null, reason: "backend disabled in backend.config.json" };
        if (!/^https:\/\//.test(String(cfg.baseUrl || "")) || !cfg.pluginKey) return { config: null, reason: "backend.config.json needs an https baseUrl and a pluginKey" };
        return { config: { baseUrl: String(cfg.baseUrl).replace(/\/+$/, ""), pluginKey: String(cfg.pluginKey) }, reason: "" };
    } catch (e) {
        return { config: null, reason: "backend not configured (plugin/backend.config.json missing)" };
    }
}

module.exports = { loadSubjectConfig };
