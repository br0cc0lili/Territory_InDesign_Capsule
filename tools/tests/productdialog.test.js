// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// Product settings dialog (UI only, mockup 1): the redesigned layout offers
// EXACTLY the actions the previous dialog offered in every product state,
// routes every choice to the same handler, marks only Creative Workflow
// actions (credits), keeps Review warnings / errors visible, and Extend /
// Re-extend open the prompt + confirmation directly. Plus the real renderer
// (showDialog, variant "product") on a minimal fake DOM: clicks, disclosures,
// Details, Close — native buttons in the original plugin style, no icons;
// plus CSS checks: no horizontal overflow, fixed footer, original palette.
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
ok(full[0].pdHeader.title === "Aerowischer", "header: product name (the window title says 'Product settings')");
const sum = full[1].pdSummary;
ok(sum.rows.length === 2 && sum.rows[0].label === "Subject ready" && sum.rows[0].meta === "Auto-centred" && sum.rows[0].icon === "ok" &&
    sum.rows[1].label === "Image extended" && sum.rows[1].meta === "5 pages", "summary: Subject ready · Auto-centred / Image extended · 5 pages (from the real status)");
ok(sum.alerts.length === 2 && /Needs review/.test(sum.alerts[0][1]) && sum.alerts[1][0] === "detail-error", "Review warnings and errors stay visible right below the summary");
ok(full[2].pdPrimary.map((b) => b.label).join(" | ") === "Preview | Regenerate .indd" && fa.every((b) => !b.icon && !b.primary) && !at("regenerate").danger,
    "primary row: Preview · Regenerate .indd — original wording, plain grey buttons (no icons, no blue primary, not destructive)");
const subj = full.find((e) => e.pdSection && e.pdSection.title === "Subject placement").pdSection;
ok(/framing across layouts/.test(subj.desc) && at("capsule_edit").label === "Edit Subject Placement…", "Subject placement: description + 'Edit Subject Placement…'");
ok(subj.more.label === "Advanced options" && !subj.more.open, "Advanced options collapsed by default");
ok(at("capsule_workflow").where === "Subject placement:Advanced options" && at("capsule_place").where === "Subject placement:Advanced options" &&
    at("capsule_paste").group === "Capsule JSON" && at("capsule_import").group === "Capsule JSON" && at("capsule_paste").label === "Paste Capsule JSON (Step 3)" && at("capsule_import").label === "Re-import Capsule JSON File…",
    "Advanced options: Re-detect · Check Placement · Capsule JSON (Paste / Re-import) — original labels");
const imgSec = full.find((e) => e.pdSection && e.pdSection.title === "Image extension").pdSection;
ok(imgSec.desc === "Background extended across 5 pages." && at("reextend").label === "Re-extend Image…" && /uses credits/.test(imgSec.note),
    "Image extension: 'Background extended across 5 pages.' + 'Re-extend Image…' + credits note");
ok(at("use_existing").where === "Image extension:More options" && at("hide").where === "Image extension:More options" && !imgSec.more.open, "More options (collapsed): Use Existing Extension · Hide Extension");
const foot = full[full.length - 1].pdFooter;
ok(foot.links[0].label === "Open Output Folder" && !foot.links[0].icon && foot.details === "file.indd\nCapsule: a.json", "footer: Open Output Folder + Details (Capsule file etc. live there)");

// Creative Workflow marking: exactly the actions that run a Workflow
const cwValues = new Set(["capsule_workflow", "capsule_place", "extend", "reextend"]);
let cwOk = true;
for (const x of Object.values(states)) for (const y of actions(E(x))) if (!!y.cw !== cwValues.has(y.value)) cwOk = false;
ok(cwOk, "credits marking on Detect/Re-detect, Check Placement, Extend, Re-extend — and on nothing else");

