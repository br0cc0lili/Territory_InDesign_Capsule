# Unresolved issues (ranked)

| # | Issue | Impact | Next step |
|---|---|---|---|
| 1 | Adobe IMS refuses `read_organizations` for SPA client `4b051c75…` (Adobe Express API beta) although Console lists it; effective scopes = openid, AdobeID, ee.express_api | `require-adobe-auth` validator rejects every Capsule sign-in → Capsule blocked | Adobe Support ticket (text below) **or** allowlist gateway (AUTH_ALLOWLIST.md) |
| 2 | 14 Stage actions are gated only by the shared `x-plugin-key`; copies listed in SECURITY_REMEDIATION.md §2; no per-user identity or limits | Anyone with the key can spend Firefly / Workflow credits | Rotate at handover; never ship it; retire the shared-key path once Capsule auth works |
| 3 | Deployed `territory-capsule/api` still pins the old (wrong, Server-to-Server) client id. (`auth-callback` **fixed 2026-12-01**: redeployed alone from 5a55513 = v0.0.2 with the 6-digit confirmation code; live attack replay blocked, 12/12 checks) | sign-in through the gateway cannot work until `api` is redeployed | redeploy `territory-capsule/api` with the chosen auth path (approval) |
| 4 | Live Capsule sign-in never completed (state machine, Secure Storage restore, confirmation code) | Unverified UX + keychain behaviour | Host test plan: `deploy-records/2026-12-01_AUTO_SIGNIN.md` (H1–H10) |
| 5 | ~~Branches only on this Mac~~ — resolved 2026-12-01: all branches pushed to `br0cc0lili/Territory_InDesign_Capsule` | — | add the receiving developer as collaborator |
| 6 | Template Geometry protection (record geometry at Generate, require Regenerate on change) — approved design, not implemented | Wrong placement if a template changes after Generate | Implement on top of `ui/editor-warnings` / `auth/team-signin` |
| 7 | Windows never tested (paths, NFC/NFD, file URLs, keychain → Credential Manager) | Unknown | Test before any Windows rollout |
| 8 | Handover repository is under a personal account (`br0cc0lili`) | Ownership | optional later transfer to a company organisation (GitHub keeps history) |
| 9 | Image Extension: faint seam addressed by `matchSeams` (deployed v0.0.4) — re-check on new templates | Quality | Visual QA |
| 10 | Unmerged UI/integration branches (`ui/*`, `integration/seam-textcolor`, `review/textcolor-*`) — TEST runs ui/commit-ack 5d0bea2 | Branch sprawl | Decide the release line (recommended: `auth/team-signin` lineage) and archive the rest |
| 11 | Express API (beta) credential: `ee.express_api` requestable from our client | Wider-than-needed scope available to a phished token | Ask Adobe for a minimal user-auth API; keep the confirmation code |
| 12 | Workflow placement runs in shadow mode only | Feature not applied automatically | Product decision |
| 13 | `HEX x Adobe/Territory_InDesign_Plugin 2.zip` contains `backend.config.json` with the current shared key | if it was ever shared, the key is exposed | confirm, delete, rotate (SECURITY_REMEDIATION.md) |
| 14 | Client id `ac39e2e7…` (another project's S2S client id, not a secret) is in two unpushed commits | hygiene | accept or filter before push (MIGRATION_PLAN.md §2) |
| 15 | The kill switch and access list only protect the `territory-capsule` gateway; the 14 shared-key actions have neither | paid-usage risk | SECURITY_REMEDIATION.md Phases 1–3 |

| 16 | Through the CDN host (`adobeio-static.net`) a 403 "wrong confirmation code" answer arrives as an HTML 503, so the plugin (which polls `callbackUrl`) would show a generic error instead of "tries left" when a code is mistyped | UX only (security unaffected) | plugin: send `start`/`poll` to the direct Runtime host (`adobeioruntime.net`), keep `callbackUrl` as the redirect URI |
## Adobe Support request for issue #1 (send only with the owner's approval)
> Org 02EB721D588146F90A495DB8@AdobeOrg, project "Territory Automation", workspace "Stage", OAuth Single-Page App client
> `4b051c75452342aa9a1cb038ddf3cec4` (API: Adobe Express API - Firefly Services (beta)). Developer Console lists
> `read_organizations` among the credential's scopes ("all scopes are available by default and can't be deselected"), but
> `https://ims-na1.adobelogin.com/ims/authorize/v2` returns `error=invalid_scope` whenever `read_organizations` is requested;
> only `openid`, `AdobeID` and `ee.express_api` are accepted (v2 and v3). We need `read_organizations` for an App Builder web
> action protected with `require-adobe-auth`. Please grant it to this client, or tell us which user-authentication API
> provides it for Single-Page App credentials in our organisation (I/O Management API is offered to us only as
> Server-to-Server).
