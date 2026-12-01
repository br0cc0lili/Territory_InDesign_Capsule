# Ownership, access and credentials

## Access the next developer needs
| What | Where | Granted by |
|---|---|---|
| Developer role in org "Bertelsmann - G+J - Territory" + member of project **Territory Automation** (Stage) | Adobe Admin Console → Developers; Developer Console → project → manage members | Territory Adobe System Administrator |
| Runtime namespace access (`aio app use` → `.env`, `.aio`) | Developer Console Stage workspace | follows from the project role |
| Admin Console product profiles for Firefly Services / Photoshop API (needed for live tests) | Admin Console | System Administrator |
| GitHub write access (or transferred repos) | github.com/ziyan-z/Territory_InDesign_Plugin, br0cc0lili/Territory_app, br0cc0lili/Territory_InDesign_Capsule, br0cc0lili/Territory_Production_Workflow | current owners → company GitHub org |
| Creative Workflows (Workflow Builder) edit/publish rights | Firefly Services / Workflow Builder for the org | System Administrator |
| InDesign + UXP Developer Tools on a Mac (and Windows for testing) | IT | IT |

## Who approves what (to be confirmed by Territory management)
- Production changes / any deployment to Runtime: the project's product owner + Adobe admin.
- Paid Firefly usage and budgets (GenCreditsPool_Territory): budget owner (Admin Console license config).
- Plugin distribution (Admin Console packages): IT / Adobe System Administrator.
- User access to Capsule: SPA credential beta users (Developer Console, while In Development) + Territory org membership.
- Kill switch on (paid work allowed): product owner. Off (emergency): anyone with Stage access.

## Credentials — location (never the value) and transfer plan
| Credential | Where it lives | Plan |
|---|---|---|
| OAuth Server-to-Server client id + secret (Firefly/Photoshop) | Developer Console Stage; `~/territory-app/.env` (`IMS_OAUTH_S2S_*`); injected into actions at deploy | Keep; after handover rotate the secret (RUNBOOK §6.5) |
| `PLUGIN_SHARED_KEY` | `.env`; TEST plugin `backend.config.json`; 2 plugin checkouts; 1 backup; `Territory_InDesign_Plugin 2.zip` (list: SECURITY_REMEDIATION.md §2) | Rotate at handover; delete stray copies |
| Runtime namespace auth (`AIO_runtime_auth`) | `.env`, `.aio` | Re-issue/transfer with the project role; never share by chat/e-mail |
| `SERVICE_API_KEY` (sample `publish-events`) | `.env` | Review whether still needed |
| SPA client id `4b051c75…` | public (plugin `team.config.json`, gateway `settings.js`) | No secret; **working since 2026-12-01**; rename credential, manage beta users / production promotion |
| aio CLI login token | local aio config (per person) | Personal — each developer logs in themselves |

## Never commit
`.env`, `.aio`, `plugin/backend.config.json`, `console.json`, downloaded workspace JSON, `.ccx` with a key, activation
dumps, client test material. Both repos' `.gitignore` already exclude the first three; history is clean (verified 2026-12-01).