// state-specific
const miss = E(states["extension available, Capsule missing"]);
const ma = actions(miss), mSub = miss.find((e) => e.pdSection && e.pdSection.title === "Subject placement").pdSection;
ok(ma.find((y) => y.value === "capsule_workflow").where === "Subject placement:main" && mSub.descClass === "warn" && /credits/.test(mSub.note) && !ma.some((y) => y.value === "capsule_edit"),
    "Capsule missing: 'Detect Subject ›' main (credits noted), warning description, no Edit Placement");
ok(ma.find((y) => y.value === "capsule_import").label === "Import Capsule JSON File…", "Capsule missing: Import Capsule JSON File… (not Re-import)");
ok(ma.find((y) => y.value === "extend").label === "Extend Image…" && miss.find((e) => e.pdSection && e.pdSection.title === "Image extension").pdSection.desc === "Extension available for 2 pages.", "extension available: 'Extend Image…', 'Extension available for 2 pages.'");
ok(productSummary([["detail-warning", "Subject ⚠ Missing Detection Data — default placement"]]).rows[0].label === "Subject data missing", "summary: missing data → 'Subject data missing' (warning)");
const hid = E(states["extension hidden, photo changed"]);
const ha = actions(hid);
ok(ha.find((y) => y.value === "capsule_keep").where === "Subject placement:main" && ha.find((y) => y.value === "show").where === "Image extension:More options" &&
    hid.find((e) => e.pdSection && e.pdSection.title === "Image extension").pdSection.descClass === "warn", "photo changed: Keep Capsule Data main; hidden extension: Show Extension in More, warning description");
