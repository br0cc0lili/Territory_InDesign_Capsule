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
