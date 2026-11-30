// teamauth.js — "Sign in with Adobe" for the team backend (Poster Batch Capsule).
//
// Used only when plugin/team.config.json exists (public values, no keys):
//   { "apiUrl":      "https://<ns>.adobeio-static.net/api/v1/web/territory-capsule/api",
//     "callbackUrl": "https://<ns>.adobeio-static.net/api/v1/web/territory-capsule/auth-callback",
//     "imsClientId": "<client id of the OAuth Single-Page App credential>",
//     "orgId":       "<Territory org>@AdobeOrg" }   (optional: maxPlansPerRun / onlyPlanId / batchMode as before)
// Without it the plugin keeps the earlier backend.config.json connection (dev builds).
//
// Sign-in (system browser, OAuth 2.0 authorization code + PKCE, no client secret):
//  1. state, code_verifier, pollSecret: random, kept in memory only.
//  2. auth-callback {start}: registers sha256(state) with sha256(pollSecret).
//  3. The browser opens Adobe's sign-in (existing Adobe / company sessions are reused).
//     Adobe redirects to auth-callback, which holds the one-time code for this attempt.
//  4. The plugin picks the code up with pollSecret and exchanges it with code_verifier
//     directly at Adobe IMS. The access token stays in this module's memory; it is only
//     sent to Adobe IMS and the team api (Authorization header), never stored or shown.
// Signed-in calls go to ONE gateway: POST apiUrl { action, input } with the token and the
// org header; the server checks org, product permission and the administrator's pause switch.

/* global require, fetch */

const TEAM_AUTH = {
    imsHost: "https://ims-na1.adobelogin.com",
    scope: "openid,AdobeID,read_organizations",
    pollMs: 2000,
    attemptMs: 10 * 60 * 1000,              // = server attempt TTL
    minValidityMs: 2 * 60 * 60 * 1000,      // a batch starts only with ≥ 2 h of sign-in left
};
// Image Extension adapter. imageextension.js is embedded byte-for-byte in the published
// placement Workflow script, so it is NOT edited. Its callBackend POSTs to
// `${cfg.baseUrl}/${action}` with x-plugin-key: cfg.pluginKey and the global fetch. With team
// sign-in, cfg.baseUrl = IMAGE_EXTENSION_BASE (a reserved .invalid name: never resolves, and not
// in the manifest's network domains, so UXP refuses it) and cfg.pluginKey = a random per-session
// marker (not a credential). The adapter answers exactly the three routes below, in memory,
// with a gateway call carrying the Adobe token. Any other URL on that host is refused locally;
// every other URL passes through untouched.
const IMAGE_EXTENSION_HOST = "capsule-image-extension.invalid";
const IMAGE_EXTENSION_BASE = "https://" + IMAGE_EXTENSION_HOST;
const IMAGE_EXTENSION_ROUTES = {
    [IMAGE_EXTENSION_BASE + "/get-upload-url"]: "get-upload-url",
    [IMAGE_EXTENSION_BASE + "/expand-image"]: "extension-expand-image",
    [IMAGE_EXTENSION_BASE + "/expand-status"]: "extension-expand-status",
};

// One shared state, even if this file is loaded twice under different paths.
const S = globalThis.__posterBatchTeamAuth || (globalThis.__posterBatchTeamAuth = { session: null, attempt: null, listeners: [], sha256Hex: null, cfg: undefined, adapterKey: "" });

// ---------- pure helpers (offline-tested) ----------

function b64url(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    const b = typeof btoa === "function" ? btoa(s) : Buffer.from(s, "binary").toString("base64");
    return b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function randomB64(rnd) {
    const a = new Uint8Array(32);
    (rnd || ((x) => crypto.getRandomValues(x)))(a);
    return b64url(a);
}
function asciiBytes(s) {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
    return out;
}
function hexBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
}
// base64url(SHA-256(ascii)) — PKCE S256 challenge, and the ids sent to auth-callback.
function b64sha(ascii, sha256Hex) { return b64url(hexBytes((sha256Hex || S.sha256Hex)(asciiBytes(ascii)))); }

