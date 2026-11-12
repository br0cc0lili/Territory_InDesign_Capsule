# Color Detection: standalone Workflow Builder component

Status 2026-11-12. **Scope:** Color Detection only.
- **Paused:** InDesign Apply/Export, Storage Bridge, Data Merge, Template Preparation and Image Extension integration.
- **Nothing was deployed, registered or changed outside this branch.** Stage still runs `territory/color-decision` 0.3.1, untouched.

## 1. What is implemented

| Requirement | Implementation | Evidence |
|---|---|---|
| Frozen algorithm | `shared-color-v1` = commit `b09eb13`. `git diff b09eb13 -- poc/photoshop-action-v2/src src` is empty. Script `color-decision.js` SHA-256 `d25290035dc1e97e…` | Re-checked 2026-11-12 |
| Photoshop action V2 node | One script file, `color-decision.js`, wired to the node's **Script** port. Pixels via `imaging.getPixels` (RAW fallback); config via **Assets** | Desktop Photoshop 27.10; cloud probe (§2) |
| Inputs: background + text regions | **Input Image** = background-only render. **Assets** = config PNG with `textLayout` (per-role line boxes) + palette (§4) | Unit tests, desktop |
| Any layout size, per-layout regions | Nothing template-specific in the script. Each run's config carries its own geometry, in `px` or in `pt` with `pageBounds` mapped onto the image | `test/poc/layout-sizes.test.ts`: 1920×1080, 1080×1920, 1200×1200 (pt ≡ px), 2× render |
| Default candidates | Audi Black RGB + White RGB, definitions copied from `Audi_Colour_Library_digital.ase` (`poc/palettes/audi-black-white.json`; a CMYK print variant also exists) | Unit tests |
| One shared colour | `shared-color.js`: readable in both roles → one: that one; several: dark/light dominance; none: best normalised weakest-role margin, near tie ≤ 0.05 → dominance | Algorithm unit tests + 4 standalone cases (desktop) |
| LOW/REVIEW, XMP, pixels | Per-role P10 weakest-zone scoring unchanged. `status: review` only when the shared colour fails a role. Decision written **only** as XMP (`tcd:ColorDecision`, schema `territory.colorDecision/2`). The script only reads and writes XMP, so pixels stay bit-identical. If XMP can't be written, the node fails | Desktop: PNG/TIFF bit-identical; decision survives in PNG/JPEG/PSD/TIFF |
| Verification tooling | `verify-output.mjs`: decision = expected, no diagnostic carriers, same size, bit-identical pixels. `decode-carrier.mjs`: prints the decision | Used for every desktop run |

## 2. What has actually been verified in the Adobe cloud

| Date | What ran in Workflow Builder | Result |
|---|---|---|
| 2026-11-11 | Run 2: **diagnostic probe** (`node-probe.embedded.psjs`), using the **earlier per-role algorithm** and a visible banner | ✅ Script runs in the node; `getPixels` OK (20 ms), RAW fallback OK (36 ms); config read from the **Assets PNG iTXt chunk**; Marderabwehr: headline White 7.8:1, subline White 6.68:1, OK, the same as desktop |
| 2026-11-11 | ASE file on Assets | ❌ Rejected before the script ran: `unsupported_mimetype … application/octet-stream` |
| 2026-11-11 | Input Text → `input[0]` (`input-discovery.js`) | ❌ Text never reached the script: only `a0` (the Assets PNG, 1527 B) and empty `script.args`. Config therefore has to travel as a PNG on **Assets** |

## 3. What remains untested in the cloud

- **The production script `color-decision.js` (frozen `shared-color-v1`) has never run in Workflow Builder.** Cloud Runs 3 and 4 and the four standalone tests have no reported results.
- That leaves these four points **unconfirmed in the cloud:**
  1. the shared-colour decisions;
  2. XMP surviving the Output Image node and Generation history downloads;
  3. bit-identical output pixels;
  4. LOW/REVIEW reported from the cloud.
- **The four cloud test cases** (`VALIDATION-CHECKLIST.md`) are ready, with checksums re-verified 2026-11-12; their result log is empty:

  | Test | Expected | Cloud |
  |---|---|---|
  | 1 both-white | ok, White ×2 (11.69 / 12.05) | not run |
  | 2 both-black | ok, Audi Black ×2 (14.98 / 14.98) | not run |
  | 3 split-shared | review, White ×2, subline 1.22:1 LOW, near tie, dark share 0.78 | not run |
  | 4 review-low | review, White ×2, subline 1.03:1 LOW, dark share 0.87 | not run |

- **Non-square or other sizes in the cloud.** Only verified locally (simulated sandbox). All four cloud tests are 1080 × 1080.
- **Output formats other than PNG** (JPEG, Original) in the cloud.

## 4. Input/output contract, for Batch Generation and Image Extension

### Node wiring

