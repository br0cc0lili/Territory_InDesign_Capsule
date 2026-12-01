# Handover acceptance checklist (for the receiving developer)

The handover is complete only when every item is ticked by the **receiving** developer on **their own machine and accounts**.

## 1. Code
- [ ] Cloned https://github.com/br0cc0lili/Territory_InDesign_Capsule — `git branch -r` shows the plugin, Capsule, `backend/*` and `production-workflow/*` lines of MIGRATION_PLAN.md §3.
- [ ] Can find (BRANCHES.md): Original tag `original-1.0.1`; TEST tag `test-plugin-5d0bea2`; Capsule 1.3.0 `release/capsule-1.3.0` `3eb2948`; deployed backend tags `backend/stage-2026-12-01-territory-app` (`d4fac74`) and `backend/stage-2026-12-01-territory-capsule` (`5a55513`); experimental allowlist `backend/auth/allowlist-gateway` `32cbfda`.
- [ ] Verified `tools/release-a-expected-files.sha256` against a checkout of `340d841` (all OK).

## 2. Tests
- [ ] Plugin: `node tools/tests/run.js` → 41/41 suites (on `release/capsule-1.3.0`).
- [ ] Backend: `npm install && npm test` → 10/10 suites (never `npx jest` without a path — it runs live e2e tests).

## 3. Accounts and access (see matrix below)
- [ ] Own Adobe ID with Developer role in "Bertelsmann - G+J - Territory"; member of project **Territory Automation**; beta user of the SPA credential (to sign in to Capsule).
- [ ] `aio login` + `aio app use` (Territory Automation → **Stage**) in the backend checkout → `.env` / `.aio` created locally (never received by chat/e-mail, never committed).
- [ ] `aio rt action list` shows the 22 actions/sequences of Stage (19 existing + 3 `territory-capsule`).
- [ ] Write access to `br0cc0lili/Territory_InDesign_Capsule` (collaborator invitation from the owner).

## 4. Safe operations (demonstrate, read-only)
- [ ] `node tools/runtime-baseline.js now.json deploy-records/runtime-baseline-2026-12-01-final.json` lists 22 actions, 3 packages, no package parameters, and no differences (unless a later deploy is recorded).
- [ ] Can explain why only `aio app deploy --action <pkg>/<action>` is allowed and what an unfiltered deploy would do (RUNBOOK §1.3).
- [ ] `node scripts/capsule-killswitch.js status` (backend `backend/auth/capsule-gateway`) → shows **enabled** (handover state); knows the emergency stop `off` (RUNBOOK §2).
- [ ] Knows how to stop shared-key paid usage (key rotation, SECURITY_REMEDIATION.md) and who approves it.
- [ ] Knows the rollback for each package (RUNBOOK §1.4) and where deploy records live (`handover/deploy-records/`).

## 5. Understanding
- [ ] Can explain the four pipelines (TECHNICAL §4) and find their detailed docs (README §2).
- [ ] Can explain the working sign-in (TECHNICAL §5, RELEASE_NOTES §4), why the allowlist stays experimental, and the open security items (OPEN_ISSUES #1–5).
- [ ] Knows the six Workflow-embedded modules that must not be edited for plugin-only reasons.
- [ ] Has read OPEN_ISSUES.md and APPROVALS.md.

## Ownership and access matrix
| Asset | Today | After handover | Granted / approved by |
|---|---|---|---|
| Plugin + Capsule + backend + Workflow-node source | `br0cc0lili/Territory_InDesign_Capsule` (all lines) | same; receiving developer added as collaborator | repository owner (br0cc0lili) |
| Adobe org role (Developer) | current owner | receiving developer | Territory Adobe System Administrator |
| Developer Console project Territory Automation (Stage/Production) | current owner | receiving developer (+ a second admin) | System Administrator |
| Runtime namespace credentials (`.env`) | this Mac | receiving developer via `aio app use` | follows the project role |
| Server-to-Server credential (Firefly/Photoshop) | Stage workspace | unchanged; optional secret rotation | System Administrator |
| `PLUGIN_SHARED_KEY` | `.env` + TEST + copies | rotate (SECURITY_REMEDIATION Phase 1) | owner / product owner |
| SPA sign-in credential + beta users | Stage workspace | receiving developer manages | System Administrator |
| Access list (if allowlist adopted) | — | appointed access-list admin(s) | product owner |
| Creative Workflows (Workflow Builder) | org | receiving developer (edit/publish) | System Administrator |
| Firefly credit budget (GenCreditsPool_Territory) | org | budget owner | Territory management |
| Plugin distribution (managed packages) | — | IT / System Administrator | product owner |
| Kill switch (State `capsule-cfg`) | ENABLED (2026-12-01) | receiving developer operates; product owner decides | product owner |
