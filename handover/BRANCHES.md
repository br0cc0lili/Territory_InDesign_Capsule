# Branch map: https://github.com/br0cc0lili/Territory_InDesign_Capsule (audited 2026-12-01)

The repository has 41 branches, 7 tags and 2 GitHub pull-request refs. It holds three projects with **unrelated
histories**: the plugin (root `43b4fe2`), the backend `backend/*` (root `b67bcb2`) and the workflow nodes
`production-workflow/*` (root `48c874e`). Never merge across these three lines.

Audit method: a fresh `git clone --mirror` of GitHub. For every branch I checked two things: which other branches contain
its tip, and how many of its commits exist on **no** other branch ("unique").
**Only 5 branches have unique commits.** Every other branch is fully contained in a newer branch. Nothing was deleted,
merged or force-pushed.

## 1. Start here (recommended)
| Project | Branch | Commit | What it is |
|---|---|---|---|
| Plugin: **Capsule 1.3.0** | **`release/capsule-1.3.0`** | `3eb2948` | Full feature line: Image Extension, Subject Detection, Placement, Auto Text Color, Commit safety, Adobe sign-in with the 6-digit code. **Live sign-in verified against Stage on 2026-12-01.** Tag `capsule-1.3.0-stage-verified`. The manifest id/version are set at build time (RELEASE_NOTES.md §3) |
| Backend (App Builder) | **`backend/auth/capsule-gateway`** | `5a55513` | Exactly the deployed Stage `territory-capsule` code (`api`/`__secured_api` v0.0.2, `auth-callback` v0.0.2). It contains all backend feature lines, including the deployed `territory-app` code `d4fac74`. Tag `backend/stage-2026-12-01-territory-capsule` |
| Workflow custom nodes | `production-workflow/integration/workflow-nodes` | `8c1b99e` | Integration of the Color Detection and Image Extension FFCPE nodes |
| Workflow: Color Detection v1.1 | `production-workflow/poc/photoshop-action-color-detection` | `1a96dcb` | **26 unique commits.** Holds tags `production-workflow/shared-color-v1` and `-v1.1` |
| Handover documentation | `handover` | latest | `main` plus the folder `handover/` (these documents) |
| Stable Original line | `main` | `f61b199` | Plugin 1.2.5 (shared-key builds). Original 1.0.1 = tag `original-1.0.1` (`340d841`) |

`auth/allowlist-signin` is the **same commit** as `release/capsule-1.3.0`. That is the branch where the sign-in fixes were
written. Its name comes from the alternative-auth work, but the code works with the deployed standard gateway
(it asks only for `openid,AdobeID`, uses the Runtime host for start/poll, and shows a clear message when access is refused).

## 2. Reference points (tags, added 2026-12-01)
| Tag | Commit | Meaning |
|---|---|---|
| `original-1.0.1` | `340d841` | Original Poster Batch Generator 1.0.1 (installed copy and `.ccx` are byte-identical) |
| `test-plugin-5d0bea2` | `5d0bea2` | Code of the TEST plugin `…capsuletest` |
| `capsule-1.3.0-stage-verified` | `3eb2948` | Capsule 1.3.0 code verified with live sign-in |
| `backend/stage-2026-12-01-territory-app` | `d4fac74` | Deployed `territory-app` + `territory-app-extension` (since 2026-11-26) |
| `backend/stage-2026-12-01-territory-capsule` | `5a55513` | Deployed `territory-capsule` (2026-12-01) |
| `production-workflow/shared-color-v1`, `-v1.1` | `b09eb13`, `1248001` | Color Detection node releases |

## 3. Active but not recommended to continue from
| Branch | Commit | Unique | Status |
|---|---|---|---|
| `backend/auth/allowlist-gateway` | `32cbfda` | 1 | **EXPERIMENTAL – isolated, never deployed.** Own token verification + access list (AUTH_ALLOWLIST.md). Needs an independent security review |
| `ui/commit-ack-direct` | `0fae966` | 1 | **PARKED WIP:** Commit without a confirmation popup. Not in any release |
| `production-workflow/stage/color-detection` | `8775296` | 6 | Stage test package for Color Detection (Workflow Builder inputs). Keep as reference |
| `ui/commit-ack` | `063b376` | 0 | TEST plugin line (TEST = `5d0bea2`, an ancestor). Already contained in `release/capsule-1.3.0` |
| `auth/team-signin` | `8e7f9c2` | 0 | Previous Capsule line. It requests `read_organizations`, which Adobe refuses for our client → **superseded** by `release/capsule-1.3.0` |

## 4. Archived (fully contained in a newer branch; kept, no action needed)
Plugin (contained in `release/capsule-1.3.0`):
- `ui/editor-warnings` 097e9b6
- `ui/native-style` e18fbf5
- `ui/mockup-redesign` 5f4175f
- `ui/product-dialog` ceef820
- `integration/seam-textcolor` 58675b4
- `review/textcolor-pr-fixes` 61b0ca1
- `review/textcolor-pr-e07c6b1` e07c6b1
- `feature/color-detection-workflow` e07c6b1 (the GitHub PR #1 source)
- `dev/extension-seam-fix` 1f49492
- `dev/mask-extension-poc` 79f9061
- `dev/phase-g-integration` cf51ac8
- `dev/workflow-apply` d21b5e1
- `dev/placement-shadow` ac3dcb7
- `dev/workflow-placement` eb54584
- `dev/product-geometry` 0fe493c
- `dev/layout-reader` 1fc3c60
- `env/dev-SubjectPlacement` 48dd9cd
- `env/dev-ImageExtension` c19c056 (already in `main`)
- `feature/subject-fill` c5d0528 (already in `main`)

Backend (contained in `backend/auth/capsule-gateway`):
- `backend/dev/extension-seam-fix` d4fac74 (= deployed territory-app code, tagged)
- `backend/dev/extension-workflow` e12a65f
- `backend/dev/capsule-place` e2165a6
- `backend/dev/capsule-detect` 5f9abba
- `backend/dev/workflow-image-url` 96fe3bb
- `backend/Subject-mask` 9ea2da8
- `backend/main` 757b6e1 (= `br0cc0lili/Territory_app` main)

Workflow nodes (contained in `production-workflow/integration/workflow-nodes`):
- `production-workflow/feature/color-detection` 7b3bef1
- `production-workflow/feature/image-extension` dab89d0
- `production-workflow/main` 48c874e

## 5. Could be deleted later (NOT done during the handover)
Every branch in §4, plus `auth/team-signin` and `auth/allowlist-signin` (same commit as `release/capsule-1.3.0`) once
nobody refers to them. Deleting them loses **no commits**, because each tip is reachable from a kept branch or tag.

Before deleting:
1. Re-run the audit, because new pushes may have changed containment:
   ```
   git clone --mirror <repo> audit.git
   python3 audit.py audit.git        # or: for each b → git branch --contains <tip>
   ```
2. Make sure no open pull request uses the branch.
3. Delete one branch at a time with `git push origin --delete <branch>`.

**Never delete:**
- `main`, `handover`, `release/capsule-1.3.0`, `backend/auth/capsule-gateway`;
- the 5 branches with unique commits (`backend/auth/allowlist-gateway`, `ui/commit-ack-direct`, `production-workflow/poc/photoshop-action-color-detection`, `production-workflow/stage/color-detection`, `handover`);
- any tag.

## 6. Local-only state (owner's Mac, not on GitHub)
- Three stashes of the plugin repository, exported as `handover/stashes/*.patch`.
- Git bundles of all four original repositories in `Territory_Handover/bundles/`.
- No uncommitted changes in any worktree (checked 2026-12-01).
