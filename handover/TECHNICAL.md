# Technical documentation

Existing in-repo docs remain the reference for the user-facing plugin (`Territory_InDesign_Plugin/README.md`,
`docs/ARCHITECTURE.md` (650 lines), `docs/INSTALL_GUIDE.md`, `docs/USER_GUIDE.md`) and for Capsule
(`Territory_InDesign_Capsule/docs/`: `CAPSULE_SUBJECT_PLACEMENT.md`, `LAYOUT_GEOMETRY.md`, `WORKFLOW_PLACEMENT.md`,
`HANDOFF_PHASE_G.md`). This file connects them and adds the backend, auth and operations side.

## 1. System overview

```
InDesign (UXP panel)                       Adobe I/O Runtime (Stage namespace 44531-territoryautomation-stage)
 ├─ Original 1.0.1  ── offline only        ├─ territory-app            (16 actions, mostly shared-key gated)
 ├─ TEST plugin ── x-plugin-key ─────────► ├─ territory-app-extension  (3 actions, Image Extension via Workflow)
 └─ Capsule dev ── Adobe sign-in ────────► └─ territory-capsule        (auth-callback, api gateway; kill switch ENABLED)
                                                   │ include-ims-credentials (OAuth Server-to-Server, Firefly + Photoshop API)
                                                   ▼
                                    Adobe Firefly Services / Photoshop API / published Creative Workflows (Workflow Builder)
                                    App Builder Files (uploads, job records)   App Builder State (kill switch, sign-in attempts)
```

## 2. Plugin (frontend)

- Entry points: `plugin/manifest.json` (UXP manifest v5, host `ID` ≥ 18.0, one panel `posterBatchPanel`),
  `plugin/index.html` (panel markup), `plugin/js/index.js` (panel wiring; loads every other module with
  `require("./js/<module>.js")`), `plugin/css/style.css`.
- Config files in `plugin/` (all optional):
  - `backend.config.json` — **git-ignored, contains the shared key**; TEST/main builds only.
  - `team.config.json` — Capsule sign-in (public values: gateway URL, callback URL, SPA client id, org id).
    If present, the plugin uses Adobe sign-in and ignores `backend.config.json`.
  - `workflow.config.json` — public Workflow ids / Workflow Builder links.
- Modules (branch `release/capsule-1.3.0`): `render.js` (generate/extend/export, 4.3k lines), `datamerge.js` (template
  preparation), `matcher.js` (Excel row ↔ photo), `merge.js`, `templatetype.js` (DANIS/Service), `placement.js`,
  `subjectzone.js` (red subject frame), `capsule.js` (Capsule JSON subject data), `capsuleeditor.js` + `subjectpicker.js`
  (Subject & Layout editor), `capsulepaste.js`, `layoutgeometry.js`, `productgeometry.js`, `placementplan.js`
  (placement plans), `imageextension.js` + `extensioncanvas.js` (Image Extension), `workflowdetect.js` /
  `workflowplacement.js` (Creative Workflow detection / shadow placement), `textcolor.js` + `colorpalette.js`
  (Auto Text Color, APCA), `subject.js` (backend connection loader), `teamauth.js` (Adobe sign-in), `lib/xlsx.full.min.js`.
- Storage: UXP `localStorage` (panel selections/statuses per plugin ID), UXP Secure Storage (Capsule session only),
  the **output folder** (INDDs, JPGs, `capsule_subjects.json`, placement plans, logs) — the output folder is the only state
  shared between plugin IDs; never point two plugins at the same output folder at once.

## 3. Backend (`~/territory-app`, App Builder app "Territory Automation", Stage workspace)

Config: `app.config.yaml` (packages, inputs, annotations), `.env` + `.aio` (git-ignored; Runtime namespace auth,
Server-to-Server credential, `PLUGIN_SHARED_KEY`).

