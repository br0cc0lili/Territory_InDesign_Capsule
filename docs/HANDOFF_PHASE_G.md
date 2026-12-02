# Handoff: state before Phase G (2026-11-18)

Phases D, E, E.1, F, F.3 and F.5 are complete and committed. Nothing is pushed or merged. Production is untouched.
**Phase G update:** branch `dev/workflow-apply` applies verified workflow plans in Generate. See `docs/WORKFLOW_PLACEMENT.md` → "Phase G". It is tested offline and in InDesign with a simulated workflow. Live use needs a newly published workflow with `bundles/execute-script-stored-subject.js`, plus a scoped Stage config redeploy (approval required).

## Branches (local only; each one builds on the previous)

| Repo | Branch | Head | Phase |
|---|---|---|---|
| Territory_InDesign_Capsule | `env/dev-SubjectPlacement` | `48dd9cd` | D: Detect with Adobe Workflow, Paste/Import Capsule JSON |
| | `dev/layout-reader` | `1fc3c60` | E: Layout Geometry JSON |
| | `dev/product-geometry` | `0fe493c` | E.1: product-specific measured geometry |
| | `dev/workflow-placement` | `eb54584` | F/F.3: Execute Script plan bundle, live API test |
| | `dev/placement-shadow` | `ac3dcb7` | F.5: shadow-mode Check Placement, plus this handoff and `tools/dev/sync-test-plugin.js` |
| | `dev/workflow-apply` | see `git log` | G: Generate applies verified workflow plans (stored Capsule subject authoritative) |
| territory-app (`~/territory-app`) | `dev/workflow-image-url` | `96fe3bb` | `workflow-image-url` action |
| | `dev/capsule-detect` | `5f9abba` | `capsule-detect`, `capsule-detect-status` |
| | `dev/capsule-place` | `380f8ca` | `capsule-place`, `capsule-place-status` |

Stage (`44531-territoryautomation-stage`) runs the five actions above. Workflows:
- Subject Detection `2d69b6ea-…`: published. Do not modify.
- SubjectPlacement-Test `a1b8998f-fbc5-424e-b365-062b3d1a2d0b`: tested. Do not modify.

## Stable locations (outside temp, outside Git)

- **TEST plugin:** `../Territory_Capsule_TEST_Plugin/`
  - Manifest id `com.bertelsmann.posterbatch.capsuletest`, label "Poster Batch Capsule TEST".
  - Holds `backend.config.json` (Stage baseUrl and plugin key; mode 600). **Never commit or print it.**
  - Update it from the repo with `node tools/dev/sync-test-plugin.js`, which never touches `backend.config.json`. Then reload it in UXP Developer Tools.
- **Dev tools:** `../Territory_Dev_Tools/`
  - `udt/`: Node driver for UXP Developer Tools, with `node_modules` extracted from UDT's `app.asar`.
    - `node udt.js load "<abs manifest>"` / `unload` / `debug`, then `node cdp.js -e '<js>'`.
    - Always use an absolute manifest path. `reload` is broken.
    - `session.json` and `debug.json` are rewritten on each load.
  - `workflow-checks/`: read-only workflow definition and authentication checks. Workflow definitions are sanitized.
- **Backups:** `../Territory_Backups/2026-11-18/`
  - `territory_indesign_capsule_dev.bundle` and `territory_app_dev.bundle` (git bundles of all dev branches);
  - a copy of `tools/test-output/` (synthetic test data and results).
  - Restore with `git clone <bundle> -b dev/placement-shadow`, or `git fetch <bundle> 'refs/heads/*:refs/remotes/backup/*'`.

## Tests

- Plugin, offline: `node tools/tests/run.js` (all files pass). End-to-end: `node tools/tests/integration/placement-shadow-e2e.js`.
- Backend: `npm test` in `~/territory-app` (118 tests pass).
- InDesign harnesses are in `tools/tests/indesign/`. They need the TEST plugin loaded and must use only disposable synthetic documents.

## Phase G starting points

- Read `docs/WORKFLOW_PLACEMENT.md`, especially the "Phase G requirements" section:
  - existing Capsule bounding boxes and user adjustments stay the authoritative placement input unless the user explicitly chooses to re-detect;
  - use opaque IDs, because `productId` derives from the headline and `image.id` is the file name.
- Code:
  - `plugin/js/workflowplacement.js`: `runPlacement`, `shadowCompare`, and the `placement_plans.json` store;
  - `plugin/js/placementplan.js`: `planPlacements` and `previewPlacementForPage`;
  - `checkPlacementWithWorkflow` in `index.js`.

## Standing rules

- No push, merge, or Production deploy without explicit approval. Stage deploys only when approved, scoped with `aio app deploy -a <action> --no-web-assets --no-publish`.
- Do not modify `placement.js`, the production plugin, `.env` or credentials, or the two workflows.
- Use synthetic images and disposable documents only. Never use personal Adobe tokens. Never print keys, tokens, or signed URLs.
- Live workflow executions run once only, with no automatic retry.