| Port | Content |
|---|---|
| **Input Image** | Background-only render of the **final** layout (after Image Extension, all text hidden). RGB, PNG recommended (JPEG works but isn't bit-exact). Any size. With `pt` coordinates it must show exactly `pageBounds`. |
| **Assets** | Config PNG: JSON in the iTXt chunk `territory-color-detection`, built by `make-config-png.mjs`. The same file may also be the Input Image: InDesign `measure` writes the render and the config into one `color-input-<page>.png`. |
| **Script** | `color-decision.js` (`d25290035dc1e97e`) |
| Fonts, input[0] | Leave empty (input[0] text does not reach the script) |
| Output | **Processed Image**: same pixels + XMP. Output Formats: **PNG** |

### Config JSON: one per layout or page

```json
{
  "id": "<layout identity, echoed as decision.configId>",
  "textLayout": {
    "coordinateSpace": { "unit": "pt", "pageBounds": [0, 0, 1920, 1080] },
    "roles": [
      { "role": "headline", "fontSizePt": 80, "lines": [[120, 1100, 220, 1820]] },
      { "role": "subline",  "fontSizePt": 34, "lines": [[250, 1100, 290, 1700]] }
    ]
  },
  "palette": { "swatches": ["…Audi Black RGB, White RGB (poc/palettes/audi-black-white.json)…"] },
  "options": {}
}
```

Producer rules:
- **Coordinates:**
  - boxes are `[top, left, bottom, right]`, **one box per rendered text line**;
  - `unit: "px"` means background pixels; `unit: "pt"` with `pageBounds` is mapped per axis (a warning is added if the aspect ratios differ);
  - `frame` instead of `lines` is accepted, as a fallback with a warning.
- **`fontSizePt`** sets the threshold: 3:1 from 18 pt (large text), 4.5:1 below; missing → treated as normal text (4.5:1) with a warning.
- **Geometry must be the final one:** after text fitting and Image Extension, matching the image actually passed in. **`id`** must identify that exact layout. The InDesign `measure` uses `layout/<page>/<geometry hash>.<render digest>`.
- **Render resolution: about 1 px per pt (72 ppi).** See the known limitation in §5.
- **Limits:** ≤ 10 roles, ≤ 50 lines per role, ≤ 200 swatches.

### Decision (XMP `tcd:ColorDecision`, JSON), what consumers read

| Field | Meaning |
|---|---|
| `schema` | `territory.colorDecision/2`; `colorMode: "shared"` |
| `status` | `ok`: apply. `review`: apply and surface the warnings. `error`: apply nothing |
| `shared.id` / `shared.name` | **The one colour for headline and subline** (original swatch id, e.g. `Audi_Colour_Library_digital/White RGB`) |
| `shared.basis`, `darkShare`, `margin`, `worstRole`, `ranking` | Why it was chosen |
| `roles[]` | Per role: `readability` (`OK` / `LOW` / `NO_DATA`), `weakestZone` contrast, `threshold`, `swatch`, `warning` |
| `warnings[]` | Human-readable LOW / NO_DATA messages |
| `configId`, `image.width/height` | Must match the layout and image the consumer colours. Otherwise **refuse** (stale decision) |

Consumer rules:
- Treat a `NO_DATA` role as undecided: review it.
- Never pair a decision with a layout whose `configId` differs.

## 5. Known limitations, recorded and not changed (algorithm frozen)

1. **The dark share is not area-weighted for large zones.**
   - **Cause:** `darkShare` pools the **sampled** pixels of all zones, and `textcolor.js` caps each zone at 40,000 samples. A zone of about 2·h² px (h = line height in px) passes the cap once a line is taller than about **141 px**: big type, or a render above about 1 px/pt.
   - **Effect:** larger zones are under-weighted. Example (test): the same split layout gives dark share 0.79 → **White** at 1080 px, and 0.49 → **Audi Black** at 2160 px. Both are `review`, and per-role contrast is identical.
   - **Scope:** only dominance (both colours readable) and near ties are affected. The four cloud tests are 1080 px with lines ≤ 90 px tall, so they are **not** affected.
   - **Mitigation now:** render backgrounds at about 1 px/pt.
   - **Proper fix:** weight each zone's dark fraction by its pixel area. That would be a new algorithm version and needs approval.
2. **A text box outside the image** gives that role `NO_DATA` and `status: review` with a warning, so it is flagged, never silently `ok`. But `shared.basis` still reads "only candidate readable in both roles". This is a wording issue; consumers must check `roles[].readability`. Upstream should validate that the boxes lie inside the page.
3. **The colour choice can't be changed per run inside Workflow Builder:**
   - ASE is rejected on Assets;
   - `input[0]` text isn't delivered to the script.
   The palette therefore travels in the config PNG; Black/White is the default.

## 6. To finish the component (needs the cloud runs)

1. Run the four tests in Workflow Builder exactly as in `VALIDATION-CHECKLIST.md`: PNG output; download from the Output node **and** from Generation history.
2. Run `verify-output.mjs` on each download and fill in the result log. PASS = decision equals expected + XMP present + bit-identical pixels.
3. Optional: one landscape and one portrait case for the cloud, if multi-size evidence is wanted beyond the local tests. The files are not built yet.