| Package / action | Purpose | Gate | Paid? |
|---|---|---|---|
| `territory-app/generate-asset`, `publish-events` | App Builder samples (require-adobe-auth) | Adobe validator | no |
| `territory-app/get-upload-url`, `subject-upload-url` | presigned upload URL (App Builder Files) | shared key | no |
| `territory-app/expand-image`, `expand-status` | direct Firefly Generative Expand (older path) | shared key | **yes** |
| `territory-app/subject-mask`, `subject-status` | Photoshop API remove-background mask (Center Subject, older) | shared key | **yes** |
| `territory-app/firefly-auth-check` | diagnostic: does the S2S credential get a token | shared key | no |
| `territory-app/workflow-image-url` | temporary read URL for a Workflow input | shared key | no |
| `territory-app/capsule-detect`, `-status` | Creative Workflow "Detect Focal Point" batch (subject detection) | shared key | **yes** |
| `territory-app/capsule-place`, `-status` | Creative Workflow placement (shadow mode) | shared key | **yes** |
| `territory-app-extension/get-upload-url`, `expand-image`, `expand-status` | Image Extension through the Creative Workflow "Image Extension" (tiling, seam matching) | shared key | **yes** |
| `territory-capsule/auth-callback` | sign-in relay (PKCE code pickup) — public by design | none (no secrets, no paid work) | no |
| `territory-capsule/api` (= sequence Adobe validator → `__secured_api`) | gateway for the Capsule plugin; runs the existing action code in-process | Adobe sign-in + client id + kill switch | via the actions |

Shared code: `actions/utils.js`, `actions/image-extension/{gate,auth,firefly,canvas,workflow-extension}.js`,
`actions/capsule/{workflow,placement}.js`, `actions/subject/{box,photoshop}.js`, `actions/capsule-auth/*`.
Credential use: actions with `include-ims-credentials: true` receive the workspace's **OAuth Server-to-Server** credential
(Firefly API + Photoshop API) as `__ims_oauth_s2s`; `image-extension/auth.js` gets tokens via `Core.AuthClient`.
Workflow / node ids are inputs in `app.config.yaml` (public ids) — for the gateway they are bundled from
`actions/capsule-auth/workflow-config.json` (a test asserts both match).

## 4. Pipelines

- **Generate (offline, all versions):** Excel → `matcher.js` → template copy (`datamerge.js`) → `render.js` fills one INDD
  per product → review → Commit (Capsule builds: SHA-256 fingerprint, contrast review) → Export JPG.
- **Subject detection (Capsule):** import/paste Capsule JSON (`capsule.js`) or "Detect with Creative Workflow":
  `subject-upload-url` → PUT photo → `capsule-detect` (one Workflow batch) → poll `capsule-detect-status` → boxes stored
  through `capsule.js`; designer adjustments in the Subject & Layout editor are authoritative.
- **Placement (Capsule):** local placement plans (`placementplan.js`); Workflow placement runs in **shadow mode**
  (`capsule-place` / `-status`, compared, not applied automatically).
- **Image Extension:** plan per page (`imageextension.js`), canvas gate + tiling (`extensioncanvas.js` / backend
  `canvas.js`), `get-upload-url` → `expand-image` (Workflow run per tile) → poll `expand-status` (next tile, assembly,
  seam matching) → download → placed on the Extend layer; "Use existing" reuses stored generations without the backend.
  Preflight probe `expand-status {probe:true}` must answer engine `creative-workflow` and the plugin's canvas (3999).
- **Auto Text Color:** palette (`colorpalette.js`) + APCA contrast (`textcolor.js`), recorded at Generate.

## 5. Authentication and authorisation

- **Shared key (TEST/main, Stage today):** `x-plugin-key` header = `PLUGIN_SHARED_KEY` (constant-time check in
  `image-extension/gate.js`). No user identity, no limits. Anyone holding the key can start paid work. Labelled
  "STAGE PROTOTYPE" in code.
