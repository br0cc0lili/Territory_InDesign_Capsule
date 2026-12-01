# Operational runbook

All commands run from the backend checkout that holds `.env` / `.aio` (`~/territory-app`, or a worktree with those two
files symlinked — they are git-ignored). Values are never printed; scripts read them into memory only.

## 1. Deployment

### 1.1 Adobe Developer Console
Org **Bertelsmann - G+J - Territory** (IMS org 02EB721D588146F90A495DB8@AdobeOrg, console id 44531) → project
**Territory Automation** → workspaces:
- **Stage** — everything live today. Credentials: "Credential in Territory Automation - Stage" (OAuth Server-to-Server,
  Firefly API + Photoshop API) and the OAuth Single-Page App "Project 1796121784254A" (Adobe Express API beta, client
  `4b051c75…`, In Development).
- **Production** — empty (no credentials, nothing deployed).
- **ChooseSubjectTest** — old experiment (Server-to-Server only).
A different project, **Territory Production Workflow**, holds the custom-node work and its own Server-to-Server credential.

### 1.2 Safe scoped deployment (the ONLY allowed form)
```
node <handover>/tools/runtime-baseline.js before.json     # read-only fingerprint
aio app deploy --action <package>/<action> [--action <package>/<action> …]
node <handover>/tools/runtime-baseline.js after.json before.json   # must show only the intended change
```
`--action` implies no web assets, no extension publish and no deletion. Examples:
- Image Extension: `--action territory-app-extension/expand-image --action territory-app-extension/expand-status`
- Capsule gateway: `--action territory-capsule/api` (and `territory-capsule/auth-callback`)
Side effect to expect: the tool re-saves the other packages' definitions (version/updated only; parameters stay empty).

### 1.3 Never run an unfiltered `aio app deploy`
A full deploy syncs the whole project: it redeploys every action from the current checkout and **deletes** entities that
are not in that checkout's manifest (e.g. `territory-capsule` from a checkout without it), and it uploads web assets.

### 1.4 Rollback
- Capsule: `node scripts/capsule-killswitch.js off` (instant) → code rollback by redeploying the previous commit
  (`--action territory-capsule/api` / `--action territory-capsule/auth-callback`; versions and commits in
  `deploy-records/`) → last resort `aio rt action delete territory-capsule/api`, `…/__secured_api`, `…/auth-callback`,
  then `aio rt package delete territory-capsule`. None of this touches `territory-app` / `territory-app-extension`.
- Deployed today (2026-12-01): `territory-capsule` from `5a55513` (tag `backend/stage-2026-12-01-territory-capsule`),
  `territory-app` + `territory-app-extension` from `d4fac74` (tag `backend/stage-2026-12-01-territory-app`).
  Reference fingerprint: `deploy-records/runtime-baseline-2026-12-01-final.json`.
- Any action: check out the previously deployed commit (records in `<handover>/deploy-records/`) and run the same scoped deploy.

### 1.5 Post-deployment verification
Baseline diff (above); non-paid checks: `python3 -I <handover>/tools/postdeploy_checks.py <org>` for the
gateway; Image Extension probe `expand-status {probe:true}` → engine `creative-workflow`, canvas 3999, tiling true;
activation scan for tokens (should be 0).

## 2. Emergency stop, pause and resume paid operations
- Capsule gateway: `node scripts/capsule-killswitch.js status|off|on` (State key `capsule-cfg`; unreadable State =
  fail-closed). **Current: ENABLED** (since 2026-12-01 12:40 UTC; log `<handover>/deploy-records/killswitch-log.txt`).
- **Emergency stop (anyone with Stage access, no approval needed):** from the backend checkout run
  `node scripts/capsule-killswitch.js off`. Effective with the next request; running jobs can still be polled (read-only).
  Signed-in panels show "Territory · Paused by the administrator". Turning it back **on** needs the product owner.
  Log every change in `deploy-records/killswitch-log.txt`.
- Stop one user: remove them from the SPA credential's beta users / the Territory org (§6.2); their token stays valid
  for at most 24 h — use the kill switch if that is too long.
- Shared-key actions (TEST plugin / main builds): no switch. To stop them: rotate `PLUGIN_SHARED_KEY` (§6.5) — every
  client using the old key stops working — or disable Image Extension with `EXTENSION_WORKFLOW_ID: ''` + scoped deploy.

## 3. Diagnosing authentication failures (Capsule)
| Symptom | Meaning / action |
|---|---|
| Browser stays white on `ims-na1.adobelogin.com/ims/authorize…` | IMS answered an error to a non-http redirect → wrong client id (e.g. a Server-to-Server id). Probe with throwaway values (AUTH_PLAN history) |
| Error page "invalid_scope" at our callback | the plugin asked for a scope the client lacks (e.g. `read_organizations` — not needed; plugin 3eb2948 asks only `openid,AdobeID`) |
| 401 "missing authorization header" | no token sent |
| 401 "[ERR1202] User … does not belong…" | wrong org header / user not in org (Adobe validator) |
| 403 "not issued to Poster Batch Capsule" | token from another client (e.g. aio CLI) |
| 503 "paused by the administrator" | kill switch off |
| HTML 503 on `adobeio-static.net` | the CDN hides 403s — the plugin must call the gateway on `adobeioruntime.net` |
| Panel "Enter the 6-digit code" never succeeds | 3 wrong codes destroy the attempt — sign in again |

