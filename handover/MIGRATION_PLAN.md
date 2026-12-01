# Repositories: GitHub layout and backup verification

## 1. Backup state (verified 2026-12-01)
`bundles/` holds `git bundle --all` of every repository. Each bundle was restored into a separate mirror and compared
ref-by-ref with the original repository:

| Bundle | Branches | Tags | Remote-tracking refs | Missing / mismatched | `git fsck --full` |
|---|---|---|---|---|---|
| `Territory_InDesign_Plugin.bundle` | 16 | 0 | 4 | 0 / 0 | ok |
| `Territory_app.bundle` (backend) | 9 | 0 | 3 | 0 / 0 | ok |
| `Territory_InDesign_Capsule.bundle` | 7 | 0 | 4 | 0 / 0 | ok |
| `Territory_Production_Workflow.bundle` | 6 | 2 | 5 | 0 / 0 | ok |

Key commits present: Original `340d841`, TEST `5d0bea2`, Capsule `8e7f9c2`, gateway `5a55513` / deployed `02670ac`,
deployed backend `d4fac74`, allowlist `32cbfda` / `71b6695`.
Not in git and therefore exported separately: three stashes of the plugin repo → `stashes/plugin-stash-{0,1,2}.patch`
(2026-11-02 placement-margin/hyphenation backup; 2026-10-07 render.js text-replacement fix; a 4-line GitHub Desktop stash).
Untracked and intentionally not kept: two test outputs `canvas-output*.json` in `Territory_InDesign_Capsule/`.
`Territory_Dev_Tools/` is not a repository; the scripts the runbook needs are copied to `tools/`.

Restore: `git clone <bundle> <dir>` (all branches available as `origin/*`), or `git clone --mirror <bundle> <dir>.git`.

## 2. Secret scan (verified 2026-12-01)
Every object of every restored history, the stash patches and all handover files were searched for the **actual values**
of: Server-to-Server client id + secret, Runtime namespace auth, workspace credential mirrors, `SERVICE_API_KEY`,
`PLUGIN_SHARED_KEY` (both projects' `.env` files and the TEST `backend.config.json`), plus private-key and `p8e-` patterns.
Result: **no secret, private key or client secret anywhere.** One identifier was found: client id `ac39e2e7…` (the
Server-to-Server **client id** — a public API key, not a secret — of the separate project "Territory Production Workflow"),
committed by mistake as the plugin's sign-in client id in plugin `d68eec7` and backend `796c594` and replaced later.
Options: accept (recommended — client ids are sent with every API call), or remove it with `git filter-repo
--replace-text` before the first push (this changes all later commit hashes referenced in these documents).
`.gitignore` of every repository excludes `.env`, `.aio`, `backend.config.json`; no such file was ever committed.

## 3. GitHub layout (decision 2026-12-01: keep the existing repositories; handover repository = https://github.com/br0cc0lili/Territory_InDesign_Capsule)

> **Current branch map, recommended branches, tags and the deletable-later list: BRANCHES.md** (audited 2026-12-01 from a
> fresh clone; final push added `release/capsule-1.3.0` and 5 reference tags; nothing deleted or force-pushed).
One repository, separate projects kept in separate branch lines (histories are never merged):

| Project | Branches in https://github.com/br0cc0lili/Territory_InDesign_Capsule | History |
|---|---|---|
| Plugin + Capsule (shared history, `main` = f61b199) | `main` (unchanged) · Capsule 1.3.0 **`auth/team-signin`** · `auth/allowlist-signin` · `ui/commit-ack` (TEST line) · `ui/editor-warnings` · `ui/native-style` · `ui/mockup-redesign` · `ui/product-dialog` · `ui/commit-ack-direct` · `integration/seam-textcolor` · `review/textcolor-pr-*` · `dev/extension-seam-fix` · `dev/mask-extension-poc` · `dev/phase-g-integration` · `dev/workflow-apply` · `dev/workflow-placement` · `dev/placement-shadow` · `dev/product-geometry` · `dev/layout-reader` · `env/dev-ImageExtension` · `env/dev-SubjectPlacement` · `feature/subject-fill` · `feature/color-detection-workflow` | identical to `ziyan-z/Territory_InDesign_Plugin` + local branches |
| Backend App Builder app (`Territory_app`) | `backend/main` · `backend/auth/capsule-gateway` (deployed gateway line) · `backend/auth/allowlist-gateway` · `backend/dev/extension-seam-fix` (= deployed territory-app + extension) · `backend/dev/extension-workflow` · `backend/dev/capsule-detect` · `backend/dev/capsule-place` · `backend/dev/workflow-image-url` · `backend/Subject-mask` | separate root — copy of `br0cc0lili/Territory_app` |
| Workflow custom nodes (`Territory_Production_Workflow`) | `production-workflow/main` · `…/integration/workflow-nodes` · `…/feature/color-detection` · `…/feature/image-extension` · `…/poc/photoshop-action-color-detection` · `…/stage/color-detection`; tags `production-workflow/shared-color-v1`, `…-v1.1` | separate root |
| Handover documentation | `handover` (= `main` + folder `handover/`) | — |

Clone and work on a project line:
```
git clone https://github.com/br0cc0lili/Territory_InDesign_Capsule.git territory && cd territory
git checkout auth/team-signin                      # plugin / Capsule 1.3.0
git worktree add ../territory-backend backend/auth/capsule-gateway   # backend app in its own folder
cd ../territory-backend && npm install && aio app use && npm test
```
Never merge a `backend/*` or `production-workflow/*` branch into a plugin branch (unrelated histories). The original
repositories (`ziyan-z/Territory_InDesign_Plugin`, `br0cc0lili/Territory_app`, `br0cc0lili/Territory_Production_Workflow`)
stay as they are. Local git bundles of all four repositories remain on the owner's Mac (`Territory_Handover/bundles/`).
