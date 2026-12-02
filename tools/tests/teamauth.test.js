// Offline regression test (Node, no network). Run: node tools/tests/run.js
// plugin/js/teamauth.js — "Sign in with Adobe" (system browser, PKCE, auth-callback pickup),
// the team api calls, and the Image Extension adapter. Fake Adobe / fake backend only.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const crypto = require("crypto");
const REPO = path.resolve(__dirname, "../..");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };

// The panel's own SHA-256 (index.js), exactly as injected in UXP (no crypto.subtle there).
const indexSrc = fs.readFileSync(REPO + "/plugin/js/index.js", "utf8");
const shaSrc = indexSrc.slice(indexSrc.indexOf("const SHA256_K"), indexSrc.indexOf("// The INDD's fingerprint now"));
const sandbox = {};
vm.runInNewContext(shaSrc + "\nthis.sha256Hex = sha256Hex;", sandbox);
const sha256Hex = sandbox.sha256Hex;

// No real network: every global fetch goes to the current fake world (Node has a real fetch).
let current = async (url) => { throw new Error("unexpected request " + url); };
const realFetchCalls = [];
globalThis.fetch = async (url, init) => { realFetchCalls.push(url); return current(url, init); };
const ta = require(REPO + "/plugin/js/teamauth.js");
const T = ta._test;
ta.configure({ sha256Hex });

