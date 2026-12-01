# Release notes and final Stage state (2026-12-01)

## 1. Poster Batch Capsule 1.3.0
**Code:** branch `release/capsule-1.3.0`, commit `3eb2948` (tag `capsule-1.3.0-stage-verified`).
**Package identity (set at build time):** id `com.bertelsmann.posterbatch.capsule`, version 1.3.0, name "Poster Batch Capsule".
**Status:** live Adobe sign-in verified on Stage. **Not packaged, not distributed.** For blockers see
RELEASE_CHECKLIST.md, Release B.

### Contents compared with Original 1.0.1
- **Batch generation** (Excel → template → one INDD per product → review → Commit → JPG export), with:
  - the Commit safety checks: SHA-256 fingerprint, contrast review, warnings acknowledged in the product dialog;
  - Unicode-safe path matching (NFC/NFD).
- **Subject Detection:** import/paste Capsule JSON, or "Detect with Creative Workflow"; the Subject & Layout editor.
- **Placement:** local placement plans; Workflow placement in shadow mode (compare only).
- **Image Extension** through the published Creative Workflow: 3999 px canvas gate, tiling, seam matching, and
  "Use existing" (reuses stored generations at no cost).
- **Auto Text Color:** APCA contrast, one shared colour for headline and subline, a generation history.
- **Adobe sign-in** (no shared key in the package):
  - flow: system browser, then OAuth PKCE, then a 6-digit confirmation code entered in the panel;
  - session kept in UXP Secure Storage and re-validated with `whoami` at every start;
  - "Reconnect" after 24 h (there are no refresh tokens, by design).

### Changes in the final two commits (since `auth/team-signin` `8e7f9c2`)
- `71b6695`:
  - the plugin requests only `openid,AdobeID` (Adobe refuses `read_organizations` for our client, and the gateway does
    not need it — verified live);
  - clear message when an account is refused.
- `3eb2948`: `auth-callback` start/poll go to the direct Runtime host (`adobeioruntime.net`). The CDN host
  (`adobeio-static.net`) turns 403s into HTML 503s. The browser redirect URI stays on the CDN host.

### Tests
- Plugin: `node tools/tests/run.js` → 41 of 41 suites (1,309 checks).
- Backend `5a55513`: `npm test` → 10 of 10 suites, 209 of 209.

## 2. Stage deployment (namespace `44531-territoryautomation-stage`)
| Package / action | Version | Source commit | Notes |
|---|---|---|---|
| `territory-capsule/api` | 0.0.1 (sequence) | — | `/adobeio/shared-validators-v1/app-registry` → `territory-capsule/__secured_api` (unchanged since 2026-11-30) |
| `territory-capsule/__secured_api` | **0.0.2** | `5a55513` | deployed 2026-12-01: SPA client id `4b051c75…` (was the wrong S2S id `ac39e2e7…`) |
| `territory-capsule/auth-callback` | **0.0.2** | `5a55513` | deployed 2026-12-01: browser-only 6-digit confirmation code (fix for a code-pickup attack) |
| `territory-app` (16 actions) | unchanged | `d4fac74` | tag `backend/stage-2026-12-01-territory-app` |
| `territory-app-extension` (3 actions) | unchanged | `d4fac74` | Image Extension, seam matching v0.0.4 |
| Kill switch (State `capsule-cfg`) | **ENABLED** | — | turned on 2026-12-01 after every security check passed (log: `deploy-records/killswitch-log.txt`) |

Deploy record: `deploy-records/2026-12-01_DEPLOY-api-clientid-fix.md`. Runtime fingerprint after the handover:
`deploy-records/runtime-baseline-2026-12-01-final.json`.

The allowlist gateway (`backend/auth/allowlist-gateway`) is **not deployed** and stays experimental.

