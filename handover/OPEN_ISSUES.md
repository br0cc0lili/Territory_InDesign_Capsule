# Unresolved issues (ranked, status 2026-12-01 final)

## Security
| # | Issue | Impact | Next step |
|---|---|---|---|
| 1 | 14 Stage actions are gated only by the shared `x-plugin-key` (copies: SECURITY_REMEDIATION.md §2). No per-user identity, no limits, no kill switch | Anyone with the key can spend Firefly / Workflow credits | Rotate the key (SECURITY_REMEDIATION Phase 1, needs approval); never ship it; retire the shared-key path (Phase 3) |
| 2 | Kill switch is **ENABLED** and the gateway has **no daily spend cap or rate limit** | Every beta user of the SPA credential who is in the Territory org can start paid work without limits | Add a spend cap/quota before widening the user group; keep the beta-user list small; use the kill switch for emergencies |
| 3 | `HEX x Adobe/Territory_InDesign_Plugin 2.zip` contains `backend.config.json` with the current shared key | If it was ever shared, the key is exposed | Confirm, delete, rotate (SECURITY_REMEDIATION Phase 0–1, approval) |
| 4 | The SPA credential is an Adobe Express API (beta) credential; `ee.express_api` can be requested by our client | A phished token could have a wider scope than needed | Ask Adobe for a minimal user-authentication credential; the confirmation code stays |
| 5 | The GitHub repository `br0cc0lili/Territory_InDesign_Capsule` is **public** (owner's decision). It contains no secrets (verified), but code and public ids are visible | Information exposure | Make it private or transfer it to a company organisation after the handover |
| 6 | Through the CDN host (`adobeio-static.net`), 403 answers arrive as HTML 503s | UX only; the plugin already uses the Runtime host for API, start and poll | none (documented) |

## Release blockers (Capsule 1.3.0)
| # | Issue | Next step |
|---|---|---|
| 7 | **No paid operation has ever run through the gateway** (Detect, Workflow placement, Image Extension) | RELEASE_CHECKLIST B3: one approved run each, on disposable files |
| 8 | The SPA credential is **In Development**: only beta users can sign in | Add the designers as beta users, or have it promoted (Adobe admin) |
| 9 | Restore and other sign-in UX paths not yet checked live: close/reopen restore, plugin reload restore, sign-out, reconnect after 24 h, a non-member account, panel behaviour after kill switch off/on | Host test plan `deploy-records/2026-12-01_AUTO_SIGNIN.md` (H1–H10) |
| 10 | Windows never tested (paths, NFC/NFD, file URLs, Secure Storage → Credential Manager) | Test before any Windows rollout |
| 11 | No `.ccx` built yet; no managed package; the credential is still named "Project 1796121784254A" | RELEASE_CHECKLIST B6; rename the credential to "Poster Batch Capsule" |
| 12 | Template Geometry protection (record geometry at Generate, require Regenerate on change): approved design, not implemented | Implement on `release/capsule-1.3.0` |

## Product / housekeeping
| # | Issue | Next step |
|---|---|---|
| 13 | Workflow placement runs in shadow mode only | Product decision |
| 14 | Image Extension faint-seam fix (`matchSeams`, v0.0.4): re-check on new templates | Visual QA |
| 15 | 41 branches; 29 are archived (fully contained elsewhere) | BRANCHES.md §5: delete later, after a re-audit |
| 16 | Repository under a personal account (`br0cc0lili`) | Optional transfer to a company organisation (history is kept) |

## Resolved on 2026-12-01
- Live Capsule sign-in **works**. Our client does not need `read_organizations`: Adobe's validator accepts `openid,AdobeID`
  tokens (verified live). The earlier Adobe Support ticket draft is no longer needed.
- Deployed `api` used the wrong client id → redeployed from `5a55513` (`__secured_api` v0.0.2).
- `auth-callback` code-pickup weakness → fixed (v0.0.2, 6-digit confirmation code).
- All branches are on GitHub, and the fresh-clone verification passed.
- Client id `ac39e2e7…` in history: accepted (a public id, not a secret).