- **Capsule sign-in (dev):** system browser + OAuth PKCE (SPA credential `4b051c75…`, Territory Automation / Stage) →
  `auth-callback` relay (state hash + poll secret, single use, 5/10-min TTL, **6-digit browser-only confirmation code**,
  3 tries) → plugin exchanges the code at Adobe IMS (scopes `openid,AdobeID`) → `api` gateway: Adobe validator
  (`require-adobe-auth`; accepts these tokens, verified live 2026-12-01) → `identity.js` (Territory org pinned, our client id, token type/expiry) → kill switch → existing
  action code with params rebuilt from scratch (no request can override server config; `__ims_env` pinned `prod`).
  Session cached in UXP Secure Storage, re-validated with `whoami` on every start; Reconnect after 24 h (no refresh tokens).
- **Status: working on Stage since 2026-12-01** (deploy record `2026-12-01_DEPLOY-api-clientid-fix.md`). IMS refuses
  `read_organizations` for the SPA client, but it is not needed. The allowlist alternative (AUTH_ALLOWLIST.md) stays
  experimental and undeployed.

### 5.1 Endpoints (Stage)
| Endpoint | Method / body | Auth |
|---|---|---|
| `https://44531-territoryautomation-stage.adobeioruntime.net/api/v1/web/territory-capsule/api` | POST `{action, input}`; actions `whoami`, `subject-upload-url`, `capsule-detect`(-status), `capsule-place`(-status), `get-upload-url`, `extension-expand-image`, `extension-expand-status` | `Authorization: Bearer <user token>` + `x-gw-ims-org-id: 02EB721D588146F90A495DB8@AdobeOrg` |
| `https://44531-territoryautomation-stage.adobeio-static.net/api/v1/web/territory-capsule/auth-callback` | GET = OAuth redirect URI (browser) | none (public relay) |
| `https://44531-territoryautomation-stage.adobeioruntime.net/api/v1/web/territory-capsule/auth-callback` | POST `{action: "start"}` / `{action: "poll"}` (plugin) | state hash + poll secret |
| `https://44531-territoryautomation-stage.adobeioruntime.net/api/v1/web/territory-app/<action>`, `…/territory-app-extension/<action>` | existing actions (TEST / main builds) | `x-plugin-key` (shared key) |

`whoami` answers `{user, enabled, serverReady}` (`user` = first 8 hex of sha256(user id); `enabled` = kill switch).

## 6. Runtime configuration and State

- `.env` key **names** (values never in docs): `AIO_runtime_namespace`, `AIO_runtime_auth`, `AIO_runtime_apihost`,
  `IMS_OAUTH_S2S_CLIENT_ID`, `IMS_OAUTH_S2S_CLIENT_SECRET`, `IMS_OAUTH_S2S_ORG_ID`, `IMS_OAUTH_S2S_SCOPES`,
  `PLUGIN_SHARED_KEY`, `SERVICE_API_KEY`, `AIO_ims_contexts_…` (workspace credential mirror written by `aio app use`).
- App Builder **State** keys: `capsule-cfg` (kill switch `{"enabled": false}`), `capsule-auth.<id>` (sign-in attempts,
  10 min), `capsule-auth.<id>.t<n>` (confirmation-code tries), `capsule-auth-show.<ref>` (code shown in the browser, 5 min).
- App Builder **Files**: `image-extension/uploads/…`, `subject/uploads/…`, Workflow job records (cleaned by the actions).

## 7. Development

> Branch map and recommended starting points: **BRANCHES.md** (supersedes the table in §7.2, which records the
> state before the GitHub migration).

### 7.1 Requirements
macOS (only platform tested), InDesign 2026 (21.6, UXP 9.3), Adobe UXP Developer Tools, Node 20 (nvm), `@adobe/aio-cli`
11.x, Python 3 (dev scripts). Runtime actions run on `nodejs:22`.

