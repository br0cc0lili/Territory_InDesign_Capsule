# Image Extension through the Creative Workflow

Status: **implemented, tested offline, workflow published and verified (read-only); isolated in its own Runtime package**. Stage NOT deployed, no live generation.
Branches: plugin `dev/mask-extension-poc` · backend (territory-app) `dev/extension-workflow` (from `dev/capsule-place`).

## Hard requirement

All AI image generation happens inside the published Adobe Creative Production workflow, in its
**Expand Image** node. The plugin and the Stage backend never call a Firefly or Photoshop AI API. The backend
only handles authentication (Stage OAuth S2S), uploads, preparing the workflow inputs, running and polling the
batch, and fetching the result.

## How it works

The Expand Image node has **fixed** Width / Height (the *canvas*, 2048 × 2048) and takes three inputs:
Base Image, Mask and Prompt. Template sizes vary, so each request is fitted onto that fixed canvas:

```
plugin (unchanged planner)                 Stage backend                          Creative Workflow
──────────────────────────                 ─────────────                          ─────────────────
analyzeImageCoverage → page plans
groupIntoMasterPlans → master plan
canvas quality gate (render.js)  ──►  get-upload-url, PUT source
requestFireflyExpansion          ──►  expand-image
                                        fit working target into the canvas
                                        base = source + grey #808080
                                        mask = black (keep) / white (generate)
                                        ONE batch run ───────────────────────►  Expand Image
pollFireflyJob                   ──►  expand-status                              (base, mask, prompt)
                                        batch status / result view ◄─────────── canvas output
                                        canvas → exactly working.size,
                                        source put back on its inset
downloadGeneratedImage, checkGeneratedSize (scale 1)
applyExtensionToPage (extendImage layer, unchanged)
```

* **Plugin ↔ backend contract unchanged.** Same actions, requests and responses (`get-upload-url`,
  `expand-image {planId, storagePath, contentType, prompt?, working}`, `expand-status {jobId}` →
  `{status, outputUrl, size}`). The bundled `imageextension.js` and the other five bundled sources are
  byte-identical (checked against `d21b5e1`).
* **Canvas fit** (`plugin/js/extensioncanvas.js` = `territory-app/actions/image-extension/canvas.js`,
  byte-identical, checked by a test). The working target (`plan.working`: source + inset = size) is scaled
  uniformly to fit the canvas and centred. The source rectangle is a whole number of pixels, and the target area
  outside it is generated. The mask is binary and the same size as the base.
* **Mapping back.** Each working pixel is sampled from the canvas output (bilinear, supersampled when the
  canvas is larger), so the source rectangle lands **exactly** on `working.inset`. A uniformly rescaled output
  is accepted, but any other aspect ratio is refused. The working-size source is then placed back into its
  rectangle, so the seam overlap shows the real source, just like the previous Firefly result. The plugin gets an
  image of exactly `plan.working.size`, so `checkGeneratedSize` returns scale 1 and the existing apply math is
  unchanged.
