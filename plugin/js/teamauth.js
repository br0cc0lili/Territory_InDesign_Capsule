// teamauth.js — Adobe sign-in for the team backend (Poster Batch Capsule).
//
// Used only when plugin/team.config.json exists (public values, no keys):
//   { "apiUrl":      "https://<ns>.adobeioruntime.net/api/v1/web/territory-capsule/api",
//     "callbackUrl": "https://<ns>.adobeio-static.net/api/v1/web/territory-capsule/auth-callback",
//     "imsClientId": "<client id of the OAuth Single-Page App credential>",
//     "orgId":       "<Territory org>@AdobeOrg" }   (optional: maxPlansPerRun / onlyPlanId / batchMode as before)
// Without it the plugin keeps the earlier backend.config.json connection (dev builds).
//
// Credential: OAuth Single-Page App (PKCE, no client secret). Adobe issues NO refresh token for it;
// an access token lives 24 h. So "automatic" sign-in means:
//   - start(): restore the last session from UXP Secure Storage (encrypted, per OS user, per
//     plugin) and re-validate it with the gateway (whoami) — no browser, no click;
//   - only when there is no usable session (first use, expired, revoked) does the user click
//     "Sign in with Adobe" / "Reconnect". The browser then reuses the existing Adobe / company
//     session, so it usually completes without typing. No browser window is ever opened
//     automatically.
// The cached token is a convenience cache, never proof of access: every start re-validates it on
// the server (Adobe validator: token, Territory org, product profiles; gateway: our client id,
// kill switch). A token that fails is deleted. Nothing is stored in localStorage, files or logs.
//
// States (status().state):
//   initializing → restoring-session → silent-authentication → authenticated
//   interaction-required (sign-in needed) · unauthorised (account not enabled) · error (server unreachable)
//
// Sign-in (system browser, OAuth 2.0 authorization code + PKCE):
//  1. state, code_verifier, pollSecret: random, kept in memory only.
//  2. auth-callback {start}: registers sha256(state) with sha256(pollSecret).
//  3. The browser opens Adobe's sign-in. Adobe redirects to auth-callback, which holds the one-time
//     code for this attempt and shows a 6-digit confirmation code in the browser only.
//  4. The designer types that code into the panel; the plugin picks the Adobe code up with
//     pollSecret + confirmation code and exchanges it with code_verifier directly at Adobe IMS.
//     (An attacker who started an attempt and sent the link to someone never sees the browser's
//     code, so the victim's Adobe code is never released to him.)
// Signed-in calls go to ONE gateway: POST apiUrl { action, input } with the token and the org header.

/* global require, fetch */

const TEAM_AUTH = {
    imsHost: "https://ims-na1.adobelogin.com",
    // No read_organizations: the gateway verifies the token itself and checks the administrator's
    // access list (backend branch auth/allowlist-gateway). openid = Adobe userinfo, AdobeID = sign-in.
    scope: "openid,AdobeID",
    pollMs: 2000,
    attemptMs: 10 * 60 * 1000,              // = server attempt TTL
    minValidityMs: 2 * 60 * 60 * 1000,      // a batch starts only with ≥ 2 h of sign-in left
    restoreMarginMs: 5 * 60 * 1000,         // a cached session with less left is not restored
    revalidateMs: 10 * 60 * 1000,           // panel reopened: re-check with the server after this
    sessionKey: "posterBatch.teamSession.v1",
};
const STATES = ["initializing", "restoring-session", "silent-authentication", "authenticated", "interaction-required", "unauthorised", "error"];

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
if (!S.state) Object.assign(S, { state: "initializing", message: "", validatedAt: 0, starting: null, timer: null, persistent: null });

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
const isAscii = (s) => /^[\x20-\x7e]*$/.test(s);

