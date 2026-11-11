# Stage upgrade: `territory/color-decision` 0.2.0 → 0.3.1

Status: **executed 2026-11-11 16:52 UTC (approved, Stage only). Stage runs 0.3.1;** 0.2.0 is retained by the API and backed up locally.

## How the InDesign API updates a registered script

Sources: ffs-indesign-API "Key Concepts" and `static/indesignapi.json`.

- **Update:** `POST /v3/scripts` with the **same `name`** and an **incremented `version`** ("The custom script bundle can be updated by incrementing the version in the script manifest. The updated ZIP bundle can be uploaded using the submission endpoint.").
- **Versions are kept.** `GET /v3/scripts` and `GET /v3/scripts/{name}` return "the latest version". `DELETE /v3/scripts/{name}` removes "all versions" permanently.
- **Execution runs the latest version.** `POST /v3/{script_id}/{script_name}` has no version parameter. There's no documented way to run an older version or to re-activate one.
- **`PUT /v3/scripts/{name}/app-version`** changes only the InDesign app version, not the code.
- **Not documented, so verified during the upgrade:** whether the execute URL (`script_id`) stays the same after an update. Re-submitting a *lower* version is also undocumented, so rollback uses a higher version (below).

## Current Stage registration (read-only GET, 2026-11-11 16:44 UTC)

| Field | Value |
|---|---|
| Scripts registered | 1: `territory/color-decision` |
| Version | 0.2.0 |
| App version | `fixed_major_and_minor_version`, InDesign 21.6 |
| Created | 2026-11-11T15:40:42Z |

**Backup:**
- `dist/backup/territory-color-decision-0.2.0.zip` (12,112 bytes, SHA-256 `c2969a1f7f8ddb23…`, the same as at registration);
- `dist/backup/territory-color-decision-0.2.0.registration.json`.

It is **reproducible from git:** a clean rebuild of commit `5c96a8d` gives a byte-identical script and manifest.

## Validation of the 0.3.1 bundle (`dist/apply-color-decision.zip`)