## 4. Firefly / Workflow errors

| Feature | Symptom | Where to look / what to do |
|---|---|---|
| Image Extension | "stopped — nothing was generated: … did not confirm Creative Workflow generation" | preflight probe failed: `expand-status {probe:true}` must answer engine `creative-workflow`, `configured`, canvas 3999×3999, tiling; check `EXTENSION_*` inputs in `app.config.yaml` and the deployed version (baseline) |
| Image Extension | refused by the canvas gate / "needs N workflow runs (max …)" | working size vs canvas; tiling (docs `IMAGE_EXTENSION_WORKFLOW.md` §2) — nothing was charged |
| Image Extension | job stuck / times out | `expand-status` polls the Workflow batch; long tiles: §3 of the same doc; Workflow Builder run history of "Image Extension" `6a7d8472…` |
| Image Extension | visible seam at the photo edge | seam matching (`matchSeams`, deployed v0.0.4) — compare with a disposable copy; "Use existing" reuses stored generations |
| Subject Detection | "upload already used" (409) / "upload not found" (404) | each upload is single-use; re-run Detect (uploads are cleaned up after a job) |
| Subject Detection | batch fails / empty results | `capsule-detect-status` result view; Workflow "Detect Focal Point" (`CAPSULE_WORKFLOW_ID`) run history; results are matched by position, never by file name |
| Placement | plans differ from local placement | expected: Workflow placement runs in **shadow mode** (compare only); docs `WORKFLOW_PLACEMENT.md`, Execute Script bundle `tools/workflow/placement-script/` |
| Placement | "Template layout changed / differs" | template geometry check (`render.js` `matchProductToTemplate`); Regenerate the product |
| Any | 401 "invalid plugin key" | TEST/main build has an old key (after rotation update `backend.config.json`) |
| Any (gateway) | 503 "paused by the administrator" / "can't be checked" | kill switch off / State unreachable (RUNBOOK §2) |
- `firefly-auth-check` (shared key) reports whether the S2S credential gets a token and has `firefly_api, ff_apis`.
- Workflow jobs: job records in App Builder Files; `*-status` actions return the Workflow batch status; Workflow Builder
  shows run history per published Workflow (Image Extension `6a7d8472…`, placement `0af4149c…`, detection: see
  `CAPSULE_WORKFLOW_ID` in `app.config.yaml`).
- Image Extension refused before generation = plugin preflight (canvas/engine mismatch) — nothing was charged.

## 5. Runtime logs
`aio app logs` / `aio rt activation list` / `aio rt activation get <id>` from the backend checkout. Note: Adobe Runtime
records only **failed** blocking web calls by default; the gateway returns all outcomes as normal responses so that user
tokens are never stored in failure records. Never paste activation records into tickets without checking for tokens.

## 6. Users, credentials, recovery
### 6.1 Authorised users (today)
Shared key: whoever has a build with `backend.config.json`. Capsule (working since 2026-12-01): Adobe validator =
Territory org member + token of client `4b051c75…`; while the SPA credential is In Development only its **beta users**
can sign in (Developer Console → Territory Automation → Stage → OAuth Single-Page App credential → beta users). Paid work
uses the workspace's Server-to-Server credential (Firefly API + Photoshop API, credits from GenCreditsPool_Territory);
users never need their own Firefly entitlement. To change Firefly access: Admin Console product profile of the S2S
credential (System Administrator). Allowlist alternative: AUTH_ALLOWLIST.md.
### 6.2 Revoking a user
Shared key: rotate the key (affects everyone). Capsule: remove the user from the product profile / beta users
(Admin/Developer Console); with the allowlist branch: `node scripts/capsule-users.js remove <id>`.
### 6.3 Deployment failure
Re-run the same scoped deploy; compare baselines; if an existing action changed unexpectedly, redeploy it from its
recorded commit (`dev/extension-seam-fix` d4fac74 for territory-app + extension as of 2026-11-26).
### 6.4 What must never be committed
`.env`, `.aio`, `plugin/backend.config.json`, `console.json`, workspace JSON downloads, `.ccx` files containing a key,
activation dumps, test outputs with client material.
### 6.5 Credential rotation (securely)
- `PLUGIN_SHARED_KEY`: generate a new random value, put it in `.env`, scoped redeploy of **all** key-gated actions
  (both packages), update the TEST plugin's `backend.config.json` by hand (not via chat), verify, then destroy old copies
  (copies listed in SECURITY_REMEDIATION.md §2).
- Server-to-Server client secret: Developer Console → credential → generate new secret → `aio app use` (refresh `.env`)
  → scoped redeploy of every `include-ims-credentials` action → verify `firefly-auth-check` → delete the old secret.
- Runtime namespace auth (`AIO_runtime_auth`): via Developer Console/Adobe support when ownership changes.
