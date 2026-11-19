# Image Extension through the Creative Workflow

Status: **implemented, tested offline, workflow published and verified (read-only)**. Stage NOT deployed, no live generation.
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
| `plugin/js/render.js` | `loadExtensionCanvas()` (from `workflow.config.json`); canvas gate in `extendOpenProduct`; units report `blocked` / `canvasQuality` |
| `plugin/workflow.config.json` | `imageExtension.canvas: {width: 2048, height: 2048}`, no secrets |
| `plugin/js/index.js`, `plugin/index.html` | 4 strings: Firefly → Creative Workflow |
| `tools/tests/extensioncanvas.test.js` | **new**: 9,000 random fits, quality, gate with the real planner, byte-identity with the backend copy, wiring |
| `tools/tests/extensionworkflow.test.js` | **new**, offline end to end: plugin functions → real backend actions → simulated workflow → strips checked in the generated area |

### Backend (`territory-app`, `dev/extension-workflow`)
| File | Change |
|---|---|
| `actions/image-extension/canvas.js` | **new**: copy of the plugin's `extensioncanvas.js` |
| `actions/image-extension/workflow-extension.js` | **new**: config, base / mask composition, batch body, output URL extraction (allowed hosts only), canvas → working mapping, download, cleanup |
| `actions/expand-image/index.js` | runs the workflow instead of Firefly; job record `image-extension/jobs/EXJ_….json` |
| `actions/expand-status/index.js` | polls the batch; on completion: result view → download → map → Files → presigned URL |
| `app.config.yaml` | `EXTENSION_*` inputs on `expand-image` / `expand-status` (IDs **empty** until publish); `expand-status` limits: 120 s / 1024 MB |
| `test/extension-workflow.test.js` | **new**: 19 tests |
| `test/image-extension.test.js` | removed the obsolete Firefly `expand-*` tests (kept gate / auth / upload / prompt validation) |

`actions/image-extension/firefly.js` is no longer used by Image Extension (a test enforces that). It stays because the
legacy `subject-mask` action still uses it.

### Behaviour without configuration
While `EXTENSION_WORKFLOW_ID` and the node IDs are empty, `expand-image` and `expand-status` answer
**500 "Image Extension workflow not configured"**. There is no fallback to any direct AI API.

## Tests (offline)
* Plugin: `node tools/tests/run.js` → **33 / 33** suites pass. The six bundled sources are byte-identical to `d21b5e1`.
* Backend: `npx jest` → **11 suites, 139 tests** pass. `eslint` is clean on the changed files.
* End to end (`tools/tests/extensionworkflow.test.js`): the plugin's real request / poll / download → the real
  backend actions → a simulated workflow. It also covers the preflight (an older direct-Firefly backend, a
  disabled backend, a canvas mismatch) and the wait-time override.
* Mapping performance at the largest size (2048² → 2688 × 1792): about 0.8 s. Composing base and mask: about 1.7 s.

## 1 · Rollback never brings back direct Firefly generation

* **The plugin's preflight is the hard stop.** Before any new generation, `render.js` calls
  `expand-status {probe: true}`. It starts a generation only if the backend answers
  `engine: "creative-workflow"`, is configured, and uses the same canvas. Otherwise the Extend stops with
  "Image Extension stopped — nothing was generated …". That happens before any upload, `expand-image` call or
  workflow run.
  * An older direct-Firefly `expand-status` answers the probe with an error, so it is never used.
  * The same applies to any other backend without the marker.
* **After the fact:** a new generation whose metadata doesn't say `engine: creative-workflow` is not applied.
  It is kept as a version only.
* **Rollback means *disable*, not *revert*:** set `EXTENSION_WORKFLOW_ID: ''` for both actions in
  `app.config.yaml` and redeploy only those two actions from `dev/extension-workflow`. They then answer "not
  configured", the plugin reports "Image Extension is disabled on the Stage backend — nothing was generated",
  and no AI processing happens anywhere.
* **Rolling forward to another workflow version:** change the `EXTENSION_*` IDs and redeploy the same two
  actions.
* **Never** redeploy `expand-image` / `expand-status` from `dev/capsule-place`, `main` or any branch older than
  `dev/extension-workflow`: those contain the direct Firefly version. A test fails if the extension actions ever
  load a Firefly or Photoshop client again.
* **Today's state:** Stage still runs the **old direct-Firefly** `expand-image` / `expand-status`. Until the new
  version is deployed, any Extend that reaches Stage generates through Firefly directly. That includes the
  installed Poster Batch 1.0.1, which uses the same Stage backend.
