// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Product actions dialog (UI only): the compact layout offers EXACTLY the
// actions the previous dialog offered in every product state, routes every
// choice to the same handler, marks only Creative Workflow actions (credits),
// keeps status / Review warnings / errors visible, and Extend / Re-extend open
// the prompt + confirmation directly.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "../..");
const src = fs.readFileSync(path.join(REPO, "plugin/js/index.js"), "utf8");
let f = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const block = (s, start) => { const i = s.indexOf(start); if (i < 0) throw new Error("not found: " + start); let d = 0, j = s.indexOf("{", i); for (; j < s.length; j++) { if (s[j] === "{") d++; else if (s[j] === "}" && --d === 0) break; } return s.slice(i, j + 1); };
const LABEL = new Function(block(src, "const LABEL = {") + "; return LABEL;")();
const productDialogEntries = new Function("LABEL", block(src, "function productDialogEntries(x)") + "; return productDialogEntries;")(LABEL);

// all clickable buttons of an entry list, with where they sit
const buttons = (entries) => {
    const out = [];
    for (const e of entries) {
        if (e.row) e.row.forEach((b) => out.push(Object.assign({ where: "row" }, b)));
        if (e.more) e.more.items.forEach((b) => out.push(Object.assign({ where: e.more.label }, b)));
        if (e.footer) e.footer.forEach((b) => out.push(Object.assign({ where: "footer" }, b)));
    }
    return out;
};
// What the PREVIOUS dialog (58675b4 productActions) offered — the same conditions.
const oldValues = (x) => {
    const v = [];
    if (x.capsule) {
        v.push("capsule_workflow", "capsule_paste");
        if (x.capsule.canCheckPlacement) v.push("capsule_place");
        v.push("capsule_import");
        if (["auto", "manual"].includes(x.capsule.status)) v.push("capsule_edit");
        if (x.capsule.status === "stale") v.push("capsule_keep");
    }
    if (x.exists) v.push("preview");
    v.push("regenerate", "output");
    if (x.image) {
        const c = x.image.controls;
        if (c.extend) v.push("extend");
        if (x.image.stored && !c.extend) v.push("reextend");
        if (x.image.stored) v.push("use_existing");
        if (c.hide) v.push("hide");
        if (c.show) v.push("show");
    }
    return v.sort();
};
const STATUS = [["detail-muted", "Subject ✓ Auto-centred · Capsule"], ["detail-ok", "Image ✓ Extended · 5 pages"], ["detail-warning", "⚠ Needs review · 1"], ["detail-error", "✗ Image extension failed · 1"]];
const ctl = (o) => Object.assign({ extend: false, reextend: false, hide: false, show: false }, o);
const states = {
    "extended, Capsule adjusted": { exists: true, capsule: { status: "manual", sourceFile: "a.json", canCheckPlacement: true }, image: { controls: ctl({ reextend: true, hide: true }), stored: true, status: "extended" } },
    "extension available, Capsule missing": { exists: true, capsule: { status: "missing", canCheckPlacement: true }, image: { controls: ctl({ extend: true }), stored: false, status: "extension_available" } },
    "extension available + stored version": { exists: true, capsule: { status: "auto", sourceFile: "b.json", canCheckPlacement: false }, image: { controls: ctl({ extend: true }), stored: true, status: "extension_required" } },
    "extension hidden, photo changed": { exists: true, capsule: { status: "stale", canCheckPlacement: true }, image: { controls: ctl({ show: true }), stored: true, status: "extension_hidden" } },
    "no extension needed": { exists: true, capsule: { status: "auto", canCheckPlacement: true }, image: { controls: ctl({}), stored: false, status: "not_required" } },
    "no INDD yet, no Capsule module": { exists: false, capsule: null, image: null },
};
for (const [name, x] of Object.entries(states)) {
    const e = productDialogEntries(Object.assign({ statusLines: STATUS, details: "file.indd\nPhoto: a.png" }, x));
    const b = buttons(e);
    ok(JSON.stringify(b.map((y) => y.value).sort()) === JSON.stringify(oldValues(x)), `${name}: exactly the previous actions (${b.length})`);
}