* **No silent quality loss.** The generated area gets `plan.working.pxPerPt × min(1, fit scale)` real pixels
  per point. Before any new generation (Extend / Re-extend / Extend All), `render.js` checks each master against
  `CONFIG.outputPxPerPt`:
  * if a master passes, it is used as is: same master id, shared by its layouts;
  * if it fails, it is split into smaller masters, because smaller targets get a better fit;
  * a page that can't pass even on its own is **not generated**. The reason appears on that page's line
    ("✗ layout (EXT_…): not generated: on the Creative Workflow canvas … only 0.91 px/pt — the layout needs 1
    px/pt") and in the row's "Image extension failed" Review status.
  * Use existing extension doesn't generate anything, so it keeps the normal grouping.
* **Unchanged:** Extend / Re-extend / Use existing, the `Image` and `extendImage` layers with clipping strips,
  master reuse across layouts, versioned generated assets with metadata, Review / Generate / Export, and the
  panel UI. The only UI change is wording: "Firefly generation" became "Creative Workflow generation" in four
  messages.

## Changes

### Plugin (`dev/mask-extension-poc`)
| File | Change |
|---|---|
| `plugin/js/extensioncanvas.js` | **new**, pure: `fitCanvas`, `workingToCanvas`, `canvasQuality`, `splitGroupsForCanvas` |
| `plugin/js/render.js` | `extendOpenProduct`: canvas gate; Creative Workflow preflight; wait time from the backend; `imageExtensionBaseUrl` routing; generations must report `engine: creative-workflow` |
| `plugin/workflow.config.json` | `imageExtension.canvas: {width: 2048, height: 2048}`, no secrets |
| `plugin/backend.config.example.json` | optional `imageExtensionBaseUrl` (null = use `baseUrl`) |
| `plugin/js/index.js`, `plugin/index.html` | 4 strings: Firefly → Creative Workflow |
| `tools/tests/extensioncanvas.test.js` | **new**: 9,000 random fits, quality, gate with the real planner, byte-identity with the backend copy, wiring |
| `tools/tests/extensionworkflow.test.js` | **new**, offline end to end: two packages simulated on one host; plugin → real Workflow actions → simulated workflow; preflight, routing, wait time, reuse |

### Backend (`territory-app`, `dev/extension-workflow`)
| File | Change |
|---|---|
| `actions/extension-workflow/expand-image.js` | **new**: base + mask on the canvas, ONE workflow run, job record `EXJ_…` |
| `actions/extension-workflow/expand-status.js` | **new**: probe; batch status → result view → download → map → Files → presigned URL |
| `actions/image-extension/canvas.js` | **new**: copy of the plugin's `extensioncanvas.js` |
| `actions/image-extension/workflow-extension.js` | **new**: config, composition, batch body, output URL extraction (allowed hosts), mapping, cleanup |
| `app.config.yaml` | **additive only**: new package `territory-app-extension` (`get-upload-url`, `expand-image`, `expand-status`). The `territory-app` package is unchanged |
| `test/extension-workflow.test.js`, `test/fixtures/extension/workflow-definition.json` | **new**: 30 tests, including the redacted published definition |
| `actions/expand-image/index.js`, `actions/expand-status/index.js`, `test/image-extension.test.js` | **unchanged**, byte-identical to `dev/capsule-place` (what Stage runs) |

`actions/image-extension/firefly.js` is not used by the Workflow actions (a test enforces that). It stays for the
unchanged `territory-app` actions and the legacy `subject-mask`.

### Behaviour without configuration
While `EXTENSION_WORKFLOW_ID` / the node IDs are empty, the Workflow actions answer
**500 "Image Extension workflow not configured"**. There is no fallback to any direct AI API.

## Tests (offline)
* Plugin: `node tools/tests/run.js` → **33 / 33** suites pass. The six bundled sources are byte-identical to `d21b5e1`.
* Backend: `npx jest` → **11 suites, 150 tests** pass. `eslint` is clean on the changed files.
* Mapping performance at the largest size (2048² → 2688 × 1792): about 0.8 s. Composing base and mask: about 1.7 s.

## 0 · Isolation: a separate Runtime package for the TEST plugin

* **New package, same app / workspace / namespace:** the Workflow version is deployed as its own Runtime package
  `territory-app-extension`, at `…/api/v1/web/territory-app-extension/{get-upload-url, expand-image, expand-status}`.
  * The action names are the same, so the plugin's request contract is unchanged.
  * It shares App Builder Files with `territory-app`, so `get-upload-url` (the same code) and uploads work as
    before.
* **Existing package untouched:** `territory-app` and its `expand-image` / `expand-status` are not part of this
  deployment. Their code and config in the branch are byte-identical to what Stage runs.
* **Filtered deploy only:** the deploy uses package-qualified names. From the aio CLI source
  (`aio-lib-runtime/src/deploy-actions.js`), a filtered deploy deploys only the named `<package>/<action>`
  entries and sets `deleteOldEntities = false`, so it removes nothing.
* **Plugin routing:**
  * New generations go to `imageExtensionBaseUrl` when the plugin's `backend.config.json` sets it. It must be
    https and on the **same host** as `baseUrl`.
  * Everything else (Subject Detection, placement, uploads for those) keeps using `baseUrl`.
  * Not set → `baseUrl`, and then the preflight decides. A build pointed at the unchanged `territory-app`
    package stops with "nothing was generated".
* **Migration into the official plugin**, either:
  1. put the same plugin code in the official build and set `imageExtensionBaseUrl` to the new package; or
  2. later, after approval, switch `territory-app`'s `expand-*` to the Workflow code and drop the setting.

  After that the direct-Firefly `expand-*` can be retired.

## 1 · Rollback never brings back direct Firefly generation

* **The preflight is the hard stop.** Before any new generation, `render.js` calls
  `expand-status {probe: true}` on the extension backend. It generates only if the answer is
  `engine: "creative-workflow"`, configured, and the same canvas. Otherwise the Extend stops before any upload,
  `expand-image` call or workflow run. The current direct-Firefly `expand-status` answers the probe with an
  error.
* **After the fact:** a new generation not reported as `engine: creative-workflow` is never applied.
* **Rollback means *disable*:** set `EXTENSION_WORKFLOW_ID: ''` in the `territory-app-extension` package and
  redeploy its three actions. The plugin then reports "Image Extension is disabled on the Stage backend —
  nothing was generated".
  * It never falls back to `territory-app`, because `imageExtensionBaseUrl` stays on the extension package.
  * Removing the setting from the TEST plugin's `backend.config.json` routes back to `territory-app`, where the
    preflight refuses to generate.
* A test fails if the Workflow actions ever load a Firefly or Photoshop client, or the legacy `expand-*` code.

## 2 · Resolution quality gate and the fixed 2048 × 2048 canvas

**The fixed 2048 × 2048 output does not support every arbitrary template at full quality.** The Expand Image
node always produces a 2048 × 2048 canvas. When a master's working target is larger than 2048 px on its longer
side (the planner allows up to 2688 px), the generated area is made at 2048 and scaled up. It then has only
`pxPerPt × 2048 / longest side` real pixels per point:

| Working target (longest side) | Fit scale | Generated px/pt at plan 1.3 px/pt | at 2.0 px/pt |
|---|---|---|---|
| ≤ 2048 px | 1.00 (no loss) | 1.30 ✓ | 2.00 ✓ |
| 2400 px | 0.85 | 1.11 ✓ | 1.71 ✓ |
| 2688 px | 0.76 | 0.99 ✗ refused | 1.52 ✓ |

The gate stays as built:
* each master is checked against the 1 px/pt the final 72 dpi JPGs need;
* a master that fails is split into smaller masters;
* a page that fails even on its own is **not generated**, and its line explains why.

The fixed canvas therefore shows up as more workflow runs or as pages that can't be auto-extended, never as a
silently softer image. The initial Stage test stays at 2048 × 2048; 2688 × 2688 is a separate investigation.

## 3 · Workflow runs longer than 180 seconds

**Problem.** The bundled `imageextension.js` waits at most `CONFIG.firefly.timeoutMs` = 180 s per job. A longer
run would continue on the backend and spend credits for a result nobody collects.

**Solution (implemented, no bundled file changed):**
1. **The backend owns the limit:** `EXTENSION_MAX_JOB_MINUTES` (default **15**, allowed 3–30). After that the
   backend cancels the batch and reports `failed`.
2. **The plugin waits for the backend's answer:** the preflight returns `maxJobMinutes`. For that one Extend,
   `render.js` raises the planner's `CONFIG.firefly.timeoutMs` at runtime to *limit + 2 min* (17 min) and restores
   it afterwards. `pollFireflyJob` reads `CONFIG` at call time, so the file and its hash are unchanged. The
   plugin always gets the final status.
3. **Polling stays at 3 s.** Finishing (about 3 s) happens in the poll that sees completion, and transient
   errors are retried 3 times.
4. **If the panel is closed mid-run:** the job and result stay for 24 h.
   * *Optional follow-up, not built:* attach a retry to the still-running job instead of paying for a new run.

## 4 · Reusing existing extensions

**"Use existing extension" reuses any stored version without an AI call**, including versions made earlier
before the Creative Workflow. It never reaches the backend: no preflight, no canvas gate, no upload. Only
**Extend**, **Re-extend** and **Extend All** make new generations, and only those go through the Creative
Workflow and its checks.

## Verification of the published workflow (read-only, 2026-11-19)

`GET /workflows?workflowId=6a7d8472-211f-4134-a5d0-e97033fe7c84&scope=org` → HTTP 200. **"Image Extension"**,
republished 2026-11-19 16:27 UTC **without Write files** (first published 15:02 UTC), version 2.0.1, 0 executions. Node IDs unchanged; default sample images removed. The redacted definition is in
`territory-app/test/fixtures/extension/workflow-definition.json`.

| Node | Type | Connection | Backend input |
|---|---|---|---|
| `node-1795094621784-xd8xwyo8f` | input-images (default sample `base.png`) | `outputs` → Expand `input-images` (jpeg / png / webp, required) | `EXTENSION_BASE_NODE_ID`, sent as JPEG |
| `node_1795099822217_dwmovjjxz_5_qnq49o` | input-images (default sample `mask.png`) | `outputs` → Expand `masks` (**png only**) | `EXTENSION_MASK_NODE_ID`, sent as PNG |
| `node-1795094905420-qr8lb2ct8` | input-text, default text **empty** | `outputs` → Expand `prompt` (text/plain) | `EXTENSION_PROMPT_NODE_ID`, left out when no prompt |
| `node_1795094626796_sb6863sgc_1_imrgug` | gen-expand **width 2048, height 2048**, the **last executed step**, named the batch deliverable (`batchZipEndpoints`) | `output` → Preview (UI only, not executed) | `EXTENSION_OUTPUT_NODE_ID` |

## 5 · Output contract without Write files

**The backend does not use Write files, and no Output Assets node is needed.** It reads the generated image
from the batch **result view** (`links.result.href`, `format=preview`). That view lists the output of **every
executed node**, not only terminal ones. The evidence:

* **Placement workflow result view (live, 2026-11-18).** It has no output or write node. The view still contains
  every node's content:
  * the input image as `{id, name, presignedUrl, mimeType, metadata}`;
  * the Input text;
  * Detect Focal Point (an intermediate step) as `{focalPoint, boundingBox}`;
  * the Execute Script text.

  The fixture is `territory-app/test/fixtures/placement/result-view.json`.
* **Subject Detection.** The version that ran 14 times has only `input-files → detect-focal-point →
  code-expression`, with no output node. An earlier draft of it *had* Write files, which was removed before it
  ran. All 14 runs were read from the result view.
* **The Image Extension definition.** Its metadata names the Expand image `output` port as the batch's
  deliverable (`batchZipEndpoints: [{actionId: <gen-expand>, sourcePort: "output"}]`). That entry depends on the
  Expand node, not on Write files.
* **Preview nodes don't run.** `preview-asset` (and `preview-text`) are Workflow Builder preview sinks. They
  appear only in the UI graph, never in the executed `actions` list ("Read-only — no upload, no download, no
  destination picker").

**Proposed workflow connections (for the republish, when you decide):**
```
Input images  (base)    .outputs ──► Expand image .input-images
Input images  (mask)    .outputs ──► Expand image .masks
Input text    (prompt)  .outputs ──► Expand image .prompt
Expand image (2048×2048).output  ──► Preview (optional; UI only, not executed)
        ✗ Write files — removed
```
The backend then takes the Expand image node's `presignedUrl` from the result view, exactly as configured
(`EXTENSION_OUTPUT_NODE_ID` = the Expand image node).

**What is still unproven:** a Workflow run of *this* workflow has never happened. The exact shape of the Expand
node's content is inferred from the image input content in the placement result view; the extractor accepts
`presignedUrl` / `url` / `href`, bare strings and nested objects. The first live synthetic run confirms it. If
the Expand node were missing from the result view, the backend reports "workflow output node … missing from the
result" for that one run; there is no retry and no fallback.

**Republish note:** removing a node shouldn't change the other node IDs, and Subject Detection kept its
workflow ID across updates. After a republish I re-read the definition (read-only) and the configuration test
compares the IDs again.

## Stage deployment scope (prepared, NOT deployed; each step needs your approval)

**Deployed entities (new, additive):** `territory-app-extension/get-upload-url`,
`territory-app-extension/expand-image`, `territory-app-extension/expand-status`.

**Not touched:**
* every `territory-app/*` action, including `expand-image`, `expand-status`, `get-upload-url`, `capsule-*`,
  `subject-*` and `workflow-image-url`;
* the published Subject Detection and Placement workflows;
* Production.

**Command (from `dev/extension-workflow`):**
```bash
aio app deploy --action territory-app-extension/get-upload-url --action territory-app-extension/expand-image --action territory-app-extension/expand-status
```
Then a read-only check: `territory-app-extension/expand-status {probe: true}` (no workflow run, no credits).

**TEST plugin setup (local, after the deploy):**
* sync the TEST plugin from `dev/mask-extension-poc`;
* add `"imageExtensionBaseUrl": "<same host>/api/v1/web/territory-app-extension"` to its own
  `backend.config.json`, which is not in Git and never printed.

**Plugins affected:**

| Plugin | Where it comes from | Talks to Stage? | Effect of this deployment |
|---|---|---|---|
| **Poster Batch 1.0.1** (installed, `com.bertelsmann.posterbatch`) | `UXP/Plugins/External` | **no**: it has no Image Extension code and no `backend.config.json` | **none** |
| Poster Batch 1.2.5 dev build (`com.bertelsmann.posterbatch`, `Territory_InDesign_Plugin` `main`, loaded with UDT) | original repo | yes, `territory-app` | **none**: keeps the current `expand-*` |
| Poster Batch 1.2.5 from the phase-g worktree (same ID, if loaded) | `dev/mask-extension-poc` | yes | none unless `imageExtensionBaseUrl` is set; without it, Extend stops at the preflight |
| **Poster Batch Capsule TEST** 1.2.5 (`…capsuletest`) | `Territory_Capsule_TEST_Plugin` | yes | after the sync + setting: **only its Image Extension** uses the Creative Workflow package. Detection and placement are unchanged |

**Live steps after the deploy (each needs approval):**
1. one synthetic backend run (1 workflow run);
2. one TEST-plugin Extend on the synthetic fixture (1 run).

**Rollback:** set `EXTENSION_WORKFLOW_ID: ''` in the `territory-app-extension` block and run the same command.
To remove the package completely: `aio runtime package delete territory-app-extension` (after deleting its
three actions). `territory-app` is unaffected either way.

## Decisions for you
* **Write files:** removed and republished (16:27 UTC); verified, no configuration change needed.
* **Canvas:** 2048 × 2048 for the initial test, as agreed.
* **Legacy `subject-mask` / `subject-status`:** unchanged, as agreed.

## 6 · Fixed 3999 × 3999 canvas (2026-11-19)

* **What allows it:**
  * The Expand Image node's parameter schema allows Width and Height up to **3999** each.
  * The Firefly Expand spec says "The maximum size for the output images is 3999px by 3999px". It names no separate megapixel cap.
  * Uploaded images may be at most 15 MB.
* **Workflow:** republished 17:30 UTC with Expand image **3999 × 3999**. The workflow ID, node IDs and connections are unchanged.
* **One generation per shared master:** the planner caps working targets at 2688 px per side. Every plan it can produce therefore fits the canvas in **one run**, at fit scale ≥ 1.49 (never downscaled).
  * Examples: the Ski service_bottom 1200 page, refused on 2048, and the Aerowischer master, which needed 2 runs on 2048, now take 1 run each.
  * Tiling stays in the code as a fallback, used only if a target ever exceeds the canvas.
* **Unchanged:** the planner, shared-master grouping, the Image / extendImage layers, and the plugin ↔ backend contract.
* **Backend** (`territory-app-extension` only):
  * `EXTENSION_CANVAS_*` = 3999, memory **2048 MB**. Measured peak per action: 0.5–0.86 GB, against 0.39–0.49 GB at 2048.
  * Time per action: 4.7–6.7 s to start, 2.5–3.9 s to finish, well inside the 120 s limit.
  * The shared `canvas.js` now caps the side at 3999.
  * **Upload-size guard:** the base JPEG goes 95 → 90 → 85 → 80 → 75 until it is ≤ 9.5 MB, or is refused and not sent. A typical photo base at 3999² is about 2.5–5 MB at quality 95.
* **Plugin:** `workflow.config.json` `imageExtension.canvas` = 3999 × 3999. The preflight stops any Extend while plugin and backend disagree.
* **Open until the first live run:**
  * whether Firefly generates real detail at 3999 or upsamples internally;
  * whether credits depend on output size.

## 7 · Seam at the photo edge — root cause and fix (2026-11-26, branch `dev/extension-seam-fix`)

* **Symptom:** a faint horizontal line where the photo meets the generated area. Ski v11 (3999 canvas):
  −5.0 / −4.6 / −5.0 levels (R/G/B).
* **Root cause:**
  * The Expand Image node re-renders the protected photo area with a small tonal drift, and the new pixels
    continue *that* version.
  * Measured on all 12 workflow generations so far: −5 … +15 levels per edge, varying per image. Because it
    varies, it is not a colour-profile issue.
  * The backend deliberately puts the exact original photo back, which turns the drift into a hard step at the
    edge.
* **Not the cause:**
  * the mask boundary — there is no 1–3 row stripe;
  * image scaling — the detail is continuous and resampling doesn't shift means;
  * extendImage clipping — the strip is aligned within 0.0005 pt, and its 1 pt overlap shows pixels identical to
    the Image layer.
* **Why an InDesign overlap can't fix it:** above the edge the strip shows the original photo itself.
* **Fix (backend, deterministic, no new generation):** `matchSeams()` runs in expand-status before the result is
  encoded.
  * Per photo edge and per position along it, it measures the step between photo and generated pixels. Each
    side's trend is extrapolated to the edge, so the image's own gradient isn't mistaken for a step.
  * The step is smoothed along the edge (±48 px) and clamped to ±24 levels.
  * It is added to the **generated pixels only**, fading out with a cosine over half the extension depth
    (24–160 px).
  * Photo pixels are never changed. Where two edges meet, the corrections are averaged.
  * The per-edge corrections are logged and kept in the job record.
* **Results:**
  * Ski v11 offline: step −5.0/−4.6/−5.0 → −0.1/−0.1/−0.2; 0 photo pixels changed; 48 ms.
  * All 12 workflow generations: largest step 15.0 → 1.4 levels.
  * Disposable InDesign copy, page 1 export (Image + extendImage only): row step at the edge 3.4 → 1.4
    (typical 0.2–0.3); band step 6.3 → 1.6.
* **Unchanged:** the planner, master reuse, the 3999 workflow, the plugin, the Image layer.
* **Deployment:** the same two actions. Existing generated assets stay as they are until re-extended, or until a
  separately approved post-processing step.

### 7a · Deployed and verified (2026-11-26)
* **Stage:** `territory-app-extension/expand-image` and `expand-status` are now **v0.0.4**, deployed from `dev/extension-seam-fix` at `d4fac74` (= `e12a65f` + the seam fix).
  * The other 17 actions are unchanged.
  * Non-generating smoke tests: probe = 3999 canvas, configured, tiling; 401 without the key; 400 for a malformed job or plan; 404 for an unknown job.
  * The deployed status action calls `matchSeams` before the result is stored. The deployed code contains no direct AI endpoints.
* **Non-AI version of an existing generation** (`tools/dev/make-seam-version.js`):
  * Writes `…_v012.jpg` + `.json` next to v11: the same pixels with the seam matching applied, plus the same plan, readable name and geometry.
  * Metadata: `aiGeneration: false`, `generationMode: "seam_match"`, `derivedFrom` (v11 and its checksums), `postProcess` (function, commit, per-edge correction). The AI provenance stays the original Creative Workflow run.
  * It never overwrites a file, and v11 stays byte-identical.
* **"Use Existing Extension"** picks v12, because it is the newest valid version of the plan. On a disposable copy of the Ski INDD, the plugin's `extendProductImage(…, "use_existing")` applied v12:
  * 0 new generations, no network calls;
  * the strip sits at exactly the v11 position, and the Image layer is identical;
  * the edge step in the export dropped from 3.4 to 1.4 levels.

## 8 · Final validation (2026-11-26) — Stage v0.0.4, TEST plugin `dev/extension-seam-fix`

* **One paid generation** on the synthetic DANIS Dachbox product, Workflow run count 12 → 13.
  * Master `EXT_79cb031a` serves **two layouts**, `danis_up 1200x1200` (left / right) and `danis_bottom 1080x1920` (bottom).
  * Engine creative-workflow, batch `batch-6a7d8472-…`, canvas 3999², 1 run, 66 s.
  * Seam steps at the three photo edges are ≤ 1.0 level; earlier generations without seam matching had 2–15.
* **Applied:** strips on extendImage (p1 left + right, p2 bottom), all from v001. The Image layer is identical on both pages.
* **Re-extend:** with the zero-generation limit — preflight only, then the same master planned and stopped before any AI call; the INDD was unchanged.
  * A full Re-extend is a new paid generation, covered by the offline e2e test.
  * Minor, pre-existing: the image status then reads "Re-extended" although nothing was generated.
* **Use Existing:** on a second identical INDD — 0 generations, no network, both layouts applied from v001, strips identical.
* **JPG export:** pixel changes lie only inside the strip frames, and the reused INDD's exports are pixel-identical to the extended one's.
* **Regression, network blocked:**
  * SERVICE (Auto Placement) vs its baseline: 8/8 pages, JPGs byte-identical 8/8, extension analysis identical.
  * DANIS (Custom Subject Frames) vs `frames-live`: 8/10 pages and JPGs byte-identical. The 2 footer pages differ because the template's footer red frame on disk is not the unsaved position used in that live test; the plugin correctly refuses the outdated plan.
  * Local ≡ Workflow in every round.
* **Offline suites:** plugin 33/33, backend 159/159. Stage and the published workflows are unchanged.
* **Backups:** `Territory_Backups/2026-11-26/*.bundle` (verified), plus the dev-tool scripts.