| Check | Result |
|---|---|
| Reproducible from commit `f6844aa` (clean export + build) | ✅ Script and manifest byte-identical |
| ZIP ≤ 5 MB, files at the root, nothing else | ✅ 12,728 bytes: `manifest.json`, `apply-color-decision.idjs` |
| `manifestVersion` 1.0.0; `name` unchanged and valid; `version` x.y.z (0–99) and higher than live | ✅ `territory/color-decision` 0.3.1 > 0.2.0 |
| App version | ✅ `FIXED_MAJOR_AND_MINOR_VERSION` 21.6, the upper-case form the service accepted for 0.2.0. 21.6 is **active** on the API (read-only `GET /v3/app-versions`) |
| One UXP capability entry; only `indesign`/`uxp` required; parses with top-level await (as in Adobe's UXP sample) | ✅ |
| InDesign API return contract (`status`, `assetsToBeUploaded`, `dataURL`) | ✅ |
| Reads decision v2; enforces one shared colour; layout check cannot be bypassed | ✅ |
| **Rehearsal of the exact bundle on desktop InDesign 21.6.0.57** (`rehearse-bundle.mjs`, same `parameters={…}` entry as the API, clean disposable INDD) | ✅ See below |
| Automated tests (110), typecheck | ✅ |

Rehearsal results:
- **Measure:** SUCCESS; both pages measured.
- **Photoshop (unchanged script):** page 1 White/White; page 2 White/White (review, subline 1.23:1 LOW).
- **Apply:** SUCCESS; page 1 applied, page 2 applied with review.
- **Decisions swapped between pages:** both pages refused.
- **Decision not bound to a measured layout:** refused.

**Frozen algorithm and Photoshop script unchanged:**
- `git diff b09eb13 HEAD -- poc/photoshop-action-v2/src src` is empty (tag `shared-color-v1`);
- `color-decision.js` is still `d25290035dc1e97e`;
- the Custom Nodes are unchanged.

## Upgrade steps (after approval)

```bash
E="/Users/wpp87117/Desktop/HEX x Adobe/Territory_Production_Workflow-wt/stage-color-detection/.env"
```

1. Dry run. This checks the live version and the bundle and sends nothing:
   ```bash
   node poc/indesign-apply/stage-test/stage-run.mjs update --env "$E" --bundle poc/indesign-apply/dist/apply-color-decision.zip --expect-current 0.2.0
   ```
2. Upgrade:
   ```bash
   node poc/indesign-apply/stage-test/stage-run.mjs update --env "$E" --bundle poc/indesign-apply/dist/apply-color-decision.zip --expect-current 0.2.0 --confirm
   ```
   The command refuses unless the live version is exactly 0.2.0 and the new one is higher. Afterwards it reads the registration back and fails if the live version isn't 0.3.1. It logs `dist/backup/update-0.2.0-to-0.3.1.json`, including **whether the execute URL is unchanged**, and refreshes `dist/.state.json`.
3. Verify with a read-only preflight. Expected: `territory/color-decision 0.3.1`, still pinned to 21.6.
   ```bash
   node poc/indesign-apply/stage-test/stage-run.mjs preflight --env "$E"
   ```
4. Then the cloud Measure → Apply test from `STAGE-TEST.md`. It still needs presigned storage for the input files; that is a separate blocker.

## Rollback procedure

- **Roll forward to the old code (preferred).** Execution always runs the latest version, and re-submitting a lower version isn't documented. So rollback submits the **0.2.0 code under a higher version**: `dist/backup/rollback-0.2.0-code-as-0.3.2.zip`. Its script is byte-identical to the Stage 0.2.0 backup; only the manifest version is 0.3.2. The next real release then becomes 0.4.0.
  ```bash
  node poc/indesign-apply/stage-test/stage-run.mjs update --env "$E" --bundle poc/indesign-apply/stage-test/dist/backup/rollback-0.2.0-code-as-0.3.2.zip --expect-current 0.3.1 --confirm
  ```
- **Last resort:** `DELETE /v3/scripts/territory/color-decision` removes all versions. Then re-register the backup with `stage-run.mjs register --confirm` (0.2.0 zip). The execute URL may change, and `.state.json` is refreshed.
- **Behaviour after a rollback:** the 0.2.0 code reads only v1 decisions, so current (v2) decisions are skipped as "no Color Decision found". It fails safe and never applies a wrong colour.

## Risk assessment

- **No cloud jobs have ever run against 0.2.0**, and no Production use exists. An in-place update can't break running work.
- **Rollback is prepared and tested in dry run:** an exact backup, a reproducible build, and a roll-forward package.
- **Unknowns, recorded during the upgrade:** whether the execute URL stays stable, and how the platform handles in-flight jobs during an update (none exist).
- **Conclusion:** safe to proceed with the Stage upgrade on approval. It does not unblock the cloud execution test by itself; that still needs presigned storage.

## Result of the upgrade (2026-11-11)

- **Ran** `update --expect-current 0.2.0 --confirm`. The POST was accepted, and the response gave `territory/color-decision` version `0.3.1`.
- **Read-back finding:** `GET /v3/scripts/{name}` returns **every retained version, oldest first** (`0.2.0`, then `0.3.1`). `GET /v3/scripts` returns only the latest. The first runner version read entry `[0]`, so its verification reported 0.2.0 and wrote that into the local log and state. Both are corrected, and the runner now takes the highest version. Nothing was sent twice.

**Verified (read-only):**

| Check | Result |
|---|---|
| Live version | **0.3.1** (created 16:52:35 UTC); `GET /v3/scripts` lists only 0.3.1 |
| App version | `fixed_major_and_minor_version` **21.6** (21.6 active) |
| Execute URL | **Unchanged** (same script ID as the 0.2.0 registration); runs the latest version, 0.3.1 |
| Stored 0.3.1 bundle | Byte-identical to the local `apply-color-decision.zip` (SHA-256 `90ecc934dfb4f5a4…`, rebuilt from `f6844aa`) |
| Stored 0.2.0 bundle | Still retained by the API, identical to the backup (`c2969a1f…`) |
| Local backups | `territory-color-decision-0.2.0.zip` (`c2969a1f…`), `rollback-0.2.0-code-as-0.3.2.zip` (`707ac2ba…`), `update-0.2.0-to-0.3.1.json` |

**Rollback** is unchanged: roll forward with the 0.3.2 package and `--expect-current 0.3.1`.

Note 2026-11-11: `dist/apply-color-decision.zip` is now the local 0.4.0 PoC (apply + export, not registered). The exact Stage 0.3.1 bundle is backed up at `dist/backup/territory-color-decision-0.3.1.zip` (`90ecc934…`); use that for any 0.3.1 reference.
