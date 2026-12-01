# Poster Batch Capsule — automatic Adobe sign-in (plugin branch auth/team-signin @ c32625a)

Not deployed, packaged or distributed. Backend unchanged (Stage territory-capsule @ 02670ac).

## What is possible with the current setup (checked)
| Mechanism | Status |
|---|---|
| Credential type | OAuth **Single-Page App** (client ac39e2e7…, PKCE, no secret) — Adobe issues **no refresh token**; access token 24 h |
| UXP Secure Storage (InDesign 21.6 / UXP 9.3, macOS) | API present (setItem/getItem/removeItem/clear); encrypted per OS user, per plugin; Adobe: treat as a cache, not secret from the OS user |
| Reuse InDesign's own Adobe sign-in | **Not possible**: `require("uxp").userInfo` does not exist in this InDesign; no UXP API exposes an IMS token |
| IMS `prompt=none` | Supported by IMS, but with the system browser it still opens a browser tab → not used automatically |
| Hidden WebView silent auth | Not viable: a WebView has its own cookie store (no browser / company SSO session) |
| Live browser sign-in in InDesign | **Not yet tested** (the 2026-11-30 host test was prepared, the user has not signed in yet) |

## Implemented (offline-tested)
State machine: initializing → restoring-session → silent-authentication → authenticated | interaction-required | unauthorised | error.
- Panel opens → restore the session from Secure Storage → whoami on the gateway → "Territory · Connected". No browser, no click.
- Cache record (ASCII JSON, no name/e-mail): token, expiry, client id, org, gateway host, sha256(user_id). Rejected and
  deleted when expired (< 5 min left), corrupted, for another client/org/host, issued to another app, not the recorded
  user, or when the server's identity differs (cross-account guard).
- Server answers: 200 → authenticated (paused shown if the kill switch is off); 401 → deleted, Reconnect (after a fresh
  sign-in: unauthorised); 403 → unauthorised + "Use another account" (prompt=login); unreachable / 5xx → error + Retry
  (cache kept, features off).
- Never opens a browser by itself. Reconnect / Sign in = one click; an existing Adobe browser session completes it.
- Sign-out: memory + Secure Storage cleared, IMS `/ims/revoke` requested (best effort).
- Paid features only in state `authenticated` with ≥ 2 h left (unchanged rule).

## When a designer still clicks
1. First use on a machine / OS account.
2. Once the 24 h token has expired (next panel open, or while open) → "Reconnect" (usually no typing).
3. After Sign out, after "revoked", or when Secure Storage is unavailable (then after each InDesign restart).
4. Switching accounts / unauthorised account.

## Host test plan (needs go-ahead; dev ID only; save open documents first)
H1 load dev build c32625a (guard: sign-in, whoami, probe, revoke only) · H2 first sign-in → Connected, Secure Storage
written (status().persistent) — watch for a macOS keychain prompt · H3 close/reopen panel → no browser · H4 ⟳ Reload →
restored · H5 restart InDesign → restored without browser · H6 kill switch off/on → "Paused" / back · H7 Sign out →
storage cleared, revoke result · H8 offline (Wi-Fi off) → error + Retry · H9 corrupt the stored value via CDP → deleted,
sign-in needed · H10 second account / unauthorised colleague · Windows: no environment available.

## Phase 2 proposal (not implemented): backend-managed refresh tokens
Needs an OAuth **Web App** credential (client secret, `offline_access` scope) + a token broker in territory-capsule:
code exchange and refresh on the server; refresh token kept server-side (State, encrypted), the plugin holds only a
random session handle in Secure Storage. Benefit: no daily Reconnect while the refresh token is valid. Cost: new
credential + redirect URI, client secret on the server, long-lived refresh tokens to protect and revoke, new actions to
deploy and review. Worth it only if the daily one-click Reconnect proves disruptive.
