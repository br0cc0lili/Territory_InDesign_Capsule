# Color Detection: input/output contract (v1.1)

**Component:** Workflow Builder node **Photoshop action V2** + script `color-decision.js`.

| | Version | Script SHA-256 | Upload set |
|---|---|---|---|
| **Current** | `shared-color-v1.1` (tag, commit `1248001`) | `f9e4bfa41eceddb2…` | `dist/upload-v1.1/` |
| **Rollback** | `shared-color-v1` (tag, commit `b09eb13`) | `d25290035dc1e97e…` | `dist/upload/` |

- Both scripts rebuild byte-identically from their tags (`node poc/photoshop-action-v2/build.mjs` in a checkout of the tag).
- Both upload sets are archived in `dist/release/`.
- The algorithm is **frozen at v1.1**. It changes only if a cloud test reveals a real defect.

This contract is what the later stages, **Data Merge** (Merge InDesign Data V2) and **Image Extension**, must deliver to Color Detection, and what they get back.

## 1. Node wiring (one run per layout or page)

| Port | Content | Required |
|---|---|---|
| **Input Image** | The background to analyse (§2) | yes |
| **Assets** | The config PNG (§3). It may be the same file as the Input Image when that file carries the config chunk | yes |
| **Script** | `color-decision.js` v1.1 | yes |
| Fonts | — | leave empty |
| input[0] | — | leave empty: Workflow Builder does not deliver its text to the script |
| **Output** | **Processed Image**, Output Formats **PNG** (§4) | — |

## 2. Input Image: the background

- **Content:** the **final** layout's background with **all text hidden**, after Data Merge, text fitting and Image Extension. It must be exactly the image the text will sit on.
- **Format:**
  - RGB PNG.
  - JPEG works, but then the pixels are not bit-identical.
  - Any size or aspect ratio. Since v1.1 the decision does not depend on render resolution (1×, 1.5× and 2× tested).
- **Page mapping:** with `pt` coordinates, the image must show exactly the `pageBounds` area. Different aspect ratios are mapped per axis, with a warning.

## 3. Assets: the config PNG

A PNG carrying UTF-8 JSON in an uncompressed **iTXt chunk with the key `territory-color-detection`**.
- Build it with `node poc/photoshop-action-v2/make-config-png.mjs <config.json> <out.png>`, or write the chunk yourself.
- Workflow Builder rejects ASE, JSON and CSV on Assets (`unsupported_mimetype`), so the config must travel as a PNG.

```json
{
  "id": "campaign-7/story-1080x1920/p1",
  "textLayout": {
    "coordinateSpace": { "unit": "px" },
    "roles": [
      { "role": "headline", "fontSizePt": 90, "lines": [[1500, 80, 1600, 1000], [1610, 80, 1710, 900]] },
      { "role": "subline",  "fontSizePt": 40, "lines": [[1740, 80, 1780, 700]] }
    ]
  },
  "palette": {
    "swatches": [
      { "id": "Audi_Colour_Library_digital/Audi Black RGB", "name": "Audi Black RGB", "model": "RGB", "values": [0, 0, 0], "type": "global" },
      { "id": "Audi_Colour_Library_digital/White RGB", "name": "White RGB", "model": "RGB", "values": [1, 1, 1], "type": "global" }
    ],
    "selectedIds": ["Audi_Colour_Library_digital/Audi Black RGB", "Audi_Colour_Library_digital/White RGB"]
  },
  "options": {}
}
```

| Field | Rule |
|---|---|
| `id` | Identifies **this exact layout** and is echoed as `decision.configId`. Use something that changes whenever the layout or background changes, e.g. the InDesign `measure` fingerprint `layout/<page>/<geometry hash>.<render digest>`. ≤ 120 characters |
| `textLayout.coordinateSpace` | `{ "unit": "px" }`: background pixels (the default). Or `{ "unit": "pt", "pageBounds": [top, left, bottom, right] }`: page points, mapped onto the image |
| `roles[]` | `headline` and `subline`. Each `lines` entry is **one rendered text line** as `[top, left, bottom, right]`, after text fitting. `frame` instead of `lines` is accepted as a fallback, with a warning |
| `fontSizePt` | Sets the threshold: ≥ 18 pt → 3:1, otherwise 4.5:1. If missing, 4.5:1 with a warning |
| `palette` | **Default: Audi Black RGB + White RGB**, with the original ASE definitions (`poc/palettes/audi-black-white.json`; a `print` CMYK variant also exists). `selectedIds` limits the candidates |
| `options` | `{}`. Optional overrides: `largeTextThreshold`, `normalTextThreshold`, `largeTextFromPt` |
| Limits | ≤ 10 roles, ≤ 50 lines per role, ≤ 200 swatches |

## 4. Output: the Processed Image

