// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Product settings dialog (UI only, mockup 1): the redesigned layout offers
// EXACTLY the actions the previous dialog offered in every product state,
// routes every choice to the same handler, marks only Creative Workflow
// actions (credits), keeps Review warnings / errors visible, and Extend /
// Re-extend open the prompt + confirmation directly. Plus the real renderer
// (showDialog, variant "product") on a minimal fake DOM: clicks, disclosures,
// Details, Close — and no native <button> elements.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "../..");
const src = fs.readFileSync(path.join(REPO, "plugin/js/index.js"), "utf8");
let f = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const block = (s, start) => { const i = s.indexOf(start); if (i < 0) throw new Error("not found: " + start); let d = 0, j = s.indexOf("{", i); for (; j < s.length; j++) { if (s[j] === "{") d++; else if (s[j] === "}" && --d === 0) break; } return s.slice(i, j + 1); };
const LABEL = new Function(block(src, "const LABEL = {") + "; return LABEL;")();
const { productSummary, productDialogEntries } = new Function("LABEL", block(src, "function productSummary(") + "\n" + block(src, "function productDialogEntries(x)") + "; return { productSummary, productDialogEntries };")(LABEL);

// all clickable actions of an entry list, with where they sit
const actions = (entries) => {
    const out = [];
    for (const e of entries) {
        if (e.pdPrimary) e.pdPrimary.forEach((b) => out.push(Object.assign({ where: "primary" }, b)));
        if (e.pdSection) {
            const s = e.pdSection;
            if (s.action) out.push(Object.assign({ where: s.title + ":main" }, s.action));
            for (const it of (s.more ? s.more.items : [])) {
                if (it.group) it.items.forEach((b) => out.push(Object.assign({ where: s.title + ":" + s.more.label, group: it.group }, b)));
                else out.push(Object.assign({ where: s.title + ":" + s.more.label }, it));
            }
        }
        if (e.pdFooter) e.pdFooter.links.forEach((b) => out.push(Object.assign({ where: "footer" }, b)));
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
const STATUS = [["detail-muted", "Subject ✓ Auto-centred · Capsule"], ["detail-muted", "Image ✓ Extended · 5 pages"], ["detail-warning", "⚠ Needs review · 1"], ["detail-error", "✗ Image extension failed · 1"]];
const ctl = (o) => Object.assign({ extend: false, reextend: false, hide: false, show: false }, o);
const states = {
    "extended, Capsule adjusted": { exists: true, capsule: { status: "manual", canCheckPlacement: true }, image: { controls: ctl({ reextend: true, hide: true }), stored: true, status: "extended", pages: 5 } },
    "extension available, Capsule missing": { exists: true, capsule: { status: "missing", canCheckPlacement: true }, image: { controls: ctl({ extend: true }), stored: false, status: "extension_available", pages: 2 } },
    "extension available + stored version": { exists: true, capsule: { status: "auto", canCheckPlacement: false }, image: { controls: ctl({ extend: true }), stored: true, status: "extension_required", pages: 2 } },
    "extension hidden, photo changed": { exists: true, capsule: { status: "stale", canCheckPlacement: true }, image: { controls: ctl({ show: true }), stored: true, status: "extension_hidden", pages: 5 } },
    "no extension needed": { exists: true, capsule: { status: "auto", canCheckPlacement: true }, image: { controls: ctl({}), stored: false, status: "not_required", pages: 0 } },
    "no INDD yet, no Capsule module": { exists: false, capsule: null, image: null },
};
const E = (x, extra) => productDialogEntries(Object.assign({ title: "Aerowischer", statusLines: STATUS, details: "file.indd\nCapsule: a.json" }, x, extra || {}));
for (const [name, x] of Object.entries(states)) {
    const a = actions(E(x));
    ok(JSON.stringify(a.map((y) => y.value).sort()) === JSON.stringify(oldValues(x)), `${name}: exactly the previous actions (${a.length})`);
}

// layout of a full product (mockup 1)
const full = E(states["extended, Capsule adjusted"]);
const fa = actions(full);
const at = (v) => fa.find((y) => y.value === v);
ok(full[0].pdHeader.title === "Aerowischer" && full[0].pdHeader.subtitle === "Product settings", "header: product name + 'Product settings'");
const sum = full[1].pdSummary;
ok(sum.rows.length === 2 && sum.rows[0].label === "Subject ready" && sum.rows[0].meta === "Auto-centred" && sum.rows[0].icon === "ok" &&
    sum.rows[1].label === "Image extended" && sum.rows[1].meta === "5 pages", "summary: Subject ready · Auto-centred / Image extended · 5 pages (from the real status)");
ok(sum.alerts.length === 2 && /Needs review/.test(sum.alerts[0][1]) && sum.alerts[1][0] === "detail-error", "Review warnings and errors stay visible right below the summary");
ok(full[2].pdPrimary.map((b) => b.label).join(" | ") === "Preview | Regenerate INDD" && at("preview").primary && at("preview").icon === "eye" && !at("regenerate").danger && !at("regenerate").primary,
    "primary row: Preview (blue, eye) · Regenerate INDD (outlined, not destructive)");
const subj = full.find((e) => e.pdSection && e.pdSection.title === "Subject Placement").pdSection;
ok(subj.desc === "Adjust subject position and framing across layouts." && at("capsule_edit").label === "Edit Placement" && at("capsule_edit").chevron, "Subject Placement: description + 'Edit Placement ›'");
ok(subj.more.label === "Advanced options" && !subj.more.open, "Advanced options collapsed by default");
ok(at("capsule_workflow").where === "Subject Placement:Advanced options" && at("capsule_place").where === "Subject Placement:Advanced options" &&
    at("capsule_paste").group === "Import Capsule data" && at("capsule_import").group === "Import Capsule data" && at("capsule_paste").label === "Paste JSON",
    "Advanced: Re-detect · Check Placement · Import Capsule data (Paste JSON / Re-import JSON File…)");
const imgSec = full.find((e) => e.pdSection && e.pdSection.title === "Image Extension").pdSection;
ok(imgSec.desc === "Background extended across 5 pages." && at("reextend").label === "Re-extend" && at("reextend").chevron && imgSec.note === "New generation uses credits",
    "Image Extension: 'Background extended across 5 pages.' + 'Re-extend ›' + credit note");
ok(at("use_existing").where === "Image Extension:More options" && at("hide").where === "Image Extension:More options" && !imgSec.more.open, "More options (collapsed): Use Existing Extension · Hide Extension");
const foot = full[full.length - 1].pdFooter;
ok(foot.links[0].label === "Output folder" && foot.links[0].icon === "folder" && foot.details === "file.indd\nCapsule: a.json", "footer: Output folder + Details (Capsule file etc. live there)");

// Creative Workflow marking: exactly the actions that run a Workflow
const cwValues = new Set(["capsule_workflow", "capsule_place", "extend", "reextend"]);
let cwOk = true;
for (const x of Object.values(states)) for (const y of actions(E(x))) if (!!y.cw !== cwValues.has(y.value)) cwOk = false;
ok(cwOk, "credits marking on Detect/Re-detect, Check Placement, Extend, Re-extend — and on nothing else");

// state-specific
const miss = E(states["extension available, Capsule missing"]);
const ma = actions(miss), mSub = miss.find((e) => e.pdSection && e.pdSection.title === "Subject Placement").pdSection;
ok(ma.find((y) => y.value === "capsule_workflow").where === "Subject Placement:main" && mSub.descClass === "warn" && /credits/.test(mSub.note) && !ma.some((y) => y.value === "capsule_edit"),
    "Capsule missing: 'Detect Subject ›' main (credits noted), warning description, no Edit Placement");
ok(ma.find((y) => y.value === "capsule_import").label === "Import JSON File…", "Capsule missing: Import JSON File… (not Re-import)");
ok(ma.find((y) => y.value === "extend").label === "Extend" && miss.find((e) => e.pdSection && e.pdSection.title === "Image Extension").pdSection.desc === "Extension available for 2 pages.", "extension available: 'Extend ›', 'Extension available for 2 pages.'");
ok(productSummary([["detail-warning", "Subject ⚠ Missing Detection Data — default placement"]]).rows[0].label === "Subject data missing", "summary: missing data → 'Subject data missing' (warning)");
const hid = E(states["extension hidden, photo changed"]);
const ha = actions(hid);
ok(ha.find((y) => y.value === "capsule_keep").where === "Subject Placement:main" && ha.find((y) => y.value === "show").where === "Image Extension:More options" &&
    hid.find((e) => e.pdSection && e.pdSection.title === "Image Extension").pdSection.descClass === "warn", "photo changed: Keep Capsule Data main; hidden extension: Show Extension in More, warning description");
ok(!E(states["no extension needed"]).some((e) => e.pdSection && e.pdSection.title === "Image Extension"), "no extension needed: no Image Extension section");
const busy = E({ exists: true, capsule: null, image: { controls: ctl({}), stored: true, status: "extending", pages: 2 } });
const bSec = busy.find((e) => e.pdSection && e.pdSection.title === "Image Extension").pdSection;
ok(!bSec.action && !bSec.more && /Extending/.test(bSec.desc), "extension running: 'Extending…', no extension actions");
const none = E(states["no INDD yet, no Capsule module"], { statusLines: [] });
ok(none[2].pdPrimary.length === 1 && none[2].pdPrimary[0].label === "Generate INDD" && none[1].pdSummary.rows[0].label === "INDD not generated yet", "no INDD yet: Generate INDD only, summary says so");

// every choice still reaches the same handler as before (58675b4)
const dispatch = (s) => [...block(s, "async function productActions(rec)").matchAll(/if \(choice === "([a-z_]+)"\) await ([A-Za-z]+)\(/g)].map((m) => m[1] + "→" + m[2]);
let old = null; try { old = execFileSync("git", ["-C", REPO, "show", "58675b4:plugin/js/index.js"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }); } catch (e) {}
if (old) {
    const before = dispatch(old), after = dispatch(src);
    const same = before.filter((x) => !/^(extend|reextend)→/.test(x));
    ok(same.every((x) => after.includes(x)) && after.includes("extend→extendWithPrompt") && after.includes("reextend→extendWithPrompt") && after.length === before.length,
        `all ${before.length} choices routed as before (extend / re-extend via the prompt dialog → extendRow)`);
} else ok(true, "dispatch comparison skipped (58675b4 not in this checkout)");

// ---------- the real renderer (showDialog, variant "product") on a minimal fake DOM ----------
function fakeDom() {
    const all = [];
    const mk = (tag) => {
        const n = { tagName: String(tag).toUpperCase(), children: [], style: {}, attrs: {}, listeners: {}, className: "", textContent: "", parent: null,
            classList: { add(c) { n.className = (n.className + " " + c).trim(); } },
            appendChild(c) { n.children.push(c); c.parent = n; return c; }, setAttribute(k, v) { n.attrs[k] = v; }, removeAttribute(k) { delete n.attrs[k]; },
            addEventListener(t, fn) { (n.listeners[t] = n.listeners[t] || []).push(fn); }, fire(t, ev) { for (const fn of n.listeners[t] || []) fn(ev || {}); },
            querySelector(sel) { const c = sel.slice(1); const walk = (x) => { for (const ch of x.children) { if ((" " + ch.className + " ").indexOf(" " + c + " ") !== -1) return ch; const r = walk(ch); if (r) return r; } return null; }; return walk(n); },
            cloneNode() { return template(); }, remove() {}, close() { n.fire("close"); }, showModal() {}, set innerHTML(v) { n.children = []; }, get innerHTML() { return ""; } };
        all.push(n);
        return n;
    };
    const template = () => { const d = mk("dialog"); const form = d.appendChild(mk("form")); form.className = "dialog-body";
        for (const [t, c] of [["h3", "dialog-title"], ["p", "dialog-message"], ["div", "dialog-input"], ["div", "dialog-buttons"]]) { const x = form.appendChild(mk(t)); x.className = c; }
        form.children[2].appendChild(mk("div")).className = "dialog-input-label"; form.children[2].appendChild(mk("textarea")).className = "dialog-input-text"; return d; };
    return { all, document: { createElement: mk, body: mk("body") }, template };
}
(async () => {
    const dom = fakeDom();
    const code = ["const DIALOG_WIDTH = 440;", "const PRODUCT_DIALOG_WIDTH = 560;", block(src, "const ICON_PATHS = {") + ";", block(src, "function iconUrl("), block(src, "function pdIcon("),
        block(src, "function productDialogSize("), block(src, "function dialogSize("), block(src, "function showDialog(")].join("\n");
    const showDialog = new Function("document", "el", "setTimeout", code + "; return showDialog;")(dom.document, { dialog: dom.template() }, (fn) => fn());
    const run = async (entries, interact) => { const p = showDialog("Aerowischer", "", entries, { variant: "product", windowTitle: "Product settings", closeLabel: "Close" }); await interact(); return p; };
    const byText = (t) => dom.all.filter((n) => n.attrs.role === "button" && (n.textContent === t || n.children.some((c) => c.textContent === t))).pop();
    // a disclosure opens/closes without closing the dialog; then a Workflow list item resolves with its value
    let res = await run(full, async () => {
        const dis = dom.all.find((n) => n.className === "pd-disclosure" && /Advanced options/.test(n.textContent));
        const box = dom.all.find((n) => n.className === "pd-more");
        ok(box.style.display === "none", "renderer: Advanced options collapsed");
        dis.fire("click");
        ok(box.style.display === "" && /▾/.test(dis.textContent), "renderer: disclosure opens in place (dialog stays open)");
        const item = dom.all.find((n) => n.className === "pd-list-item" && n.children[0].textContent === "Check Placement with Creative Workflow…");
        ok(item && item.children.some((c) => c.className === "pd-credit-tag") && /credits/.test(item.attrs.title), "renderer: Workflow item carries the 'uses credits' tag");
        const det = dom.all.find((n) => n.className === "pd-details");
        byText("Details").fire("click");
        ok(det.style.display === "", "renderer: Details opens the technical details in place");
        item.fire("click");
    });
    ok(res === "capsule_place", "renderer: clicking a list item resolves with its value");
    ok(!dom.all.some((n) => n.tagName === "BUTTON"), "renderer: no native <button> elements (no UXP button chrome)");
    const dlg = dom.all.find((n) => n.tagName === "DIALOG" && (" " + n.className + " ").indexOf(" pd ") !== -1);
    ok(dlg && dlg.style.width === "560px", "renderer: Product settings window 560 px wide");
    res = await run(full, async () => { byText("Close").fire("click"); });
    ok(res === null, "renderer: Close → null (no action)");
    res = await run(full, async () => { byText("Preview").fire("keydown", { key: "Enter", preventDefault() {} }); });
    ok(res === "preview", "renderer: keyboard Enter on a control activates it");
    const size = new Function("PRODUCT_DIALOG_WIDTH", block(src, "function productDialogSize(") + "; return productDialogSize;")(560);
    const h = size(full).height, hNoAlerts = size(E(states["extended, Capsule adjusted"], { statusLines: STATUS.slice(0, 2) })).height;
    ok(hNoAlerts >= 350 && hNoAlerts <= 500 && h - hNoAlerts === 46, `collapsed height ≈ ${hNoAlerts} px (window incl. header + footer); + ${h - hNoAlerts} px for 2 warning lines`);

    // Extend / Re-extend: prompt + confirmation directly, then extendRow unchanged
    const calls = []; let asked = null;
    const make = (answer) => new Function("LABEL", "showDialog", "extendRow", block(src, "async function extendWithPrompt(rec, mode)") + "; return extendWithPrompt;")(LABEL,
        async (title, message, btns, options) => { asked = { title, message, btns, options }; return answer; }, async (...a) => { calls.push(a); });
    await make({ value: "go", text: "wet asphalt" })({ headline: "Aerowischer" }, "regenerate");
    ok(asked.title === "Re-extend Image" && asked.options.input && /Prompt/.test(asked.options.input.label) && asked.btns[0].cw && /may use credits/.test(asked.message),
        "Re-extend → one prompt + confirmation dialog (credits stated)");
    ok(calls.length === 1 && calls[0][1] === "regenerate" && calls[0][2] === "wet asphalt", "…Generate → extendRow(rec, \"regenerate\", prompt) — unchanged handler");
    calls.length = 0;
    await make({ value: null, text: "" })({ headline: "x" }, "extend");
    ok(calls.length === 0, "Cancel → nothing generated");
    console.log(f ? `${f} FAIL` : "all passed");
    process.exit(f ? 1 : 0);
})();
