# Actions that require the owner's explicit approval (status 2026-12-01, final)

## Done (approved by the owner)
| Action | When | Record |
|---|---|---|
| Push all branches to `br0cc0lili/Territory_InDesign_Capsule` (no force) | 2026-12-01 | MIGRATION_PLAN.md, BRANCHES.md |
| `auth-callback` security fix deployed (v0.0.2) | 2026-12-01 | deploy-records/2026-12-01_DEPLOY-auth-callback-fix.md |
| `territory-capsule/api` client-id fix deployed (`__secured_api` v0.0.2) | 2026-12-01 | deploy-records/2026-12-01_DEPLOY-api-clientid-fix.md |
| Kill switch **on** after the security checks | 2026-12-01 | deploy-records/killswitch-log.txt |
| Final push: `release/capsule-1.3.0`, 5 reference tags, `handover` docs | 2026-12-01 | BRANCHES.md |
| Not done (decision): history rewrite for client id `ac39e2e7…`; keep the repositories public | 2026-12-01 | MIGRATION_PLAN.md §2 |

## Still require approval
| # | Action | Why | Document |
|---|---|---|---|
| 1 | Any paid Firefly / Workflow test run (first gateway run: RELEASE_CHECKLIST B3) | costs credits | RELEASE_CHECKLIST B3 |
| 2 | Any further Runtime deployment | live change | RUNBOOK §1 |
| 3 | Turning the kill switch **off** is allowed at any time without approval (emergency). Turning it back on needs the product owner | spend control | RUNBOOK §2 |
| 4 | Invite the receiving developer as collaborator; transfer the repository or make it private | access / ownership | HANDOVER_ACCEPTANCE.md |
| 5 | Delete stray key copies (incl. `Territory_InDesign_Plugin 2.zip`) | data deletion | SECURITY_REMEDIATION.md Phase 0 |
| 6 | Rotate `PLUGIN_SHARED_KEY` + scoped redeploy of the key-gated actions + update TEST | breaks old copies | SECURITY_REMEDIATION.md Phase 1 |
| 7 | Spend cap / quota on the gateway and on the shared-key path | code + deploy | OPEN_ISSUES #1–2 |
| 8 | Retire the shared-key actions | live change | SECURITY_REMEDIATION.md Phase 3 |
| 9 | Rotate the Server-to-Server client secret at the ownership change | credential change | RUNBOOK §6.5 |
| 10 | Grant the receiving developer the Developer role / project membership / SPA beta user | access change | OWNERSHIP_AND_ACCESS.md |
| 11 | Independent security review + deploy of the allowlist gateway (only if ever needed) | new auth path | AUTH_ALLOWLIST.md |
| 12 | Building / packaging / distributing Capsule 1.3.0; Release A distribution | distribution | RELEASE_CHECKLIST |
| 13 | Merging any branch into `main`; deleting any branch | changes the stable line / history names | BRANCHES.md |
| 14 | InDesign host tests on a designer's machine | risk to open documents | README §4 |