(async () => {
    // ---------- PKCE + helpers ----------
    ok(sha256Hex(new Uint8Array([97, 98, 99])) === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "panel sha256Hex = FIPS 180-2 vector SHA-256(\"abc\")");
    const samples = ["dBjftJeZ4CVP-mJ92K9qzp3tVTx3fKmKl7NUwyhm5eg"].concat([1, 2, 3, 4, 5].map(() => crypto.randomBytes(32).toString("base64url")));
    ok(samples.every((v) => T.b64sha(v) === crypto.createHash("sha256").update(v).digest("base64url")), "PKCE S256 challenge = base64url(SHA-256(verifier)), same as Node crypto");
    const r1 = T.randomB64(), r2 = T.randomB64();
    ok(/^[A-Za-z0-9_-]{43}$/.test(r1) && r1 !== r2, "random values: 32 bytes base64url, different each time");
    ok(T.expiryOf(86399, 1000) === 1000 + 86399000 && T.expiryOf(86400000, 0) === 86400000 && T.expiryOf(undefined, 5) === 0, "token lifetime: seconds or milliseconds; missing → 0");

    const GOOD = { apiUrl: "https://12345-test-stage.adobeioruntime.net/api/v1/web/territory-capsule/api", callbackUrl: "https://12345-test-stage.adobeio-static.net/api/v1/web/territory-capsule/auth-callback", imsClientId: "capsule-spa", orgId: "ABCDEF0123456789@AdobeOrg" };
    ok(!!ta.validateConfig(GOOD).cfg, "team.config.json: valid config accepted");
    ok(!!ta.validateConfig(Object.assign({}, GOOD, { callbackUrl: "https://evil.example/cb" })).error, "callbackUrl on another host refused");
    const NS = "https://44531-territoryautomation-stage";
    const pair = (api, cb) => ta.validateConfig(Object.assign({}, GOOD, { apiUrl: api, callbackUrl: cb }));
    ok(!!pair(NS + ".adobeioruntime.net/api/v1/web/territory-capsule/api", NS + ".adobeio-static.net/api/v1/web/territory-capsule/auth-callback").cfg, "direct Runtime host for the api + CDN host for the callback, same namespace → accepted");
    ok(!!pair("https://99999-other-stage.adobeioruntime.net/api/v1/web/territory-capsule/api", NS + ".adobeio-static.net/x").error, "different namespaces refused");
    ok(!!pair(NS + ".adobeioruntime.net.evil.example/x", NS + ".adobeio-static.net/x").error && !!pair("https://evil.example/x", "https://evil.example/y").error, "non-App Builder hosts refused");
    ok(!!pair(NS + ".adobeioruntime.net:8443/x", NS + ".adobeio-static.net/x").error, "explicit ports refused");
    ok(!!ta.validateConfig(Object.assign({}, GOOD, { apiUrl: "http://ns.adobeio-static.net/x" })).error, "http refused");
    ok(!!ta.validateConfig(Object.assign({}, GOOD, { orgId: "nope" })).error && !!ta.validateConfig(Object.assign({}, GOOD, { imsClientId: "" })).error, "orgId / client id required");
    ok(!JSON.stringify(ta.validateConfig(Object.assign({}, GOOD, { pluginKey: "x", clientSecret: "y" })).cfg).match(/pluginKey|clientSecret/), "config keeps no keys even if present in the file");

    const shipped = JSON.parse(fs.readFileSync(REPO + "/plugin/team.config.json", "utf8"));
    const sv = ta.validateConfig(shipped);
    ok(!!sv.cfg && /^[0-9a-f]{32}$/.test(shipped.imsClientId), "shipped team.config.json is valid (public client id)");
    ok(shipped.callbackUrl === "https://44531-territoryautomation-stage.adobeio-static.net/api/v1/web/territory-capsule/auth-callback", "shipped callbackUrl = the redirect URI registered in Developer Console");
    ok(shipped.apiUrl === "https://44531-territoryautomation-stage.adobeioruntime.net/api/v1/web/territory-capsule/api", "shipped apiUrl = direct Runtime host (the CDN turns 403 into an HTML 503)");
    ok(Object.keys(shipped).sort().join(",") === "apiUrl,callbackUrl,imsClientId,orgId" && !/key|secret|token/i.test(JSON.stringify(shipped)), "shipped config holds only public values (no key, secret or token)");
    const au = new URL(T.authorizeUrl(ta.validateConfig(GOOD).cfg, "STATE", "CHAL"));
    const q = au.searchParams;
    ok(au.origin === "https://ims-na1.adobelogin.com" && au.pathname === "/ims/authorize/v2", "authorize: Adobe IMS v2");
    ok(q.get("response_type") === "code" && q.get("code_challenge") === "CHAL" && q.get("code_challenge_method") === "S256" && q.get("state") === "STATE", "authorize: code + PKCE S256 + state");
    ok(q.get("redirect_uri") === GOOD.callbackUrl && q.get("scope") === "openid,AdobeID" && !q.has("prompt"), "authorize: callback, minimal scopes, no prompt=login (existing sessions are reused)");

    // ---------- fake Adobe + backend ----------
    function world(opts) {
        const o = Object.assign({ pollsUntilDone: 2, pollResult: { status: "done", code: "AUTHCODE" }, tokenStatus: 200, whoami: { status: 200, body: { signedIn: true, enabled: true, serverReady: true } } }, opts);
        const log = { start: null, polls: [], opened: null, token: null, api: [], userinfo: 0, all: [] };
        let polls = 0;
        const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
        const fetch = async (url, init) => {
            log.all.push({ url, init });
            if (url === GOOD.callbackUrl || url === GOOD.callbackUrl.replace('.adobeio-static.net', '.adobeioruntime.net')) {
                const b = JSON.parse(init.body);
                if (b.action === "start") { log.start = b; return res(201, { ok: true }); }
                log.polls.push(b); polls++;
                return polls >= o.pollsUntilDone ? res(o.pollResult.httpStatus || 200, o.pollResult) : res(200, { status: "pending" });
            }
            if (url.startsWith("https://ims-na1.adobelogin.com/ims/token/v3")) {
                log.token = { url, init, form: new URLSearchParams(init.body) };
                return o.tokenStatus === 200 ? res(200, { access_token: "USER.TOKEN.SIG", expires_in: 86399, token_type: "bearer" }) : res(o.tokenStatus, { error: "invalid_grant" });
            }
            if (url.startsWith("https://ims-na1.adobelogin.com/ims/userinfo/v2")) { log.userinfo++; return res(200, { name: "Test Designer" }); }
            if (url === GOOD.apiUrl) {
                const b = JSON.parse(init.body);
                log.api.push({ body: b, headers: init.headers });
                if (b.action === "whoami") return res(o.whoami.status, o.whoami.body);
                return o.api ? o.api(b) : res(200, { ok: true, echo: b });
            }
            throw new Error("unexpected request " + url);
        };
        let clock = Date.now();
        const deps = { fetch, now: () => clock, sleep: async (ms) => { clock += ms; if (o.onSleep) o.onSleep(); }, openExternal: async (u) => { log.opened = u; return ""; }, readJson: async () => GOOD, reload: true };
        current = fetch;
        return { log, deps, advance: (ms) => { clock += ms; }, now: () => clock };
    }

    // ---------- sign-in: the full flow ----------
    T.reset(); ta.configure({ sha256Hex });
    let w = world();
    const events = [];
    ta.onChange((s) => events.push(s.signingIn));
    const st = await ta.signIn(w.deps);
    const opened = new URL(w.log.opened).searchParams;
    const state = opened.get("state");
    const verifier = w.log.token.form.get("code_verifier");
    const pollSecret = w.log.polls[0].pollSecret;
    ok(st.signedIn && st.validEnough && st.name === "Test Designer" && st.server.enabled && st.server.serverReady, "signed in: name + server check shown");
    for (const [v, want] of [[true, true], [false, false], [null, null], [undefined, null]]) {
        T.state.session.server = null;
        const ww = world({ whoami: { status: 200, body: { signedIn: true, enabled: v, serverReady: true } } });
        await ta.refreshAccount(ww.deps);
        if (ta.status().server.enabled !== want) ok(false, "whoami enabled " + v);
    }
    ok(true, "whoami enabled true / false / null (unverifiable) kept distinct for the account line");
    current = w.deps.fetch; // back to the main fake world
    const relayCalls = w.log.all.filter((r) => /auth-callback/.test(r.url)).map((r) => new URL(r.url).host);
    ok(relayCalls.length > 0 && relayCalls.every((h) => h === "12345-test-stage.adobeioruntime.net") && new URL(opened.get("redirect_uri")).host === "12345-test-stage.adobeio-static.net", "start/poll go to the direct Runtime host (CDN hides 403s); the browser redirect stays the registered CDN URI");
    ok(w.log.start.id === T.b64sha(state), "attempt id = sha256(state) — the callback can find this attempt from Adobe's redirect");
    ok(w.log.start.pollHash === T.b64sha(pollSecret), "attempt bound to this plugin session: pollHash = sha256(pollSecret)");
    ok(opened.get("code_challenge") === T.b64sha(verifier), "PKCE: challenge in the browser, verifier only in the token exchange");
    ok(!w.log.opened.includes(pollSecret) && !w.log.opened.includes(verifier), "pollSecret and verifier never go through the browser");
    const cbTraffic = w.log.all.filter((r) => /auth-callback/.test(r.url)).map((r) => r.init.body).join(" ");
    ok(!cbTraffic.includes(verifier) && !cbTraffic.includes("USER.TOKEN.SIG"), "auth-callback never sees the verifier or the token");
    ok(w.log.token.form.get("grant_type") === "authorization_code" && w.log.token.form.get("code") === "AUTHCODE" && !w.log.token.form.has("client_secret"), "token exchange at IMS: code + verifier, no client secret");
    ok(w.log.api[0].headers.Authorization === "Bearer USER.TOKEN.SIG" && w.log.api[0].headers["x-gw-ims-org-id"] === GOOD.orgId && w.log.api[0].body.action === "whoami", "server check (whoami) with the token + Territory org header");
    ok(events[0] === true && events[events.length - 1] === false, "panel notified: waiting → done");
    ok(!JSON.stringify(ta.status()).includes("USER.TOKEN"), "status() never contains the token");

    // ---------- team api ----------
    const r = await ta.post("capsule-detect", { storagePaths: ["a"] }, w.deps);
    ok(r.echo.action === "capsule-detect" && r.echo.input.storagePaths[0] === "a", "post(action, input) → gateway { action, input }");

    // ---------- connection objects for the existing modules ----------
    let bc = await ta.backendConfig({ maxPlansPerRun: 7, batchMode: "consistent" });
    ok(bc.config && bc.config.team && bc.config.maxPlansPerRun === 7 && bc.config.batchMode === "consistent", "backendConfig: team connection with the plugin defaults");
    ok(!/USER\.TOKEN/.test(JSON.stringify(bc.config)), "connection objects hold no token");
    ok(bc.config.baseUrl === undefined && bc.config.pluginKey === undefined, "subject / placement connection has no URL for imageextension.js to use");
    ok(bc.config.extension.baseUrl === "https://capsule-image-extension.invalid" && /^[A-Za-z0-9_-]{43}$/.test(bc.config.extension.pluginKey), "Image Extension connection: reserved .invalid address + random per-session marker");
    const manifest = JSON.parse(fs.readFileSync(REPO + "/plugin/manifest.json", "utf8"));
    ok(!manifest.requiredPermissions.network.domains.some((d) => /invalid/.test(d)), "the .invalid host is NOT in the manifest network domains (UXP refuses it if the adapter is ever missing)");

    // workflowdetect (and workflowplacement through it) use cfg.post
    const wd = require(REPO + "/plugin/js/workflowdetect.js");
    w.log.api.length = 0;
    await wd.createDeps(bc.config, () => { throw new Error("legacy fetch must not be used"); }).post("capsule-detect-status", { jobId: "J" });
    ok(w.log.api.length === 1 && w.log.api[0].body.action === "capsule-detect-status" && w.log.api[0].headers.Authorization === "Bearer USER.TOKEN.SIG", "workflowdetect.createDeps → team api with the token (no x-plugin-key)");
    T.installImageExtensionAdapter(globalThis); realFetchCalls.length = 0;
    await wd.createDeps(bc.config).post("capsule-place-status", { jobId: "P" });
    ok(realFetchCalls.length === 1 && realFetchCalls[0] === GOOD.apiUrl, "with the adapter installed, subject detection / placement calls still go straight to the team api (unaffected)");

    // The real Image Extension module through the adapter (imageextension.js unchanged)
    const ext = require(REPO + "/plugin/js/imageextension.js");
    const X = bc.config.extension;
    w.log.api.length = 0; realFetchCalls.length = 0;
    const probe = await ext.callBackend(X, "expand-status", { probe: true });
    ok(w.log.api.length === 1 && w.log.api[0].body.action === "extension-expand-status" && w.log.api[0].body.input.probe === true, "unchanged imageextension.callBackend: expand-status → gateway extension-expand-status");
    ok(w.log.api[0].headers.Authorization === "Bearer USER.TOKEN.SIG" && !("x-plugin-key" in w.log.api[0].headers), "the gateway call carries the Adobe token, never the marker");
    ok(probe && probe.ok === true, "the gateway's answer is returned to imageextension.js");
    await ext.callBackend(X, "expand-image", { planId: "EXT_00000000" });
    await ext.callBackend(X, "get-upload-url", { planId: "EXT_00000000", contentType: "image/png" });
    ok(w.log.api.map((c) => c.body.action).join(",") === "extension-expand-status,extension-expand-image,get-upload-url", "exactly three routes: get-upload-url, expand-image → extension-expand-image, expand-status → extension-expand-status");
    ok(!realFetchCalls.some((u) => /invalid/.test(u)), "no request to the .invalid host ever reaches the real fetch");
    const refused = async (url, init) => { const n = w.log.api.length; const res = await globalThis.fetch(url, init); return res.status === 400 && w.log.api.length === n && !realFetchCalls.some((u) => /invalid/.test(u)); };
    const okInit = { method: "POST", headers: { "x-plugin-key": X.pluginKey }, body: "{}" };
    ok(await refused(X.baseUrl + "/expand-image", { method: "POST", headers: { "x-plugin-key": "guess" }, body: "{}" }), "refused locally: wrong marker");
    ok(await refused(X.baseUrl + "/capsule-place", okInit) && await refused(X.baseUrl + "/constructor", okInit) && await refused(X.baseUrl + "/expand-image/../capsule-place", okInit), "refused locally: any route not in the table (no misrouting)");
    ok(await refused(X.baseUrl + "/expand-image?x=1", okInit) && await refused("HTTPS://CAPSULE-IMAGE-EXTENSION.INVALID/expand-image", okInit), "refused locally: variants of the URL (exact match only), still never sent to the network");
    ok(await refused(X.baseUrl + "/expand-image", { method: "GET", headers: { "x-plugin-key": X.pluginKey } }), "refused locally: not POST");
    ok(await refused(X.baseUrl + "/expand-image", { method: "POST", headers: { "x-plugin-key": X.pluginKey }, body: "[1]" }), "refused locally: body must be a JSON object");
    await globalThis.fetch("https://example.org/other", {}).catch(() => {});
    await globalThis.fetch("https://capsule-image-extension.invalid.example.org/x", {}).catch(() => {});
    ok(realFetchCalls.includes("https://example.org/other") && realFetchCalls.includes("https://capsule-image-extension.invalid.example.org/x"), "every other host passes through untouched (lookalike hosts are not the adapter's)");
    const before = globalThis.fetch;
    T.installImageExtensionAdapter(globalThis); await ta.backendConfig({});
    ok(globalThis.fetch === before, "installed once (no stacking on repeated use)");

    // errors through the adapter keep the earlier message format
    world({ api: () => ({ ok: false, status: 403, json: async () => ({ error: "Forbidden" }) }) });
    let msg = "";
    try { await ext.callBackend(X, "expand-image", {}); } catch (e) { msg = e.message; }
    ok(/^expand-image: This Adobe account is not enabled for Poster Batch Capsule/.test(msg), "403 → clear permission message");
    ok(ta.status().state === "unauthorised" && !ta.status().signedIn, "403 → session ended, state unauthorised (no further calls with that token)");
    const w503 = world({ api: () => ({ ok: false, status: 503, json: async () => ({ error: "Poster Batch Capsule is paused by the administrator — nothing was started." }) }) });
    await ta.signIn(w503.deps);
    try { await ext.callBackend(X, "expand-image", {}); } catch (e) { msg = e.message; }
    ok(/paused by the administrator/.test(msg), "503 → the server's pause message");
    world({ api: () => ({ ok: false, status: 401, json: async () => ({ error: "x" }) }) });
    try { await ext.callBackend(X, "expand-image", {}); } catch (e) { msg = e.message; }
    ok(/sign in again/.test(msg) && !ta.status().signedIn, "401 → signed out, asked to sign in again");
    const apiCalls = () => realFetchCalls.filter((u) => u === GOOD.apiUrl).length;
    const n0 = apiCalls();
    try { await ext.callBackend(X, "expand-image", {}); } catch (e) { msg = e.message; }
    ok(/Not signed in/.test(msg) && apiCalls() === n0, "signed out → the adapter refuses before any gateway call (no request sent)");
    let wdErr = null;
    try { await wd.createDeps(X).post("capsule-detect", {}); } catch (e) { wdErr = e; }
    ok(apiCalls() === n0, "signed out → subject detection / placement send nothing either");

    // not signed in / expiring soon → nothing is sent
    bc = await ta.backendConfig({});
    ok(!bc.config && /Not signed in/.test(bc.reason), "not signed in → no connection, clear reason (preflight stops before any call)");
    let threw = null;
    try { await ta.post("expand-image", {}, w.deps); } catch (e) { threw = e; }
    ok(threw && threw.signIn && threw.status === 401, "post without sign-in throws before any request");
    w = world();
    await ta.signIn(w.deps);
    T.state.session.expiresAt = Date.now() + 30 * 60 * 1000;
    bc = await ta.backendConfig({});
    ok(!bc.config && /expires soon/.test(bc.reason), "< 2 h left → asked to sign in again before a batch");

    // ---------- sign-in failure paths ----------
    async function attempt(opts, during) {
        T.reset(); ta.configure({ sha256Hex });
        const x = world(Object.assign({ pollsUntilDone: 999 }, opts));
        if (during) x.deps.sleep = async (ms) => { x.advance(ms); during(); };
        let err = null;
        try { await ta.signIn(x.deps); } catch (e) { err = e; }
        return { err, x };
    }
    let a = await attempt({}, () => ta.cancelSignIn());
    ok(a.err && a.err.cancelled && !ta.status().signedIn && !ta.status().signingIn && !a.x.log.token, "Cancel while the browser is open → no token, panel idle, no error message");
    a = await attempt({ pollsUntilDone: 1, pollResult: { status: "error", error: "access_denied" } });
    ok(a.err && /cancelled in the browser/.test(ta.status().message) && !a.x.log.token, "cancelled at Adobe → clear message, no token exchange");
    a = await attempt({ pollsUntilDone: 1, pollResult: { httpStatus: 404, status: "expired" } });
    ok(a.err && /expired/.test(a.err.message), "attempt expired on the server → try again");
    a = await attempt({});
    ok(a.err && /10 minutes/.test(a.err.message) && a.x.log.polls.length <= 301, "no browser answer → stops after 10 minutes (one poll every 2 s)");
    a = await attempt({ pollsUntilDone: 1, tokenStatus: 400 });
    ok(a.err && /did not issue/.test(a.err.message) && !ta.status().signedIn, "code rejected by IMS → not signed in");
    T.reset(); ta.configure({ sha256Hex });
    const slow = world({ pollsUntilDone: 3 });
    const p1 = ta.signIn(slow.deps);
    let second = null;
    try { await ta.signIn(slow.deps); } catch (e) { second = e; }
    await p1;
    ok(second && /already waiting/.test(second.message), "a second sign-in while one is waiting is refused");
    T.reset();
    ok((await ta.loadConfig({ readJson: async () => { throw new Error("not found"); }, reload: true })) === null, "no team.config.json → null (earlier backend.config.json connection stays in use)");

    console.log(f ? `${f} FAIL` : "all passed");
})().catch((e) => { console.log("FAIL harness error: " + (e && e.stack || e)); console.log("1 FAIL"); });

