// Loads / debugs / unloads the disposable test copy through the running UXP Developer Tools service.
//   node udt.js load <manifest>   → prints { session, debug: [{ cdtDebugWsUrl }] }, writes session.json
//   node udt.js unload
const fs = require("fs"), path = require("path");
const ALL = path.join(__dirname, "all/node_modules");
const { UDTApplication } = require(ALL + "/@adobe/uxp-devtools-core");
const PluginSession = require(ALL + "/@adobe/uxp-devtools-core/src/core/client/plugin/PluginSession");
UDTApplication.createInstance({ servicePort: 14001 });
const client = UDTApplication.instance().client;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
    const [cmd, manifest] = process.argv.slice(2);
    await client._pluginMgr.connectToService(14001);
    await sleep(1500);
    console.log("connected apps:", JSON.stringify(client.connectedApps()));
    if (cmd === "load") {
        const session = await client.loadPlugin({ manifest, apps: [] });
        fs.writeFileSync(path.join(__dirname, "session.json"), JSON.stringify({ sessions: session.sessions, info: session.pluginInfo || session._pluginInfo }));
        const debug = await client.debugPlugin(session, {});
        fs.writeFileSync(path.join(__dirname, "debug.json"), JSON.stringify(debug, null, 1));
        console.log(JSON.stringify({ sessions: session.sessions, debug }, null, 1));
    } else if (cmd === "debug" || cmd === "unload" || cmd === "reload") {
        const s = JSON.parse(fs.readFileSync(path.join(__dirname, "session.json"), "utf8"));
        const session = new PluginSession(s.sessions, s.info);
        if (cmd === "debug") { const debug = await client.debugPlugin(session, {}); fs.writeFileSync(path.join(__dirname, "debug.json"), JSON.stringify(debug, null, 1)); console.log(JSON.stringify(debug)); }
        if (cmd === "reload") console.log(JSON.stringify(await client.reloadPlugin(session, {})));
        if (cmd === "unload") console.log(JSON.stringify(await client.unloadPlugin(session, {})));
    }
    client._pluginMgr.disconnect();
    process.exit(0);
})().catch((e) => { console.error("ERROR", e && (e.stack || e.message) || e); process.exit(1); });