// layout of a full product
const full = productDialogEntries(Object.assign({ statusLines: STATUS, details: "d" }, states["extended, Capsule adjusted"]));
const fb = buttons(full);
const at = (v) => fb.find((y) => y.value === v);
ok(full[0].status === STATUS, "status, Review warnings and errors first, always visible (not collapsed), unchanged");
ok(full[1].row.map((y) => y.label).join(" | ") === "Preview | Regenerate .indd" && !at("regenerate").danger, "primary row: Preview · Regenerate .indd (wording kept, not styled destructive)");
ok(at("capsule_edit").where === "row" && at("capsule_edit").primary && at("capsule_edit").label === "Edit Subject Placement…", "Subject: Edit Subject Placement is the main action");
ok(["capsule_workflow", "capsule_place", "capsule_paste", "capsule_import"].every((v) => at(v).where === "Advanced"), "Advanced (collapsed): Re-detect · Check Placement · Paste JSON · Import JSON");
ok(full.find((y) => y.more && y.more.label === "Advanced").more.open !== true, "Advanced is collapsed by default");
ok(at("reextend").where === "row" && at("reextend").primary && at("reextend").label === "Re-extend Image…", "Image extension: Re-extend Image is the main action");
ok(["use_existing", "hide"].every((v) => at(v).where === "More"), "More (collapsed): Use Existing Extension · Hide Extension");
ok(at("output").where === "footer" && full[full.length - 1].details === "d", "footer: Open Output Folder + View details");
ok(full.find((y) => y.section === "Subject").note === "Capsule ✓ a.json · adjusted", "Subject section note: Capsule status");

// Creative Workflow marking: exactly the actions that run a Workflow
const cwValues = new Set(["capsule_workflow", "capsule_place", "extend", "reextend"]);
let cwOk = true;
for (const x of Object.values(states)) for (const y of buttons(productDialogEntries(Object.assign({ statusLines: [], details: "" }, x)))) if (!!y.cw !== cwValues.has(y.value)) cwOk = false;
ok(cwOk, "Creative Workflow tag (may use credits) on Detect/Re-detect, Check Placement, Extend, Re-extend — and on nothing else");

// state-specific mains
const miss = buttons(productDialogEntries(Object.assign({ statusLines: [], details: "" }, states["extension available, Capsule missing"])));
ok(miss.find((y) => y.value === "capsule_workflow").where === "row" && !miss.some((y) => y.value === "capsule_edit"), "Capsule missing: Detect with Creative Workflow is the main action, no Edit");
ok(miss.find((y) => y.value === "extend").label === "Extend Image…" && miss.find((y) => y.value === "extend").where === "row", "extension available: Extend Image is the main action");
const missNote = productDialogEntries(Object.assign({ statusLines: [], details: "" }, states["extension available, Capsule missing"])).find((y) => y.section === "Subject");
ok(/Missing Detection Data/.test(missNote.note) && missNote.noteClass === "detail-warning", "Capsule missing: warning visible in the Subject section");
const hid = buttons(productDialogEntries(Object.assign({ statusLines: [], details: "" }, states["extension hidden, photo changed"])));
ok(hid.find((y) => y.value === "capsule_keep").where === "row" && hid.find((y) => y.value === "reextend").where === "row" && hid.find((y) => y.value === "show").where === "More",
    "photo changed: Keep Capsule Data is the main action; hidden extension: Show Extension in More");
const none = productDialogEntries(Object.assign({ statusLines: [], details: "" }, states["no extension needed"]));
ok(!none.some((y) => y.section === "Image extension"), "no extension needed: no Image extension section");
const busy = productDialogEntries({ statusLines: [], details: "", exists: true, capsule: null, image: { controls: ctl({}), stored: true, status: "extending" } });
ok(!buttons(busy).some((y) => ["extend", "reextend", "use_existing", "hide", "show"].includes(y.value)) && busy.some((y) => y.section === "Image extension" && /Extending/.test(y.note)),
    "extension running: no extension actions, 'Extending…' shown");
