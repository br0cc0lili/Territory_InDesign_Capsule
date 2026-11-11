# Color Decision: Photoshop action V2 → InDesign

Status 2026-11-11.

**Proven so far:**
- **Cloud:** the Photoshop action V2 probe ran in Workflow Builder (`imaging.getPixels` OK; config read from Assets).
- **Desktop:** the production carrier and the InDesign apply step work end to end in Photoshop 27.10 and InDesign 21.6.

**Still open:** whether Workflow Builder keeps the image metadata (Run 3 in `photoshop-action-v2/CLOUD-TEST.md`), and which InDesign node Workflow Builder offers.

## Production architecture

```
background-only render ─┐
config PNG (Assets) ────┴─► Photoshop action V2  [color-decision.psjs]
                              reads pixels (getPixels, RAW fallback) + config,
                              runs detect.js (same code as the Custom Node)
                              ▼
                          Processed Image = SAME pixels
                              + XMP  tcd:ColorDecision  (JSON)  tcd:Status
                              ▼
                          InDesign step  [apply-color-decision.idjs]
                              image placed in "<<MainImage>>" → Link.linkXmp
                              (fallback: XMP packet from the file bytes)
                              → swatches applied to "<<Headline>>" paragraphs
                              → INDD + color-decision-report.json
```

- **No visible changes.** There is no banner, layer, text or extra pixel row, and no existing metadata is overwritten. Verified: the PNG and TIFF outputs are bit-identical to the input.
- **One artefact.** The image that gets placed carries its own decision, so the decision can't be paired with the wrong image.
- **Plugin conventions are kept:**
  - frames are found by name (`<<Headline>>`, `<<MainImage>>`);
  - headline is the 1st non-empty paragraph and subline the 2nd;
  - a swatch becomes a document colour of the same name, and an existing colour with that name is reused;
  - the choice is recorded in the `posterBatch.textColor` label (v2), which the plugin's `pageWarnings()` already reads.
- **Statuses:**
  - **`ok`:** the colour is applied.
  - **`review`:** the best approved colour is still applied, and the low-contrast warning is reported (same behaviour as the plugin).
  - **`error`**, a missing decision, or a decision for a different config (`configId` ≠ `expectConfigId`): nothing is applied, the template colours stay, and the page is reported.
- **Failure modes:**
  - If detection fails, the image still passes through with `tcd:Status=error`.
  - If the decision can't be written into the image, the Photoshop script throws, so the node fails instead of emitting an image without a decision.

## Ways to hand over the JSON

| Route | Reliability | When |
|---|---|---|
| **XMP in the processed image** (`decision-xmp.js`) | Survives PNG / JPEG / PSD / TIFF (desktop, 12 of 12 files). InDesign reads it from the placed link. | **Default.** Still to confirm: that Workflow Builder keeps metadata in its output. |
| InDesign API `params.decision` (JSON) | Exact structured JSON. | When an orchestrator outside Workflow Builder (App Builder action) calls the InDesign API. It reads the XMP with the same codec, or calls Photoshop API v2 directly with `scriptOutputPattern` → `application/json`. |
| `params.decisionImage` (asset) | Same XMP, read from an asset file. | When the analysed image is not the image that gets placed. |
| Custom Node JSON port | Native JSON between nodes. | Unchanged fallback; blocked on org catalog permission. |