### 7.2 Repositories and branches
All lines below are also in **https://github.com/br0cc0lili/Territory_InDesign_Capsule** (backend as `backend/*`, workflow nodes as `production-workflow/*`; MIGRATION_PLAN.md §3).
| Repo (path) | Remote | Key branches (commit) |
|---|---|---|
| Plugin `Territory_InDesign_Plugin` (+ worktrees `-auth`, `-ui*`, `-integration`, `-phase-g`, `-textcolor-review`) | github.com/ziyan-z/Territory_InDesign_Plugin | `main` f61b199 (pushed) · Original 1.0.1 = `340d841` · `ui/commit-ack` 063b376 (TEST = 5d0bea2 + NFC fix) · `ui/editor-warnings` 097e9b6 · **`auth/team-signin` 8e7f9c2** · `auth/allowlist-signin` 71b6695 (alternative auth) · `integration/seam-textcolor` 58675b4 · `dev/extension-seam-fix` 1f49492 — all except main/env are unpushed |
| Capsule docs/dev `Territory_InDesign_Capsule` | github.com/br0cc0lili/Territory_InDesign_Capsule | `dev/workflow-apply` d21b5e1 (ancestor of ui/commit-ack), `dev/placement-shadow` ac3dcb7 (Phase G handoff doc) — unpushed |
| Backend `~/territory-app` (+ worktree `~/territory-app-auth`) | github.com/br0cc0lili/Territory_app | `main` 757b6e1 (pushed) · `dev/extension-seam-fix` d4fac74 (= deployed territory-app / extension code) · **`auth/capsule-gateway` 5a55513** (gateway; deployed = 02670ac) · `auth/allowlist-gateway` 32cbfda (alternative: own token verification + access list, worktree `~/territory-app-allowlist`) — unpushed |
| Workflow custom nodes `Territory_Production_Workflow` | github.com/br0cc0lili/Territory_Production_Workflow | separate FFCPE custom-node project (own Adobe project "Territory Production Workflow") |
| Dev tools `Territory_Dev_Tools` (owner's Mac only) | none | UDT/CDP drivers, release/auth scripts, host-test plans — the parts you need are in `<handover>/tools/` and `<handover>/deploy-records/` |

Local git bundles of every repository (owner's Mac): `Territory_Handover/bundles/*.bundle`.

### 7.3 Local setup (receiving developer, own accounts)
```
git clone https://github.com/br0cc0lili/Territory_InDesign_Capsule.git territory && cd territory
git worktree add ../territory-backend backend/auth/capsule-gateway && cd ../territory-backend   # backend line (own folder)
npm install
aio login                                  # your own Adobe ID (Developer role required)
aio app use                                # choose org "Bertelsmann - G+J - Territory" → project "Territory Automation" → workspace "Stage"
                                           # → writes .env and .aio locally (git-ignored); answer "merge" if asked
npm test                                   # 10 suites, offline
aio rt action list                         # read-only: must show the Stage actions
```
Plugin: in the clone `git checkout release/capsule-1.3.0 && node tools/tests/run.js` (build/load: RELEASE_NOTES.md §3);
load `plugin/manifest.json` in UXP Developer Tools (use a dev copy with its own plugin ID, never the Original's ID).

### 7.3b Earlier setup notes
Backend: `cd territory-app && npm install && aio login && aio app use <workspace json>` (creates `.env`/`.aio` — get them
from the owner securely, never via chat/git). Plugin: no build step (plain JS); load `plugin/manifest.json` in UXP
Developer Tools. For a parallel dev copy use a different plugin ID (dev ID `com.bertelsmann.posterbatch.capsule`
was used for Capsule checks; builds in `Territory_Dev_Tools/release/devload-*`).

### 7.4 Tests
- Plugin: `node tools/tests/run.js` → 41 suites / ~1,300 checks (Node only, no InDesign; real host tests are separate:
  `tools/tests/indesign/`, `Territory_Dev_Tools/*/PLAN.md`).
- Backend: `npm test` → 10 suites / 209 tests (mocked; no network). `npm run e2e` calls the live namespace — avoid.
- Security replay of the sign-in relay: `node <handover>/tools/callback_security_check.js` (from the backend checkout).

### 7.5 Build and packaging
Plugin: copy `plugin/` from a commit (`git archive <commit> plugin | tar -x`), set the manifest `id`/`version`, remove
`backend.config.json`, package with UXP Developer Tools (••• → Package) → `.ccx`. Release plan template:
`Territory_Dev_Tools/release/RELEASE_PLAN.md`. Workflow script bundles: `node tools/workflow/placement-script/build.js`.
