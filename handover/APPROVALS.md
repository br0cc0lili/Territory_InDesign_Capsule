# Actions that require the owner's explicit approval (status 2026-12-01)

| # | Action | Why it needs approval | Document |
|---|---|---|---|
| 1 | ~~Push all branches~~ — **done 2026-12-01** (approved): everything in `br0cc0lili/Territory_InDesign_Capsule` | — | MIGRATION_PLAN.md §3 |
| 2 | ~~History rewrite for client id `ac39e2e7…`~~ — not done (pushed as-is; a public client id, no secret) | — | MIGRATION_PLAN.md §2 |
| 3 | Invite the receiving developer as collaborator on `br0cc0lili/Territory_InDesign_Capsule`; later transfer the repository to a company organisation if wanted | access / ownership | HANDOVER_ACCEPTANCE.md |
| 4 | Delete stray key copies (incl. `Territory_InDesign_Plugin 2.zip`) and confirm whether it was ever shared | data deletion | SECURITY_REMEDIATION.md Phase 0 |
| 5 | Rotate `PLUGIN_SHARED_KEY` + scoped redeploy of the key-gated actions + update TEST | live change; breaks old copies | SECURITY_REMEDIATION.md Phase 1 |
| 6 | Spend guard (kill switch + daily cap) on the shared-key path | code change + live redeploy | Phase 2 |
| 7 | Retire the shared-key actions | live change | Phase 3 |
| 8 | Rotate the Server-to-Server client secret at ownership change | credential change | RUNBOOK §6.5 |
| 9 | Grant the receiving developer Developer role / project membership | access change | OWNERSHIP_AND_ACCESS.md |
| 10 | Adobe support ticket for `read_organizations` on SPA client `4b051c75…` | external request in the company's name | OPEN_ISSUES #1 |
| 11 | Independent security review + deploy of the allowlist gateway, seeding the access list | new authentication path | AUTH_ALLOWLIST.md |
| 12 | Redeploy `territory-capsule` (real client id + confirmation-code fix) | live change | RELEASE_CHECKLIST B1 |
| 13 | Turn the kill switch **on** | enables paid work through the gateway | RUNBOOK §2 |
| 14 | Any paid Firefly / Workflow test run | costs credits | RELEASE_CHECKLIST B3 |
| 15 | Release A distribution (managed package / pilot) | distribution | RELEASE_CHECKLIST A5 |
| 16 | Merging any development branch into `main` | changes the stable line | RELEASE_CHECKLIST B4 |
| 17 | InDesign host tests on a designer's machine (load/unload, restart) | risk to open documents | README §4 |