function validateConfig(raw) {
    if (!raw || typeof raw !== "object") return { error: "team.config.json is not valid JSON" };
    let api, cb;
    try { api = new URL(String(raw.apiUrl)); cb = new URL(String(raw.callbackUrl)); } catch (e) { return { error: "team.config.json needs apiUrl and callbackUrl" }; }
    // Both on the team's App Builder namespace: <namespace>.adobeioruntime.net (direct Runtime) or
    // <namespace>.adobeio-static.net (CDN). apiUrl uses the direct host: the CDN replaces 403 answers
    // (e.g. "not enabled for Poster Batch Capsule") with an HTML 503 page. callbackUrl = the
    // redirect URI registered in Developer Console.
    const ns = (u) => { const m = /^([0-9]+-[a-z0-9-]+)\.(adobeioruntime\.net|adobeio-static\.net)$/.exec(u.hostname); return m ? m[1] : null; };
    if (api.protocol !== "https:" || cb.protocol !== "https:" || api.port || cb.port || api.search || cb.search || !ns(api) || ns(api) !== ns(cb)) return { error: "team.config.json: apiUrl and callbackUrl must be https addresses of the same App Builder namespace" };
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(String(raw.imsClientId || ""))) return { error: "team.config.json needs imsClientId" };
    if (!/^[A-Z0-9]{8,40}@AdobeOrg$/.test(String(raw.orgId || ""))) return { error: "team.config.json needs orgId (…@AdobeOrg)" };
    return {
        cfg: {
            apiUrl: api.toString(), callbackUrl: cb.toString(), imsClientId: String(raw.imsClientId), orgId: String(raw.orgId),
            maxPlansPerRun: raw.maxPlansPerRun, onlyPlanId: raw.onlyPlanId, batchMode: raw.batchMode,
        },
    };
}

function authorizeUrl(cfg, state, challenge) {
    const q = new URLSearchParams({
        client_id: cfg.imsClientId, response_type: "code", scope: TEAM_AUTH.scope, redirect_uri: cfg.callbackUrl,
        state, code_challenge: challenge, code_challenge_method: "S256",
    });
    return `${TEAM_AUTH.imsHost}/ims/authorize/v2?${q.toString()}`;
}

// IMS returns expires_in in seconds (v3) — tolerate milliseconds.
function expiryOf(expiresIn, now) {
    const n = Number(expiresIn);
    if (!(n > 0)) return 0;
    return now + (n > 1e6 ? n : n * 1000);
}

// ---------- state + listeners ----------

function emit() { for (const fn of S.listeners.slice()) { try { fn(status()); } catch (e) {} } }
function onChange(fn) { S.listeners.push(fn); return () => { S.listeners = S.listeners.filter((f) => f !== fn); }; }
function configure(opts) { if (opts && opts.sha256Hex) S.sha256Hex = opts.sha256Hex; }

function status(now) {
    const t = now || Date.now();
    const s = S.session;
    return {
        configured: !!S.cfg,
        signingIn: !!S.attempt,
        signedIn: !!(s && s.expiresAt > t),
        expiresAt: s ? s.expiresAt : 0,
        validEnough: !!(s && s.expiresAt - t >= TEAM_AUTH.minValidityMs),
        name: s ? s.name : "",
        server: s ? s.server : null,
        message: S.message || "",
    };
}

async function readPluginJson(name) {
    const folder = await require("uxp").storage.localFileSystem.getPluginFolder();
    return JSON.parse(await (await folder.getEntry(name)).read());
}

// null = no team.config.json (legacy connection); { cfg } or { error }.
async function loadConfig(deps) {
    if (S.cfg !== undefined && !(deps && deps.reload)) return S.cfg ? { cfg: S.cfg } : null;
    let raw;
    try { raw = await ((deps && deps.readJson) || readPluginJson)("team.config.json"); } catch (e) {
        if (/not valid JSON|Unexpected token|JSON/.test(String(e && e.message))) { S.cfg = null; return { error: "team.config.json is not valid JSON" }; }
        S.cfg = null; return null;
    }
    const v = validateConfig(raw);
    S.cfg = v.cfg || null;
    return v;
}

// ---------- network ----------

