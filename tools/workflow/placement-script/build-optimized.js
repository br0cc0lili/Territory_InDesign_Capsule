// Builds the OPTIMISED Execute Script expression for the placement plan:
// the same program as build.js (the full, working bundle — unchanged), reduced to
// the code the plan actually reaches, then minified.
//
//   node tools/workflow/placement-script/build-optimized.js [outFile]
//   (default tools/test-output/execute-script/canvas-test/execute-script-optimized.js)
//
// How (no hand edits, no rewritten calculation):
//  1. Tree shaking per declaration. Each original module (plugin/js/*.js, the same
//     files build.js embeds) is parsed with acorn. Every module is only top-level
//     declarations + module.exports (checked), so a declaration is kept when it is
//     reachable: inside a module through identifier references; across modules
//     through every exported name that kept code accesses as a property anywhere
//     (an over-approximation — safe). The entry is placementplan.planPlacements.
//     Kept declarations are copied as verbatim source slices, in their original order.
//  2. The bundle's own input handling and output (require shim, $inputs adapter,
//     engine record with the hashes of the ORIGINAL sources) are taken verbatim
//     from build.js's script, so both bundles print identical output.
//  3. Minified with terser (safe options: no unsafe / math / comparison rewrites;
//     names mangled, property names kept, comments dropped).
// Uses acorn + terser already installed in ~/territory-app/node_modules (no new
// dependency); override with TOOLS_NODE_MODULES=/path/to/node_modules.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const REPO = path.resolve(__dirname, "../../..");
const NM = process.env.TOOLS_NODE_MODULES || path.join(require("os").homedir(), "territory-app/node_modules");
const acorn = require(path.join(NM, "acorn"));
const terser = require(path.join(NM, "terser"));
const full = require("./build.js");

const ENTRY = { module: "placementplan", names: ["planPlacements"] };
const PARSE = { ecmaVersion: "latest", sourceType: "script", allowReturnOutsideFunction: true };

// every node below `node` (generic walk over child objects)
function walk(node, visit) {
    if (!node || typeof node.type !== "string") return;
    visit(node);
    for (const k of Object.keys(node)) {
        if (k === "loc" || k === "range") continue;
        const v = node[k];
        if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === "string" && walk(c, visit));
        else if (v && typeof v.type === "string") walk(v, visit);
    }
}
function identifiersIn(node) {
    const ids = new Set(), props = new Set();
    walk(node, (n) => {
        if (n.type === "Identifier") ids.add(n.name);
        if (n.type === "MemberExpression" && !n.computed && n.property.type === "Identifier") props.add(n.property.name);
        if (n.type === "Property" && n.shorthand && n.value.type === "Identifier") ids.add(n.value.name);
    });
    return { ids, props };
}

function analyse(name, src) {
    const ast = acorn.parse(src, PARSE);
    const decls = []; // { node, names, ids, props }
    let exportsNode = null;
    for (const n of ast.body) {
        if (n.type === "FunctionDeclaration") decls.push({ node: n, names: [n.id.name] });
        else if (n.type === "VariableDeclaration") decls.push({ node: n, names: n.declarations.map((d) => d.id.name) });
        else if (n.type === "ExpressionStatement" && n.expression.type === "AssignmentExpression" &&
            src.slice(n.expression.left.start, n.expression.left.end) === "module.exports" && n.expression.right.type === "ObjectExpression") exportsNode = n;
        else throw new Error(`${name}.js: unexpected top-level statement ${n.type} — tree shaking would not be safe`);
    }
    if (!exportsNode) throw new Error(`${name}.js: no module.exports = { … }`);
    for (const d of decls) Object.assign(d, identifiersIn(d.node));
    const byName = new Map();
    decls.forEach((d) => d.names.forEach((n) => byName.set(n, d)));
    const exported = exportsNode.expression.right.properties.map((p) => {
        if (p.type !== "Property" || p.computed || !p.shorthand) throw new Error(`${name}.js: module.exports must list plain names`);
        return p.key.name;
    });
    return { name, src, decls, byName, exported, keep: new Set(), roots: new Set() };
}

