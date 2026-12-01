# Alternative sign-in: Adobe OAuth (PKCE) + server-side access list

Status: implemented and offline-tested on isolated branches, **not deployed — EXPERIMENTAL, not needed** (the standard
gateway works since 2026-12-01: the validator accepts `openid,AdobeID` tokens). Kept only as an option, e.g. if access
must be limited to named accounts. The plugin-side changes it introduced (`71b6695`, `3eb2948`) are part of
`release/capsule-1.3.0`; only the backend branch `backend/auth/allowlist-gateway` is allowlist-specific.
Backend `auth/allowlist-gateway` @ `32cbfda` (worktree `~/territory-app-allowlist`, from `auth/capsule-gateway` 5a55513).
Plugin `auth/allowlist-signin` @ `71b6695` (worktree `Territory_InDesign_Plugin-allowlist`, from `auth/team-signin` 8e7f9c2).

## Why
Adobe's `require-adobe-auth` validator requires the `read_organizations` scope; Adobe IMS refuses that scope for our
Single-Page App client (effective scopes: openid, AdobeID, ee.express_api). The alternative verifies the token in the
gateway and decides access with an administrator-controlled list.

**Important difference:** the list proves "an administrator approved this Adobe account" — **not** current membership of
the Territory organisation. Remove leavers explicitly. (Enterprise/Federated IDs stop signing in when the company disables
them; personal Adobe IDs do not.)

## What replaces the Adobe validator (all evaluated server-side, nothing trusted from the client)
| Control | Implementation (`actions/capsule-auth/imsverify.js`) | Evidence |
|---|---|---|
| Signature | RS256 only; `kid` must be an IMS access-token key (`ims_na1-key-at-N`); public key from Adobe's published JWKS at the fixed `jwks_uri` `https://ims-na1.adobelogin.com/ims/keys`; `x5u`/`jku` never followed; unknown kids cannot force JWKS fetches | Live: real Adobe access token header `{alg RS256, kid ims_na1-key-at-1}`, key present in the JWKS, signature verified `true`; same certificate at `static.adobelogin.com/keys/prod/ims_na1-key-at-1.cer` |
| Issuer | claim `as = ims-na1` | live token |
| Audience | claim `client_id` must equal our SPA client id | live: the real token was refused for the wrong client (403). Note: IMS `/ims/validate_token/v1` (undocumented) does **not** check the client — so we never rely on it |
| Type / expiry | `type = access_token`; `created_at` not in the future (60 s skew); `created_at + expires_in` in the future; lifetime ≤ 48 h | tests |
| Scope | must contain `openid` | tests |
| Verified identity | `user_id` from the signed token **and** IMS userinfo `sub` must match | live: userinfo `sub == user_id`; forged `user_id` refused (401) |
| Revocation / liveness | documented IMS userinfo call with the token; 401/403 → refused; cached ≤ 5 min per token; IMS unreachable → 503 | tests (revoked → 401, outage → 503) |
| Authorisation | access list in App Builder State (`allowlist.js`), default deny, read on **every** request (immediate revocation), unreadable/corrupt → 503 | tests |
| Paid-work brake | kill switch (unchanged, fail-closed) | tests |
| Server credential | `final: true` now possible (no require-adobe-auth sequence) → requests cannot override `__ims_oauth_s2s` / `__ims_env`; params still rebuilt from scratch | manifest test; live check after deployment |
| Replay | bearer tokens are replayable within their validity by whoever holds them (inherent); limited by TLS, 24 h lifetime, userinfo re-check, immediate list removal, kill switch | — |
| Cross-origin / CSRF | Bearer header (no cookies) → no CSRF; no CORS headers are sent, so other web origins cannot read responses | — |
| Sign-in relay | unchanged: state hash + poll secret, single use, 5/10-min TTL, 6-digit browser-only confirmation code, 3 tries | callback replay script: 6/6 safe |

## Administration (no redeploy, no web endpoint)
Run in the backend checkout with `.env` (namespace credentials = the only way to change the list):
```
node scripts/capsule-users.js list
node scripts/capsule-users.js add <AdobeUserId> --label "Jane Designer" [--by "Admin"]
node scripts/capsule-users.js remove <AdobeUserId | key>
node scripts/capsule-users.js check <AdobeUserId>
node scripts/capsule-users.js audit [n]
```
Onboarding: the designer signs in once → the panel shows "not on the access list … Capsule ID: …@AdobeID" → they send
that ID to the admin → `add` → access on the next request. Confirm the person out-of-band; never add from an e-mail address.
State keys: `capsule-user.<sha256(userId)>` (entry with label, addedAt, addedBy, enabled), `capsule-audit.<ts>.<rand>`
(op, key prefix, label, by — no user ids; 365 days).