const noIndd = productDialogEntries({ statusLines: [], details: "", exists: false, capsule: null, image: null });
ok(noIndd[0].row.length === 1 && noIndd[0].row[0].label === "Generate .indd", "no INDD yet: Generate .indd only");

// every choice still reaches the same handler as before (58675b4)
const dispatch = (s) => [...block(s, "async function productActions(rec)").matchAll(/if \(choice === "([a-z_]+)"\) await ([A-Za-z]+)\(/g)].map((m) => m[1] + "→" + m[2]);
let old = null; try { old = execFileSync("git", ["-C", REPO, "show", "58675b4:plugin/js/index.js"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch (e) {}
if (old) {
    const before = dispatch(old), after = dispatch(src);
    const same = before.filter((x) => !/^(extend|reextend)→/.test(x));
    ok(same.every((x) => after.includes(x)) && after.includes("extend→extendWithPrompt") && after.includes("reextend→extendWithPrompt") && after.length === before.length,
        `all ${before.length} choices routed as before (extend / re-extend via the prompt dialog → extendRow)`);
} else ok(true, "dispatch comparison skipped (58675b4 not in this checkout)");

// Extend / Re-extend: prompt + confirmation directly, then extendRow unchanged
(async () => {
    const calls = []; let asked = null;
    const make = (answer) => new Function("LABEL", "showDialog", "extendRow", block(src, "async function extendWithPrompt(rec, mode)") + "; return extendWithPrompt;")(LABEL,
        async (title, message, btns, options) => { asked = { title, message, btns, options }; return answer; }, async (...a) => { calls.push(a); });
    await make({ value: "go", text: "wet asphalt" })({ headline: "Allwetterfußmatten" }, "regenerate");
    ok(asked.title === "Re-extend Image" && asked.options.input && /Prompt/.test(asked.options.input.label), "Re-extend Image → one dialog with the optional prompt (no intermediate menu)");
    ok(asked.btns.length === 1 && asked.btns[0].cw && /may use credits/.test(asked.message), "…confirmation button marked Creative Workflow, message says it may use credits");
    ok(calls.length === 1 && calls[0][1] === "regenerate" && calls[0][2] === "wet asphalt", "…Generate → extendRow(rec, \"regenerate\", prompt) — unchanged handler");
    calls.length = 0;
    await make({ value: null, text: "" })({ headline: "x" }, "extend");
    ok(calls.length === 0 && asked.title === "Extend Image", "Cancel → nothing generated");
    ok(!/use_existing/.test(block(src, "async function extendWithPrompt(rec, mode)")) && /extendRow\(rec, "use_existing"\)/.test(block(src, "async function productActions(rec)")), "Use Existing Extension: no prompt, straight to extendRow(use_existing)");

    // compact: estimated height of a full product vs the previous layout
    const dialogSize = new Function("DIALOG_WIDTH", block(src, "function dialogSize(") + "; return dialogSize;")(440);
    const h = dialogSize("", full.length + 1, false, full).height; // as showDialog calls it
    if (old) {
        // the previous dialog for the same product (58675b4 productActions): status, Subject (Capsule) heading + status +
        // 5 buttons, Image extension heading + prompt + 3 buttons, Document heading + 3 buttons, details, Close
        const oldSize = new Function("DIALOG_WIDTH", block(old, "function dialogSize(") + "; return dialogSize;")(440);
        const B = (l) => ({ label: l, value: l });
        const oldEntries = [{ status: STATUS }, { header: "Subject (Capsule)" }, { status: [["", "Capsule ✓"]] }, B(1), B(2), B(3), B(4), B(5),
            { header: "Image extension" }, { prompt: {} }, B(6), B(7), B(8), { header: "Document" }, B(9), B(10), B(11), { details: "d" }];
        const ho = oldSize("", oldEntries.length + 1, false, oldEntries).height;
        ok(h <= ho * 0.6, `full product dialog ≈ ${h} px tall (estimate) vs ${ho} px before — ${Math.round(100 - 100 * h / ho)}% shorter`);
    } else ok(h < 450, `full product dialog ≈ ${h} px tall (estimate)`);
    console.log(f ? `${f} FAIL` : "all passed");
    process.exit(f ? 1 : 0);
})();
