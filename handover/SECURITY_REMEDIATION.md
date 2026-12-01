# Paid-API security remediation: the shared `x-plugin-key`

Nothing in this plan has been executed. Every step that changes credentials or Runtime needs the owner's approval.

## 1. Current exposure
- 14 web actions (`require-adobe-auth: false`) accept any request carrying `x-plugin-key = PLUGIN_SHARED_KEY`
  (constant-time check in `actions/image-extension/gate.js`). There is **no user identity, no rate limit, no quota and no
  kill switch** on this path. The key is a client-side value: every copy of `backend.config.json` grants full use.
- Paid actions reachable with the key (they run under the workspace's OAuth Server-to-Server credential,
  license pool "GenCreditsPool_Territory"):

| Action | Cost driver | Notes |
|---|---|---|
| `territory-app/expand-image` | Firefly Generative Expand (direct API) | older path |
| `territory-app/subject-mask` | Photoshop API remove-background | older path |
| `territory-app/capsule-detect` | Creative Workflow batch (Detect Focal Point), 1 run per photo, ≤100 photos | |
| `territory-app/capsule-place` | Creative Workflow batch (placement) | |
| `territory-app-extension/expand-image` | Creative Workflow "Image Extension" (Firefly expand), 1 run per tile | |
| `territory-app-extension/expand-status` | starts the next tile's Workflow run | |
| `*-upload-url` (2 + 1) | App Builder Files storage only | abuse = storage filling |
| `expand-status`, `subject-status`, `capsule-*-status`, `firefly-auth-check`, `workflow-image-url` | no generation | status/diagnostics/read URLs |
- Possible abuse by anyone holding the key: unlimited paid generations billed to Territory, Workflow quota exhaustion,
  storage filling; no attribution.

## 2. Where the key is (found on this Mac, 2026-12-01)
| Copy | Distributed? |
|---|---|
| `~/territory-app/.env` (+ worktree symlinks) | no (server config) |
| `Territory_Capsule_TEST_Plugin/backend.config.json` | no (developer load on this Mac) |
| `Territory_InDesign_Plugin/plugin/backend.config.json`, `Territory_InDesign_Plugin-phase-g/plugin/backend.config.json` | no (git-ignored checkouts) |
| `Territory_Backups/2026-11-19/…/backend.config.json` | no (backup) |
| **`HEX x Adobe/Territory_InDesign_Plugin 2.zip`** (contains `plugin/backend.config.json`) | **unknown — if this zip was ever sent or uploaded, treat the key as leaked** |
- The distributed Original `.ccx` (`PosterBatchGenerator_1.0.1.ccx`) and the installed 1.0.1 contain **no** key and make no
  network calls. No `.ccx` of a 1.2.5 / TEST build was found. Unknown: whether 1.2.5 dev builds were shared with colleagues
  — ask the team.

## 3. Remediation plan (no production functionality depends on the key today: the only user is the TEST plugin)
| Phase | Change | Breaks | Approval |
|---|---|---|---|
| **0 — now, no change** | Confirm with the team whether `Territory_InDesign_Plugin 2.zip` or any 1.2.5/TEST build left this Mac; delete stray copies listed above except `.env` + TEST config | nothing | owner |
| **1 — rotate the key** | New random 32-byte value in `.env`; scoped redeploy of all key-gated actions in both packages (baseline before/after; the code is unchanged = `dev/extension-seam-fix` d4fac74); update the TEST plugin's `backend.config.json` by hand; verify one non-paid call; destroy old copies | every old copy (zip, old builds) stops working **immediately**; TEST works after its update | owner + Adobe admin |
| **2 — spend guard on the shared-key path** | Add to `gate.js`: the same State kill switch (`capsule-cfg`, fail-closed) and a global daily cap for the paid actions; scoped redeploy | nothing (TEST keeps working within the cap) | owner |
| **3 — retire the shared key** | Once Capsule sign-in (gateway or allowlist gateway) is live and TEST/Capsule use it: set the 14 actions to `web: 'no'` (the gateway runs their code in-process and does not need them as web actions) or delete them; remove `PLUGIN_SHARED_KEY` | TEST must switch to sign-in first | owner |
| **Optional** | Rotate the Server-to-Server client secret at the ownership change (RUNBOOK §6.5) | nothing if done with `aio app use` + scoped redeploy | owner + Adobe admin |

Old plugin copies are stopped only by rotation (Phase 1) or retirement (Phase 3) — there is no way to revoke a single copy.
Additional server-side authorisation on the existing actions is required in the long run (Phase 3 via the gateway); Phase 2
limits damage until then without breaking TEST.