- **Pixels:** identical to the Input Image. The script only reads and writes XMP: no layers, no resizing, no banner. With PNG output they are verified bit-identical.
- **XMP:**
  - namespace `http://ns.territory-workflow.com/colordecision/1.0/` (prefix `tcd`);
  - `tcd:Status` = `ok` | `review` | `error`;
  - `tcd:ColorDecision` = the JSON below.
  - Other existing XMP (captions etc.) is kept.

```json
{
  "schema": "territory.colorDecision/2",
  "colorMode": "shared",
  "status": "review",
  "image": { "width": 1080, "height": 1080 },
  "shared": { "id": "Audi_Colour_Library_digital/White RGB", "name": "White RGB",
              "basis": "none readable in both roles → near tie (Δ 0.01 ≤ 0.05) → predominantly dark",
              "darkShare": 0.78, "margin": 0.41, "worstRole": "subline", "ranking": [["…White RGB", 0.41], ["…Audi Black RGB", 0.42]] },
  "roles": [
    { "role": "headline", "readable": true,  "readability": "OK",  "threshold": 3, "weakestZone": 16.66, "swatch": { "id": "…", "name": "White RGB", "model": "RGB", "values": [1,1,1], "rgb": [255,255,255], "hex": "#ffffff" }, "ranking": [], "warning": null },
    { "role": "subline",  "readable": false, "readability": "LOW", "threshold": 3, "weakestZone": 1.22,  "swatch": { "…": "…" }, "ranking": [], "warning": "low text contrast — …" }
  ],
  "warnings": ["low text contrast — subline White RGB reaches 1.22:1 …"],
  "engine": { "name": "photoshop-action-v2", "algorithm": "shared-color-v1.1", "pixels": "imaging.getPixels", "config": "assets (png text chunk)", "host": "Photoshop 27.11.0", "ms": 109 },
  "configId": "split-shared/layout/3/ed3tpn.13sea99vf418s"
}
```

### Rules for consumers (the step that colours the INDD, and reporting)

1. **Read** `tcd:ColorDecision` from the processed image: `decision-xmp.js` (`xmpTextFromBytes` → `extractFromXmp`), or `decode-carrier.mjs` on the command line.
2. **Match** before applying:
   - `configId` must be the layout being coloured;
   - `image.width/height` must be the background that was analysed.
   Otherwise **refuse**: the decision is stale or belongs to another layout.
3. **Apply** `shared.id` to **both** headline and subline. It is always one colour; never mix per-role swatches.
4. **Status:**
   - `ok`: apply.
   - `review`: apply **and** surface `warnings[]` (LOW contrast, NO_DATA).
   - `error` (`error` message, empty `roles`): apply nothing and keep the template colours.
5. A role with `readability: "NO_DATA"` (its text area lies outside the image) is **undecided**. `shared.basis` names it, and the status is `review`.
6. `engine.algorithm` identifies the version. If it is absent, the decision came from v1 or older.

### Failure semantics

| Situation | Result |
|---|---|
| Missing or invalid config, or a detection error | Image passes through unchanged with `status: error` and a message |
| XMP can't be written | **The node run fails.** No image leaves without a decision |
| No candidate readable on every role | The best shared colour is still chosen; `status: review` with the LOW role(s) |

## 5. What the upstream stages must provide

| Stage | Must deliver per layout |
|---|---|
| **Image Extension** | The extended background at the **final layout size**. Text regions must be in **that** image's coordinates: `px`, or `pt` with that layout's `pageBounds`. A new `id` whenever the extension result changes |
| **Data Merge** (Merge InDesign Data V2) | The merged, **text-fitted** layout. Color Detection then needs (a) a **text-hidden render** of the final page and (b) the **line boxes of the merged text**. **Open, to settle in the Data Merge phase:** whether the native node can output a text-hidden render, and where the line geometry comes from: the existing InDesign `measure` capability (Stage 0.3.1, which already writes render + config into one PNG), or another producer |
| **Batch** | One Color Detection run per layout or page; the config `id` keeps runs apart. The decision travels **inside** its processed image, so it can't be paired with the wrong image |

## 6. Verification tools

| Tool | Purpose |
|---|---|
| `node poc/standalone-cd/check-upload.mjs <dir>` | Before uploading: every test's background, config and expected file belong together; the script is the current build; writes `MANIFEST.json` |
| `node poc/photoshop-action-v2/verify-output.mjs <png> --input <background> --expected <expected.json> --algorithm shared-color-v1.1` | After a run. Checks: XMP present; decision = expected (shared colour, basis, dark share, contrasts, LOW/REVIEW); algorithm; no diagnostic carriers; size; bit-identical pixels |
| `node poc/photoshop-action-v2/decode-carrier.mjs <png>` | Print the decision |