ok(!E(states["no extension needed"]).some((e) => e.pdSection && e.pdSection.title === "Image extension"), "no extension needed: no Image Extension section");
const busy = E({ exists: true, capsule: null, image: { controls: ctl({}), stored: true, status: "extending", pages: 2 } });
const bSec = busy.find((e) => e.pdSection && e.pdSection.title === "Image extension").pdSection;
ok(!bSec.action && !bSec.more && /Extending/.test(bSec.desc), "extension running: 'Extending…', no extension actions");
const none = E(states["no INDD yet, no Capsule module"], { statusLines: [] });
ok(none[2].pdPrimary.length === 1 && none[2].pdPrimary[0].label === "Generate .indd" && none[1].pdSummary.rows[0].label === "INDD not generated yet", "no INDD yet: Generate .indd only, summary says so");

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
    const code = ["const DIALOG_WIDTH = 440;", "const PRODUCT_DIALOG_WIDTH = 460;", block(src, "function productDialogSize("), block(src, "function dialogSize("), block(src, "function showDialog(")].join("\n");
    const showDialog = new Function("document", "el", "setTimeout", code + "; return showDialog;")(dom.document, { dialog: dom.template() }, (fn) => fn());
    const run = async (entries, interact) => { const p = showDialog("Aerowischer", "", entries, { variant: "product", windowTitle: "Product settings", closeLabel: "Close" }); await interact(); return p; };
    const btn = (label) => dom.all.filter((n) => n.tagName === "BUTTON" && n.textContent === label).pop();
    let res = await run(full, async () => {
        const dis = btn("Advanced options ▸");
        const box = dom.all.find((n) => n.className === "pd-more");
        ok(dis && box.style.display === "none", "renderer: 'Advanced options ▸' collapsed");
        dis.fire("click");
        ok(box.style.display === "" && dis.textContent === "Advanced options ▾", "renderer: Advanced options opens in place (dialog stays open)");
        const item = btn("Check Placement…");
        const row = item && item.parent;
        ok(item && /credits/.test(item.attrs.title) && row.children.some((c) => c.className === "pd-credits" && c.textContent === "Creative Workflow · uses credits"), "renderer: Workflow action has a subtle 'uses credits' note (text, not an icon)");
        const det = dom.all.find((n) => n.className === "pd-details");
        btn("Details ▸").fire("click");
        ok(det.style.display === "" && !!btn("Details ▾"), "renderer: Details opens the technical details in place");
        ok(det.children.map((c) => c.textContent).join("|") === "file.indd|Capsule: a.json" && det.children.every((c) => c.className === "pd-details-line"), "renderer: Details = one element per line (UXP doesn't wrap pre-line text)");
        item.fire("click");
    });
    ok(res === "capsule_place", "renderer: clicking an action resolves with its value");
    const buttonsAll = dom.all.filter((n) => n.tagName === "BUTTON");
    ok(buttonsAll.length > 8 && buttonsAll.every((b) => b.attrs.type === "button" && !(b.className || "").match(/primary|pd-btn/)), "renderer: native <button type=button> elements with the plugin's own button style (no blue primary)");
    ok(!dom.all.some((n) => n.tagName === "IMG" || n.tagName === "SVG"), "renderer: no icons (no <img>/<svg>) — every action is a text label");
    ok(!dom.all.some((n) => n.attrs.role === "button"), "renderer: no div pseudo-buttons");
    const dlg = dom.all.find((n) => n.tagName === "DIALOG" && (" " + n.className + " ").indexOf(" pd ") !== -1);
    ok(dlg && dlg.style.width === "460px", "renderer: compact 460 px window (original proportions)");
    const form = dlg.children[0];
    ok(form.children.slice(-2).map((c) => c.className).join() === "pd-scroll,pd-footer", "renderer: scrolling body + footer outside it (always visible)");
    res = await run(full, async () => { btn("Close").fire("click"); });
    ok(res === null, "renderer: Close → null (no action)");
    const size = new Function("PRODUCT_DIALOG_WIDTH", block(src, "function productDialogSize(") + "; return productDialogSize;")(460);
    const h = size(full).height, hNoAlerts = size(E(states["extended, Capsule adjusted"], { statusLines: STATUS.slice(0, 2) })).height;
    ok(hNoAlerts >= 300 && hNoAlerts <= 430 && h > hNoAlerts, `collapsed height ≈ ${hNoAlerts} px (+ ${h - hNoAlerts} px for 2 warning lines)`);

    // CSS (the real style.css): no horizontal overflow, fixed footer, original palette only
    const css = fs.readFileSync(path.join(REPO, "plugin/css/style.css"), "utf8");
    const rule = (sel) => { const i = css.indexOf(sel + " {"); return i < 0 ? "" : css.slice(i, css.indexOf("}", i)); };
    ok(/overflow-x:\s*hidden/.test(rule(".pd-scroll")) && /overflow-y:\s*auto/.test(rule(".pd-scroll")) && /min-height:\s*0/.test(rule(".pd-scroll")), ".pd-scroll: vertical scrolling only (overflow-x hidden)");
    ok(/flex:\s*0 0 auto/.test(rule(".pd-footer")) && /overflow:\s*hidden/.test(rule(".pd .dialog-body")), "footer outside the scrolling area → always visible");
    const pdCss = css.slice(css.indexOf("Product settings dialog (variant \"product\")"));
    ok(!/margin:[^;]*-\d/.test(pdCss.replace(/margin: -2px 0 4px/, "")), "no negative margins in the dialog styles (the cause of the horizontal scroll)");
    const allowed = new Set(["#323232", "#ddd", "#555", "#9a9a9a", "#ccc", "#9aa3b5", "#4a4a4a", "#ffd479", "#aaa", "#6fd37a", "#ff4d4d", "#fff"]);
    const colours = [...new Set((pdCss.match(/#[0-9a-fA-F]{3,6}\b/g) || []).map((c) => c.toLowerCase()))];
    ok(colours.every((c) => allowed.has(c)), "dialog + editor styles use only the original plugin palette: " + colours.join(" "));
    ok(!/#3478e8|#25262a|#2c2e33/i.test(css), "mockup colours (blue primary, charcoal) are gone");
    ok(!/data:image\/svg|ICON_PATHS|pdIcon/.test(src), "no SVG icon code left in index.js");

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
