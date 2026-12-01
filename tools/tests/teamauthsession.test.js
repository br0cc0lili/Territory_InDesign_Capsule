// Offline regression test (Node, no network). Run: node tools/tests/run.js
// plugin/js/teamauth.js — automatic sign-in: state machine, session restore from UXP Secure
// Storage (fake), server re-validation (fake gateway), expiry, sign-out, account switching.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const REPO = path.resolve(__dirname, "../..");
let f = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) f++; };

const indexSrc = fs.readFileSync(REPO + "/plugin/js/index.js", "utf8");
const sb = {};
vm.runInNewContext(indexSrc.slice(indexSrc.indexOf("const SHA256_K"), indexSrc.indexOf("// The INDD's fingerprint now")) + "\nthis.sha256Hex = sha256Hex;", sb);
const sha256Hex = sb.sha256Hex;
const hexOf = (s) => sha256Hex(new Uint8Array([...Buffer.from(s, "latin1")]));

let current = async (url) => { throw new Error("unexpected request " + url); };
const netCalls = [];
globalThis.fetch = async (url, init) => { netCalls.push(String(url)); return current(url, init); };
const ta = require(REPO + "/plugin/js/teamauth.js");
const T = ta._test;

const CFG = { apiUrl: "https://12345-test-stage.adobeioruntime.net/api/v1/web/territory-capsule/api", callbackUrl: "https://12345-test-stage.adobeio-static.net/api/v1/web/territory-capsule/auth-callback", imsClientId: "capsulespa0123456789abcdef0123456", orgId: "ABCDEF0123456789@AdobeOrg" };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (user, over) => `${b64({ alg: "RS256" })}.${b64(Object.assign({ type: "access_token", client_id: CFG.imsClientId, user_id: user, created_at: String(Date.now() - 60000), expires_in: "86400000" }, over || {}))}.c2ln`;

function fakeStore(opts) {
    const o = opts || {};
    const m = new Map();
    const log = { set: 0, get: 0, remove: 0 };
    return {
        m, log,
        async getItem(k) { log.get++; if (o.throwGet) throw new Error("keychain"); if (!m.has(k)) return null; const v = m.get(k); return typeof v === "string" ? new Uint8Array([...Buffer.from(v, "latin1")]) : v; },
        async setItem(k, v) { log.set++; if (o.throwSet) throw new Error("keychain"); m.set(k, v); },
        async removeItem(k) { log.remove++; m.delete(k); },
    };
}
const KEY = ta.TEAM_AUTH.sessionKey;

// fake Adobe + gateway. user: who signs in next. whoami: function(tokenUser) → { status, body } | "offline" | "html"
function world(opts) {
    const o = Object.assign({ user: "USERA@AdobeID", whoami: (u) => ({ status: 200, body: { signedIn: true, user: hexOf(u).slice(0, 8), enabled: true, serverReady: true } }) }, opts);
    const log = { whoami: 0, token: 0, opened: [], revoke: [], userinfo: 0 };
    const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === "html") throw new Error("not json"); return body; } });
    const userOf = (h) => { const t = String((h && h.Authorization) || "").replace(/^Bearer /, ""); const c = T.claimsOf(t); return c ? c.user_id : ""; };
    let polls = 0, wrong = 0;
    log.confirms = [];
    const fetch = async (url, init) => {
        if (url === CFG.callbackUrl || url === CFG.callbackUrl.replace('.adobeio-static.net', '.adobeioruntime.net')) {
            const b = JSON.parse(init.body); if (b.action === "start") return res(201, { ok: true }); polls++;
            if (!o.confirmCode) return res(200, polls >= 1 ? { status: "done", code: "CODE" } : { status: "pending" });
            if (b.confirm === undefined) return res(200, { status: "confirm", tries: 3 });
            log.confirms.push(b.confirm);
            if (!/^[0-9]{6}$/.test(b.confirm)) return res(400, { error: "6 digits" });
            if (b.confirm === o.confirmCode) return res(200, { status: "done", code: "CODE" });
            wrong++; return wrong >= 3 ? res(403, { status: "locked", error: "too many" }) : res(403, { status: "wrong-code", tries: 3 - wrong });
        }
        if (url.startsWith("https://ims-na1.adobelogin.com/ims/token/v3")) { log.token++; return res(200, { access_token: jwt(o.user), expires_in: 86399 }); }
        if (url.startsWith("https://ims-na1.adobelogin.com/ims/userinfo/v2")) { log.userinfo++; return res(200, { name: "Designer " + userOf(init.headers).slice(0, 5) }); }
        if (url === "https://ims-na1.adobelogin.com/ims/revoke") { log.revoke.push(new URLSearchParams(init.body)); if (o.revokeFails) throw new Error("offline"); return res(200, {}); }
        if (url === CFG.apiUrl) {
            const b = JSON.parse(init.body);
            if (b.action === "whoami") {
                log.whoami++;
                const w = o.whoami(userOf(init.headers));
                if (w === "offline") throw new Error("network down");
                return res(w.status, w.body);
            }
            return res(200, { ok: true });
        }
        throw new Error("unexpected " + url);
    };
    current = fetch;
    const deps = (store) => ({ fetch, sleep: async () => {}, openExternal: async (u) => { log.opened.push(u); return ""; }, readJson: async () => CFG, reload: true, secureStorage: store });
    return { log, deps, o };
}
const states = [];
function fresh() { T.reset(); ta.configure({ sha256Hex }); states.length = 0; ta.onChange((s) => states.push(s.state)); }
const view = () => ta.accountView(ta.status(), () => "HH:MM");

