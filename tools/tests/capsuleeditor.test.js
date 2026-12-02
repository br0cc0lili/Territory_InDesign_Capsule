// Offline regression test (Node, no InDesign). Run: node tools/tests/run.js
// capsuleeditor.js pure helpers: preview ↔ photo coordinates, drag / resize,
// typed values, preview diagrams.
const PLUGIN_JS = require("path").resolve(__dirname, "../../plugin/js");
const ed = require(PLUGIN_JS + "/capsuleeditor.js");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };
const J = JSON.stringify;
const close = (a, b, eps) => Math.abs(a - b) <= (eps || 1e-4);

// preview size keeps the photo's aspect, for any resolution
for (const [w, h] of [[1920, 1280], [6000, 4000], [1080, 1920], [4000, 4000], [800, 200]]) {
    const s = ed.fitSize({ width: w, height: h });
    ok(s.width <= ed.EDITOR.maxWidth && s.height <= ed.EDITOR.maxHeight && Math.abs(s.width / s.height - w / h) < 0.02 &&
        (s.width === ed.EDITOR.maxWidth || s.height === ed.EDITOR.maxHeight), `${w}×${h} → preview ${s.width}×${s.height} (aspect kept, fits)`);
}
const size = ed.fitSize({ width: 6000, height: 4000 }); // 495×330
const capsuleBox = { x: 0.067434, y: 0.299543, width: 0.932566, height: 0.700457 };
// round trip box → preview pixels → box
const back = ed.previewToBox(ed.boxToPreview(capsuleBox, size), size);
ok(["x", "y", "width", "height"].every((k) => close(back[k], capsuleBox[k])), "box → preview → box round trip (Capsule example): " + J(back));
// a pixel in the preview is the same share of the original photo at any resolution
const at = ed.previewToPoint({ left: size.width * 0.25, top: size.height * 0.75 }, size);
ok(close(at.x, 0.25) && close(at.y, 0.75), "preview point (¼, ¾) → photo share (0.25, 0.75), i.e. pixel (1500, 3000) of 6000×4000");
const fp = ed.pointToPreview({ x: 0.533717, y: 0.649771 }, size);
ok(close(fp.left / size.width, 0.533717) && close(fp.top / size.height, 0.649771), "focal point → preview pixels at the same share");

// hit testing
const box = { x: 0.2, y: 0.3, width: 0.5, height: 0.4 };
const focal = { x: 0.45, y: 0.5 };
const b = ed.boxToPreview(box, size);
ok(ed.hitTest(ed.pointToPreview(focal, size), box, focal, size) === "focal", "press on the focal marker → focal");
ok(ed.hitTest({ left: b.left + 1, top: b.top + 1 }, box, focal, size) === "nw", "press on the top-left corner → resize nw");
ok(ed.hitTest({ left: b.left + b.width - 2, top: b.top + b.height + 2 }, box, focal, size) === "se", "press on the bottom-right corner → resize se");
ok(ed.hitTest({ left: b.left + b.width * 0.2, top: b.top + b.height * 0.8 }, box, focal, size) === "move", "press inside the box → move");
ok(ed.hitTest({ left: 2, top: 2 }, box, focal, size) === null, "press outside → nothing");

// dragging
const mv = ed.dragBox(box, "move", 0.1, -0.05);
ok(J(mv) === J({ x: 0.3, y: 0.25, width: 0.5, height: 0.4 }), "move keeps the size");
const mvEdge = ed.dragBox(box, "move", 0.9, 0.9);
ok(close(mvEdge.x + mvEdge.width, 1) && close(mvEdge.y + mvEdge.height, 1) && mvEdge.width === 0.5, "move stops at the photo edge (box can touch it, never leave it)");
const se = ed.dragBox(box, "se", 0.1, 0.1);
ok(J(se) === J({ x: 0.2, y: 0.3, width: 0.6, height: 0.5 }), "resize se: the top-left corner stays");
const nw = ed.dragBox(box, "nw", -0.5, -0.5);
ok(nw.x === 0 && nw.y === 0 && close(nw.x + nw.width, 0.7) && close(nw.y + nw.height, 0.7), "resize nw beyond the photo → clamped at 0, opposite corner stays");
const tiny = ed.dragBox(box, "ne", -0.9, 0.9);
ok(tiny.width >= ed.EDITOR.minShare - 1e-9 && tiny.height >= ed.EDITOR.minShare - 1e-9 && close(tiny.x, 0.2), "resize past the opposite corner → minimum size, no flip");
const edge = ed.dragBox(box, "se", 1, 1);
ok(close(edge.x + edge.width, 1) && close(edge.y + edge.height, 1), "resize to the photo edge → a box touching the edge (cropped subject) is possible");
ok(J(ed.dragPoint(focal, 0.9, -0.9)) === J({ x: 1, y: 0 }), "focal point drag clamped to the photo");