// JWT payload (not verified here — the server's Adobe validator verifies the token).
function claimsOf(token) {
    const part = String(token || "").split(".")[1];
    if (!part || !/^[A-Za-z0-9_-]+$/.test(part)) return null;
    try {
        const b = part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice(0, (4 - (part.length % 4)) % 4);
        const text = typeof atob === "function" ? atob(b) : Buffer.from(b, "base64").toString("binary");
        const c = JSON.parse(text);
        return c && typeof c === "object" ? c : null;
    } catch (e) { return null; }
}
// Same value as the server's whoami "user" (first 8 hex of sha256(user_id)) — for the mismatch check.
function userKeyOf(claims) {
    const id = claims && typeof claims.user_id === "string" ? claims.user_id : "";
    return id && isAscii(id) && S.sha256Hex ? S.sha256Hex(asciiBytes(id)) : "";
}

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

// start/poll go to the SAME auth-callback action on the direct Runtime host: the CDN host
// (adobeio-static.net) replaces 403 answers such as "wrong confirmation code" with an HTML 503.
// The browser keeps using callbackUrl (= the redirect URI registered in Developer Console).
function relayUrl(cfg) {
    try {
        const u = new URL(cfg.callbackUrl);
        if (/\.adobeio-static\.net$/.test(u.hostname)) u.hostname = u.hostname.replace(/\.adobeio-static\.net$/, ".adobeioruntime.net");
        return u.toString();
    } catch (e) { return cfg.callbackUrl; }
}

// opts.switchAccount → prompt=login (choose / re-enter an account). Otherwise no prompt: an existing
// Adobe session in the browser completes the sign-in without typing.
function authorizeUrl(cfg, state, challenge, opts) {
    const q = new URLSearchParams({
        client_id: cfg.imsClientId, response_type: "code", scope: TEAM_AUTH.scope, redirect_uri: cfg.callbackUrl,
        state, code_challenge: challenge, code_challenge_method: "S256",
    });
    if (opts && opts.switchAccount) q.set("prompt", "login");
    return `${TEAM_AUTH.imsHost}/ims/authorize/v2?${q.toString()}`;
}

// IMS returns expires_in in seconds (v3) — tolerate milliseconds.
function expiryOf(expiresIn, now) {
    const n = Number(expiresIn);
    if (!(n > 0)) return 0;
    return now + (n > 1e6 ? n : n * 1000);
}
// Expiry from the token itself (created_at + expires_in, both ms in Adobe tokens), 0 if unknown.
function claimExpiry(c) {
    const a = Number(c && c.created_at), b = Number(c && c.expires_in);
    return a > 0 && b > 0 ? a + b : 0;
}

// ---------- state + listeners ----------

function emit() { for (const fn of S.listeners.slice()) { try { fn(status()); } catch (e) {} } }
function onChange(fn) { S.listeners.push(fn); return () => { S.listeners = S.listeners.filter((f) => f !== fn); }; }
function configure(opts) { if (opts && opts.sha256Hex) S.sha256Hex = opts.sha256Hex; }
function setState(state, message) {
    S.state = STATES.includes(state) ? state : "error";
    if (message !== undefined) S.message = message;
    emit();
}

