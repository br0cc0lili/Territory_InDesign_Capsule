# Workflow placement plan (Phase F proof of concept)

```
Detect Focal Point JSON + placement request (product geometry) → Execute Script → Placement Plan JSON
```

The plugin's placement can be computed outside InDesign, for Adobe Workflow Builder's **Execute Script** node, with **the original code**. No placement rule was rewritten:

- `placement.js` is unchanged;
- the plan is computed by the same functions Generate's placement uses;
- every number has been checked against real Generate output.

## Reused functions (audit)

| Module | Used (unchanged) | Not used outside InDesign |
|---|---|---|
| `placement.js` | `PLACEMENT_CONFIG`, `getLayoutPolicy`, `resolvePlacementPolicy` (→ `geometryFallbackPolicy`), `planImagePlacement`, `planZonePlacement` (+ `validSubjectBox`, `largestFreeInterval`, `toBox`); no `require`, pure | `probeSourceSize`, `placeImageForExtension`, `placeImageInZone`, `applyImagePlacement` (they place the file in InDesign, read its size / ppi, call the pure planners, then set `graphicBounds`) |
| `render.js` | `previewPlacementForPage`: the decisions of `placeProductImage` (red frame → extend → fill). **Moved verbatim to `placementplan.js`**, and render.js delegates to it, so the panel preview and the workflow share one implementation | `placeProductImage`, `placeImageFill` (**Content-Aware Fit**) |
| `capsule.js` | `parseCapsuleJson` (validates the Detect output), `subjectFromEntry` (subject result, whole-photo rule, the designer's per-layout edits) | file I/O |
| `layoutgeometry.js`, `productgeometry.js` | `toPlacementPage` (page shape, with the product's measured text areas) | — |
| `imageextension.js` | `calculateRequiredExpansion`, `convertExpansionToSourcePixels`, `createExtensionPlan`, `checkAutoExtensionEligibility` (in the order of `analyzeImageCoverage`, on bounds rounded to 0.01 pt as it does) | Firefly calls, files, InDesign |

**Equivalences used:**

| Generate (in InDesign) | Plan (outside it) | Why it's the same |
|---|---|---|
| Source size measured on the placed file | The photo's pixel size | Only the aspect ratio matters |
| Red-frame scale capped at `actualPpi / 72` | Cap of 1 on the pixel size | 100% placed size = px × 72 / ppi |
| Unknown layouts: policy from the placed proportions | Policy from the pixel proportions | Same aspect ratio |

## Files

| File | Role |
|---|---|
| `plugin/js/placementplan.js` | Pure: `buildPlacementRequest` (plugin side), `planPlacements` (detection + request → plan), `previewPlacementForPage` (moved from render.js) |
| `tools/workflow/placement-script/build.js` | Builds the Execute Script expression. It embeds `placement.js`, `capsule.js`, `layoutgeometry.js`, `productgeometry.js`, `imageextension.js` and `placementplan.js` **byte-for-byte**, with their FNV-1a hashes in the output, behind a small `require` shim. `uxp` / `indesign` are not available. Output: `tools/test-output/execute-script/placement-plan.execute-script.js` (~183 KB) |

## Execute Script contract

**Confirmed** from the node's catalog entry in the published workflow and the live Detect Focal Point run:

- **Node:** `code-expression` "Execute Script", **beta**. Parameters: `runtime: "js"`, `outputType: "text"`, `sdkEnabled: false`, `libraries: []`, `codeParameters: {}`, `timeoutMs: 300000`, `memoryLimitMb: 256`.
- **Ports:** inputs `input-0`, `input-1`, `input-text` (type `any`); output `outputs` (text).
- **The expression is a function body:** `$inputs[0]` is the value on `input-0`, and `return` gives the text output. In the live run, the Detect Focal Point `dimensions` object arrived on `input-0` and came back as JSON text.

**Not documented, so the first Workflow test must check:**

1. **Script size.** The bundle is ~183 KB; most of it is the unchanged `imageextension.js` and `capsule.js`. If there's a size limit, a slimmer build can embed only the functions used, still verbatim, extracted at build time.
2. **Second input from the API.** The request (~1.4 KB per product with 2 layouts) should come from an **Input Text node** connected to `input-1`, filled through the batch API's documented **text** input (`{ node_id, content: "<JSON text>" }`). Unverified: that the API accepts it on that node, and the text length limit.
3. **Port order.** Whether `$inputs` is ordered by port (`input-0`, `input-1`, `input-text`). The bundle accepts the request on `input-1` or `input-text`.
4. **Output length** of the text output (the plan is ~2–5 KB per product).

**One run per photo:** the request lists the **products that use this photo** and their layouts, so each run's plan carries `productId` + `layoutId` for every result. That pairs a photo with its products the same way detection already pairs `asset_index` with its photo.

## Placement request (input 2, built by the plugin)

```jsonc
{ "schema": "posterbatch.placement-request", "schemaVersion": 1, "units": "pt", "origin": "page-top-left",
  "templateGeometryHash": "fnv1a32:…", "subType": "service", "placementMode": "auto|frames",
  "image": { "id": "a3.png", "pixelSize": { "width": 1200, "height": 800 }, "format": "png" },
  "subjectOverrides": { "all": { "boundingBox", "focalPoint" } | null, "layouts": { "<layoutKey>": { … } } } | null,   // the designer's Capsule edits
  "products": [ { "productId", "ok", "warnings", "skippedLayouts",
    "layouts": [ { "layoutId", "layoutKey", "pageNumber", "pageName", "size", "variant", "known", "canvas",
                   "imageFrame": { "rect" }, "textAvoidBounds": [ { "role", "rect" } ],   // the PRODUCT's measured text (Phase E.1)
                   "subjectFrame": { "rect" } | null, "textStatus" } ] } ] }
```

## Placement plan (output, schema v1)

```jsonc
{ "schema": "posterbatch.placement-plan", "schemaVersion": 1, "plannerVersion": 1,
  "units": "pt", "origin": "page-top-left", "boundsConvention": "[top, left, bottom, right]",
  "image": { "id", "pixelSize", "format" }, "templateGeometryHash", "placementMode",
  "subject": { "boundingBox", "focalPoint", "wholePhoto", "source", "notes" },
  "plans": [ {
    "productId", "layoutId", "layoutKey", "pageNumber", "canvas",
    "decision": "zone|extend|fill",                           // red frame / Preserve Composition / Fill
    "policy": { "id", "placementMode", "anchor", "known" },
    "frameBounds", "frame",                                    // the image frame
    "avoidBounds", "zoneBounds",                               // the product's text areas; the red frame (frames mode)
    "graphicBounds", "graphic",                                // where the WHOLE photo goes, as in InDesign (null for fill)
    "transform": { "scale", "scaleY", "x", "y", "effectivePpi", "belowPrintPpi" },   // uniform pt per source px; photo top-left on the page
    "crop": { "x", "y", "width", "height" },                   // the photo's visible part, source px
    "subjectRect", "focal", "boxSource", "stats",              // the preview's own values
    "extension": { "allowed", "required", "overlaps", "missingPt", "sourcePixels", "status", "reasons",
                   "autoEligible", "overridable", "working", "target", "ratio" },   // Image Extension's analysis
    "warnings", "notes",                                       // the preview's own messages
    "hostDependent": null | { "kind": "content-aware-fit", "exact": false, "reason", "frame" }
  } ],
  "errors": [],                                                // never a guessed plan
  "engine": { "bundle", "sources": { "placement.js": "fnv1a32:…", … } }
}
```

## Host-dependent behaviour

| Case | In InDesign | In the plan | Proposal for Photoshop Action V2 |
|---|---|---|---|
| **Fill layouts** (e.g. Service 1080×1920; unknown layouts whose gap is over the extension limit) | `placeImageFill`: Content-Aware Fit chooses the crop | `decision: "fill"`, `graphicBounds: null`, `hostDependent: content-aware-fit`. **No substitute crop** | Keep Fill layouts in InDesign: the Data Merge step places the photo with Content-Aware Fit as today, and Photoshop leaves them alone. Alternatively, define and approve a deterministic Fill rule as a *new* rule (it would change the output) |
| **Print-resolution note** for an enlarged photo | `placeImageForExtension` reads `effectivePpi` | `transform.effectivePpi` and `belowPrintPpi` (72 ÷ scale, the same value for a placed file at its pixel size) | Photoshop works in pixels; flag `belowPrintPpi` as today |
| **Subject outside the frame / whole-photo box / no box** | preview = Generate | the same warnings and notes | — |
| **Image Extension eligibility** (Firefly 2688 px limit, 50% ratio, formats) | `analyzeImageCoverage` | the same `status` and `reasons` (needs `image.format`) | The Image Extension step reads `extension` from the plan |

Applying a plan in Photoshop (later phase): canvas = `canvas` (pt = px at 72 dpi). Place the photo scaled by `transform.scale` (pt per source px) with its top-left at (`transform.x`, `transform.y`), clipped to `frame`. Then extend by `extension.sourcePixels.expansionPixels` when `status` is `extension_required`.

## Verification

| Test | Result |
|---|---|
| `tools/tests/placementplan.test.js` (offline). The **built bundle**, run in an empty sandbox like the node, vs the **original** `previewPlacementForPage` from git (`0fe493c`, before the move). Matrix: Service + DANIS; square / portrait / landscape; unknown and non-integer sizes; bleeding frame; red frame inside and outside; short and long headlines; footer; 4 photo sizes; boxes centred, touching edges, whole photo, tiny; Auto + frames; with and without the designer's edits | 1680/1680 product-layout cases **identical**: decision, policy, bounds, subject rect, focal, stats, warnings, notes. Extension = Image Extension's rules |
| `tools/tests/indesign/placement-plan-vs-generate.js`, on the data of `product-geometry.js` (real Generate in InDesign) | Every non-Fill plan = the graphic Generate placed (±0.05 pt), Auto and Custom Subject Frames. Image Extension status = Generate's, with **exact** source px and the same review reasons |
| Existing suites (offline, Capsule InDesign, Layout Reader, original-vs-new regression) | All pass. The moved preview still equals Generate |

## First Workflow Builder test (not done — needs approval)

1. **Build a copy of the graph**, not the published workflow: Input assets → Detect focal point → **Execute Script** (paste the built bundle; JavaScript; text output). Add an **Input Text** node (the request) → Execute Script `input-1`, and a Text Output node. Run it **on the canvas** with a synthetic photo and the sample request (`tools/test-output/execute-script/sample-request.json`).
   - **Checks:** the bundle size is accepted, `$inputs` order, the request arrives as text, and the plan text equals the local plan for the same inputs.
2. **If that works:** publish the copy as a **separate** workflow. Read its definition (read-only) and confirm it's not using the subject-detection workflow ID.
3. **One API run** with the Stage credential: an image (presigned, `external`) + the request as the Input Text node's `content`. Read the result view (`format=preview`), take the Execute Script text, and compare it with `planPlacements` locally (must be identical). It costs one detection and one script run.
4. **Then:** extend `capsule-detect` to send the request, store the plans, and compare them with the plugin's preview before using them.

## Shadow mode in the plugin (Phase F.5)

Step 3 → **Detect with Adobe Workflow** → **Check Placement (Shadow)…**, or a product's **⋯ → Check Placement with Adobe Workflow (Shadow)…**:

1. **Geometry:** `render.js measureProductGeometry` measures every matched product's layouts with its copy (Phase E.1, cached in `product_geometry.json`).
2. **Photo:** pixel size and format are read as Image Extension reads them (`readImagePixelSize`).
3. **Requests:** `workflowplacement.js assembleRuns` makes **one run per (photo, Template Set)**, with every product using the photo and all their layouts.
   - Each request also carries the designer's Capsule edits and `fingerprints` (photo, template `geometryHash`, each product's `contentHash`). The workflow script ignores those.
   - `requestHash` detects when a stored plan is stale.
4. **Confirmation:** it lists photos, runs and layouts, and states that InDesign doesn't change and Adobe credits are used.
5. **Sending:**
   - Each photo is uploaded once (`subject-upload-url`).
   - `capsule-place` runs one job, grouped so a photo never spans two jobs, with at most 50 runs or 600 KB per job.
   - `capsule-place-status` is polled; results come in pages.
6. **Shadow comparison:** every returned plan is compared, value by value, with `placementplan.js planPlacements` for the same detection and request. That's the code of the panel's Preview Placement, so **match / differs (with paths) / failed** is shown per photo.
7. **Stored** in `<output folder>/placement_plans.json`, per photo × Template Set: the request and its hash, the plan, the batch and the shadow result.

**Nothing changes InDesign placement:** Generate still uses `placement.js`. Fill layouts stay host-dependent (Content-Aware Fit). Extension status, pixels and eligibility are only compared; Image Extension and Photoshop are not started.

## Backend contract (territory-app `dev/capsule-place`, not deployed)

| Action | Request | Response |
|---|---|---|
| `capsule-place` | `{ runs: [{ storagePath, request }] }` (1–50; a `storagePath` may repeat, one run per Template Set; requests are `posterbatch.placement-request` v1, ≤ 64 KB each) | `{ jobId: "CPJ_…", batchId, runs, status }` |
| `capsule-place-status` | `{ jobId, offset? }` (only `CPJ_` ids this backend created) | running: `{ state: "running", status, progress }`; done: `{ state: "done", status, progress, total, offset, nextOffset, results: [{ index, ok: true, plan } \| { index, ok: false, error }] }` (10 runs per page) |

- **Same patterns as `capsule-detect`:**
  - checks: plugin key, upload format and age (< 60 min), existence and size;
  - single-use claims (`capsule-place/claims/`, separate from detection);
  - internal read links (20 min);
  - Adobe's `links.result.href` checked (host, batch, `format=preview`);
  - our own job IDs; uploads and claims deleted at the end; batches cancelled after 30 minutes.
- **Per run:**
  - the batch body sends the image node `{ presignedUrl, storageType: "external" }` and the text node the request JSON text, exactly as in the live test;
  - the plan is the Execute Script node's text output.
- **Validated before it's returned** (`planProblems`):
  - v1 schema, pt / page-top-left, no errors;
  - the image ID and `templateGeometryHash` equal the request's;
  - **every requested product × layout exactly once**;
  - extend / zone plans have finite bounds, and Fill plans are host-dependent;
  - known extension status, source hashes present.
- **Settings** (action inputs, not secrets): `PLACEMENT_WORKFLOW_ID` (`a1b8998f-…`), `PLACEMENT_IMAGE_NODE_ID`, `PLACEMENT_TEXT_NODE_ID`, `PLACEMENT_SCRIPT_NODE_ID`.
- **`capsule-detect` is unchanged.** `workflow.js` only gained `submitBody()`.

**Tests:**
- backend `test/capsule-place.test.js` (on the real result view and request of the live run);
- plugin `workflowplacement.test.js` (the "cloud" = the optimised bundle) and `capsulepanel.test.js` (the panel flow);
- `tools/tests/integration/placement-shadow-e2e.js`: plugin → **real backend actions** → simulated Workflow API running the bundle → shadow comparison, on real measured InDesign geometry.

## Requirements before Phase G (placement results applied in InDesign)

1. **The Capsule data stays authoritative for placement.** In Phase F.5 shadow mode, the workflow detects the subject itself, and that's acceptable because the result is only compared, never applied. Before any workflow plan is *applied*:
   - The stored Capsule bounding box and focal point (imported, pasted or detected) **plus every user adjustment** (all layouts and per layout) must be the placement input.
   - The request has to carry the stored values. For example, the stored box as the subject with the edits as overrides, or a mode where the script uses the request's box instead of Detect Focal Point.
   - The workflow's own detection may replace stored data **only when the user explicitly chooses to re-detect**, with the existing keep / discard question for adjustments.
   - A plan computed from a different subject than the stored one must never be applied silently. The shadow comparison must then compare against the stored box too.
2. **Opaque identities in requests sent to Adobe.**
   - In F.5, `productId` is the product INDD's base name, derived from the headline (e.g. `Service_Herbst_2026_A6AvantDachbox`), and `image.id` is the photo's file name.
   - Before real client data is sent, both should become opaque IDs (e.g. a hash), mapped back in the plugin. The requests already carry no copy text (checked: headline, subline and add-on strings do not occur).
3. **Fill layouts** stay host-dependent (InDesign Content-Aware Fit) unless a deterministic Fill rule is approved as a new rule.

## Phase G: applying verified workflow plans in Generate (branch `dev/workflow-apply`)

Status: implemented and tested locally and in InDesign with a **simulated** workflow. Live use needs a newly published workflow (see "Before live use" below). Nothing was deployed, and Production is unchanged.

### Requirement 1 (Capsule data authoritative): done
- **Request.** `buildPlacementRequest` gains an optional `subject`: the stored Capsule box and focal point (`workflowplacement.js capsuleInputs`). The edits stay in `subjectOverrides`. Check Placement with Adobe Workflow now always sends both.
- **Planner.** When `request.subject` is present, `planPlacements` computes the plan from it and ignores the workflow's Detect Focal Point result. It marks the plan `subjectInput: "request"`. An invalid stored subject is an error and is never replaced by the detection. Without `request.subject`, the output is byte-for-byte as before.
- **Bundles.**
  - New Execute Script bundle `tools/workflow/placement-script/bundles/execute-script-stored-subject.js` (25.5 KB, fresh build of the current sources).
  - The published bundle `execute-script-optimized.js` is **unchanged** (sha256 `359332f8…`, checked by test). It still gives identical plans for requests without a stored subject. It ignores `request.subject`, so its plans are **never applied** (shadow comparison only).
- **Shadow comparison.** It now reports `subjectInput` (`stored` / `workflow-detection`) and `storedSubject` (`used` / `ignored` / `not sent`).

### What Generate applies
Setting: **Placement calculation**, either *Local (plugin)* (the default, the original behaviour) or *Adobe Workflow plans (verified)*. It is stored in panel settings as `posterBatch.placementSource`, and Generate receives it as `options.placementSource`.

1. **Per photo × Template Set** (`verifyForApply`, pure). The stored plan (`placement_plans.json`) is used only if every check passes:
   - it was computed from the request's stored subject (`subjectInput: "request"`);
   - the photo has current Capsule data (not missing or stale);
   - the placement mode is the same, and the photo fingerprint is unchanged;
   - the stored box and focal point, **and every adjustment** (all layouts and per layout), equal the request's;
   - the plan is identical, value by value, to the plugin's own `planPlacements` from that stored data.
2. **Per page, in InDesign** (`render.js applyWorkflowPlan`). These live values must match the plan within ±0.05 pt:
   - the layout key, the image frame, the measured text areas, and the red frame (Custom Subject Frames);
   - the policy, the placed photo's proportions, and the plan's extension rule versus the layout policy.
3. **Placement.** The photo is placed and the graphic set to the plan's bounds, then read back.
   - It returns the **same placement contract** as `placeProductImage`: mode, allowExtension, policy, subject, zone, warnings and notes.
   - So the frame label, Image Extension (analysis, plans, Extend Image) and Auto Text Color are unchanged.
4. **Fill layouts:** always local (InDesign Content-Aware Fit), as before.
5. **Fallback:** a failed check on either level means the original local placement (`placeProductImage`, unchanged). The reason goes to `generation_log.csv`, and the Generate summary gives the counts. A fallback is not a Review warning, because local placement is the original, valid result.

`placement.js`, the Fill behaviour, Image Extension, the Capsule editor and the adjustment storage are not modified.

### Tests
- `tools/tests/workflowapply.test.js`:
  - 600/600 Zone/Extend pages on a simulated frame at a non-zero page origin: the applied plan gives the same graphic bounds and the whole placement contract as local `placeProductImage`;
  - 280 Fill pages left local;
  - every live-page check;
  - every `verifyForApply` rejection (including adjustments changed, reset or added per layout, a tampered plan, and published-workflow plans).
- `placementplan-optimized.test.js`: the stored subject is used and the detection ignored; the published bundle is frozen and backward compatible.
- `integration/placement-shadow-e2e.js`: real backend actions plus a simulated workflow running the Phase G bundle. Plans pass backend validation, are usable by Generate, and are rejected after an adjustment.
- `capsulepanel.test.js`: requests carry the stored subject; the setting is passed to Generate.
- InDesign: `tools/tests/indesign/workflow-apply-generate.js`. It uses synthetic Template Sets and photos, Capsule adjustments for all layouts and for one layout, and a simulated workflow validated with the backend's `planProblems`. It runs Generate Local vs Workflow in both placement modes and compares:
  - placed graphics, labels, Review warnings and Image Extension results must be identical;
  - an adjustment made after the plans must lead to local placement.

### Before live use (needs approval)
1. **Publish a new workflow.** Make a separate copy of SubjectPlacement-Test whose Execute Script contains `execute-script-stored-subject.js`. Don't modify the tested workflow.
2. **Point Stage at it.** Set `PLACEMENT_WORKFLOW_ID` and the node IDs in territory-app `app.config.yaml` to the new workflow, then do a scoped Stage redeploy of `capsule-place` and `capsule-place-status` only.
3. **Run one live test.** Synthetic images only: Check Placement, then Generate with Adobe Workflow plans, then compare with Local.
4. **Open items:**
   - Requirement 2 (opaque `productId` / `image.id`) is still open and needed before real client data.
   - The new workflow still runs Detect Focal Point, which costs credits but is unused when a stored subject is sent. A workflow without that node would need a backend change, because the image node and storage path are part of the contract.

### SubjectPlacement-StoredSubject-TEST workflow (2026-11-18)

| | Workflow ID | Execute Script |
|---|---|---|
| **SubjectPlacement-StoredSubject-TEST** (new) | `0af4149c-70c1-4f9c-8c6a-bfd5ab718c16` | must be `execute-script-stored-subject.js` (sha256 `fd863851…`) |
| SubjectPlacement-Test (unchanged) | `a1b8998f-fbc5-424e-b365-062b3d1a2d0b` | `execute-script-optimized.js` (sha256 `359332f8…`) |
| Territory-Adobe-SubjectPlacement / Subject Detection (unchanged) | `2d69b6ea-70a5-4119-b930-3d5e15ceff4e` | (detection only) |

Read-only check of the published definition (first publish, `2026-11-18T17:00:48Z`):
- **What matches.**
  - The ID differs from both existing workflows.
  - Same nodes, node names and canvas nodes as SubjectPlacement-Test.
  - The same three connections: Input images → Detect Focal Point.image; Detect Focal Point.dimensions → Execute Script.input-0; Input text → Execute Script.input-1.
  - The same script parameters (runtime js).
  - Its Input images node has no default image.
  - Both existing workflows are unchanged: same publish dates, SubjectPlacement-Test's script is still `359332f8…`, and the detection workflow's definition is identical to the copy saved at the F.3 check.
- **What doesn't.** ❌ The Execute Script code of the first publish is the **old** bundle (sha256 `359332f8…`, `placementplan.js` hash `fnv1a32:81a602b8`), not the stored-subject bundle. That workflow ignores `request.subject`, and its plans are never applied by Generate. The code must be replaced and the workflow republished, then checked again.

**Republish (`2026-11-18T17:52:29Z`), checked read-only:**
- ✅ The Execute Script code is byte-identical to `execute-script-stored-subject.js` (sha256 `fd863851269bd3cd1759aa556aa13a1199e0748695040ab99adff649dfe71518`), and all six source hashes match the current sources.
- ✅ Node IDs, connections and parameters are unchanged. Both existing workflows are unchanged.
- ⚠ The saved Input text default is still the F canvas-test-2 request, with no `subject` and no adjustments. The API replaces this content on every run, so it doesn't affect Stage. But a canvas run with it does not test the stored subject.
- ✅ **Canvas test** (stored-subject request, synthetic image; output `canvas-output-stored.json`, 2026-11-18 17:58), checked with `compare-canvas-output-stored.js`: all checks passed.
  - `subjectInput` is `"request"`; the plan subject is the stored box (x 0.3, y 0.08, w 0.4, h 0.55), not Detect Focal Point's box (x 0.249, y 0.412, w 0.501, h 0.464).
  - The per-layout adjustment applies on `danis/1200x1200/up` only: 2 plans with `boxSource: "layout"`, the others `"auto"`.
  - All 5 plans equal the local Placement Engine, the whole document is identical to `expected-plan.json`, and there are no errors.
- **Proposed Stage change:** `docs/stage-config-storedsubject.patch` (not applied).

**Re-check (after republishing):**
1. Run `Territory_Dev_Tools/workflow-checks/verify-workflow.js` for the three IDs.
2. Run `compare-stored-subject-workflow.js` on its output. It requires:
   - `newScriptIsGBundle: true`;
   - every source hash `= current`;
   - same nodes, connections and parameters as SubjectPlacement-Test.

**Canvas compatibility test (synthetic):**
1. `node tools/workflow/placement-script/prepare-canvas-test-stored.js` writes `tools/test-output/execute-script/canvas-test-stored-subject/` (gitignored). It contains:
   - the bundle to paste and the request for the Input Text node;
   - the synthetic image;
   - the expected plan;
   - the plan the old script would return, for diagnosis.
2. The synthetic Capsule data are a stored box (x 0.3, y 0.08, w 0.4, h 0.55) deliberately different from Detect Focal Point's box on this image, plus a per-layout adjustment on `danis/1200x1200/up`.
3. Save the canvas Text Output as a file, then run `node tools/workflow/placement-script/compare-canvas-output-stored.js <file>`. It passes only if:
   - `subjectInput` is `"request"` and the plan subject is the stored box;
   - the adjustment is applied on that layout only;
   - the source hashes are current;
   - every value equals the local Placement Engine.
   The old script's output fails four of these checks (checked locally).

### Stage deployment (approved, 2026-11-18 18:05 UTC)
- **Target:** org Bertelsmann - G+J - Territory → project territoryAutomation → workspace **Stage** (namespace `44531-territoryautomation-stage`).
- **Config:** territory-app `dev/capsule-place` commit `e2165a6`, exactly the 8 approved lines (the four values below in `capsule-place` and `capsule-place-status`).
- **Deploy:** `aio app deploy -a capsule-place -a capsule-place-status --no-web-assets --no-publish`. Only `capsule-place` and `capsule-place-status` changed (v0.0.1 → v0.0.2). The other 14 Runtime actions kept their versions and timestamps.
- **Values:** Runtime stores inputs encrypted, so the values can't be read back. They come from the committed config, and all four inputs were re-written in both actions. Final confirmation: the first live batch ID starts with `batch-0af4149c-`.
- **Smoke tests (non-executing, 9/9):**
  - without a key or with a wrong key → 401;
  - with the key, invalid input → 400, and an unknown job → 404, both after the config is loaded;
  - unchanged actions still reject calls without a key.
- **Workflows:** all three published workflows re-checked after the deploy, all unchanged.
- **Rollback:** the previous values are in `380f8ca` and in `Territory_Backups/2026-11-18/ROLLBACK-stage-placement.md`.

### Stage configuration (deployed; previously the proposal)
In territory-app `app.config.yaml`, set these inputs in **both** `capsule-place` and `capsule-place-status`:
```yaml
PLACEMENT_WORKFLOW_ID: 0af4149c-70c1-4f9c-8c6a-bfd5ab718c16
PLACEMENT_IMAGE_NODE_ID: node_1795021107425_6dh28yamm_0_mkdttt
PLACEMENT_TEXT_NODE_ID: node_1795021188608_lk58eaf70_5_b61mdi
PLACEMENT_SCRIPT_NODE_ID: node_1795021142055_cbo76tjki_2_r2rjco
```
- Use the node IDs of the first publish. Check them again after republishing; editing the script in place should keep them.
- Deploy scope: `aio app deploy -a capsule-place -a capsule-place-status --no-web-assets --no-publish` on the Stage workspace, from a commit on territory-app `dev/capsule-place`. No other action, no Production, no plugin change.
- Rollback: the previous four values (SubjectPlacement-Test), redeployed with the same scope.

### Later optimisation: redundant Detect Focal Point call
When the request carries stored Capsule data, the workflow still runs Detect Focal Point and uploads the photo for it. That costs credits and time, and the result is ignored. A later optimisation should remove or bypass that node when stored data is present. For example:
- a workflow without image input whose Execute Script reads only the request;
- or a conditional branch.

This needs a backend contract change (`capsule-place` currently requires an uploaded photo and the image node). The photo upload is only needed when the user explicitly chooses to re-detect.

### Live end-to-end test through the TEST plugin (2026-11-19, approved, synthetic only)
- **Setup:** synthetic Template Set `SERVICE_Synthetic_DataMerge.indd` (4 layouts) and 3 synthetic photos. For the test only, two synthetic adjustments were added to the Capsule data: Q5 for all layouts, and A6 for `service/800x600/up` only. The original data was restored afterwards.
- **Check Placement, through the panel UI:** one live batch, `batch-0af4149c-70c1-4f9c-8c6a-bfd5ab718c16-20261119-cd141aa6`.
  - 3/3 runs completed, no retry. The panel made 3 uploads, 1 `capsule-place` call and 4 status polls.
  - 12 plans, all with `subjectInput: "request"`. Requests carried the stored boxes, and the adjustments were preserved: A6 `layout` on 800x600 only, Q5 `manual` on all layouts.
  - All 12 plans identical to the local engine, and `verifyForApply` passed for all 3. The panel reported "usable by Generate".
  - The 3 uploads were deleted afterwards (`workflow-image-url` → 404).
- **Generate Local vs Adobe Workflow plans** (separate disposable folders, panel's own options):
  - plans applied on 8/8 non-Fill pages; 4 Fill pages placed locally with Content-Aware Fit;
  - 12/12 pages identical in graphic bounds, scale, crop, frame, placement label and effective ppi;
  - Review warnings, product status and subject records identical;
  - Image Extension records identical 12/12 apart from the output folder name, including the same 3 `extension_required` pages, source pixels and plan IDs.
- **Stale plan:** after A6's adjustment was changed in a disposable copy, only A6 was placed locally (4 pages), with the reason "your Capsule adjustments changed since the plan was made". Q5 and A3 still used their plans (5 pages, identical to Local).
- **After the test:**
  - template, photos, synthetic Capsule data, plan cache, and the TEST plugin's manifest and backend config are byte-identical (10/10);
  - the 7 open user documents are unchanged;
  - panel settings are unchanged (Placement calculation: Local);
  - the Stage actions and all three workflows are unchanged. The StoredSubject TEST workflow's `executionCount` went to 3 (the 3 runs).

## Original plugin integration (branch `dev/phase-g-integration` in Territory_InDesign_Plugin)

The original repo (`ziyan-z/Territory_InDesign_Plugin`, `main` `f61b199`) and the dev copy share history. The verified dev line (Phases D–G, 31 commits) is therefore a fast-forward of the original `main`. It was brought in unchanged as branch `dev/phase-g-integration`, nothing re-implemented, and the opaque identifiers below were added on top.

- **Unchanged against `main`:** `placement.js`, `imageextension.js`, `subject.js`, `subjectzone.js`, `textcolor.js`, `datamerge.js`, `matcher.js`.
- **Changed:** `index.js`, `render.js`, `index.html`, `style.css` (additions and refactors), `subjectpicker.js` (one export added), `manifest.json` (`clipboard: read`).
- **New:** `capsule.js`, `capsuleeditor.js`, `capsulepaste.js`, `workflowdetect.js`, `layoutgeometry.js`, `productgeometry.js`, `placementplan.js`, `workflowplacement.js`.

### Opaque identifiers in placement requests (requirement 2: done)
- **What is sent:** products are `P01`, `P02`… in request order. The photo is `I` + 8 hex: a hash of a random salt stored only in `placement_plans.json`, the photo path and the Template Set path. It is unique per run, so the backend's plan ↔ request check binds every plan to its own request, even when two runs of a job look alike. It stays stable within an output folder and can't be linked across output folders. Template page names are blanked. Product warnings (they quote product names and paths) are not sent. Fingerprints stay local.
- **Local mapping:** `run.ids` / the stored item's `ids` hold `{ image: "I1", products: { P01: <product INDD base name> } }`. `verifyForApply` maps plans back through it and refuses a plan for an unmapped ID. The mapping and the local fingerprints are part of `requestHash` (stale detection). Items stored before this change (real IDs) still verify.
- **Send guard:** `disclosures()` checks every string value of a request before it is sent. It looks for product IDs, the photo name (with and without extension), the template name and the headlines, case-insensitively. Terms shorter than 8 characters are skipped because they collide with the request vocabulary; they are never sent by construction. A hit means the run is not sent and the reason is shown.
- **Unchanged:** the placement values. They don't depend on any identifier (checked: identical plans with real and opaque IDs). No backend change is needed: `capsule-place` only requires non-empty `productId` and `layoutId`.
- **Still sent to Adobe:** the photo pixels (for Detect Focal Point; see the optimisation note above), the numeric geometry, the stored subject and adjustments (normalised numbers with edit timestamps), the template type (`danis` / `service`), the layout keys (`<type>/<size>/<variant>`) and the canvas sizes.

### Backend API Detection removed (2026-11-19)
The Capsule data is now the only subject source. It comes from Adobe Workflow Subject Detection, pasted or imported Capsule JSON, and the Capsule Editor's adjustments.

**Removed:**
- **UI:** the step 3 *Subject detection: Capsule JSON / Backend API* toggle. The Capsule controls are always shown.
- **Setting:** `posterBatch.subjectSource` and its branches.
- **Generate:** the backend-API branch of `generateIndds`, along with the `subjectSource` / `useChoices` options and `subjectModule()`.
- **`subject.js`:** the automatic box (`detectSubjectBox`, `createSubjectDetector`). Also the paused *Choose Subject* object picker (`CHOICES`, `unionBox`, `chosenSubject`, `detectSubjectObjects`, `photoKey`, `load/saveSubjectChoices`, `chooseSubjectRow`, its menu entry, the `FEATURES` flag, and the picker window in `subjectpicker.js`). It only fed the backend-API path and was switched off. `tools/tests/choose.test.js` was removed with it.

**Kept, because other features use them:**
- `subject.js loadSubjectConfig`: the backend connection for Adobe Workflow detection and placement. The `subjectDetection: false` switch, which only concerned the removed automatic box, no longer applies.
- `subjectpicker.js photoDataUrl` / `toBase64`: the Capsule Editor's photo preview.
- the shared `picker-*` window CSS, which the Capsule Editor uses.
- the status-line handling for results without Capsule status, for INDDs generated by older versions.

The Stage actions (`subject-upload-url`, `subject-mask`, `subject-status`) are not deleted or redeployed. `subject-upload-url` is shared with the Adobe Workflow uploads.

### Original-plugin regression, live (2026-11-19, synthetic only)
- **Code under test:** branch `dev/phase-g-integration`, loaded under the TEST ID. All 26 code files are byte-identical to the original repo's `plugin/`; only the manifest's ID, name and label differ. The installed Poster Batch 1.0.1 was not touched.
- **Fixture:** `tools/tests/indesign/phase-g-fixture.js`.
  - Products: 4, two of them with the same headline sharing `fahrradträger_übersicht.png`; the other photos are `dachbox_ß.png` and `felgen_winter.png`. One add-on is empty and one is "N/A", so the DANIS footer page is removed for those products.
  - Capsule data: an edit for all layouts (ß photo) and a single-layout edit (shared photo).
  - Template Sets: DANIS (1200 up, 1200 footer, 1080x1920 unconfigured) and SERVICE (800x600, plus 1200x1200 with a red frame, a locked image layer and a hidden grouped headline).
- **Live batches**, through the panel UI, one per Template Set (the panel holds one Template Set):
  - DANIS `batch-0af4149c-…-20261119-d2144730`: 3/3 runs, 10 plans;
  - SERVICE `…-20261119-fa42d149`: 3/3 runs, 8 plans.

  In both:
  - every plan was computed from the stored subject, with the edits preserved;
  - the photo IDs were unique, and no name, file name or umlaut appeared in any request;
  - the duplicate headline mapped to `…` and `…-2`;
  - the apply gate accepted every plan, and the uploads were deleted (404).
- **Generate Local vs Workflow plans + final JPG export:**

  | | DANIS | SERVICE |
  |---|---|---|
  | Workflow plans applied | 7/7 non-Fill pages | 8/8 |
  | Fill pages (Content-Aware Fit, local) | 3 | 0 |
  | Unexpected fallbacks | 0 | 0 |
  | Pages identical (bounds, scale, crop, frame, label, ppi) | 10/10 | 8/8 |
  | Review warnings, status, subject records | identical | identical |
  | Image Extension status, plan IDs, source px | identical | identical (see note) |
  | INDDs saved, reopened, exported | 4/4 | 4/4 |
  | JPGs pixel-identical | 9/10 (see note) | 8/8 |
  | Stale plan (ß-photo edit changed after the plans) | only that product placed locally, reason logged; others unchanged | same |

  **Note (floating-point noise, not a placement difference):**
  - Local placement takes the photo size from InDesign after *Fit Proportionally*, which carries floating-point noise. The plan, like the plugin's own calculation, starts from the pixel size. So the same `placement.js` result can differ by up to about 0.0001 pt; here 0.00006 pt on DANIS Dachbox 1200x1200 up, about 1/1,600 of an exported pixel.
  - In the JPG that page differs in 114 of 1.44 million pixels by at most 3/255 at the subject's edge.
  - In SERVICE, one Image Extension record rounds the graphic bounds to 0.01 pt and lands on the other side of a rounding boundary (`-1285.63` vs `-1285.62`). Status, plan ID and expansion are the same.
- **Custom Subject Frames + Auto** (InDesign harness with a simulated workflow, integrated code): identical to Local on 13/13 pages in each mode, and the stale-plan fallback works.
- **After the test:** panel settings, open documents, fixture and earlier synthetic files, both backend configs, the installed Poster Batch, the Stage actions and all three workflows are unchanged.

**Constraint:** `placement.js`, `capsule.js`, `layoutgeometry.js`, `productgeometry.js`, `imageextension.js` and `placementplan.js` are bundled into the published Execute Script, which records their hashes. Changing any of them, even a comment, makes the plugin differ from the published script. Change them only together with a new bundle and workflow, which needs approval.

### Open Workflow ↗ (step 3)
- **Address:** `plugin/workflow.config.json` (committed, no secrets) records the Subject Detection workflow (`2d69b6ea-70a5-4119-b930-3d5e15ceff4e`) and its `builderUrl`. The workflow API returns no Workflow Builder link, so the address is not derived from a pattern; it is copied from Workflow Builder.
- **Validation:** only `https` on `adobe.com` is accepted.
- **Opening:** `uxp.shell.openExternal`, which needs the manifest's `launchProcess.schemes` to include `"https"`. It makes no backend or workflow call.

### Custom Subject Frames ↔ placement plans (2026-11-19)
- **Subject detection never depends on the template.** Moving or resizing red frames (Add Default Frames → move in InDesign → Save Frame Changes) never changes `capsule_subjects.json`. Local Generate reads the saved frames and makes no API call.
- **Freshness per layout** (`workflowplacement.js`):
  - each stored plan keeps per-layout template signatures (`layoutSignatures`): `geo` covers page, image frame and template text frames; `frame` covers the red frame;
  - `planStatus` marks a photo outdated when `verifyForApply` rejects its plan (Capsule data, photo, mode, values), or when a layout it uses changed. A changed `geo` counts in every mode, a changed `frame` only for Custom Subject Frames; removed or added layouts count too;
  - plans stored before the signatures fall back to the request's own layout geometry.

  The request hash alone was not used for this, because the template geometry hash includes the red frames: any frame move would have outdated every plan, even in Auto Placement.
- **Panel:**
  - the status is refreshed after Save Frame Changes, Match, a mode or calculation switch, a subject change, Check / Update and Generate. The saved template's geometry is re-read only when the file changed;
  - Update Placement Plan runs Check Placement for the affected photos only, after confirmation with the run count;
  - before Generate with outdated plans: Update, or Generate with Local Placement. Pages with a valid plan still use it, and outdated pages fall back and are reported in the summary, the status card ("Using Local Placement") and the log;
  - Generate counts Fill pages and real fallbacks separately.
- **InDesign test** (synthetic DANIS fixture; simulated plans, no API):
  - moving the footer red frame outdated exactly 2 of 3 photos (the ones with a footer page), with the change detected on `danis/1200x1200/footer` only;
  - Update offered 2 runs, cancelled with no network call;
  - Local Generate changed exactly the 2 footer pages (new frame), with zero network calls;
  - Generate with plans: 8 pages from plans and 2 Local fallbacks, identical 10/10 to Local with the same frames;
  - the Capsule file was unchanged throughout.

### Live Update Placement Plan test (2026-11-19, approved, synthetic only)
- **Before the live call (real panel):** the geometry-cache fix (`886cda9`) was verified with the footer frame moved original → modified → restored → modified. The card read ready (3/3) → needs updating (2 of 3, `danis/1200x1200/footer` only) → ready → needs updating, each straight after Save Frame Changes, with no network call.
- **Live update (Adobe API):** batch `batch-0af4149c-…-20261119-e8cb260a`.
  - 2 runs, 1 batch, no retries: 2 uploads, 1 `capsule-place` call (2 runs), 4 status polls, 0 Subject Detection calls.
  - Workflow `executionCount` 9 → 11. Uploads deleted (404).
  - Live plans: `fahrradträger_übersicht.png` and `felgen_winter.png`. Both were computed from the stored subject with the saved edits and carry the new footer frame `[161,360,699,1320]`.
  - Simulated locally (no API): the `dachbox_ß.png` baseline plan, unchanged; its product has no footer page.
- **Generate:** with Workflow plans, 10/10 pages came from plans and 0 fell back. The footer pages of both photos used the live plans and the new frame.
  - Identical to Local with the same frame: 10/10 pages (bounds, scale, crop, frame, label, ppi);
  - Review warnings, product status and Image Extension records identical;
  - 10 JPGs byte-identical.
- **Restored:** the synthetic template (hash identical to before), the Capsule data (unchanged), the panel settings and network. The Stage actions and workflows are unchanged.

**Open Workflow ↗ configured (2026-11-19).** `openWorkflow.builderUrl` = `https://firefly.adobe.com/production/generate?activeTool=tool-agentic-workflow&workflowId=2d69b6ea-70a5-4119-b930-3d5e15ceff4e`, the Subject Detection workflow, address supplied by the user. The button is disabled when the URL's `workflowId` differs from the configured `workflowId`. Verified in the panel: the exact address is passed to `shell.openExternal` and no network call is made.