* **Not touched, for the record:** Stage also still hosts the legacy `subject-mask` / `subject-status` actions
  (Photoshop background removal), which the plugin no longer calls. Disabling them is a separate step.

## 2 · Resolution quality gate and the fixed 2048 × 2048 canvas

**The fixed 2048 × 2048 output does not support every arbitrary template at full quality.** The Expand Image
node always produces a 2048 × 2048 canvas, whatever the template. When a master's working target is larger than
2048 px on its longer side (the planner allows up to 2688 px), the generated area is made at 2048 and scaled up.
It then has only `pxPerPt × 2048 / longest side` real pixels per point:

| Working target (longest side) | Fit scale | Generated px/pt at plan 1.3 px/pt | at 2.0 px/pt |
|---|---|---|---|
| ≤ 2048 px | 1.00 (no loss) | 1.30 ✓ | 2.00 ✓ |
| 2400 px | 0.85 | 1.11 ✓ | 1.71 ✓ |
| 2688 px | 0.76 | 0.99 ✗ refused | 1.52 ✓ |

The gate stays as built:
* each master is checked against the 1 px/pt the final 72 dpi JPGs need;
* a master that fails is split into smaller masters;
* a page that fails even on its own is **not generated**, and its line explains why.

So the cost of the fixed canvas is visible: either more workflow runs (split masters) or pages that can't be
auto-extended. You never get a silently softer image.

Large or high-resolution layouts are the ones that can hit this. The ways out are a larger canvas or a second
workflow (see the options at the end). The plugin only refuses; it never lowers quality.

## 3 · Workflow runs longer than 180 seconds

**Problem.** The bundled `imageextension.js` waits at most `CONFIG.firefly.timeoutMs` = 180 s per job and then
reports "timed out". The run itself would continue on the backend and spend credits for a result nobody
collects.

**Solution (implemented, no bundled file changed):**
1. **The backend owns the limit.** `EXTENSION_MAX_JOB_MINUTES` (default **15**, allowed 3–30). After that the
   backend cancels the batch and reports `failed` ("timed out after 15 minutes").
2. **The plugin waits for the backend's answer.** The preflight returns `maxJobMinutes`. For that one Extend,
   `render.js` raises the planner's `CONFIG.firefly.timeoutMs` at runtime to *backend limit + 2 min* (17 min) and
   restores it afterwards. `pollFireflyJob` reads `CONFIG` at call time, so the file and its hash are unchanged.
   The plugin therefore always gets the final status (succeeded, failed or cancelled) and never walks away from
   a run the backend is still waiting for.
3. **Polling stays at 3 s.** Each poll is a light `expand-status` call. Finishing (download + mapping, about
   3 s) happens in the poll that sees completion, and transient errors are retried 3 times.
4. **If the panel is closed or the network drops mid-run:** the backend job record and result stay for 24 h, and
   a later Re-extend starts a new run.
   * *Optional follow-up, not built:* let `expand-image` reuse a still-running or undelivered job for the same
     plan, source and prompt within the run limit. A retry would then attach to the paid run instead of starting
     another.

While waiting, the panel shows the usual "Extending …" progress, for up to 17 minutes per product in the worst
case.

## Verification of the published workflow (read-only, 2026-11-19)

`GET /workflows?workflowId=6a7d8472-211f-4134-a5d0-e97033fe7c84&scope=org` → HTTP 200. **"Image Extension"**,
published 2026-11-19 15:02 UTC, version 2.0.1, 0 executions. The redacted definition is in
`territory-app/test/fixtures/extension/workflow-definition.json`.

| Node | Type | Connection | Backend input |
|---|---|---|---|
| `node-1795094621784-xd8xwyo8f` | input-images (default sample `base.png`) | `outputs` → Expand `input-images` (jpeg / png / webp, required) | `EXTENSION_BASE_NODE_ID`, sent as JPEG |
| `node_1795099822217_dwmovjjxz_5_qnq49o` | input-images (default sample `mask.png`) | `outputs` → Expand `masks` (**png only**) | `EXTENSION_MASK_NODE_ID`, sent as PNG |
| `node-1795094905420-qr8lb2ct8` | input-text, default text **empty** | `outputs` → Expand `prompt` (text/plain) | `EXTENSION_PROMPT_NODE_ID`, left out when no prompt |
| `node_1795094626796_sb6863sgc_1_imrgug` | gen-expand **width 2048, height 2048** (no other settings) | `output` → write-files | `EXTENSION_OUTPUT_NODE_ID` |
| `node_1795094640168_z6bs4ybi8_2_nn674i` | write-files → "yourFiles" (Adobe cloud storage) | — | not used |