(async () => {
    // ---------- first use ----------
    fresh();
    let store = fakeStore(); let w = world();
    netCalls.length = 0;
    let st = await ta.start(w.deps(store));
    ok(st.state === "interaction-required" && netCalls.length === 0 && w.log.opened.length === 0, "first use: no cached session → interaction-required, no network, no browser");
    ok(view().button === "Sign in with Adobe" && view().text === "Not connected", "first use: shows 'Sign in with Adobe'");
    st = await ta.signIn(w.deps(store));
    ok(st.state === "authenticated" && w.log.opened.length === 1 && !new URL(w.log.opened[0]).searchParams.has("prompt"), "sign-in → authenticated (no prompt=login: an existing browser session is reused)");
    const rec = JSON.parse(store.m.get(KEY));
    ok(Object.keys(rec).sort().join(",") === "apiHost,clientId,expiresAt,orgId,savedAt,token,userKey,v" && rec.v === 1 && rec.clientId === CFG.imsClientId && rec.orgId === CFG.orgId && rec.apiHost === "12345-test-stage.adobeioruntime.net", "secure cache record: bound to client id, org and gateway host");
    ok(!/Designer|USERA|name|email/i.test(JSON.stringify(Object.assign({}, rec, { token: "", userKey: "" }))) && /^[\x20-\x7e]+$/.test(store.m.get(KEY)), "secure cache holds no name / e-mail / user id in clear and is plain ASCII");
    ok(rec.userKey === hexOf("USERA@AdobeID") && st.persistent === true, "cache bound to the token's own user (sha256 of user_id)");
    ok(view().text === "Territory · Connected" && view().button === "Sign out" && /Signed in as Designer/.test(view().title), "authenticated: small 'Territory · Connected' + Sign out, name in the tooltip");
    ok(!JSON.stringify([ta.status(), view()]).includes(rec.token), "status() / account line never contain the token");

    // ---------- restart (new JS context, same Secure Storage) ----------
    fresh(); w = world();
    netCalls.length = 0;
    st = await ta.start(w.deps(store));
    ok(st.state === "authenticated" && w.log.opened.length === 0 && w.log.token === 0 && w.log.whoami === 1, "InDesign restart: session restored + re-validated on the server, no browser, no sign-in");
    ok(states.join(">").startsWith("restoring-session>silent-authentication") && states[states.length - 1] === "authenticated", "states: restoring-session → silent-authentication → authenticated");
    // panel closed + reopened soon → no extra server call; later → re-check
    await ta.start(w.deps(store));
    ok(w.log.whoami === 1, "panel reopened within 10 min: no extra server check");
    T.state.validatedAt = Date.now() - ta.TEAM_AUTH.revalidateMs - 1;
    await ta.start(w.deps(store));
    ok(w.log.whoami === 2 && ta.status().state === "authenticated", "panel reopened later: re-checked with the server");
    // concurrent starts → one check
    fresh(); w = world();
    await Promise.all([ta.start(w.deps(store)), ta.start(w.deps(store)), ta.start(w.deps(store))]);
    ok(w.log.whoami === 1, "concurrent start() calls → one restore, one server check");

    // ---------- cached session that must not be used ----------
    async function restoreWith(mutate, whoami) {
        fresh(); const s2 = fakeStore(); const ww = world(whoami ? { whoami } : {});
        const r = Object.assign({}, rec); mutate(r, s2);
        if (!s2.m.has(KEY)) s2.m.set(KEY, typeof r === "string" ? r : JSON.stringify(r));
        netCalls.length = 0;
        const out = await ta.start(ww.deps(s2));
        return { st: out, s2, ww };
    }
    let x = await restoreWith((r) => { r.token = jwt("USERA@AdobeID", { created_at: String(Date.now() - 86400000 + 60000) }); r.userKey = hexOf("USERA@AdobeID"); });
    ok(x.st.state === "interaction-required" && !x.s2.m.has(KEY) && netCalls.length === 0 && /expired/.test(x.st.message), "expired cached session (< 5 min left) → deleted, 'expired', no network");
    ok(ta.accountView(x.st).button === "Reconnect", "expired → 'Reconnect' (one click; the browser session is reused)");
    const corrupt = {
        "not JSON": (r, s) => s.m.set(KEY, "{not json"),
        "non-ASCII bytes": (r, s) => s.m.set(KEY, new Uint8Array([123, 200, 125])),
        "unknown version": (r) => { r.v = 2; },
        "token not a JWT": (r) => { r.token = "x".repeat(40); },
        "other client id (config)": (r) => { r.clientId = "someotherapp"; },
        "other org": (r) => { r.orgId = "OTHER0000000000@AdobeOrg"; },
        "other gateway host": (r) => { r.apiHost = "99999-other.adobeioruntime.net"; },
        "token issued to another app": (r) => { r.token = jwt("USERA@AdobeID", { client_id: "aio-cli-console-auth" }); },
        "token of another user than recorded": (r) => { r.token = jwt("USERB@AdobeID"); },
        "id token instead of access token": (r) => { r.token = jwt("USERA@AdobeID", { type: "id_token" }); },
    };
    for (const [label, mut] of Object.entries(corrupt)) {
        x = await restoreWith(mut);
        ok(x.st.state === "interaction-required" && !x.s2.m.has(KEY) && netCalls.length === 0 && x.ww.log.opened.length === 0, `cached session rejected and deleted (${label}) — no network, no browser`);
    }

    // ---------- server says no ----------
    x = await restoreWith(() => {}, () => ({ status: 401, body: { error: "token expired" } }));
    ok(x.st.state === "interaction-required" && !x.s2.m.has(KEY) && /revoked/.test(x.st.message) && ta.accountView(x.st).button === "Reconnect", "revoked / server-expired token (401) → deleted, Reconnect");
    x = await restoreWith(() => {}, () => ({ status: 403, body: { error: "Wrong Adobe organisation" } }));
    ok(x.st.state === "unauthorised" && !x.s2.m.has(KEY) && ta.accountView(x.st).button === "Use another account", "403 → unauthorised, deleted, 'Use another account'");
    x = await restoreWith(() => {}, (u) => ({ status: 200, body: { signedIn: true, user: hexOf("SOMEONEELSE").slice(0, 8), enabled: true, serverReady: true } }));
    ok(x.st.state === "interaction-required" && !x.s2.m.has(KEY) && /another account/.test(x.st.message), "server identity ≠ cached identity → deleted, sign in again (no cross-account reuse)");
    const bcU = await (async () => { const r = await restoreWith(() => {}, () => ({ status: 403, body: { error: "x" } })); return ta.backendConfig({}); })();
    ok(!bcU.config && /not enabled/.test(bcU.reason), "unauthorised → no paid feature can start (backendConfig refuses)");

    // fresh sign-in but the account lacks access (Adobe validator answers 401) → unauthorised, not a loop
    fresh(); store = fakeStore(); w = world({ whoami: () => ({ status: 401, body: { error: "request is invalid: [ERR1202] User does not belong to the org" } }) });
    st = await ta.signIn(w.deps(store));
    ok(st.state === "unauthorised" && !store.m.has(KEY) && !st.signedIn, "fresh sign-in rejected by Adobe's validator → unauthorised, nothing cached");

    // ---------- gateway unreachable ----------
    x = await restoreWith(() => {}, () => "offline");
    ok(x.st.state === "error" && x.s2.m.has(KEY) && ta.accountView(x.st).button === "Retry", "gateway offline → error + Retry; cached session kept (not deleted)");
    const bcE = await ta.backendConfig({});
    ok(!bcE.config && /Nothing was started/.test(bcE.reason), "offline → features stay disabled");
    x.ww.o.whoami = (u) => ({ status: 200, body: { signedIn: true, user: hexOf(u).slice(0, 8), enabled: true, serverReady: true } });
    await ta.refreshAccount(x.ww.deps(x.s2));
    ok(ta.status().state === "authenticated" && !!(await ta.backendConfig({})).config, "Retry when the gateway is back → authenticated, features enabled");
    x = await restoreWith(() => {}, () => ({ status: 502, body: "html" }));
    ok(x.st.state === "error" && /HTTP 502/.test(x.st.message) && x.s2.m.has(KEY), "gateway error page (502) → error, cache kept");
    x = await restoreWith(() => {}, (u) => ({ status: 200, body: { signedIn: true, user: hexOf(u).slice(0, 8), enabled: true, serverReady: false } }));
    ok(x.st.state === "error" && /not ready/.test(x.st.message), "server credential not ready → error, features off");
    x = await restoreWith(() => {}, (u) => ({ status: 200, body: { signedIn: true, user: hexOf(u).slice(0, 8), enabled: false, serverReady: true } }));
    ok(x.st.state === "authenticated" && ta.accountView(x.st).text === "Territory · Paused by the administrator", "kill switch off → connected but shown as paused");

    // ---------- Secure Storage missing / failing ----------
    fresh(); w = world();
    st = await ta.signIn(w.deps(null));
    ok(st.state === "authenticated" && st.persistent === false, "no Secure Storage → memory-only session, sign-in still works");
    fresh(); st = await ta.start(w.deps(null));
    ok(st.state === "interaction-required", "no Secure Storage → after restart sign-in is needed again");
    fresh(); w = world(); const bad = fakeStore({ throwSet: true, throwGet: true });
    st = await ta.start(w.deps(bad));
    ok(st.state === "interaction-required" && st.persistent === false, "Secure Storage read fails → no crash, sign-in needed");
    st = await ta.signIn(w.deps(bad));
    ok(st.state === "authenticated" && st.persistent === false, "Secure Storage write fails → still signed in (memory only)");

    // ---------- sign-out, other accounts ----------
    fresh(); store = fakeStore(); w = world();
    await ta.signIn(w.deps(store));
    const tokA = JSON.parse(store.m.get(KEY)).token;
    st = await ta.signOut(w.deps(store));
    const rv = w.log.revoke[0];
    ok(st.state === "interaction-required" && !st.signedIn && !store.m.has(KEY), "sign-out: memory + Secure Storage cleared");
    ok(rv && rv.get("token") === tokA && rv.get("client_id") === CFG.imsClientId, "sign-out: token revocation requested at Adobe IMS");
    ok(view().button === "Sign in with Adobe", "after sign-out: 'Sign in with Adobe'");
    fresh(); w = world({ revokeFails: true }); await ta.signIn(w.deps(store));
    st = await ta.signOut(w.deps(store));
    ok(st.state === "interaction-required" && !store.m.has(KEY), "sign-out still completes when revocation fails (offline)");

    fresh(); store = fakeStore(); w = world({ user: "USERA@AdobeID" });
    await ta.signIn(w.deps(store));
    w.o.user = "USERB@AdobeID";
    st = await ta.signIn(w.deps(store), { switchAccount: true });
    ok(new URL(w.log.opened[1]).searchParams.get("prompt") === "login", "'Use another account' → prompt=login (choose the account)");
    ok(st.state === "authenticated" && JSON.parse(store.m.get(KEY)).userKey === hexOf("USERB@AdobeID"), "second account replaces the first in memory and Secure Storage");
    fresh(); w = world();
    st = await ta.start(w.deps(store));
    ok(st.state === "authenticated" && /USERB/.test(view().title), "restart restores the account that signed in last (B)");

    // ---------- a running session that becomes invalid ----------
    w.o.whoami = () => ({ status: 401, body: {} });
    current = async (url, init) => (url === CFG.apiUrl && JSON.parse(init.body).action !== "whoami" ? { ok: false, status: 401, json: async () => ({ error: "x" }) } : w.deps(store).fetch(url, init));
    let err = null;
    try { await ta.post("capsule-detect-status", { jobId: "J" }); } catch (e) { err = e; }
    ok(err && err.signIn && ta.status().state === "interaction-required" && !store.m.has(KEY), "401 during work → session + cache cleared, Reconnect");

    // ---------- expiry timer ----------
    fresh(); store = fakeStore(); w = world();
    let timerFn = null, timerAt = 0;
    const d = Object.assign(w.deps(store), { setTimeout: (fn, ms) => { timerFn = fn; timerAt = ms; return 1; } });
    await ta.signIn(d);
    ok(typeof timerFn === "function" && timerAt > 0 && timerAt <= 86400000, "expiry timer scheduled for the 2 h warning / expiry");
    T.state.session.expiresAt = Date.now() - 1;
    timerFn();
    await new Promise((r) => setTimeout(r, 10));
    ok(ta.status().state === "interaction-required" && !store.m.has(KEY) && ta.accountView(ta.status()).button === "Reconnect", "at expiry: session dropped, cache deleted, Reconnect shown (no browser opened)");
    ok(w.log.opened.length === 1, "the only browser opening in the whole run was the user's own sign-in");

    // ---------- account line for every state ----------
    const v = (o) => ta.accountView(Object.assign({ configured: true, signingIn: false, validEnough: true, expiresAt: Date.now() + 9e6, server: { enabled: true, serverReady: true }, message: "" }, o), () => "HH:MM");
    ok(["initializing", "restoring-session", "silent-authentication"].every((s) => v({ state: s }).text === "Checking Adobe session…" && v({ state: s }).button === null), "checking states: 'Checking Adobe session…', no button");
    ok(v({ state: "authenticated", validEnough: false }).button === "Reconnect" && /expires HH:MM/.test(v({ state: "authenticated", validEnough: false }).text), "< 2 h left: 'Connected · expires …' + Reconnect");
    ok(v({ state: "interaction-required", signingIn: true }).button === "Cancel", "browser open: Cancel");
    ok(v({ configured: false, state: "error", message: "team.config.json is not valid JSON" }).button === null, "broken config: message, no button");

    // ---------- confirmation code (browser → plugin), attacker-initiated sign-in fix ----------
    fresh(); store = fakeStore(); w = world({ confirmCode: "482913" });
    let seen = null;
    st = await ta.signIn(Object.assign(w.deps(store), { getConfirmCode: async () => { seen = ta.status(); return "482 913"; } }));
    ok(seen && seen.needsCode && ta.accountView(seen).input === true && ta.accountView(seen).button === "Confirm" && ta.accountView(seen).cancel === true, "after Adobe sign-in the panel asks for the 6-digit code from the browser (input + Confirm + Cancel)");
    ok(st.state === "authenticated" && w.log.confirms.join() === "482913" && w.log.token === 1, "the typed code (spaces removed) is sent once; the Adobe code is released and exchanged");
    fresh(); store = fakeStore(); w = world({ confirmCode: "482913" });
    const answers = ["000000", "482913"]; const errs = [];
    st = await ta.signIn(Object.assign(w.deps(store), { getConfirmCode: async (err) => { errs.push(err); return answers.shift(); } }));
    ok(st.state === "authenticated" && /Wrong code — 2 tries left/.test(errs[1] || ""), "a mistyped code shows 'Wrong code — 2 tries left', the right one then signs in");
    fresh(); store = fakeStore(); w = world({ confirmCode: "482913" });
    let lockErr = null;
    try { await ta.signIn(Object.assign(w.deps(store), { getConfirmCode: async () => "111111" })); } catch (e) { lockErr = e; }
    ok(lockErr && /too many wrong confirmation codes/.test(lockErr.message) && !ta.status().signedIn && w.log.token === 0 && !store.m.has(KEY), "three wrong codes → sign-in stopped, no token exchanged, nothing cached");
    fresh(); store = fakeStore(); w = world({ confirmCode: "482913" });
    const pend = ta.signIn(Object.assign(w.deps(store), { getConfirmCode: async () => { ok(ta.submitCode("12a456") === false && /6 digits/.test(ta.status().codeError), "submitCode rejects anything but 6 digits locally"); ta.cancelSignIn(); return null; } }));
    let cancelErr = null; try { await pend; } catch (e) { cancelErr = e; }
    ok(cancelErr && cancelErr.cancelled && w.log.token === 0 && ta.status().state === "interaction-required", "Cancel while the code is asked → nothing exchanged, back to 'Sign in'");
    ok(ta.submitCode("482913") === false, "submitCode does nothing when no sign-in is waiting for a code");

    // ---------- access list (backend auth/allowlist-gateway) ----------
    x = await restoreWith(() => {}, () => ({ status: 403, body: { error: "not on the list", notAllowed: true, userId: "AAAA1111BBBB2222CCCC3333@AdobeID" } }));
    ok(x.st.state === "unauthorised" && /access list/.test(x.st.message) && x.st.message.includes("AAAA1111BBBB2222CCCC3333@AdobeID") && !x.s2.m.has(KEY), "not on the access list → unauthorised, Capsule ID shown for the admin, cache deleted");
    x = await restoreWith(() => {}, () => ({ status: 403, body: { error: "x", notAllowed: true, userId: "<b>evil</b>" } }));
    ok(x.st.state === "unauthorised" && !/evil/.test(x.st.message), "a malformed id in the server answer is never displayed");
    ok(ta.accountView(x.st).button === "Use another account", "unauthorised: 'Use another account' (prompt=login)");

    // ---------- index.js wiring (the real sign-in block of the panel, stub elements) ----------
    {
        const a = indexSrc.indexOf("// ---------- Team sign-in (teamauth.js) ----------"), b = indexSrc.indexOf("async function init() {", a);
        const cls = () => { const set = new Set(["team-auth-hidden"]); return { set, add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c), toggle: (c, on) => (on ? set.add(c) : set.delete(c)) }; };
        let clickFn = null;
        let cancelFn = null, keyFn = null;
        const el = { teamAuthBox: { classList: cls() }, teamAuthText: { textContent: "", title: "", classList: cls() }, btnTeamAuth: { textContent: "", disabled: false, classList: cls(), addEventListener: (ev, fn) => { clickFn = fn; } },
            teamAuthCode: { value: "", classList: cls(), focus: () => {}, addEventListener: (ev, fn) => { keyFn = fn; } }, btnTeamAuthCancel: { classList: cls(), addEventListener: (ev, fn) => { cancelFn = fn; } } };
        const calls = [];
        let startResolve = null;
        const fakeTA = Object.assign({}, ta, {
            configure: () => calls.push("configure"), loadConfig: async () => ({ cfg: CFG }), onChange: (fn) => { calls.push("onChange"); },
            status: () => ({ configured: true, state: "initializing", signingIn: false, message: "" }),
            start: () => { calls.push("start"); return new Promise((r) => { startResolve = r; }); },
            signIn: async (d, o) => { calls.push(o && o.switchAccount ? "switchAccount" : "signIn"); }, signOut: async () => calls.push("signOut"),
            cancelSignIn: () => calls.push("cancel"), refreshAccount: async () => calls.push("retry"), submitCode: (v) => { calls.push("submit:" + v); return true; },
        });
        const ctx = { el, teamAuth: fakeTA, sha256Hex, Promise, console };
        vm.runInNewContext(indexSrc.slice(a, b) + "\nthis.initTeamAuth = initTeamAuth; this.renderTeamAuth = renderTeamAuth;", ctx);
        const done = await Promise.race([ctx.initTeamAuth().then(() => "returned"), new Promise((r) => setTimeout(() => r("blocked"), 200))]);
        ok(done === "returned" && calls.includes("start") && !el.teamAuthBox.classList.contains("team-auth-hidden"), "panel start-up: account line shown, session check started in the background (start-up never waits for the network)");
        ok(el.teamAuthText.textContent === "Checking Adobe session…" && el.btnTeamAuth.classList.contains("team-auth-hidden"), "while checking: 'Checking Adobe session…', no button");
        const press = async (stateObj) => { ctx.renderTeamAuth(Object.assign({ configured: true, signingIn: false, validEnough: true, expiresAt: Date.now() + 9e6, server: { enabled: true, serverReady: true }, message: "" }, stateObj)); const text = el.teamAuthText.textContent; calls.length = 0; await clickFn(); return { label: el.btnTeamAuth.textContent, did: calls.join(","), text }; };
        const r1 = await press({ state: "interaction-required" });
        const r2 = await press({ state: "authenticated" });
        const r3 = await press({ state: "unauthorised", message: "x" });
        const r4 = await press({ state: "error", message: "x" });
        const r5 = await press({ state: "interaction-required", signingIn: true });
        const r6 = await press({ state: "authenticated", validEnough: false });
        const r7 = await press({ state: "interaction-required", message: "Your Adobe session expired — click Reconnect." });
        ok(r1.label === "Sign in with Adobe" && r1.did === "signIn", "button: Sign in with Adobe → interactive sign-in");
        ok(r2.label === "Sign out" && r2.did === "signOut" && r2.text === "Territory · Connected", "authenticated: 'Territory · Connected', button Sign out");
        ok(r3.label === "Use another account" && r3.did === "switchAccount", "unauthorised: Use another account → prompt=login sign-in");
        ok(r4.label === "Retry" && r4.did === "retry", "error: Retry → server re-check (no browser)");
        ok(r5.label === "Cancel" && r5.did === "cancel", "browser open: Cancel");
        ok(r6.label === "Reconnect" && r6.did === "signIn" && r7.label === "Reconnect" && r7.did === "signIn", "expiring / expired: Reconnect → one-click sign-in");
        ctx.renderTeamAuth({ configured: true, state: "interaction-required", signingIn: true, needsCode: true, codeError: "", message: "" });
        ok(!el.teamAuthCode.classList.contains("team-auth-hidden") && !el.btnTeamAuthCancel.classList.contains("team-auth-hidden") && el.btnTeamAuth.textContent === "Confirm", "code asked: input, Confirm and Cancel visible");
        el.teamAuthCode.value = "482913"; calls.length = 0; await clickFn();
        ok(calls.join() === "submit:482913", "Confirm sends the typed code");
        el.teamAuthCode.value = "135790"; calls.length = 0; keyFn({ key: "Enter" });
        ok(calls.join() === "submit:135790", "Enter in the code field sends it too");
        calls.length = 0; cancelFn();
        ok(calls.join() === "cancel", "Cancel stops the sign-in");
        ctx.renderTeamAuth({ configured: true, state: "authenticated", signingIn: false, validEnough: true, expiresAt: Date.now() + 9e6, server: { enabled: true, serverReady: true }, message: "" });
        ok(el.teamAuthCode.classList.contains("team-auth-hidden") && el.teamAuthCode.value === "" && el.btnTeamAuthCancel.classList.contains("team-auth-hidden"), "after sign-in: code field cleared and hidden, Cancel hidden");
        if (startResolve) startResolve();
    }

    console.log(f ? `${f} FAIL` : "all passed");
})().catch((e) => { console.log("FAIL harness error: " + (e && e.stack || e)); console.log("1 FAIL"); });
