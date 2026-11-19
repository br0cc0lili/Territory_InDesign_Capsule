# Image Extension through the Creative Workflow

Status: **implemented and tested offline**. Not deployed, no workflow published, no live generation.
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

`actions/image-extension/firefly.js` is no longer used by Image Extension. It is left in place and can be
removed later.

### Behaviour without configuration
While `EXTENSION_WORKFLOW_ID` and the node IDs are empty, `expand-image` and `expand-status` answer
**500 "Image Extension workflow not configured"**. There is no fallback to any direct AI API.

## Tests (offline)
* Plugin: `node tools/tests/run.js` → **33 / 33** suites pass (31 before, plus 2 new).
* Backend: `npx jest` → **11 suites, 131 tests** pass. `eslint` is clean on the changed files; the one remaining
  error, an unused `token` in `actions/generate-asset`, was already there before this change.
* Mapping performance at the largest size (2048² → 2688 × 1792): about 0.8 s. Composing base and mask from a
  3000 × 1500 source: about 1.7 s.

## Stage deployment proposal (needs your approval at each step)

1. **Workflow (you, in Workflow Builder).** Finish the Image Extension workflow from the canvas PoC:
   * Input File → Expand Image **Base Image**;
   * Input File → **Mask**;
   * Input Text → **Prompt**;
   * Expand Image **Width 2048 / Height 2048**;
   * leave the Prompt input's own text **empty**.

   Publish it, then send me its workflow ID. Don't change the published Subject Detection or Subject Placement
   workflows.
2. **Verify, read-only** (no run, no credits). Read the published workflow with the API, confirm the node IDs
   and port types and that Width / Height are 2048, and record the node IDs.
3. **Config commit** on `dev/extension-workflow`: set `EXTENSION_WORKFLOW_ID`, `EXTENSION_BASE_NODE_ID`,
   `EXTENSION_MASK_NODE_ID`, `EXTENSION_PROMPT_NODE_ID` and `EXTENSION_OUTPUT_NODE_ID` (the Expand Image node) for
   both actions.
4. **Scoped Stage deploy:** only `expand-image` and `expand-status`, for example
   `aio app deploy --action expand-image --action expand-status`. Leave detection, placement, upload and the
   other actions untouched. No Production.
5. **One live synthetic test** (one workflow run, paid): a synthetic source with a 2048² working target through
   the backend only. Check:
   * the result-view output shape (the output-node extraction);
   * the returned canvas size;
   * that the source rectangle aligns;
   * empty-prompt behaviour.
6. **Then one TEST-plugin Extend** on the synthetic fixture (one product: 1 master, 1 run), with the original
   documents untouched.

**Rollback:** redeploy `expand-image` / `expand-status` from `dev/capsule-place`, the previous Firefly version.
The plugin needs no change, because the contract is the same.

## Open items for the live test
* **Result-view shape** of the Expand Image node's output. The extractor accepts `presignedUrl` / `url` /
  `href` …, bare strings and nested objects, and prefers `EXTENSION_OUTPUT_NODE_ID`. Downloads come only from
  Adobe storage hosts (`EXTENSION_OUTPUT_HOSTS`, default `.blob.core.windows.net`, `.amazonaws.com`,
  `.adobe.io`, `.adobe.com`, `.adobe.net`).
* **Empty prompt.** By default the Prompt input is left out, so the published node's own text is used and must
  be empty. If the node requires text, set `EXTENSION_EMPTY_PROMPT`, for example "continue the scene
  naturally".
* **Plugin timeout.** The bundled planner gives up after 180 s per job. A workflow run plus finishing (about 3 s)
  must fit inside that. Batch runs have taken well under that so far.
* **Canvas size.** At 2048², masters whose working target is over 2048 px lose resolution in the generated area.
  The gate refuses or splits them only when the result would fall below 1 px/pt. A **2688² canvas** would make
  the fit scale ≥ 1 for every plan (working targets never exceed 2688). That needs only Width / Height = 2688 in
  the node, plus `EXTENSION_CANVAS_*` and `imageExtension.canvas` = 2688. It depends on whether Expand Image
  accepts 2688 and on credits.
* **Credits:** one workflow run per master generation (normally 1 per product), the same count as before.
