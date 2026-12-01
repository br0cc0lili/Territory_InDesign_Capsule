# 2026-12-01: Stage deploy of `territory-capsule/api` (Client ID fix) and kill switch ON

**Approved by:** the owner ("fix the Stage Gateway Client ID mismatch and deploy the minimal update"). The final handover
request approved turning the kill switch on once the security checks passed.

## Cause
The panel showed "This Adobe token was not issued to Poster Batch Capsule". The deployed gateway (`02670ac`) pinned
`SPA_CLIENT_ID` to `ac39e2e7…`, which is a Server-to-Server client id of another project. Between `02670ac` and
`5a55513`, the only change to the api bundle is `SPA_CLIENT_ID` → `4b051c75…`, plus an unused setting.

## Deploy
- **Source:** `backend/auth/capsule-gateway` `5a55513` (clean worktree). Simulated first: only `api` + `__secured_api`.
- **Command:** `aio app deploy --action territory-capsule/api`. Scoped: no web assets, no publish, no deletion.
- **Result:**
  - `__secured_api` 0.0.1 → **0.0.2**;
  - the `api` sequence is unchanged (0.0.1: `/adobeio/shared-validators-v1/app-registry` → `__secured_api`);
  - `auth-callback` is still 0.0.2;
  - the 19 existing actions are byte-identical;
  - the package definitions were re-saved (version/updated only, 0 parameters);
  - the parameter names of `__secured_api` are unchanged (`__ims_env`, `__ims_oauth_s2s`).
- **Baselines:** `baseline-pre-clientfix.json` → `baseline-post-clientfix.json` → `runtime-baseline-2026-12-01-final.json`
  (this folder).

## Verification
- **`postdeploy_checks.py`: 10 of 10 pass.**
- **Activation scan:** 0 tokens.
- **Live sign-in in InDesign** (dev build of `3eb2948`, id `…capsule`):
  - request trail: start → poll → 6-digit code → IMS token → `whoami` 200 → userinfo;
  - the only call that was blocked was a deliberate test.
- **Checks inside the panel, with the user's token:**
  - `whoami` 200 (`serverReady` true);
  - wrong org → 401 ERR1202, no org header → 401, tampered token → 401, no token → 401.
- **Kill switch:** `node scripts/capsule-killswitch.js on` → `enabled`. After re-validation the panel showed
  **"Territory · Connected"**.
- **Runtime after the kill switch:** identical to after the deploy (the kill switch is State only).
- **Paid calls:** none.

## Rollback / emergency stop
- **Stop paid work:** `node scripts/capsule-killswitch.js off`. It takes effect on the next request; signed-in panels show
  "Paused by the administrator".
- **Code rollback:** check out `02670ac` → `aio app deploy --action territory-capsule/api`. This restores the wrong client
  id, so every sign-in is refused (a safe but non-working state).
