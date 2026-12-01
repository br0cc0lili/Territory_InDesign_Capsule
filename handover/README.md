# Territory InDesign Plugin: Handover (start here)

Final handover: **2026-12-01**. Code is frozen as of this date. After the final Stage deploy, nothing was packaged or
distributed and no further deployments were made.

**Everything is in one GitHub repository: https://github.com/br0cc0lili/Territory_InDesign_Capsule**
- This documentation is on branch [`handover`](https://github.com/br0cc0lili/Territory_InDesign_Capsule/tree/handover/handover).
- Branch map and recommended starting points: **`BRANCHES.md`**.

Secret **values** never appear in this package, only where they live. Verified on 2026-12-01: 0 secret values in any file
here or in any object of the GitHub repository (fresh-clone scan).

## 0. Final state at a glance (2026-12-01)
| Item | State |
|---|---|
| Stage gateway `territory-capsule` | `api` = Adobe validator (app-registry) → `__secured_api` **v0.0.2**; `auth-callback` **v0.0.2**; both from backend `5a55513` |
| Existing Stage actions (`territory-app` 16, `territory-app-extension` 3) | unchanged (code `d4fac74`); byte-identical to the baseline taken before the deploy |
| Adobe sign-in (Capsule) | **works**: live sign-in, 6-digit code, `whoami` 200, org enforcement verified |
| Kill switch (`capsule-cfg`) | **ENABLED** (since 2026-12-01 12:40 UTC). Stop: `node scripts/capsule-killswitch.js off` |
| Panel | "Territory · Connected" (dev-ID build of `3eb2948`) |
| Paid Firefly / Workflow through the gateway | **never run** (not approved). First task for the next developer |
| Allowlist gateway | experimental, isolated, not deployed |
| Original 1.0.1 / TEST plugin | unchanged (checksums verified 2026-12-01) |

## 1. Read in this order
| # | Document | Purpose |
|---|---|---|
| 1 | **this README** | what exists, what is stable, where everything is, what to do next |
| 2 | `RELEASE_NOTES.md` | Capsule 1.3.0 contents, **deployed Stage versions**, OAuth configuration, how to build and load |
| 3 | `BRANCHES.md` | branch map: recommended / experimental / archived / deletable later |
| 4 | `HANDOVER_ACCEPTANCE.md` | the checklist you work through; the handover is complete when every box is ticked |
| 5 | `OWNERSHIP_AND_ACCESS.md` | accounts, roles and credentials you need, and who approves what |
| 6 | `RUNBOOK.md` | deploy and roll back safely, **emergency stop**, users, logs, troubleshooting, credential rotation |
| 7 | `TECHNICAL.md` | architecture, code map, backend actions and endpoints, pipelines, setup, tests |
| 8 | `SECURITY_REMEDIATION.md` | plan for the shared `x-plugin-key` on the paid Stage actions |
| 9 | `RELEASE_CHECKLIST.md` | Release A (Original 1.0.1) and Release B (Capsule) |
| 10 | `OPEN_ISSUES.md`, `APPROVALS.md` | what is unresolved; what needs the owner's approval |
| 11 | `AUTH_ALLOWLIST.md`, `MIGRATION_PLAN.md` | the experimental alternative sign-in; repository layout and backups |
| — | `tools/`, `deploy-records/`, `stashes/` | operational scripts; the deploy history with baselines; exported stashes |

## 2. Existing in-repo documentation (not duplicated here)
| Topic | Where (branch · path) |
|---|---|
| User guide, install guide (Original line) | `main` · `docs/USER_GUIDE.md`, `docs/INSTALL_GUIDE.md`, `README.md` |
| Plugin architecture | `release/capsule-1.3.0` · `docs/ARCHITECTURE.md` |
| Image Extension through the Creative Workflow | `release/capsule-1.3.0` · `docs/IMAGE_EXTENSION_WORKFLOW.md` |
| Capsule subject data, Subject Placement editor | `release/capsule-1.3.0` · `docs/CAPSULE_SUBJECT_PLACEMENT.md` |
| Workflow placement, Phase G | `release/capsule-1.3.0` · `docs/WORKFLOW_PLACEMENT.md`, `docs/PRODUCTION_READINESS.md`, `docs/LAYOUT_GEOMETRY.md`, `docs/HANDOFF_PHASE_G.md` |
| App Builder basics | `backend/auth/capsule-gateway` · `README.md` |
| Workflow custom nodes | `production-workflow/integration/workflow-nodes` · `README.md` |

## 3. What exists
| Item | State | Verdict |
|---|---|---|
| **Original** "Poster Batch Generator" `com.bertelsmann.posterbatch` **1.0.1** | Offline plugin. Source tag `original-1.0.1` (`340d841`); `~/Downloads/PosterBatchGenerator_1.0.1.ccx` (SHA-256 `ac248e76…`) is byte-identical | **Release A: GO** (macOS; Windows untested) |
| **TEST** plugin `…capsuletest` | Full feature set, code tag `test-plugin-5d0bea2`; uses the **shared key** | internal testing only; NO-GO for distribution |
| **Capsule 1.3.0** `com.bertelsmann.posterbatch.capsule` | `release/capsule-1.3.0` @ `3eb2948`: every feature plus Adobe sign-in; live sign-in verified on Stage | **Release B: NOT YET**: no paid gateway run yet; the SPA credential is "In Development" (beta users only); Windows untested (RELEASE_CHECKLIST) |
| Stage backend | see §0 | 14 shared-key actions still open → SECURITY_REMEDIATION.md |

## 4. Five rules that prevent most accidents
1. Deploy only with package-qualified `--action` filters and a Runtime baseline before and after (RUNBOOK §1).
   **Never** run an unfiltered `aio app deploy`.
2. Never ship `backend.config.json` (the shared key) in a `.ccx` or zip.
3. Never edit the six modules embedded in the published placement Workflow script (TECHNICAL §2).
4. InDesign host tests: save or close the designer's documents first, check `modal state`, never force-quit with unsaved work.
5. Paid Firefly / Workflow runs only with explicit approval and on disposable test files. Stop everything with the kill switch
   (RUNBOOK §2).

## 5. How to continue independently (next developer)
1. Get access (OWNERSHIP_AND_ACCESS.md):
   - GitHub collaborator;
   - Adobe Developer role plus membership of the Territory Automation project;
   - beta user of the SPA credential.
2. Clone, check out `release/capsule-1.3.0` and `backend/auth/capsule-gateway`, then run both test suites
   (RELEASE_NOTES.md §3, TECHNICAL §7).
3. `aio app use` → Stage, then run the read-only checks:
   - `runtime-baseline.js`: compare with `deploy-records/runtime-baseline-2026-12-01-final.json`;
   - `capsule-killswitch.js status`.
4. Build the dev copy of Capsule 1.3.0 (RELEASE_NOTES.md §3), sign in, and expect "Territory · Connected".
5. **Ask the budget owner for approval**, then run the first paid validation (RELEASE_CHECKLIST B3) on disposable files:
   one Detect, one Workflow placement, one Image Extension.
6. Decide the security items in OPEN_ISSUES (shared-key rotation, spend cap) and the release items in RELEASE_CHECKLIST B.
7. If anything looks wrong, run `node scripts/capsule-killswitch.js off` first, then investigate (RUNBOOK §2).