Rejected for production:
- the visible banner and text layer;
- the pixel strip (it changes the image size);
- PSD layer names;
- the `dc:description` caption (it would overwrite the client's caption);
- `plugin-temp:/…json` (the node doesn't expose it).

These stay only in the diagnostic `node-probe`.

## Open questions

1. **Does Workflow Builder keep XMP?** Run 3 answers this. If metadata is stripped, the fallbacks are an orchestrator calling Photoshop API v2 for a JSON output, or the Custom Node.
2. **Which InDesign node exists in Workflow Builder?**
   - Merge InDesign data can map text and images, but not colours.
   - If there is a script-capable InDesign node (an "InDesign action" counterpart to Photoshop action V2), `apply-color-decision.idjs` runs there, with the processed image as its asset.
   - Otherwise it runs as an InDesign API Custom Scripts capability, either from an App Builder orchestrator or later as a Custom Node.
   - Bundle: `indesign-apply/dist/apply-color-decision.zip`. It is not registered.
3. **What exactly is analysed versus placed?** The decision describes the image it was computed on, and `image.width/height` are recorded in it. If Workflow Builder renders a separate background-only page, pass that render's output as `decisionImage`.

## Files

- `photoshop-action-v2/src/production.js` → `dist/color-decision.psjs` (39 KB)
- `photoshop-action-v2/src/decision-xmp.js`: the codec, shared by Photoshop, InDesign and Node
- `photoshop-action-v2/test-data/config.{audi-core,light-greys,mid-greys}.json` and `expected-decision.*.json`; config PNGs in `dist/config.*.png`
- `indesign-apply/src/apply-core.js`, `capability.js` → `dist/capability/` and `dist/apply-color-decision.zip`
- `photoshop-action-v2/decode-carrier.mjs <file>`: prints the decision found in any output file
- Tests: `test/poc/color-decision.test.ts`, `test/poc/indesign-apply.test.ts`

---

## Update 2026-11-11 (2): Black/White, designer selection, InDesign nodes

### Audi Black + White

There are two configs, with swatches copied unchanged from the original ASE files:

| Config | Swatches |
|---|---|
| `config.black-white.json` | `Audi_Colour_Library_digital`: Audi Black RGB (0,0,0), White RGB (1,1,1) |
| `config.black-white-print.json` | `Audi_Colour_Library_print`: Audi Black CMYK (C40 K100), White CMYK (0,0,0,0) |

How it behaves:
- **Independent roles:** each role is scored on its own, as before. A test with a dark headline zone and a light subline zone gives headline White and subline Audi Black.
- **Marderabwehr result:** both roles pick White (7.8:1 and 6.68:1; Audi Black reaches only 1.05 and 1.23).
- **CMYK reaches InDesign unchanged:** Audi Black CMYK is created as CMYK 40/0/0/100.
- **Desktop Photoshop:** both configs carry the decision in PNG, JPEG, PSD and TIFF, and the PNG and TIFF pixels are bit-identical.
- **Cloud test:** Run 4 in `photoshop-action-v2/CLOUD-TEST.md`, checked with `verify-output.mjs`.

### Designer-selectable colours: findings

From Adobe's help pages (2026-11), Workflow Builder offers:
- **Input nodes:** Input Image, Input Text and Input Video.
- **Template nodes** (Merge InDesign data, Merge Photoshop data): expose fields from an uploaded template.
- **Capsules (beta):** a published run screen. It shows only the nodes and options the author picks, takes uploads, and lets users edit an input **CSV** in place ("Edit CSV": add or delete rows, test run).
- **No documented dropdown, checkbox or colour-picker input.** Catalog parameters are typed `string | number | boolean | object | array`.

Proposal (not implemented; it waits for Run 4 and Run 5):
1. **Build the whole approved palette into the script.** The build reads both ASE files: all swatches, original names, models and values. The textLayout of each template is built in the same way. Designers never produce config files.
2. **Each run supplies only a selection, as swatch IDs or names.** The script looks them up in the built-in palette, so a run input can select colours but never define one. If a name is unknown or nothing is selected, the decision is `error` and nothing is applied.
3. **The selection channel depends on Run 5**, in order of preference:
   - **A. Input Text → input[0]**, typed or edited in the Capsule, e.g. `Audi Black RGB, White RGB`.
   - **B. A palette CSV** listing every approved swatch with a `use` column. The designer ticks `yes`/`no` per run through the Capsule's Edit CSV. This keeps the whole palette visible.
   - **C. Fallback:** if neither text nor CSV reaches the script, use a small set of preset selections (e.g. Black/White, full palette) prepared once and chosen as the Assets file in the Capsule.

### InDesign nodes and integration: findings

- **Documented InDesign node:** only **Merge InDesign data** (Text and Data section). It takes a `.indd` with Data Merge `<<fields>>`; text fields and `@image` fields become ports. It cannot run scripts or set colours.
  - Photoshop has a script node (Photoshop actions); no InDesign counterpart is documented.
  - **Still to confirm:** search the node library for "InDesign".
- **Can our apply script run in a built-in node?** Not with the documented nodes.
- **What does work natively:** map the processed image (with its decision) into a Merge InDesign data `@image` field. The merged document then carries the image together with its decision.
- **Smallest supported integration: the InDesign API Custom Scripts capability.** The bundle is ready (`indesign-apply/dist/apply-color-decision.zip`).
  - The Stage workspace of "Territory Production Workflow" **already has the InDesign API - Firefly Services enabled**, so no new API is needed.
  - **Steps (none done yet):**
    1. Register the capability once on Stage.
    2. Per job, one execute call with assets = the merged INDD or the template, plus the processed image, and params `{ targetDocument, decisionImage, outputDocument }`. The response is the INDD plus `color-decision-report.json`.
    3. Caller: a small web action in the existing Stage App Builder app. When catalog registration is approved, expose the same action as a Custom Node ("Apply text colour (InDesign)") placed after Merge InDesign data or Photoshop action V2.
  - Use `decisionImage` here rather than relying on the link: the link of a cloud-merged document may not resolve in a later job.

---

## Update 2026-11-11 (3): default Audi Black/White, measured layouts, end-to-end chain

### Workflow status

| Stage | Status |
|---|---|
| Algorithm (P10 weakest zone, LOW/review warnings) | ✅ Unchanged; same code in the Custom Node and the Photoshop script |
| Photoshop action V2 in the cloud (script, `getPixels`, config via Assets PNG) | ✅ Verified in Workflow Builder (Run 2) |
| XMP decision, pixels unchanged | ✅ Desktop, every format · ⏳ cloud check (Run 4) |
| Default text colours: Audi Black + White, original ASE definitions | ✅ `palettes/audi-black-white.json` (digital RGB and print CMYK) |
| **Text geometry of the final layout** | ✅ **New:** InDesign `measure`, the plugin's line logic, run on the layout as it is |
| **Background-only render per layout** | ✅ **New:** `measure` exports each page with `<<Headline>>` hidden |
| **Decision bound to the exact layout** | ✅ **New:** `configId` = hash of the measured geometry; `apply` re-measures and refuses mismatches |
| Apply colours in InDesign | ✅ Desktop |
| Text fitting in the cloud | ❌ The plugin fits locally; there is no InDesign API fitting step yet |
| InDesign steps inside Workflow Builder | ❌ No InDesign script node; they need the InDesign API |
| InDesign API capability | ⏸ Bundle built (`measure` + `apply`), **not registered** |
| Orchestration (InDesign API → Workflow Builder → InDesign API) | ❌ Missing; see below |
| Designer palette selection | ⏸ Kept: `measure` accepts `palette: { swatches, selectedIds }`; the picker and model are unchanged |

### The chain, verified on desktop InDesign 21.6 and Photoshop 27.10 (scratch files only)

```
[INDD, laid out and fitted]
  └─ InDesign capability  operation "measure"
       per page: color-input-<page>.png = page render without <<Headline>>
                 + iTXt config { id: layout/<page>/<geometry hash>, textLayout (measured lines),
                                 palette: Audi Black/White (original), options }
  └─ Photoshop action V2 (UNCHANGED color-decision.js)
       Input Image = Assets = color-input-<page>.png   (one file, two ports)
       → processed-<page>.png: same pixels + XMP decision (configId = layout id)
  └─ InDesign capability  operation "apply"
       decisionImages { "<page>": "processed-<page>.png" }; re-measure → same id? → apply
```

Results (`indesign-apply/e2e-local.mjs`, two pages with real text):

| Page | Measured layout | Decision | Applied |
|---|---|---|---|
| 1 | Marderabwehr background; headline 80 pt and subline 34 pt, one line each | White 10.23:1 / White 10.96:1 | White / White |
| 2 | Dark top, light bottom; headline 90 pt (top), subline 40 pt (y ≈ 714 pt) | **White 16.6:1 / Audi Black 17.12:1** | White / Audi Black |
| 1 after its headline was edited | New geometry | — | **Refused**: "layout changed since Color Detection" |

The processed PNGs were bit-identical to the color-input PNGs. Each decision's `configId` equalled the measured layout id.

### Downstream InDesign API integration: what remains

1. **Register the capability.** The bundle is `indesign-apply/dist/apply-color-decision.zip`; one capability provides both `measure` and `apply`. The Stage workspace already has the InDesign API.
   - The local Stage OAuth secret is currently rejected (`invalid_client`), most likely because it was rotated as recommended. The local `.env` needs the new secret before any Stage call.
2. **Job 1 (`measure`).** Assets: the populated INDD and its links. Outputs: `color-input-*.png` and `layout-report.json`.
3. **Photoshop step.** Either the published Workflow Builder workflow, called through the Workflow Builder API batch (one run per page), or Photoshop API v2 directly with the same script. Neither the Workflow Builder API nor the Photoshop API is on the Stage workspace yet.
4. **Job 2 (`apply`).** Assets: the INDD plus `processed-*.png`. Params: `decisionImages`. Outputs: the coloured INDD and `color-decision-report.json`.
5. **Orchestrator.** A small App Builder action, or later a Custom Node once catalog access is approved, chaining steps 2–4. Text fitting before `measure` (the plugin's logic) is the remaining upstream piece for a fully cloud-side run.

## Update 2026-11-11 (4): Stage cloud test prepared

See `indesign-apply/stage-test/STAGE-TEST.md` for:
- the exact Stage steps, InDesign API requirements and blockers;
- orchestration options and the minimum cloud text fitting.

The layout fingerprint now combines the geometry hash with a digest of the background render, so it covers text, page size, image content and placement, and extension results.

The disposable test document and the InDesign API contract (`runWithArgs`) were rehearsed locally. Nothing was registered or executed on Stage.

## Update 2026-11-11 (5): one shared text colour

Headline and subline always use the **same** colour.
- **Selection:** `photoshop-action-v2/src/shared-color.js` picks the candidate with the best worst-role margin (score ÷ threshold). The weakest-zone P10 scoring is unchanged and `detect.js` is not modified.
- **When neither colour passes on both roles:** the best shared colour is still chosen, the failing role is LOW, and the status is review.
- **Decision format:** v2 (`colorMode: "shared"`).
- **InDesign apply:** refuses per-role (v1) or mixed decisions.
- **Standalone tests:** see `standalone-cd/WORKFLOW-BUILDER.md`. Local bundle 0.3.0; Stage is still registered with 0.2.0, which would need an update after approval.

## Update 2026-11-11 (6): intuitive shared colour

- **Rule:** combined text area predominantly dark (≥ 65 %) → White; predominantly light (≤ 35 %) → Audi Black. Mixed areas use P10 scoring (roles readable, then area P10, then worst role). A readability guard applies.
- **LOW / REVIEW** only when the chosen colour fails a role.
- **Split test:** now White, with the subline LOW (genuine).
- Details are in `standalone-cd/WORKFLOW-BUILDER.md`.

## Update 2026-11-11 (7): final shared-colour priority

1. Readable in both roles?
2. Exactly one → that colour.
3. Several → dark/light dominance picks the natural one.
4. None → best weakest-region contrast, with the overall area P10 as tiebreaker.

LOW / REVIEW only when the final colour fails a role. The split test now gives Audi Black with the headline LOW (review).

## Update 2026-11-11 (8): near-tie tolerance

When neither colour passes both roles and the normalised weakest-role scores differ by 0.05 or less, dark/light dominance decides. Larger gaps stay readability-first.

The split test is now White, with the subline LOW (review).

## Update 2026-11-11 (9): layout check cannot be bypassed (local bundle 0.3.1, not registered)

With `verifyLayout` on (the default), apply refuses any decision that is not bound to a measured layout, meaning a `configId` that does not start with `layout/`. Before, such decisions were applied without a check.

The check now covers all three decision sources: `decisionImages`, `decisionImage` and the placed image's link XMP. The placed-image path was previously never layout-checked.

`verifyLayout: false` remains an explicit opt-out, and the one-shared-colour rules still apply. Stage keeps 0.2.0 until approval.