What this confirms:
* both image inputs are filled by every batch, so the default sample images are never used;
* `input-images` accepts the same `[{presignedUrl, storageType: "external"}]` content the live-tested placement
  workflow uses;
* the empty prompt default means leaving the prompt out is safe.

**Finding: the Write files step.** Its own documentation says it *"Requires end-user authorization for upload
targets (not service-token-only execution)"*. The backend runs batches with the Stage service token, like the
detection and placement workflows, and neither of those has a Write files step. Two consequences:
* that step may fail on every run;
* if it succeeds, every generated image is also stored in the technical account's Adobe cloud storage
  indefinitely.

The backend tolerates it: if only a step after Expand image fails, the Expand output is still used and a warning
is logged. A failed Expand step is never accepted. **Recommended:** remove the Write files step (and the
preview) from the workflow and republish before the live test. The backend takes the result from the batch
result view, so nothing else changes apart from the workflow ID (and node IDs, if they change) in step 3 below.

## Stage deployment (prepared, NOT deployed; each step needs your approval)

**Exact configuration** (territory-app commit `e301dc0`, the same block for `expand-image` and `expand-status`):

```yaml
EXTENSION_WORKFLOW_ID: 6a7d8472-211f-4134-a5d0-e97033fe7c84
EXTENSION_BASE_NODE_ID: node-1795094621784-xd8xwyo8f
EXTENSION_MASK_NODE_ID: node_1795099822217_dwmovjjxz_5_qnq49o
EXTENSION_PROMPT_NODE_ID: node-1795094905420-qr8lb2ct8
EXTENSION_OUTPUT_NODE_ID: node_1795094626796_sb6863sgc_1_imrgug
EXTENSION_CANVAS_WIDTH: 2048
EXTENSION_CANVAS_HEIGHT: 2048
EXTENSION_EMPTY_PROMPT: ''
EXTENSION_MAX_JOB_MINUTES: 15
```
plus `expand-status` limits: timeout 120 s, memory 1024 MB.

**Deployment diff against what Stage runs now** (`dev/capsule-place`), deployed code only:
`actions/expand-image/index.js`, `actions/expand-status/index.js`, the new `actions/image-extension/canvas.js`
and `workflow-extension.js`, and `app.config.yaml` (Image Extension block only). Detection, placement, upload
and subject actions are unchanged.

**Steps**
1. *(optional, recommended)* You remove Write files from the workflow and republish. I re-read it (read-only)
   and update the IDs if they changed.
2. Scoped Stage deploy from `dev/extension-workflow`:
   ```bash
   aio app deploy --action expand-image --action expand-status
   ```
   Then a read-only check: the `expand-status {probe:true}` answer (no workflow run, no credits).
3. One live synthetic run, paid, 1 run: through the backend only. It verifies the output shape, size, alignment
   and empty prompt, and whether Write files fails.
4. One TEST-plugin Extend on the synthetic fixture (1 product = 1 run).

**Rollback** (keeps all AI processing in the Workflow, see section 1): set `EXTENSION_WORKFLOW_ID: ''` in both
blocks, then:
```bash
aio app deploy --action expand-image --action expand-status
```
Image Extension is then disabled, and the plugin stops before generating. Never redeploy the actions from
`dev/capsule-place`.

## Decisions for you
* **Installed Poster Batch 1.0.1 uses the same Stage backend.** After the deploy its Extend also goes through
  the workflow (as the client requires), but 1.0.1 has neither the quality gate nor the 17-minute wait:
  * it may apply a softer generated area for masters over 2048 px;
  * it gives up on runs longer than 180 s.

  The alternative is to keep 1.0.1 away from this backend until the new plugin build replaces it.
* **Write files step:** remove it (recommended) or keep it.
* **Canvas:** stay at 2048 (gate refuses or splits as above), or set the node to 2688 × 2688 if Expand image
  accepts it, which means no loss for any plan the planner makes. A change needs a republish plus
  `EXTENSION_CANVAS_*` and `imageExtension.canvas`; the preflight blocks any mismatch.
* **Stored versions generated earlier by direct Firefly:** "Use existing extension" can still apply them.
  Should it be limited to Creative Workflow versions?