async function postJson(url, body, headers, f) {
    const res = await (f || fetch)(url, { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, headers || {}), body: JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch (e) {}
    return { status: res.status, ok: res.ok, json: json || {} };
}

// Sign in. deps (tests): { fetch, openExternal, rnd, now, sleep }. Resolves status().
async function signIn(deps) {
    const d = deps || {};
    const f = d.fetch || fetch;
    const now = d.now || (() => Date.now());
    const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const loaded = await loadConfig(d);
    if (!loaded || loaded.error) throw new Error((loaded && loaded.error) || "Sign-in is not set up in this plugin build (team.config.json missing)");
    const cfg = loaded.cfg;
    if (S.attempt) throw new Error("Sign-in is already waiting for the browser");
    const attempt = { cancelled: false };
    S.attempt = attempt; S.message = "Waiting for Adobe sign-in in your browser…"; emit();
    try {
        const state = randomB64(d.rnd), verifier = randomB64(d.rnd), pollSecret = randomB64(d.rnd);
        const id = b64sha(state), pollHash = b64sha(pollSecret);
        const started = await postJson(cfg.callbackUrl, { action: "start", id, pollHash }, null, f);
        if (started.status !== 201) throw new Error("the sign-in service did not answer (HTTP " + started.status + ")");
        const opened = await (d.openExternal || ((u) => require("uxp").shell.openExternal(u, "Opens Adobe sign-in in your web browser.")))(authorizeUrl(cfg, state, b64sha(verifier)));
        if (opened) throw new Error("the browser could not be opened (" + String(opened).slice(0, 120) + ")");

        const until = now() + TEAM_AUTH.attemptMs;
        let code = null;
        while (!code) {
            if (attempt.cancelled) throw Object.assign(new Error("Sign-in cancelled"), { cancelled: true });
            if (now() > until) throw new Error("no answer from the browser within 10 minutes — try again");
            await sleep(TEAM_AUTH.pollMs);
            if (attempt.cancelled) throw Object.assign(new Error("Sign-in cancelled"), { cancelled: true });
            let p;
            try { p = await postJson(cfg.callbackUrl, { action: "poll", id, pollSecret }, null, f); } catch (e) { continue; } // network blip: keep waiting
            if (p.status === 404) throw new Error("the sign-in link expired — try again");
            if (!p.ok) throw new Error("sign-in failed (HTTP " + p.status + ")");
            if (p.json.status === "error") throw new Error(p.json.error === "access_denied" ? "sign-in was cancelled in the browser" : "Adobe sign-in failed (" + String(p.json.error).slice(0, 60) + ")");
            if (p.json.status === "done") code = String(p.json.code || "");
        }

        const form = new URLSearchParams({ grant_type: "authorization_code", client_id: cfg.imsClientId, code, code_verifier: verifier });
        const tr = await f(`${TEAM_AUTH.imsHost}/ims/token/v3?client_id=${encodeURIComponent(cfg.imsClientId)}`, {
            method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString(),
        });
        let tok = null;
        try { tok = await tr.json(); } catch (e) {}
        if (!tr.ok || !tok || !tok.access_token) throw new Error("Adobe did not issue a sign-in token (" + ((tok && tok.error) || "HTTP " + tr.status) + ")");
        const expiresAt = expiryOf(tok.expires_in, now());
        if (!expiresAt) throw new Error("Adobe returned a sign-in token without a lifetime");
        S.session = { token: String(tok.access_token), expiresAt, name: "", server: null };
        S.message = "";
        await refreshAccount(d).catch(() => {});
        return status(now());
    } catch (e) {
        S.message = e && e.cancelled ? "" : "Sign-in failed: " + String((e && e.message) || e);
        throw e;
    } finally {
        S.attempt = null;
        emit();
    }
}

function cancelSignIn() { if (S.attempt) S.attempt.cancelled = true; }

function signOut() {
    S.session = null; S.message = ""; emit();
}

// Best effort: display name (IMS userinfo) + server check (api whoami: access, pause switch).
async function refreshAccount(deps) {
    const d = deps || {};
    const f = d.fetch || fetch;
    const s = S.session;
    if (!s || !S.cfg) return status();
    try {
        const r = await f(`${TEAM_AUTH.imsHost}/ims/userinfo/v2?client_id=${encodeURIComponent(S.cfg.imsClientId)}`, { headers: { Authorization: "Bearer " + s.token } });
        if (r.ok) { const u = await r.json(); s.name = String((u && (u.name || u.email)) || "").slice(0, 80); }
    } catch (e) {}
    try {
        const w = await post("whoami", {}, d);
        // enabled: true / false (paused) / null (the server can't verify its pause switch → new work refused)
        s.server = { enabled: w.enabled === true ? true : w.enabled === false ? false : null, serverReady: w.serverReady !== false };
        S.message = "";
    } catch (e) {
        S.message = String((e && e.message) || e);
    }
    emit();
    return status();
}

const SIGN_IN_FIRST = "Not signed in — click “Sign in with Adobe” at the top of the panel. Nothing was started.";

// The team api. Throws Error(message) with .status like the earlier backend calls.
async function post(action, input, deps) {
    const d = deps || {};
    const f = d.fetch || fetch;
    const now = d.now ? d.now() : Date.now();
    const cfg = S.cfg;
    const s = S.session;
    if (!cfg) throw Object.assign(new Error("Sign-in is not set up in this plugin build"), { status: 0 });
    if (!s || s.expiresAt - now < 60 * 1000) { if (s) signOut(); throw Object.assign(new Error(SIGN_IN_FIRST), { status: 401, signIn: true }); }
    const r = await postJson(cfg.apiUrl, { action, input: input || {} }, { Authorization: "Bearer " + s.token, "x-gw-ims-org-id": cfg.orgId }, f);
    if (r.ok) return r.json;
    let msg = (r.json && r.json.error) || "HTTP " + r.status;
    if (r.status === 401) { signOut(); msg = "Adobe sign-in expired or was rejected — sign in again at the top of the panel."; }
    if (r.status === 403 && !/organisation|not issued/.test(msg)) msg = "Your Adobe account is not enabled for Poster Batch Capsule — ask your Territory admin for access (Territory organisation + product profile).";
    throw Object.assign(new Error(msg), { status: r.status, signIn: r.status === 401 });
}

// Response-like object for imageextension.js callBackend (it reads ok, status, json()).
function adapterResponse(status, body) {
    return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}
// One Image Extension request → one gateway call. Never touches the network itself.
async function imageExtensionRequest(url, init) {
    const action = Object.prototype.hasOwnProperty.call(IMAGE_EXTENSION_ROUTES, url) ? IMAGE_EXTENSION_ROUTES[url] : null;
    const h = (init && init.headers) || {};
    const method = String((init && init.method) || "GET").toUpperCase();
    if (!action || method !== "POST" || !S.adapterKey || h["x-plugin-key"] !== S.adapterKey) return adapterResponse(400, { error: "refused: not a Poster Batch Capsule request" });
    let body;
    try { body = JSON.parse(String(init.body || "{}")); } catch (e) { body = null; }
    if (!body || typeof body !== "object" || Array.isArray(body)) return adapterResponse(400, { error: "refused: invalid request body" });
    try {
        return adapterResponse(200, await post(action, body));
    } catch (e) {
        return adapterResponse(e && e.status ? e.status : 503, { error: String((e && e.message) || e) });
    }
}
function hostOf(u) {
    try { return new URL(typeof u === "string" ? u : String((u && u.url) || "")).hostname.toLowerCase(); } catch (e) { return ""; }
}
function installImageExtensionAdapter(g) {
    const root = g || globalThis;
    if (!S.adapterKey) S.adapterKey = randomB64();
    if (root.fetch && root.fetch.__capsuleAdapter) return;
    const original = root.fetch;
    const adapted = function (url, init) {
        if (hostOf(url) === IMAGE_EXTENSION_HOST) return imageExtensionRequest(typeof url === "string" ? url : "", init);
        return original.apply(this, arguments);
    };
    adapted.__capsuleAdapter = true;
    root.fetch = adapted;
}

// Connection object for the existing modules (imageextension / subject / workflowdetect / render):
// { config, reason } like their loaders. null = no team.config.json → use backend.config.json.
async function backendConfig(defaults) {
    const loaded = await loadConfig();
    if (!loaded) return null;
    if (loaded.error) return { config: null, reason: loaded.error };
    const st = status();
    if (!st.signedIn) return { config: null, reason: SIGN_IN_FIRST };
    if (!st.validEnough) return { config: null, reason: "Your Adobe sign-in expires soon — sign in again at the top of the panel before starting. Nothing was started." };
    const cfg = loaded.cfg;
    const dflt = defaults || {};
    installImageExtensionAdapter();
    // No baseUrl / pluginKey here: subject detection + placement use post(); only the
    // `extension` connection below can reach imageextension.js network calls.
    const base = {
        team: true,
        post: (action, body) => post(action, body),
        maxPlansPerRun: Number.isInteger(cfg.maxPlansPerRun) && cfg.maxPlansPerRun >= 0 ? cfg.maxPlansPerRun : dflt.maxPlansPerRun,
        onlyPlanId: /^EXT_[0-9a-f]{8}$/.test(String(cfg.onlyPlanId || "")) ? cfg.onlyPlanId : dflt.onlyPlanId,
        batchMode: cfg.batchMode === "independent" || cfg.batchMode === "consistent" ? cfg.batchMode : dflt.batchMode,
    };
    base.extension = Object.assign({}, base, { baseUrl: IMAGE_EXTENSION_BASE, pluginKey: S.adapterKey, post: undefined });
    return { config: base, reason: "" };
}

module.exports = {
    TEAM_AUTH, IMAGE_EXTENSION_ROUTES, configure, loadConfig, validateConfig, status, onChange,
    signIn, cancelSignIn, signOut, refreshAccount, post, backendConfig,
    // offline tests
    _test: { b64url, b64sha, randomB64, authorizeUrl, expiryOf, installImageExtensionAdapter, IMAGE_EXTENSION_BASE, state: S, reset: () => { S.session = null; S.attempt = null; S.cfg = undefined; S.message = ""; S.listeners = []; } },
};