// typed values
ok(ed.parseShare("0.25") === 0.25 && ed.parseShare("0,5") === 0.5 && ed.parseShare(".1") === 0.1 && ed.parseShare("1") === 1, "typed numbers (also decimal comma)");
ok([ "1.2", "-0.1", "abc", "", "0.2px", "NaN"].every((t) => isNaN(ed.parseShare(t))), "invalid / out-of-range typed values rejected");
const good = ed.valuesFromFields({ x: "0.1", y: "0.2", width: "0.5", height: "0.6", fx: "0.4", fy: "0.5" });
ok(good.values && J(good.values.boundingBox) === J({ x: 0.1, y: 0.2, width: 0.5, height: 0.6 }) && J(good.values.focalPoint) === J({ x: 0.4, y: 0.5 }), "valid fields → values");
const over = ed.valuesFromFields({ x: "0.6", y: "0.2", width: "0.5", height: "0.6", fx: "0.4", fy: "0.5" });
ok(!over.values && over.errors.some((e) => /x \+ width/.test(e)), "x + width > 1 → refused");
const zero = ed.valuesFromFields({ x: "0.1", y: "0.2", width: "0", height: "0.6", fx: "0.4", fy: "0.5" });
ok(!zero.values && zero.errors.some((e) => /at least/.test(e)), "zero width → refused");

// preview diagrams
const T = ed.diagramTransform([0, 0, 600, 800], [[-9, -9, 609, 809]], 150);
ok(T.size.width <= 150 && T.size.height <= 150 && T.size.width === 150, "diagram fits 150px (bleed frame included)");
const pr = T.rect([0, 0, 600, 800]);
ok(close(pr.left, 9 * T.scale, 1e-6) && close(pr.width, 800 * T.scale, 1e-6), "page drawn inside the bleed view");
ok(ed.previewSummary({ layout: { size: "1200x1200", position: "up" }, kind: "extend", stats: { frameFill: 0.78, zoom: 1.6 } }) === "1200x1200 up · fills 78% of the frame · ×1.6", "summary: existing frame fill + zoom");
ok(/Content-Aware Fit/.test(ed.previewSummary({ layout: { size: "1080x1920", position: "up" }, kind: "fill", stats: {} })), "summary: Fill layout");

// imported values (6 decimals) shown in the fields and read back → unchanged (no false "adjusted")
const imp = { x: 0.067434, y: 0.299543, width: 0.932566, height: 0.700457 };
const rt = ed.valuesFromFields({ x: String(imp.x), y: String(imp.y), width: String(imp.width), height: String(imp.height), fx: "0.533717", fy: "0.649771" });
ok(J(rt.values.boundingBox) === J(imp), "imported values shown + read back unchanged (no false 'adjusted' edit)");