function status(now) {
    const t = now || Date.now();
    const s = S.session;
    return {
        configured: !!S.cfg,
        state: S.state,
        signingIn: !!S.attempt,
        needsCode: !!(S.attempt && S.attempt.needsCode),
        codeError: (S.attempt && S.attempt.codeError) || "",
        signedIn: !!(s && s.expiresAt > t),
        expiresAt: s ? s.expiresAt : 0,
        validEnough: !!(s && s.expiresAt - t >= TEAM_AUTH.minValidityMs),
        name: s ? s.name : "",
        server: s ? s.server : null,
        message: S.message || "",
        persistent: S.persistent,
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

// ---------- secure session cache (UXP Secure Storage) ----------
// One ASCII JSON value: { v, token, expiresAt, clientId, orgId, apiHost, userKey, savedAt }.
// No name / e-mail. Bound to this plugin's client id, org and gateway host and to the token's own
// user (userKey). Any mismatch, corruption or expiry deletes it. Unavailable storage → memory only.

// The store used by start() / signIn() is remembered, so later clean-ups hit the same one.
function secureStore(d) {
    if (d && d.secureStorage !== undefined) { S.store = d.secureStorage; return S.store; }
    if (S.store !== undefined) return S.store;
    try { S.store = require("uxp").storage.secureStorage || null; } catch (e) { S.store = null; }
    return S.store;
}
async function cacheRead(store) {
    const v = await store.getItem(TEAM_AUTH.sessionKey);
    if (v === null || v === undefined) return null;
    if (typeof v === "string") return v;
    const bytes = v instanceof Uint8Array ? v : (v && v.buffer ? new Uint8Array(v.buffer || v) : null);
    if (!bytes || !bytes.length) return null;
    let s = "";
    for (let i = 0; i < bytes.length; i++) { if (bytes[i] > 0x7e) return "\u0000corrupt"; s += String.fromCharCode(bytes[i]); }
    return s;
}
async function cacheWrite(store, record) {
    const text = JSON.stringify(record);
    if (!isAscii(text)) throw new Error("session record must be ASCII");
    await store.setItem(TEAM_AUTH.sessionKey, text);
}
async function cacheClear(store) { if (store) { try { await store.removeItem(TEAM_AUTH.sessionKey); } catch (e) {} } }
const hostOfUrl = (u) => { try { return new URL(u).host; } catch (e) { return ""; } };

// { session } or { reason: "corrupt" | "mismatch" | "expired" }
function sessionFromRecord(text, cfg, now) {
    let r;
    try { r = JSON.parse(text); } catch (e) { return { reason: "corrupt" }; }
    if (!r || typeof r !== "object" || r.v !== 1 || typeof r.token !== "string" || !/^[A-Za-z0-9._-]{20,8192}$/.test(r.token)) return { reason: "corrupt" };
    if (r.clientId !== cfg.imsClientId || r.orgId !== cfg.orgId || r.apiHost !== hostOfUrl(cfg.apiUrl)) return { reason: "mismatch" };
    const c = claimsOf(r.token);
    if (!c || c.type !== "access_token" || c.client_id !== cfg.imsClientId) return { reason: "corrupt" };
    const key = userKeyOf(c);
    if (!key || key !== r.userKey) return { reason: "mismatch" };
    const expiresAt = claimExpiry(c) || Number(r.expiresAt);
    if (!(expiresAt > 0) || expiresAt - now < TEAM_AUTH.restoreMarginMs) return { reason: "expired" };
    return { session: { token: r.token, expiresAt, name: "", server: null, userKey: key, fresh: false } };
}

async function clearSession(d) {
    S.session = null; S.validatedAt = 0;
    if (S.timer) { try { clearTimeout(S.timer); } catch (e) {} S.timer = null; }
    await cacheClear(secureStore(d));
}

// Re-render when the session drops below 2 h (batches need that) and when it expires.
function scheduleExpiry(d) {
    if (S.timer) { try { clearTimeout(S.timer); } catch (e) {} S.timer = null; }
    const s = S.session;
    const st = (d && d.setTimeout) || (typeof setTimeout === "function" ? setTimeout : null);
    if (!s || !st) return;
    const now = Date.now();
    const soon = s.expiresAt - TEAM_AUTH.minValidityMs - now;
    const at = soon > 0 ? soon : s.expiresAt - now;
    if (at <= 0 || at > 0x7fffffff) return;
    const t = st(() => {
        S.timer = null;
        if (S.session !== s) return;
        if (Date.now() >= s.expiresAt) { clearSession(d).then(() => setState("interaction-required", "Your Adobe session expired — click Reconnect.")); return; }
        emit(); scheduleExpiry(d);
    }, at);
    if (t && typeof t.unref === "function") t.unref(); // Node tests: never keep the process alive
    S.timer = t;
}

// ---------- network ----------

async function postJson(url, body, headers, f) {
    const res = await (f || fetch)(url, { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, headers || {}), body: JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch (e) {}
    return { status: res.status, ok: res.ok, json: json || {} };
}

const NOT_ENABLED = "This Adobe account is not enabled for Poster Batch Capsule — ask your Territory admin for access, or use another account.";
// 403 from the gateway: not on the administrator's access list (with the verified Capsule ID the
// admin needs), or a token for another app / organisation.
function notAllowedText(body) {
    const b = body || {};
    const id = typeof b.userId === "string" && /^[A-Za-z0-9]{8,64}@[A-Za-z0-9.]{2,64}$/.test(b.userId) ? b.userId : "";
    if (b.notAllowed && id) return `This Adobe account is not on the Poster Batch Capsule access list. Send your Capsule ID to your Territory admin: ${id}`;
    if (/organisation|not issued/.test(String(b.error || ""))) return String(b.error) + " — use another account.";
    return NOT_ENABLED;
}

// Server check of the current session (whoami): decides authenticated / unauthorised /
// interaction-required / error. fresh = the token was issued seconds ago by an interactive sign-in,
// so a 401 means "not authorised" rather than "expired".
async function validateSession(d, fresh) {
    const f = (d && d.fetch) || fetch;
    const cfg = S.cfg, s = S.session;
    if (!cfg || !s) { setState("interaction-required", ""); return status(); }
    setState("silent-authentication");
    let r;
    try {
        r = await postJson(cfg.apiUrl, { action: "whoami", input: {} }, { Authorization: "Bearer " + s.token, "x-gw-ims-org-id": cfg.orgId }, f);
    } catch (e) {
        if (S.session === s) setState("error", "Can't reach the team server — check the connection, then click Retry.");
        return status();
    }
    if (S.session !== s) return status(); // signed out / replaced meanwhile
    if (r.status === 200) {
        if (typeof r.json.user === "string" && s.userKey && r.json.user !== s.userKey.slice(0, r.json.user.length)) {
            await clearSession(d);
            setState("interaction-required", "The saved Adobe session belongs to another account — sign in again.");
            return status();
        }
        s.server = { enabled: r.json.enabled === true ? true : r.json.enabled === false ? false : null, serverReady: r.json.serverReady !== false };
        S.validatedAt = Date.now();
        if (!s.server.serverReady) { setState("error", "The team server is not ready — try again later."); return status(); }
        if (fresh || s.fresh) {
            s.fresh = false;
            const store = secureStore(d);
            if (store && s.userKey) {
                try {
                    await cacheWrite(store, { v: 1, token: s.token, expiresAt: s.expiresAt, clientId: cfg.imsClientId, orgId: cfg.orgId, apiHost: hostOfUrl(cfg.apiUrl), userKey: s.userKey, savedAt: Date.now() });
                    S.persistent = true;
                } catch (e) { S.persistent = false; }
            } else S.persistent = false;
        }
        if (!s.name) {
            try {
                const u = await f(`${TEAM_AUTH.imsHost}/ims/userinfo/v2?client_id=${encodeURIComponent(cfg.imsClientId)}`, { headers: { Authorization: "Bearer " + s.token } });
                if (u.ok) { const j = await u.json(); s.name = String((j && (j.name || j.email)) || "").slice(0, 80); }
            } catch (e) {}
        }
        scheduleExpiry(d);
        setState("authenticated", "");
        return status();
    }
    if (r.status === 401) {
        await clearSession(d);
        if (fresh) setState("unauthorised", NOT_ENABLED);
        else setState("interaction-required", "Your Adobe session expired or was revoked — click Reconnect.");
        return status();
    }
    if (r.status === 403) {
        await clearSession(d);
        setState("unauthorised", notAllowedText(r.json));
        return status();
    }
    setState("error", "The team server didn't answer (HTTP " + r.status + ") — click Retry.");
    return status();
}

// Startup / panel opened. Never opens a browser. Idempotent while running.
async function start(deps) {
    if (S.starting) return S.starting;
    const d = deps || {};
    S.starting = (async () => {
        const loaded = await loadConfig(d);
        if (!loaded) return status();
        if (loaded.error) { setState("error", loaded.error); return status(); }
        if (S.attempt) return status();
        const now = Date.now();
        if (S.session && S.session.expiresAt - now > TEAM_AUTH.restoreMarginMs) {
            if (S.state === "authenticated" && now - S.validatedAt < TEAM_AUTH.revalidateMs) return status();
            return validateSession(d, false);
        }
        const hadSession = !!S.session;
        if (hadSession) await clearSession(d);
        setState("restoring-session", "");
        const store = secureStore(d);
        let text = null;
        if (store) {
            try { text = await cacheRead(store); S.persistent = true; } catch (e) { text = null; S.persistent = false; }
        } else S.persistent = false;
        if (!text) { setState("interaction-required", hadSession ? "Your Adobe session expired — click Reconnect." : ""); return status(); }
        const restored = sessionFromRecord(text, loaded.cfg, now);
        if (!restored.session) {
            await cacheClear(store);
            setState("interaction-required", restored.reason === "expired" ? "Your Adobe session expired — click Reconnect." : "");
            return status();
        }
        S.session = restored.session;
        return validateSession(d, false);
    })();
    try { return await S.starting; } finally { S.starting = null; }
}

// Interactive sign-in. deps (tests): { fetch, openExternal, rnd, now, sleep, secureStorage }.
// opts.switchAccount: prompt=login (choose another Adobe account).
async function signIn(deps, opts) {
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
    let token = null, expiresAt = 0;
    try {
        const state = randomB64(d.rnd), verifier = randomB64(d.rnd), pollSecret = randomB64(d.rnd);
        const id = b64sha(state), pollHash = b64sha(pollSecret);
        const relay = relayUrl(cfg);
        const started = await postJson(relay, { action: "start", id, pollHash }, null, f);
        if (started.status !== 201) throw new Error("the sign-in service did not answer (HTTP " + started.status + ")");
        const opened = await (d.openExternal || ((u) => require("uxp").shell.openExternal(u, "Opens Adobe sign-in in your web browser.")))(authorizeUrl(cfg, state, b64sha(verifier), opts));
        if (opened) throw new Error("the browser could not be opened (" + String(opened).slice(0, 120) + ")");

        const until = now() + TEAM_AUTH.attemptMs;
        let code = null;
        // tests: deps.getConfirmCode(lastError) supplies what the designer would type
        const askHook = () => {
            if (!d.getConfirmCode || attempt.hookBusy) return;
            attempt.hookBusy = true;
            Promise.resolve(d.getConfirmCode(attempt.codeError)).then((k) => { attempt.hookBusy = false; if (k !== undefined && k !== null) submitCode(k); }, () => { attempt.hookBusy = false; });
        };
        while (!code) {
            if (attempt.cancelled) throw Object.assign(new Error("Sign-in cancelled"), { cancelled: true });
            if (now() > until) throw new Error("no answer from the browser within 10 minutes — try again");
            await sleep(TEAM_AUTH.pollMs);
            if (attempt.cancelled) throw Object.assign(new Error("Sign-in cancelled"), { cancelled: true });
            const body = { action: "poll", id, pollSecret };
            const sent = attempt.enteredCode;
            if (sent) body.confirm = sent;
            let p;
            try { p = await postJson(relay, body, null, f); } catch (e) { continue; } // network blip: keep waiting
            if (sent && attempt.enteredCode === sent) attempt.enteredCode = null; // each typed code is sent once
            if (p.status === 404) throw new Error("the sign-in link expired — try again");
            if (p.status === 403 && p.json.status === "wrong-code") {
                const n = Number(p.json.tries) || 0;
                attempt.codeError = `Wrong code — ${n} ${n === 1 ? "try" : "tries"} left. Enter the code shown in your browser.`;
                emit(); askHook(); continue;
            }
            if (p.status === 403 && p.json.status === "locked") throw new Error("too many wrong confirmation codes — sign in again");
            if (p.status === 400 && sent) { attempt.codeError = "Enter the 6 digits shown in your browser."; emit(); askHook(); continue; }
            if (!p.ok) throw new Error("sign-in failed (HTTP " + p.status + ")");
            if (p.json.status === "error") throw new Error(p.json.error === "access_denied" ? "sign-in was cancelled in the browser" : "Adobe sign-in failed (" + String(p.json.error).slice(0, 60) + ")");
            if (p.json.status === "confirm") {
                if (!attempt.needsCode) { attempt.needsCode = true; S.message = "Enter the 6-digit code shown in your browser."; emit(); askHook(); }
                continue;
            }
            if (p.json.status === "done") code = String(p.json.code || "");
        }

        const form = new URLSearchParams({ grant_type: "authorization_code", client_id: cfg.imsClientId, code, code_verifier: verifier });
        const tr = await f(`${TEAM_AUTH.imsHost}/ims/token/v3?client_id=${encodeURIComponent(cfg.imsClientId)}`, {
            method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString(),
        });
        let tok = null;
        try { tok = await tr.json(); } catch (e) {}
        if (!tr.ok || !tok || !tok.access_token) throw new Error("Adobe did not issue a sign-in token (" + ((tok && tok.error) || "HTTP " + tr.status) + ")");
        token = String(tok.access_token);
        const c = claimsOf(token);
        if (c && c.client_id && c.client_id !== cfg.imsClientId) throw new Error("Adobe returned a token for another application");
        expiresAt = claimExpiry(c) || expiryOf(tok.expires_in, now());
        if (!expiresAt) throw new Error("Adobe returned a sign-in token without a lifetime");
    } catch (e) {
        S.attempt = null;
        S.message = e && e.cancelled ? "" : "Sign-in failed: " + String((e && e.message) || e);
        if (S.state !== "authenticated") S.state = "interaction-required"; // a still-valid session stays usable
        emit();
        throw e;
    }
    // Replace any earlier session (another account included) only now that a new token exists.
    await clearSession(d);
    S.session = { token, expiresAt, name: "", server: null, userKey: userKeyOf(claimsOf(token)), fresh: true };
    S.attempt = null;
    S.message = "";
    return validateSession(d, true);
}

function cancelSignIn() { if (S.attempt) S.attempt.cancelled = true; }

// The 6-digit code the designer reads in the browser and types into the panel. true = accepted
// for sending (checked by the server), false = not 6 digits.
function submitCode(value) {
    const a = S.attempt;
    if (!a || !a.needsCode) return false;
    const digits = String(value || "").replace(/[\s-]/g, "");
    if (!/^[0-9]{6}$/.test(digits)) { a.codeError = "Enter the 6 digits shown in your browser."; emit(); return false; }
    a.enteredCode = digits; a.codeError = ""; emit();
    return true;
}

// Sign out: forget the session here and in Secure Storage; ask Adobe to revoke the token (best
// effort — the token stops working at the latest when it expires).
async function signOut(deps) {
    const d = deps || {};
    const s = S.session, cfg = S.cfg;
    await clearSession(d);
    setState("interaction-required", "");
    if (s && cfg && !(d && d.noRevoke)) {
        try {
            await ((d && d.fetch) || fetch)(`${TEAM_AUTH.imsHost}/ims/revoke`, {
                method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({ token: s.token, client_id: cfg.imsClientId }).toString(),
            });
        } catch (e) {}
    }
    return status();
}

// Re-check the current session with the server (Retry, tests).
async function refreshAccount(deps) { return S.session ? validateSession(deps || {}, false) : start(deps); }

const SIGN_IN_FIRST = "Not signed in — click “Sign in with Adobe” at the top of the panel. Nothing was started.";

// The team api. Throws Error(message) with .status like the earlier backend calls.
async function post(action, input, deps) {
    const d = deps || {};
    const f = d.fetch || fetch;
    const now = d.now ? d.now() : Date.now();
    const cfg = S.cfg;
    const s = S.session;
    if (!cfg) throw Object.assign(new Error("Sign-in is not set up in this plugin build"), { status: 0 });
    if (!s || s.expiresAt - now < 60 * 1000) {
        if (s) { await clearSession(d); setState("interaction-required", "Your Adobe session expired — click Reconnect."); }
        throw Object.assign(new Error(SIGN_IN_FIRST), { status: 401, signIn: true });
    }
    const r = await postJson(cfg.apiUrl, { action, input: input || {} }, { Authorization: "Bearer " + s.token, "x-gw-ims-org-id": cfg.orgId }, f);
    if (r.ok) return r.json;
    let msg = (r.json && r.json.error) || "HTTP " + r.status;
    if (r.status === 401) {
        if (S.session === s) { await clearSession(d); setState("interaction-required", "Your Adobe session expired or was revoked — click Reconnect."); }
        msg = "Adobe sign-in expired or was rejected — sign in again at the top of the panel.";
    }
    if (r.status === 403) {
        msg = notAllowedText(r.json);
        if (S.session === s) { await clearSession(d); setState("unauthorised", msg); }
    }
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
// Only a server-validated session ("authenticated") enables them.
async function backendConfig(defaults) {
    const loaded = await loadConfig();
    if (!loaded) return null;
    if (loaded.error) return { config: null, reason: loaded.error };
    const st = status();
    if (st.state === "unauthorised") return { config: null, reason: NOT_ENABLED + " Nothing was started." };
    if (st.state === "error") return { config: null, reason: (st.message || "The team server can't be reached.") + " Nothing was started." };
    if (["initializing", "restoring-session", "silent-authentication"].includes(st.state) && st.signedIn) return { config: null, reason: "Still checking your Adobe session — try again in a moment. Nothing was started." };
    if (!st.signedIn || st.state !== "authenticated") return { config: null, reason: SIGN_IN_FIRST };
    if (!st.validEnough) return { config: null, reason: "Your Adobe sign-in expires soon — click Reconnect at the top of the panel before starting. Nothing was started." };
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

// What the account line shows (pure; index.js renders it). action: signIn | switchAccount |
// cancel | retry | signOut | null.
function accountView(st, fmtTime) {
    const time = (t) => { try { return fmtTime ? fmtTime(t) : new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); } catch (e) { return ""; } };
    if (!st.configured) return { text: st.message || "Sign-in is not set up in this build", warn: true, button: null, action: null };
    if (st.signingIn && st.needsCode) return { text: st.codeError || "Enter the 6-digit code shown in your browser", warn: !!st.codeError, input: true, button: "Confirm", action: "confirmCode", cancel: true };
    if (st.signingIn) return { text: "Waiting for Adobe sign-in in your browser…", warn: false, button: "Cancel", action: "cancel" };
    switch (st.state) {
    case "initializing": case "restoring-session": case "silent-authentication":
        return { text: "Checking Adobe session…", warn: false, button: null, action: null, busy: true };
    case "authenticated": {
        const title = (st.name ? `Signed in as ${st.name}` : "Signed in with Adobe") + (st.expiresAt ? ` · valid until ${time(st.expiresAt)}` : "");
        const sv = st.server || {};
        if (!st.validEnough) return { text: `Territory · Connected · expires ${time(st.expiresAt)}`, title: title + " — reconnect before long batches", warn: true, button: "Reconnect", action: "signIn" };
        if (sv.enabled === false) return { text: "Territory · Paused by the administrator", title, warn: true, button: "Sign out", action: "signOut" };
        if (sv.enabled === null) return { text: "Territory · Server can't confirm it is enabled", title: title + " — new work is refused for now", warn: true, button: "Sign out", action: "signOut" };
        return { text: "Territory · Connected", title, warn: false, button: "Sign out", action: "signOut" };
    }
    case "unauthorised":
        return { text: st.message || NOT_ENABLED, warn: true, button: "Use another account", action: "switchAccount" };
    case "error":
        return { text: st.message || "Can't reach the team server", warn: true, button: "Retry", action: "retry" };
    default: // interaction-required
        return { text: st.message || "Not connected", warn: !!st.message, button: /expired|revoked|Reconnect/.test(st.message || "") ? "Reconnect" : "Sign in with Adobe", action: "signIn" };
    }
}

module.exports = {
    TEAM_AUTH, STATES, IMAGE_EXTENSION_ROUTES, configure, loadConfig, validateConfig, status, onChange,
    start, signIn, cancelSignIn, submitCode, signOut, refreshAccount, post, backendConfig, accountView,
    // offline tests
    _test: {
        b64url, b64sha, randomB64, authorizeUrl, relayUrl, expiryOf, claimsOf, sessionFromRecord, installImageExtensionAdapter, IMAGE_EXTENSION_BASE, state: S,
        reset: () => {
            if (S.timer) { try { clearTimeout(S.timer); } catch (e) {} }
            Object.assign(S, { session: null, attempt: null, cfg: undefined, message: "", listeners: [], state: "initializing", validatedAt: 0, starting: null, timer: null, persistent: null, store: undefined });
        },
    },
};