## Tests
Backend `npm test`: 10 suites / **217** tests, incl. 10 IMS-verification tests (tampering, foreign key, alg none/HS256/RS512,
id-token key, x5u/jku, key rotation, claims, revocation, outage, cache) and 5 access-list tests (default deny, disabled /
corrupt / unreadable, immediate removal, no admin route, CLI incl. audit). Plugin `node tools/tests/run.js`: 41 suites /
1,308 checks. Live (read-only, CLI token): real token accepted end-to-end when its client is treated as ours; refused for
the real SPA client; forged user_id refused.

## Verified vs. not yet verified — keep these apart
| Statement | Status | Evidence |
|---|---|---|
| Adobe access tokens are RS256 JWTs signed with a key from Adobe's published JWKS (`ims_na1-key-at-1`) | **verified live** with an existing Adobe token (aio CLI client) | signature check `true` against `/ims/keys` |
| The gateway's verifier accepts a genuine Adobe token end-to-end (signature, claims, userinfo) | **verified live**, but only with the CLI token and the CLI's client id temporarily treated as ours | real IMS calls, 2026-12-01 |
| The verifier refuses a genuine token issued to another client, and a forged `user_id` | **verified live** | 403 / 401 |
| All refusal paths (tampering, foreign key, alg, kid family, x5u/jku, claims, revocation, outage, cache, access list, CLI) | **verified offline** (217 backend tests) | `npm test` |
| A token issued to **our SPA client** (`4b051c75…`, scopes openid,AdobeID) through the full plugin flow (browser → callback → confirmation code → IMS token → gateway) | **NOT verified** — never run | needs deployment + InDesign test |
| IMS userinfo works with our SPA client id and its tokens | **NOT verified** | same |
| `final: true` blocks parameter overrides on the deployed action | **NOT verified** (platform behaviour) | post-deploy check |

## What changes to replace `require-adobe-auth` (all on `auth/allowlist-gateway`)
- `app.config.yaml` → `territory-capsule/api`: `require-adobe-auth: false`, `include-ims-credentials: true`, **`final: true`**.
  A scoped deploy overwrites the sequence `api` ("Adobe validator → `__secured_api`") with a plain web action; the
  then-orphaned `__secured_api` stays until removed (`aio rt action delete territory-capsule/__secured_api`, after the
  live test passed). Rollback = redeploy `api` from `auth/capsule-gateway`.
- `actions/capsule-auth/api.js`: `identity.js` (removed) → `imsverify.js` + `allowlist.js`; order: token → access list →
  kill switch → action. `settings.js`: fixed IMS host, JWKS URL, `as`, key-id pattern, cache times.
- Plugin `auth/allowlist-signin`: scope `openid,AdobeID`; 403 "not on the access list" shows the Capsule ID.
- Unchanged: `auth-callback` (relay + confirmation code), `ops.js`, parameter rebuilding, kill switch, Workflows, credentials.

## Assumptions that need an independent security review
1. `kid` family `ims_na1-key-at-N` + the fixed JWKS URL identify Adobe's access-token keys (documented for ID tokens;
   observed for access tokens) — mitigated by the mandatory userinfo check.
2. Claim semantics (`as`, `type`, `client_id`, `created_at`/`expires_in` in ms, `user_id`) as observed on live tokens.
3. IMS userinfo rejects expired and revoked tokens (expected OAuth behaviour; not documented as a revocation check).
4. A 5-minute userinfo cache is an acceptable revocation delay (access-list removal is immediate).
5. Only `ims-na1` tokens are expected (Territory users sign in through the NA1 cluster) — other clusters are refused.
6. Treating "admin-approved Adobe account" as authorisation instead of organisation membership is acceptable to Territory.
7. Namespace-credential holders are the only access-list administrators (no web admin route by design).

## Not verified yet (needs deployment approval + live tests)
- A real SPA token from the plugin (openid,AdobeID) through the deployed gateway; userinfo with the SPA client id.
- `final: true` behaviour on the deployed action (override attempt → 400).
- IMS rate limits for userinfo under load (cache: 5 min per token).
- Whether Adobe rotates `ims_na1-key-at-*` keys (handled: refetch after 5 min for unknown kids).
- Windows.

## What deployment would involve (separate approval)
`aio app deploy --action territory-capsule/api --action territory-capsule/auth-callback` from `auth/allowlist-gateway`
(baseline before/after), seed the list with the first admin-approved users, keep the kill switch paused until the live
sign-in test passes, plugin dev build from `auth/allowlist-signin` under the dev ID.
