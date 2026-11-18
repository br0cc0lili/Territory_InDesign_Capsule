# Layout Geometry JSON (Layout Reader)

The plugin reads the geometry of every layout in a prepared Template Set (`<client>_DataMerge.indd`) and writes it as a versioned JSON. This is the data contract for the planned workflow placement step:

```
Image + Layout Geometry JSON → Detect Focal Point → Placement Calculation → …
```

**Nothing here changes Generate.** Placement still reads the pages itself, with the unchanged `placement.js`.

## Where it comes from

- **Same discovery as Generate.** `render.js` `collectLayoutGeometry` uses the existing template discovery:
  - `describePage` / `planPages`: which pages are layouts, and their variant (up / bottom / footer / thumbnail…);
  - the `<<MainImage>>`, `<<Headline>>` and `<<Footer>>` frames, which Prepare names from the client's `Image`, `text` and `footer` layers;
  - `textAvoidBounds`: the text area Auto Placement avoids;
  - `subjectzone.js`: the red subject frame;
  - `placement.js getLayoutPolicy`: the known policy.
- **Read-only.** It reads a fresh copy (OPEN_COPY), and the copy is closed without saving.
- **Automatic.** After **Prepare** (step 2) the geometry is read from the same copy as the layout detection.
  - Step 2 shows one line: "✓ Layout geometry: N layouts read", plus any errors or warnings.
  - The JSON is kept per Template Set in `<output folder>/layout_geometry.json` (only in memory until an output folder is selected).
- **Development only.** In the UXP Developer Tools console: `await posterBatchDebug.layoutGeometry("/path/X_DataMerge.indd")`.
- **Unprepared client templates** (layers but no `<<…>>` names) are reported as having no layouts. Run Prepare first, as for Generate.

## Coordinates

| | Rule |
|---|---|
| Units | **pt** (InDesign points, 1/72 in). The JPG export renders at 72 dpi, so **1 pt = 1 px** of the exported layout (`exportPxPerPt: 1`): `canvas` is the JPG's pixel size |
| Origin | The **page's top-left corner**; x to the right, y down. Each frame's InDesign bounds, read in points whatever the document's own units, minus the page's own top-left. Spreads, facing pages and the ruler origin don't matter |
| `rect` | `{ x, y, width, height }` in pt, rounded to 0.001 pt |
| `normalized` | `rect ÷ canvas` (x and width by `canvas.width`, y and height by `canvas.height`), 6 decimals. **Not clamped**: a bleeding frame has x < 0 or x + width > 1. Back to pt: `x_pt = x × canvas.width` |
| `native` | `[top, left, bottom, right]` as InDesign reports it (document coordinates, pt), for tracing only |
| Photo pixels | **Not** layout units. How a photo's pixels map onto the frame is the placement's job (scale = frame size ÷ photo size) |
| Rotated / sheared frames | The rect is the axis-aligned box around the frame (InDesign `geometricBounds`, as the placement uses it). The angle is reported, with a `frame-rotated` warning |

## Schema (version 1)