## 3. Build and load Capsule 1.3.0
No build step is needed (plain JavaScript). You only set the package identity.
```
git clone https://github.com/br0cc0lili/Territory_InDesign_Capsule.git territory && cd territory
git checkout release/capsule-1.3.0 && node tools/tests/run.js            # 41/41
mkdir -p ../capsule-1.3.0 && git archive release/capsule-1.3.0 plugin | tar -x -C ../capsule-1.3.0
cd ../capsule-1.3.0/plugin
# manifest.json: set "id" → com.bertelsmann.posterbatch.capsule, "name" → Poster Batch Capsule,
#                "version" → 1.3.0, panel label → Poster Batch Capsule (nothing else changes)
ls backend.config.json 2>/dev/null && echo "REMOVE IT — never ship the shared key"      # must print nothing
```
- **Developer load:**
  1. UXP Developer Tools → Add Plugin → choose `manifest.json` → Load.
  2. In InDesign: Window → Plugins → Poster Batch Capsule.
  3. Click Sign in with Adobe, finish the login in the browser, then type the 6-digit code shown in the browser into the panel.
  4. Expect "Territory · Connected".
- **Package (only after approval):** UXP Developer Tools → ••• → Package → `.ccx`. Record the SHA-256 of the package and of
  every file.
- **Never** use the Original's id `com.bertelsmann.posterbatch` or the TEST id `…capsuletest`.
- `plugin/team.config.json` holds public values only:
  - `apiUrl` `https://44531-territoryautomation-stage.adobeioruntime.net/api/v1/web/territory-capsule/api`;
  - `callbackUrl` `https://44531-territoryautomation-stage.adobeio-static.net/api/v1/web/territory-capsule/auth-callback`;
  - `imsClientId` `4b051c75452342aa9a1cb038ddf3cec4`;
  - `orgId` `02EB721D588146F90A495DB8@AdobeOrg`.

## 4. Working Adobe OAuth configuration
- **Developer Console:** project "Territory Automation" → workspace **Stage** → credential "OAuth Single-Page App"
  (API: Adobe Express API – Firefly Services (beta)). Client id `4b051c75452342aa9a1cb038ddf3cec4` (public, no secret,
  PKCE). The redirect URI must match the `callbackUrl` above.
- **Scopes requested:** `openid,AdobeID`. Not requested: `read_organizations` (IMS refuses it for this client).
- **Status "In Development":** only the credential's **beta users** can sign in. Add or remove them under Console → credential
  → beta users. Moving to production needs Adobe review / admin promotion (RELEASE_CHECKLIST B1).
- **The gateway accepts a request only when all of the following hold:**
  1. Adobe's validator accepts the token and the user belongs to the org named in `x-gw-ims-org-id`.
  2. `identity.js` confirms the org is Territory `02EB721D588146F90A495DB8@AdobeOrg`, the token was issued to client
     `4b051c75…`, and the token type and expiry are valid.
  3. The kill switch is on (except for read-only status polls).
  The action then runs with server-side configuration only.
- **Firefly / Workflow access:** paid work runs with the workspace's OAuth Server-to-Server credential (Firefly API +
  Photoshop API), never with the user's token.
  - The plugin user only needs a Territory Adobe account and beta-user access.
  - Credits come from the org's Firefly pool (GenCreditsPool_Territory).
  - Paid gateway operations: `capsule-detect`, `capsule-place`, `extension-expand-image` (status polls are read-only).

## 5. Verified on 2026-12-01 (no paid calls)
**Unauthenticated checks (`postdeploy_checks.py`): 10 of 10 pass**
- No token → 401.
- Forged `__ow_headers` → 400.
- Wrong org → 401.
- A Territory token issued to a different client (aio CLI) → 403, for `whoami` and for a paid action.
- Callback page security headers are set; a second start → 409; a wrong poll secret is refused.

**Checks with the signed-in user, run inside the panel (the token never left it)**
- `whoami` 200 with `serverReady`.
- Wrong org → 401 ERR1202; missing org header → 401; tampered token → 401; no token → 401.

**After the kill switch was turned on**
- The panel shows "Territory · Connected".
- Activation records: 0 tokens.
- The 19 existing actions are byte-identical to the baseline taken before the deploy.

**Not verified: any paid operation through the gateway.** No paid Firefly or Workflow call was made (owner's decision).
That is the first job for the next developer (RELEASE_CHECKLIST B3).