function shake() {
    const mods = {};
    for (const m of full.MODULES) mods[m] = analyse(m, fs.readFileSync(path.join(REPO, "plugin/js", m + ".js"), "utf8"));
    ENTRY.names.forEach((n) => mods[ENTRY.module].roots.add(n));
    for (let changed = true; changed;) {
        changed = false;
        // closure inside each module
        for (const m of Object.values(mods)) {
            const work = [...m.roots].map((n) => m.byName.get(n)).filter(Boolean);
            while (work.length) {
                const d = work.pop();
                if (m.keep.has(d)) continue;
                m.keep.add(d);
                changed = true;
                for (const id of d.ids) { const t = m.byName.get(id); if (t && !m.keep.has(t)) work.push(t); }
            }
        }
        // exported names any kept code reaches as a property → roots of that module
        const props = new Set();
        for (const m of Object.values(mods)) for (const d of m.keep) d.props.forEach((p) => props.add(p));
        for (const m of Object.values(mods)) {
            for (const e of m.exported) if (props.has(e) && !m.roots.has(e)) { m.roots.add(e); changed = true; }
        }
    }
    return mods;
}

async function buildOptimized() {
    const mods = shake();
    const fullScript = full.build().script;
    // verbatim from the full bundle: header (sources), the shim and the $inputs adapter / output
    const header = fullScript.slice(0, fullScript.indexOf("const __modules = {};") + "const __modules = {};".length);
    const tail = fullScript.slice(fullScript.indexOf("const __cache = {};"));
    const parts = [header];
    const report = {};
    for (const m of full.MODULES) {
        const a = mods[m];
        const kept = a.decls.filter((d) => a.keep.has(d));
        const exportsKept = a.exported.filter((e) => a.roots.has(e) && a.byName.has(e) && a.keep.has(a.byName.get(e)));
        const body = kept.map((d) => a.src.slice(d.node.start, d.node.end)).join("\n") + `\nmodule.exports = { ${exportsKept.join(", ")} };`;
        parts.push(`__modules[${JSON.stringify(m)}] = function (module, exports, require) {\n${body}\n};`);
        report[m] = { declarations: `${kept.length}/${a.decls.length}`, kept: kept.flatMap((d) => d.names), removed: a.decls.filter((d) => !a.keep.has(d)).flatMap((d) => d.names), exports: exportsKept };
    }
    parts.push(tail);
    const shaken = parts.join("\n");
    const min = await terser.minify(shaken, {
        parse: { bare_returns: true },
        compress: { passes: 2, unsafe: false, unsafe_math: false, unsafe_comps: false, unsafe_arrows: false, keep_infinity: true },
        mangle: { toplevel: true },
        format: { comments: false },
    });
    if (min.error) throw min.error;
    return { shaken, script: min.code, report };
}

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

if (require.main === module) {
    (async () => {
        const out = process.argv[2] || path.join(REPO, "tools/test-output/execute-script/canvas-test/execute-script-optimized.js");
        const { shaken, script, report } = await buildOptimized();
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, script);
        fs.writeFileSync(out.replace(/\.js$/, ".unminified.js"), shaken);
        const fullScript = full.build().script;
        const b = (s) => Buffer.byteLength(s);
        console.log(`full bundle      ${b(fullScript)} bytes  sha256 ${sha(fullScript)}`);
        console.log(`tree-shaken      ${b(shaken)} bytes (readable, not for pasting)`);
        console.log(`optimised        ${b(script)} bytes  sha256 ${sha(script)}  (−${(100 - (100 * b(script)) / b(fullScript)).toFixed(1)} %)`);
        console.log(out);
        for (const [m, r] of Object.entries(report)) console.log(`  ${m.padEnd(16)} kept ${r.declarations.padStart(5)} declarations; exports ${r.exports.join(", ")}`);
    })().catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { buildOptimized, shake, sha };