```jsonc
{
  "schema": "posterbatch.layout-geometry", "schemaVersion": 1,
  "units": "pt", "origin": "page-top-left", "axes": "x right, y down", "exportPxPerPt": 1,
  "template": { "name", "subType": "danis|service|…", "pageCount", "documentUnits": { "horizontal", "vertical" },
                "rulerOrigin", "facingPages", "fingerprint": { "size", "modified" } },
  "geometryHash": "fnv1a32:…",        // geometry only (see Determinism)
  "generatedAt": "ISO time",
  "layouts": [ {
    "layoutId": "danis/1200x1200/footer",   // unique; a repeated layout gets -2, -3 (as the JPG names)
    "layoutKey": "danis/1200x1200/footer",  // = capsule.js layout id (per-layout subject edits)
    "pageIndex": 1, "pageNumber": 2, "pageName": "2",
    "size": "1200x1200", "variant": "up|bottom|footer|thumbnail|…", "known": true,
    "policy": { "id", "placementMode": "extend|fill", "anchor" }   // known layouts; unknown: placementMode null, resolved at placement from the photo's proportions
              | null,
    "canvas": { "width", "height" },        // pt = px at export
    "imageFrame": Frame,
    "textFrames": [ Frame ],                 // headline (+ footer)
    "textAvoidBounds": [ { "role", "frameId", "rect", "normalized", "trimmedToText" } ],
    "footerBounds": { "rect", "normalized" } | null,
    "otherTextFrames": [ Frame ],            // information only — not avoided by the current placement
    "placementMode": "auto|frames",          // the panel's setting when read
    "subjectFrame": { "rect", "normalized", "via", "count" } | null,   // red subject frame (Custom Subject Frames), as drawn
    "diagnostics": [ Diagnostic ]
  } ],
  "skippedPages": [ { "pageNumber", "pageName", "reason", "diagnostics" } ],
  "diagnostics": [ Diagnostic ],             // all of them
  "ok": true                                 // no error and at least one layout
}
// Frame      = { "id", "name", "role": "image|headline|footer|other-text", "layer", "rect", "normalized", "native",
//                "rotation", "shear", "inGroup", "beyondPage": { "top", "left", "bottom", "right" } | null }
// Diagnostic = { "level": "error|warning|info", "code", "page", "frame"?, "message" }
```

**`textAvoidBounds`** is what Auto Placement avoids: the area the frame's text lines actually use (`textAvoidBounds` in `render.js`), or the whole frame when it has a visible fill, is rotated, or can't be measured.

- **From a Template Set** these come from its **placeholder text**.
- **At Generate**, the plugin measures the product's real merged text, so the area is product-specific.
- **For an exact per-product area**, read the product INDD after Generate, as Preview Placement already does. `textFrames[].rect` is the product-independent outer limit.

## Determinism

- **The same unchanged template gives the same JSON**, except `generatedAt` and `placementMode`.
- **`geometryHash` covers the page geometry only.** It leaves out InDesign's frame IDs, native coordinates, file name and fingerprint, units, ruler origin and the time.
  - A re-prepared or re-saved layout keeps its hash.
  - Moving any frame by 0.01 pt changes it.

## What is reported (diagnostics)

| Case | Result |
|---|---|
| A placeholder missing, duplicated, or `<<MainImage>>` as a text frame | `template-structure` **error**; no layout invented |
| A page without placeholders | listed in `skippedPages` ("no placeholders") |
| Rotated or sheared text frame | `frame-rotated` warning; axis-aligned rect |
| Frame on a hidden layer or hidden item | `frame-hidden` warning; still read, because Generate still uses it |
| Locked layer | `frame-locked` info; read normally |
| Frame inside a group | `frame-in-group` info; the frame's own bounds |
| Text frame extending past the page | `frame-beyond-page` warning. A bleeding **image** frame is normal: `beyondPage` set, no warning |
| Several red subject frames | `subject-frame-multiple` warning; the largest is used, as in Generate |
| Red subject frame outside the image frame | `subject-frame-outside` warning |
| Red subject frame on the parent (master) page | Read: `via` says where it came from |
| `<<…>>` placeholder on the pasteboard | `frame-on-pasteboard` warning; ignored, as in Generate |
| Other text frames on the page (e.g. a `legal` layer, overlapping) | `other-text-frames` info; listed, not avoided (unchanged placement rule) |
| Repeated size + variant | `layout-repeated` info; `layoutId` gets `-2`, with its own geometry |
| Non-integer page size (e.g. 777.5 × 333.25) | `canvas` exact. `size` is rounded ("778x333") as in Generate's layout names |
| Document units mm / in, spread ruler origin, facing pages | Geometry always in pt, page-relative; the document's own settings are recorded in `template` |

## Product geometry (the product's real copy)

The template geometry is static. The text areas Auto Placement avoids depend on each product's copy. Generate measures them after the copy is in and **before the image is placed**:

```
open template copy → usePoints → unlockAll
→ prepareProductDocument   (recovered sublines, image placeholders unbound, footer page removed when DANIS ADD ON is empty)
→ per page: fillPageText   (setHeadlineText → fitHeadlineToFrame → setFooterText)
→ measureTextAreas          (textAvoidBounds)          ← product geometry is measured here
→ placeProductImage         (placement.js, unchanged)
```

- **Shared steps.** These are the steps `populateDocument` always ran, now split into shared functions (regression-tested identical to the original code).
- **Generate keeps its measurement** in `generated[].textGeometry`.
- **`render.js measureProductGeometry(rows, templatePaths, { cache })`** runs the **same functions** on a fresh disposable template copy per product, stops before the image, and closes without saving.
  - The result equals Generate's own measurement.
  - It's cached in `<output folder>/product_geometry.json`; development hook: `await posterBatchDebug.productGeometry()`.

```jsonc
{
  "schema": "posterbatch.product-geometry", "schemaVersion": 1, "measurementVersion": 1,
  "units": "pt", "origin": "page-top-left",      // same rules as the template geometry
  "templateGeometry": { "name", "subType", "geometryHash", "layoutIds" },   // reference to layout_geometry.json
  "products": [ {
    "productId": "DANIS_Herbst_2026_A3",          // the product INDD's base name (Generate's naming)
    "imagePath": "…",
    "contentHash": "fnv1a32:…",                    // copy (headline, subline, footer, add-on applies) + template geometryHash + measurementVersion; the copy itself is not stored
    "layouts": [ {
      "layoutId", "layoutKey", "templatePageNumber", "productPageNumber", "canvas",
      "textAvoidBounds": [ { "role", "frameId", "rect", "normalized", "trimmedToText" } ],   // the product's real text areas
      "text": { "headline": { "fits", "overset", "brokenWord", "empty" }, "footer": { "overset", "empty" } | null },
      "subjectFrame": { "rect", "normalized" } | null,   // from the template (red frame as drawn)
      "geometryHash", "warnings": []
    } ],
    "skippedLayouts": [ { "layoutId", "reason" } ],     // e.g. footer page removed — DANIS ADD ON is empty
    "warnings": [], "ok": true                          // not ok: a page couldn't be measured, or a headline is overset
  } ]
}
```

**Caching:**
- A product is re-measured only when its `contentHash` changes (its copy, or the template's geometry).
- A changed headline is a new `productId`, as it gives a new INDD in Generate.

**Speed:** one template copy is opened per product and template, as Generate does (about 0.5 s each in the test).

## Tests

| Test | Covers |
|---|---|
| `node tools/tests/run.js` → `layoutgeometry.test.js` | Schema; page offsets; normalization (not clamped); bleed; ids for repeated layouts; footer optional; red frames; every diagnostic; determinism; validator; placement.js plans equal from JSON and from document coordinates |
| `node tools/tests/indesign/layout-reader.js` | Builds 3 synthetic Template Sets in InDesign, covering every case above and a template with a single layout. Checks: construction values on every page; the same layouts as Generate's discovery; avoid areas = Generate's; Preview Placement from the JSON = from the document (Auto + Custom Subject Frames); three reads = one hash; template files unchanged; only test documents opened |
| `node tools/tests/run.js` → `productgeometry.test.js` | Product entries: footer page removal, mapping to template layouts, text status, contentHash and cache invalidation, validator, preview page with the product's text area |
| `node tools/tests/indesign/product-geometry.js` | 2 synthetic Template Sets × 3 products (short, multi-line, add-on / none / "N/A"), hidden, grouped and locked frames, red frame. Pre-placement measurement = Generate's measurement (6/6 INDDs); every placed graphic = the preview from the product geometry (Auto and Custom Subject Frames); cache reuse and re-measure |
| `capsule-regression.js`, `capsule-indesign.js` | Generate unchanged: the original `main` vs this branch give identical pages, warnings, Image Extension records and exports |