// ---------- the window itself, on a minimal fake DOM (UXP isn't available offline) ----------
function fakeDom() {
    const all = [];
    const mk = (tag) => {
        const n = { tagName: tag, children: [], style: {}, attrs: {}, listeners: {}, className: "", textContent: "", value: "", disabled: false,
            classList: { add(c) { n.className += " " + c; }, remove() {} },
            appendChild(c) { n.children.push(c); c.parent = n; if (c.tagName === "option" && (c.attrs.selected || n.value === "")) n.value = c.attrs.value; return c; },
            setAttribute(k, v) { n.attrs[k] = v; if (k === "selected") n.parent && (n.parent.value = n.attrs.value); },
            addEventListener(t, fn) { (n.listeners[t] = n.listeners[t] || []).push(fn); },
            fire(t, ev) { for (const fn of n.listeners[t] || []) fn(ev || {}); },
            getBoundingClientRect() { return { left: 100, top: 50 }; },
            remove() {}, set innerHTML(v) { n.children = []; }, get innerHTML() { return ""; },
            close() { n.fire("close"); }, showModal() {} };
        all.push(n);
        return n;
    };
    return { all, document: { createElement: mk, body: mk("body") } };
}
(async () => {
    const dom = fakeDom();
    global.document = dom.document;
    global.window = {};
    const timers = [];
    const realSetTimeout = setTimeout;
    const auto = { boundingBox: { x: 0.067434, y: 0.299543, width: 0.932566, height: 0.700457 }, focalPoint: { x: 0.533717, y: 0.649771 } };
    let previewCalls = 0, lastPreviewValues = null;
    const preview = (v) => { previewCalls++; lastPreviewValues = v; return [
        { layoutId: "service/1200x1200/up", layout: { size: "1200x1200", position: "up" }, kind: "extend", pageBounds: [0, 0, 1200, 1200], frameBounds: [0, 0, 1200, 1200],
            graphicBounds: [0, -100, 1100, 1400], subjectRect: [300, 0, 1100, 1300], focal: { x: 600, y: 700 }, avoid: [[900, 60, 1140, 1140]], zone: null, stats: { frameFill: 0.78, zoom: 1.2 }, warnings: [], notes: [] },
        { layoutId: "service/1080x1920/up", layout: { size: "1080x1920", position: "up" }, kind: "fill", pageBounds: [0, 0, 1920, 1080], frameBounds: [0, 0, 1920, 1080],
            graphicBounds: null, subjectRect: null, avoid: [], zone: null, stats: {}, warnings: [], notes: ["Fill layout"] }]; };
    const opts = { title: "t", imagePath: "/nope.jpg", pixelSize: { width: 6000, height: 4000 }, auto, current: auto, info: ["Imported car_01.json"],
        layouts: [{ layoutId: "service/1200x1200/up", label: "1200x1200 up" }, { layoutId: "service/1080x1920/up", label: "1080x1920 up" }],
        currentLayoutId: "service/1080x1920/up", preview };
    const find = (cls) => dom.all.find((n) => (" " + n.className + " ").indexOf(" " + cls + " ") !== -1);
    // buttons are <div role="button"> (no native UXP button chrome)
    const button = (label) => dom.all.find((n) => (n.tagName === "button" || n.attrs.role === "button") && n.textContent === label);
    const open = ed.showCapsuleEditor(opts);
    await new Promise((r) => realSetTimeout(r, 20));
    const stage = find("capsule-stage");
    ok(!!stage && stage.style.width === "495px" && stage.style.height === "330px", "window: photo stage 495×330 for a 6000×4000 photo");
    const fields = dom.all.filter((n) => n.className === "capsule-input");
    ok(fields.length === 6 && fields[0].value === "0.067434" && fields[4].value === "0.533717", "window: fields show the imported values");
    // drag the box 10% of the preview width to the left (press inside, move, release)
    const inside = { clientX: 100 + 495 * 0.5, clientY: 50 + 330 * 0.5 };
    stage.fire("mousedown", Object.assign({ preventDefault() {} }, inside));
    stage.fire("mousemove", { clientX: inside.clientX - 49.5, clientY: inside.clientY });
    stage.fire("mouseup", {});
    ok(fields[0].value === "0" && fields[2].value === "0.932566" && fields[1].value === "0.299543", "drag left past the edge → box x clamped to 0, size kept: x " + fields[0].value);
    // type a focal point
    fields[4].value = "0.4"; fields[4].fire("input"); fields[4].fire("change");
    ok(previewCalls >= 1, "the existing placement preview runs when the window opens (selected layout's status)");
    const callsBefore = previewCalls;
    button("Preview Placement").fire("click");
    ok(previewCalls === callsBefore + 1 && lastPreviewValues.focalPoint.x === 0.4 && lastPreviewValues.boundingBox.x === 0, "Preview Placement → preview(edited values)");
    ok(!dom.all.some((n) => /ce-grid|ce-card|ce-nav/.test(n.className)), "no Layout Navigator card grid");
    const detailsBox = dom.all.find((n) => n.className === "ce-group capsule-previews");
    ok(detailsBox.children.filter((n) => n.className === "capsule-diagram").length === 1, "Placement details: ONE diagram — the selected layout's");
    const sel = dom.all.find((n) => n.tagName === "select");
    ok(sel.children.length === 2 && sel.value === "service/1080x1920/up#2", "Current layout dropdown: one entry per page, current = page 2");
    const chip = () => dom.all.filter((n) => (n.className || "").indexOf("ce-layout-status") === 0).pop().textContent;
    ok(chip() === "Content-Aware Fill", "selected layout's one status: Content-Aware Fill (fill layout)");
    const nCalls = previewCalls;
    let settledEarly = false; open.then(() => { settledEarly = true; });
    sel.value = "service/1200x1200/up#1"; sel.fire("change");
    await new Promise((r) => realSetTimeout(r, 5));
    ok(chip() === "Subject may be cropped" && previewCalls === nCalls && !settledEarly, "choosing another layout → its status; no preview re-run, nothing applied, window stays open");
    const detLines = dom.all.filter((n) => n.className === "capsule-cell-note").map((n) => n.textContent);
    ok(detLines.some((l) => /fills 78% of the frame/.test(l)), "frame fill / scale kept in Placement details");
    const allLines = dom.all.filter((n) => (n.className || "").indexOf("ce-layout-line") === 0);
    ok(allLines.slice(-2).map((n) => n.textContent).join(" | ") === "1200x1200 up — Subject may be cropped | 1080x1920 up — Content-Aware Fill", "All layouts (collapsed): one line per page with its status");
    allLines[allLines.length - 1].fire("click");
    ok(sel.value === "service/1080x1920/up#2", "a line selects that layout (dropdown synced)");
    // invalid typed value blocks Apply
    fields[2].value = "1.5"; fields[2].fire("input");
    button("Apply to All Relevant Layouts").fire("click");
    ok(/not applied/.test(find("capsule-error").textContent), "invalid width → message, window stays open");
    fields[2].value = "0.8"; fields[2].fire("input");
    button("Reset to Capsule Detection").fire("click");
    ok(fields[0].value === "0.067434" && fields[4].value === "0.533717", "Reset to Capsule Detection → imported values again (box + focal point)");
    fields[5].value = "0.6"; fields[5].fire("input"); // typed, not confirmed
    button("Apply to Current Layout").fire("click");
    const res = await open;
    ok(res && res.action === "apply_layout" && res.layoutId === "service/1080x1920/up" && res.values.focalPoint.y === 0.6 &&
        J(res.values.boundingBox) === J(auto.boundingBox), "Apply to Current Layout → { action, layoutId, values } with the unconfirmed typed value");
    // Cancel
    const dom2 = fakeDom(); global.document = dom2.document;
    const p2 = ed.showCapsuleEditor(opts);
    await new Promise((r) => realSetTimeout(r, 20));
    const geo = dom2.all.find((n) => n.className === "ce-group");
    ok(geo && geo.style.display === "none", "Advanced Geometry (the six numbers) collapsed by default");
    const autoBox = dom2.all.find((n) => n.className === "capsule-auto-box");
    dom2.all.find((n) => n.tagName === "button" && n.textContent === "Hide reference overlays").fire("click");
    ok(autoBox.style.display === "none", "Hide reference overlays → Capsule detection box hidden (the editable box stays)");
    dom2.all.find((n) => n.tagName === "button" && n.textContent === "Cancel").fire("click");
    ok((await p2) === null, "Cancel → null (nothing saved)");
    // window: import notes + a detected full-image box → one grey line, no amber notes
    const domN = fakeDom(); global.document = domN.document;
    const fullAuto = { boundingBox: { x: 0, y: 0, width: 1, height: 0.97 }, focalPoint: { x: 0.5, y: 0.5 } };
    const pN = ed.showCapsuleEditor(Object.assign({}, opts, { auto: fullAuto, current: fullAuto,
        notes: ["the bounding box touches the photo's left / top / right edge — the subject may be cut off in the photo", "the bounding box covers (nearly) the whole photo — placement treats it like any whole-photo box (no subject shift, no red-frame placement)"] }));
    await new Promise((r) => realSetTimeout(r, 20));
    const notesN = () => domN.all.filter((n) => /ce-note/.test(n.className || "") && n.style.display !== "none" && n.textContent);
    ok(notesN().length === 1 && notesN()[0].textContent === "Full-image subject detected" && /detail-muted/.test(notesN()[0].className) && !domN.all.some((n) => /ce-note detail-warning/.test(n.className || "")),
        "editor: edge + whole-photo import notes → only ONE grey 'Full-image subject detected' line, no amber notes");
    ok(domN.all.some((n) => n.className === "picker-hint" && /^Capsule import: the bounding box touches/.test(n.textContent)), "editor: the edge note is in Photo & Capsule details");
    const fN = domN.all.filter((n) => n.className === "capsule-input");
    fN[2].value = "0.99"; fN[2].fire("change");
    ok(notesN().length === 0, "editor: the designer adjusts the box (still full image) → the line goes away (no repeated warning)");
    domN.all.find((n) => n.tagName === "button" && n.textContent === "Cancel").fire("click");
    await pN;
    const dom3 = fakeDom(); global.document = dom3.document;
    // template safety: two pages sharing a layout id + an INDD that no longer matches the template
    const dupOpts = Object.assign({}, opts, {
        layouts: [{ layoutId: "acme/1000x1000/up", page: 3, label: "1000x1000 up (page 3)" }, { layoutId: "acme/1000x1000/up", page: 4, label: "1000x1000 up (page 4)" }],
        currentLayoutId: "acme/1000x1000/up",
        preview: () => [Object.assign({}, preview()[0], { layoutId: "acme/1000x1000/up", page: 3, zone: { bounds: [100, 100, 600, 500] } }),
            Object.assign({}, preview()[0], { layoutId: "acme/1000x1000/up", page: 4, zone: { bounds: [100, 600, 600, 1000] } })],
        geometryCheck: { source: "product", mismatches: [{ page: 4, layoutId: "acme/1000x1000/up", reasons: ["its image frame differs from the current template"] }], templateNewer: true, templateName: "ACME_DataMerge.indd" } });
    const p3 = ed.showCapsuleEditor(dupOpts);
    await new Promise((r) => realSetTimeout(r, 20));
    const sel3 = dom3.all.find((n) => n.tagName === "select");
    ok(sel3.children.map((o) => o.attrs.value).join() === "acme/1000x1000/up#3,acme/1000x1000/up#4", "two pages with the same layout id → two distinct dropdown entries (page 3, page 4)");
    const tline = dom3.all.filter((n) => /ce-note/.test(n.className || "") && /template/i.test(n.textContent || ""));
    ok(tline.length === 1 && tline[0].textContent === "⚠ Layout differs from template · Regenerate recommended" && /detail-warning/.test(tline[0].className) && !dom3.all.some((n) => /ce-banner|\bbanner\b/.test(n.className || "")),
        "INDD frame ≠ template → ONE short line 'Layout differs from template · Regenerate recommended' (no banner box), not silent");
    ok(dom3.all.some((n) => n.className === "picker-hint" && /Page 4 differs from the template: its image frame differs/.test(n.textContent)), "the reason stays available in Photo & Capsule details");
    const texts3 = () => dom3.all.filter((n) => n.parent && (n.parent.className || "") === "ce-layout-text").map((n) => n.textContent).join(" | ");
    ok(/Pages 3, 4 share this layout .* changes all of them/.test(texts3()), "shared layout explained before Apply: 'Pages 3, 4 share this layout — Apply to Current Layout changes all of them'");
    const zone3 = dom3.all.find((n) => n.className === "ce-zone-box");
    const z3 = zone3.style.left + zone3.style.width;
    sel3.value = "acme/1000x1000/up#4"; sel3.fire("change");
    const chip3 = dom3.all.filter((n) => (n.className || "").indexOf("ce-layout-status") === 0).pop().textContent;
    ok(chip3 === "Layout differs" && /Layout differs from template · Regenerate recommended\./.test(texts3()) && !/Regenerate required/.test(texts3()), "page 4 (frame differs) → status 'Layout differs' · Regenerate recommended (one line)");
    ok(zone3.style.left + zone3.style.width !== z3, "each page shows ITS OWN red frame (page 3 ≠ page 4)");
    dom3.all.find((n) => n.tagName === "button" && n.textContent === "Apply to Current Layout").fire("click");
    const r3 = await p3;
    ok(r3 && r3.action === "apply_layout" && r3.layoutId === "acme/1000x1000/up", "Apply to Current Layout still returns the layout id (the existing data model)");
    const dom4 = fakeDom(); global.document = dom4.document;
    const p4 = ed.showCapsuleEditor(opts);
    await new Promise((r) => realSetTimeout(r, 20));
    dom4.all.find((n) => n.tagName === "button" && n.textContent === "Apply to All Relevant Layouts").fire("click");
    const r4 = await p4;
    ok(r4 && r4.action === "apply_all" && r4.layoutId === "", "Apply to All Relevant Layouts → apply_all, no layout id");

    // ---------- pure: layout status, red frame on the photo, details ----------
    const base = { layout: { size: "1200x1200", position: "bottom" }, kind: "zone", pageBounds: [0, 0, 1200, 1200], frameBounds: [0, 0, 1200, 1200],
        graphicBounds: [-100, -200, 1300, 1400], subjectRect: [300, 300, 900, 900], zone: { bounds: [200, 200, 1000, 1000] }, stats: { scale: 2.44 }, warnings: [], notes: [] };
    const S = (o) => ed.layoutStatus(Object.assign({}, base, o));
    ok(S({}).level === "ready" && S({}).label === "Ready", "covered, subject in the frame, no warnings → Ready");
    ok(S({ graphicBounds: [0, 0, 1000, 1200] }).label === "Extension needed", "photo doesn't cover the image frame → Extension needed");
    ok(S({ warnings: ["the photo's resolution is too low to enlarge the subject to fill the red frame — it is shown smaller"] }).level === "review", "low resolution → Needs review (never Ready)");
    ok(S({ warnings: ["no subject box — the original default placement is used"] }).level === "review", "no subject box → review");
    const WP = ["the subject box covers the whole photo, so the red subject frame is not used"];
    const wDet = ed.layoutStatus(Object.assign({}, base, { warnings: WP })), wCho = ed.layoutStatus(Object.assign({}, base, { warnings: WP }), { fullImageChosen: true });
    ok(wDet.level === "review" && wDet.label === "Red frame not used", "detected full-image box on a red-frame layout → amber 'Red frame not used' (it really prevents subject-aware placement)");
    ok(wCho.level === "info" && wCho.label === "Full-image subject", "full-image box chosen by the designer → grey 'Full-image subject' (intended), no warning");
    const edge = S({ warnings: ["the subject is bigger than the red frame here — this layout must be filled edge to edge, so the photo can't be made smaller"] });
    ok(edge.level === "info" && edge.label === "Fills edge to edge", "subject bigger than the red frame on an edge-to-edge layout → information, not an error");
    ok(S({ subjectRect: [300, -50, 900, 900], warnings: ["part of the subject is outside the red frame (the layout must be filled edge to edge)"] }).label === "Subject may be cropped", "subject really leaves the image frame → Subject may be cropped");
    ok(S({ kind: "fill", graphicBounds: null, subjectRect: null }).label === "Content-Aware Fill", "Fill layout → Content-Aware Fill");
    const both = S({ graphicBounds: [0, 0, 1000, 1200], warnings: ["the photo's resolution is too low to enlarge the subject to fill the red frame — it is shown smaller"] });
    ok(both.label === "Low resolution" && both.also.join() === "Extension needed", "low resolution + photo doesn't cover the frame → card 'Low resolution', 'Also: Extension needed' in the selected panel (found in InDesign: Dachbox)");
    ok(S({}).also.length === 0, "Ready → nothing else listed");
    ok(ed.templateMismatchText({ mismatches: [] }) === "" && ed.templateMismatchText(null) === "", "template check: matching INDD → no text");
    ok(ed.templateMismatchText({ mismatches: [{ page: 2, structural: false }] }) === "Layout differs from template · Regenerate recommended", "template check: frames differ → 'Layout differs from template · Regenerate recommended'");
    ok(ed.templateMismatchText({ mismatches: [{ page: 2 }, { page: 3, structural: true }] }) === "Template layout changed · Regenerate required" && ed.templateApplyNote({ mismatches: [{ page: 3, structural: true }] }).warn,
        "template check: a page whose layout is no longer in the template → 'Template layout changed · Regenerate required'");
    ok(ed.templateMismatchText({ mismatches: [], templateNewer: true, verified: true, unverified: [] }) === "" && ed.templateLine({ mismatches: [], templateNewer: true, verified: true }) === null,
        "template only saved later (same geometry) → no text, no line");
    const grey = { cls: "detail-muted", text: "Template not verified" }, apx = { text: "Template not verified · Preview may be approximate", warn: false };
    ok(JSON.stringify(ed.templateLine({ mismatches: [], verified: false })) === JSON.stringify(grey) && JSON.stringify(ed.templateApplyNote({ mismatches: [], verified: false })) === JSON.stringify(apx),
        "geometry couldn't be read (doesn't affect Save & Regenerate) → grey 'Template not verified', never amber, never a match");
    ok(JSON.stringify(ed.templateLine({ mismatches: [], verified: true, unverified: [{ page: 1 }] })) === JSON.stringify(grey) && ed.templateApplyNote({ mismatches: [], verified: true, unverified: [{ page: 1 }] }).warn === false,
        "a page that can't be compared → the same grey line (editor + Apply), reason in details");
    ok(ed.templateLine({ mismatches: [], verified: false, templateUnusable: true }).text === "⚠ Template not verified" && ed.templateLine({ mismatches: [], verified: false, templateUnusable: true }).cls === "detail-warning"
        && ed.templateApplyNote({ verified: false, templateUnusable: true }).warn === true, "template that can't rebuild the INDD → amber 'Template not verified'");
    ok(ed.templateLine({ mismatches: [{ page: 2 }], verified: false }).text === "⚠ Layout differs from template · Regenerate recommended", "a confirmed mismatch always wins over 'not verified'");
    // subject box notes: only what affects the result
    const box = (x, y, w, h) => ({ x, y, width: w, height: h });
    ok(ed.subjectNote(box(0, 0.2, 0.4, 0.5), box(0, 0.2, 0.4, 0.5)) === null, "box touching one photo edge → no note");
    ok(ed.subjectNote(box(0, 0, 0.6, 1), box(0, 0, 0.6, 1)) === null, "box touching three edges (not full image) → no note");
    ok(JSON.stringify(ed.subjectNote(box(0, 0, 1, 0.97), box(0, 0, 1, 0.97))) === JSON.stringify({ cls: "detail-muted", text: "Full-image subject detected" }), "detected nearly full-image box → ONE grey 'Full-image subject detected'");
    ok(ed.subjectNote(box(0, 0, 0.98, 0.98), box(0.2, 0.2, 0.5, 0.5)) === null, "box set to full image by the designer → no note");
    const cn = ed.classifyImportNotes(["the focal point lies outside the bounding box", "the bounding box touches the photo's left / top edge — the subject may be cut off in the photo",
        "the bounding box covers (nearly) the whole photo — placement treats it like any whole-photo box (no subject shift, no red-frame placement)", "something else from the import"]);
    ok(cn.top.join() === "something else from the import" && cn.details.length === 2 && cn.details.every((d) => /^Capsule import: /.test(d)), "import notes: edge / focal point → details, whole photo → its own live line, others stay (grey)");
    const z = ed.zoneOnPhoto(base);
    ok(close(z.x, 400 / 1600) && close(z.y, 300 / 1400) && close(z.width, 800 / 1600) && close(z.height, 800 / 1400), "red frame projected onto the photo through the placed photo bounds: " + J(z));
    ok(ed.zoneOnPhoto(Object.assign({}, base, { zone: null })) === null && ed.zoneOnPhoto(Object.assign({}, base, { graphicBounds: null })) === null, "no red frame / no placed photo → nothing drawn");
    ok(ed.layoutName({ size: "1080x1920", position: "up" }) === "1080×1920 Up", "card name: 1080×1920 Up");
    const det = ed.placementDetails(Object.assign({}, base, { warnings: ["w1"], notes: ["n1"] }));
    ok(det.some((l) => /scale ×2.44/.test(l)) && det.includes("⚠ w1") && det.includes("· n1"), "Placement details keep scale, warnings and notes");
    console.log(f ? `${f} FAILED` : "all passed");
    process.exit(f ? 1 : 0);
})();
