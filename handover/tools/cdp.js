// Evaluates (async) JS in the loaded plugin's panel (UXP) over the DevTools protocol.
//   node cdp.js <file.js> | node cdp.js -e "body"   (body may use await; `return` a JSON-able value)
// UXP's CDP has no awaitPromise: the code runs, stores its JSON result in a global, which is polled.
const fs = require("fs"), path = require("path");
const WebSocket = require(path.join(__dirname, "all/node_modules/ws"));
const dbg = JSON.parse(fs.readFileSync(path.join(__dirname, "debug.json"), "utf8"));
const a = process.argv.slice(2);
const body = a[0] === "-e" ? a[1] : fs.readFileSync(a[0], "utf8");
const ws = new WebSocket("ws://" + dbg[0].cdtDebugWsUrl.replace(/^ws=/, ""));
let id = 0; const pending = new Map(); let ctx = null; const logs = [];
const send = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => { const d = JSON.parse(m);
    if (d.method === "Runtime.executionContextCreated" && ctx === null) ctx = d.params.context.id;
    if (d.method === "Runtime.consoleAPICalled") logs.push(d.params.args.map((x) => x.value !== undefined ? x.value : x.description).join(" "));
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } });
const ev = async (expression) => { const r = await send("Runtime.evaluate", { expression, contextId: ctx, returnByValue: true });
    if (r.error) throw new Error(JSON.stringify(r.error)); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception || r.result.exceptionDetails.text)); return r.result.result.value; };
ws.on("open", async () => {
    try {
        await send("Runtime.enable", {});
        for (let i = 0; i < 50 && ctx === null; i++) await new Promise((r) => setTimeout(r, 100));
        const token = "r" + Date.now();
        await ev(`globalThis.__cdp = globalThis.__cdp || {}; globalThis.__cdp[${JSON.stringify(token)}] = null;
(async () => { ${body}
})().then((v) => { globalThis.__cdp[${JSON.stringify(token)}] = JSON.stringify(v === undefined ? null : v); },
  (e) => { globalThis.__cdp[${JSON.stringify(token)}] = JSON.stringify({ __error: String(e && e.stack || e) }); }); "started"`);
        const timeout = Number(process.env.CDP_TIMEOUT || 300) * 10;
        for (let i = 0; i < timeout; i++) {
            let v = null;
            try { v = await ev(`globalThis.__cdp[${JSON.stringify(token)}]`); } catch (e) { await new Promise((r) => setTimeout(r, 500)); continue; } // runtime busy: poll again
            if (v !== null && v !== undefined) { let o = v; try { o = JSON.parse(v); } catch (e) {} console.log(JSON.stringify(o, null, 1)); break; }
            if (i === timeout - 1) console.log("TIMEOUT");
            await new Promise((r) => setTimeout(r, 100));
        }
        if (logs.length && process.env.LOGS) console.log("console:\n" + logs.join("\n"));
    } catch (e) { console.log("ERROR", e.message); }
    ws.close(); process.exit(0);
});
ws.on("error", (e) => { console.error("WS ERROR", e.message); process.exit(1); });
