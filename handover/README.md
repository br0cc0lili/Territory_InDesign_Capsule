# Territory InDesign Plugin — Handover (start here)

Prepared 2026-12-01 for the receiving developer. Nothing here was deployed, packaged or distributed.

**Everything is in one GitHub repository: https://github.com/br0cc0lili/Territory_InDesign_Capsule** — this documentation is on branch
[`handover`](https://github.com/br0cc0lili/Territory_InDesign_Capsule/tree/handover/handover); branch map in `MIGRATION_PLAN.md` §3.
Secret **values** never appear in this package — only where they live. Verified: 0 secret values in any file here
or in any committed history (see MIGRATION_PLAN.md §2).

## 1. Read in this order
| # | Document | Purpose |
|---|---|---|
| 1 | **this README** | what exists, what is stable, where everything is |
| 2 | `HANDOVER_ACCEPTANCE.md` | the checklist you work through; handover is complete when every box is ticked |
| 3 | `OWNERSHIP_AND_ACCESS.md` | accounts / roles / credentials you need, and who approves what |
| 4 | `MIGRATION_PLAN.md` | where every project/branch is on GitHub, how to clone it, backup verification |
| 5 | `TECHNICAL.md` | architecture, code map, backend actions, pipelines, setup, tests, build |
| 6 | `RUNBOOK.md` | deploy / roll back safely, kill switch, users, logs, troubleshooting, credential rotation |
| 7 | `SECURITY_REMEDIATION.md` | plan for the shared `x-plugin-key` on the paid Stage actions |
| 8 | `RELEASE_CHECKLIST.md` | Release A (Original 1.0.1) and Release B (Capsule) |
| 9 | `AUTH_ALLOWLIST.md` | alternative sign-in (Adobe OAuth + access list) — isolated branches |
| 10 | `OPEN_ISSUES.md`, `APPROVALS.md` | what is unresolved; what needs the owner's approval |
| — | `tools/` | operational scripts the runbook uses (see `tools/README.md`) |
| — | `stashes/` | three uncommitted stashes of the plugin repo, exported as patches |

## 2. Existing in-repo documentation (not duplicated here)
| Topic | Where (repo · branch · path) |
|---|---|
| User guide, install guide (Original line) | Plugin repo · `main` · `docs/USER_GUIDE.md`, `docs/INSTALL_GUIDE.md`, `README.md` |
| Plugin architecture (modules, state, template contract, UXP workarounds, tech debt) | Plugin repo · `auth/team-signin` · `docs/ARCHITECTURE.md` |
| Image Extension through the Creative Workflow (canvas gate, tiling, timeouts, rollback) | Plugin repo · `auth/team-signin` · `docs/IMAGE_EXTENSION_WORKFLOW.md` |
| Capsule subject data and the Subject Placement editor | Plugin repo · `auth/team-signin` · `docs/CAPSULE_SUBJECT_PLACEMENT.md` |
| Workflow placement (Execute Script contract, shadow mode, backend contract, Phase G) | Plugin repo · `auth/team-signin` · `docs/WORKFLOW_PLACEMENT.md`, `docs/PRODUCTION_READINESS.md`, `docs/LAYOUT_GEOMETRY.md` |
| Phase G handoff (branch lineage up to 2026-11-18) | Plugin repo · `auth/team-signin` · `docs/HANDOFF_PHASE_G.md` |
| App Builder basics (setup, local dev, `.env`) | Backend repo · `main` · `README.md` |
| Workflow custom nodes (separate project) | `Territory_Production_Workflow` · `README.md` |

## 3. What exists (status 2026-12-01)
| Item | State | Verdict |
|---|---|---|
| **Original** "Poster Batch Generator" `com.bertelsmann.posterbatch` **1.0.1** | Offline plugin (no network, no backend, no credentials). Installed via Creative Cloud. Source commit **`340d841`**; the existing package `~/Downloads/PosterBatchGenerator_1.0.1.ccx` (SHA-256 `ac248e76…`, 10 files) is byte-identical to that commit and to the installed copy | **Release A: GO** (macOS; Windows untested) |
| **TEST** plugin `…capsuletest` (`Territory_Capsule_TEST_Plugin/`, UDT developer load) | Full Capsule feature set, host-tested; code = `ui/commit-ack` @ `5d0bea2`; uses the **shared key** | NO-GO for distribution |
| `main` 1.2.5 builds | use the shared key (`backend.config.json`) | NO-GO for distribution |
| **Capsule** `com.bertelsmann.posterbatch.capsule` 1.3.0 | branch `auth/team-signin` @ `8e7f9c2`: Adobe sign-in, offline-tested, live sign-in never completed | **Release B: NO-GO** (blockers in RELEASE_CHECKLIST.md) |
| Alternative sign-in | backend `auth/allowlist-gateway` @ `32cbfda`, plugin `auth/allowlist-signin` @ `71b6695` | offline + real-token checks passed; not deployed |
| Stage backend (`territory-app` 16 + `territory-app-extension` 3 actions) | working; 14 actions gated only by the shared key | remediation plan: SECURITY_REMEDIATION.md |
| Stage `territory-capsule` (`auth-callback`, `api`) | `api` from `02670ac`; `auth-callback` from `5a55513` (confirmation-code fix, 2026-12-01); **kill switch PAUSED** | keep paused |

## 4. Five rules that prevent most accidents
1. Deploy only with package-qualified `--action` filters and a Runtime baseline before/after (RUNBOOK §1). **Never** run an unfiltered `aio app deploy`.
2. Never ship `backend.config.json` (shared key) in a `.ccx` or zip.
3. Never edit the six modules embedded in the published placement Workflow script (TECHNICAL §2).
4. InDesign host tests: designer's documents saved/closed first; check `modal state`; never force-quit with unsaved work.
5. Paid Firefly / Workflow runs only with explicit approval, on disposable test files; stop everything with the kill switch (RUNBOOK §2).
