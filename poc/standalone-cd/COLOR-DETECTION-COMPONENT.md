# Color Detection: standalone Workflow Builder component

Status 2026-11-12, **algorithm `shared-color-v1.1`** (local, not deployed). **Scope:** Color Detection only.
- **Paused:** InDesign Apply/Export, Storage Bridge, Data Merge, Template Preparation and Image Extension integration.
- **Nothing was deployed, registered or changed outside this branch.** Stage still runs `territory/color-decision` 0.3.1, untouched.

## 1. What is implemented

| Requirement | Implementation | Evidence |
|---|---|---|
| Algorithm | **`shared-color-v1.1`**: area-weighted dominance, NO_DATA-aware basis, version stamp `engine.algorithm`. Script `color-decision.js` SHA-256 **`f9e4bfa41eceddb2…`**. Rollback: tag `shared-color-v1` (`b09eb13`, script `d25290035dc1e97e…`, upload set `dist/upload/`) | §5; 123 tests; desktop Photoshop 4/4 |
| Photoshop action V2 node | One script file, `color-decision.js`, wired to the node's **Script** port. Pixels via `imaging.getPixels` (RAW fallback); config via **Assets** | Desktop Photoshop 27.10; cloud probe (§2) |
| Inputs: background + text regions | **Input Image** = background-only render. **Assets** = config PNG with `textLayout` (per-role line boxes) + palette (§4) | Unit tests, desktop |
| Any layout size, per-layout regions | Nothing template-specific in the script. Each run's config carries its own geometry, in `px` or in `pt` with `pageBounds` mapped onto the image | `test/poc/layout-sizes.test.ts`: square, landscape 1920×1080, portrait 1080×1920 at 1×/1.5×/2×, pt ≡ px |
| Default candidates | Audi Black RGB + White RGB, definitions copied from `Audi_Colour_Library_digital.ase` (`poc/palettes/audi-black-white.json`; a CMYK print variant also exists) | Unit tests |
| One shared colour | `shared-color.js`: readable in both roles → one: that one; several: dark/light dominance; none: best normalised weakest-role margin, near tie ≤ 0.05 → dominance | Algorithm unit tests + 4 standalone cases (desktop) |
| LOW/REVIEW, XMP, pixels | Per-role P10 weakest-zone scoring unchanged. `status: review` only when the shared colour fails a role. Decision written **only** as XMP (`tcd:ColorDecision`, schema `territory.colorDecision/2`). The script only reads and writes XMP, so pixels stay bit-identical. If XMP can't be written, the node fails | Desktop: PNG/TIFF bit-identical; decision survives in PNG/JPEG/PSD/TIFF |
| Verification tooling | `verify-output.mjs`: decision = expected, no diagnostic carriers, same size, bit-identical pixels; `--algorithm` checks which version ran. `decode-carrier.mjs`: prints the decision | Used for every desktop run |

## 2. What has actually been verified in the Adobe cloud

**Correction:** the first version of this report wrongly said the production script had never run in the cloud. The downloads in `~/Downloads` show that it did; see the reconciliation in `VALIDATION-CHECKLIST.md`. All of them report host Photoshop **27.11.0** (cloud).

| Date (UTC) | What ran in Workflow Builder | Result |
|---|---|---|
| 11-11 | Run 2: diagnostic probe, earlier per-role algorithm | ✅ Script runs; `getPixels` OK; config read from the Assets PNG iTXt chunk; White 7.8 / 6.68, the same as desktop |
| 11-11 | ASE file on Assets | ❌ `unsupported_mimetype … application/octet-stream`, before the script ran |
| 11-11 | Input Text → `input[0]` | ❌ The text never reached the script |
| 11-11 14:05 | Run 4: production script, per-role (schema v1), Black/White config | ✅ **XMP survived** the download; **pixels bit-identical**; White 7.8 / 6.68 |
| 11-11 15:58 | Standalone per-role test (white-black) | ✅ verify-output **PASS** |
| 11-11 16:35 | **Test 1 both-white**, shared colour (schema v2) | ✅ **PASS**: White 11.69 / 12.05, decision identical to the frozen expected file, pixels bit-identical |
| 11-11 16:38 | **Test 2 both-black**, shared colour (schema v2) | ✅ **PASS** when verified with test 2's own references: Audi Black 14.98 / 14.98. The earlier screenshot's FAIL came from test 1's reference files |

Tests 1 and 2 match the frozen algorithm's output exactly. The basis wording exists only from `6e54c77` on, and both downloads are later than the freeze. But v1 recorded no version, so the exact script file can't be proven. Only the download paths found locally are confirmed (Output node or history isn't recorded).

## 3. What remains untested in the cloud

| Test | Cloud |
|---|---|
| 1 both-white | ✅ v1 output PASS; v1.1 not run (decision identical by construction) |
| 2 both-black | ✅ v1 output PASS; v1.1 not run (decision identical by construction) |
| 3 split-shared: near tie, review, subline LOW | ❌ **no cloud output found** |
| 4 review-low: review, subline LOW | ❌ **no cloud output found** |
| 5a/5b resolution 1× vs 2× (new; v1 would pick Audi Black at 2×) | ❌ not run yet; desktop PASS 6/6 |

Also not yet tested in the cloud:
- **any v1.1 run**, which `engine.algorithm` will now prove;
- the near-tie/dominance branch and LOW/REVIEW;
- non-square sizes (local tests only);
- output formats other than PNG;
- both download paths (a) and (b) for the same run.

## 4. Input/output contract

The final contract, for Data Merge and Image Extension, is in **`COLOR-DETECTION-CONTRACT.md`**.

## 5. v1.1 changes (from `shared-color-v1`) and the remaining limitation

1. **Dominance is area-weighted** (fixed in v1.1).
   - **v1:** `darkShare` and the combined-area P10 pooled the **sampled** pixels. `textcolor.js` caps a zone at 40,000 samples, so a zone above about 2·h² px (lines taller than about 141 px: big type or high-resolution renders) was under-weighted. The same split layout gave dark share 0.79 → White at 1080 px and 0.49 → Audi Black at 2160 px.
   - **v1.1:** each sample is weighted by its zone's pixel area ÷ sample count. Results:
     - square, landscape and portrait layouts decide the same at 1×, 1.5× and 2×, in `pt` and `px`;
     - when no zone is sub-sampled, every weight is exactly 1, so the result is **identical to v1**. The four test decisions are byte-identical.
   - **Unchanged:** per-role P10 weakest-zone scoring (`textcolor.js` / `detect.js`, also used by the Custom Node, not modified), readability-first priority, shared colour, `NEAR_TIE` 0.05.
2. **NO_DATA basis** (fixed in v1.1).
   - A role whose text lies outside the image is named, e.g. "only candidate readable in the only evaluated role; not evaluated: headline (NO_DATA)", or "no role could be evaluated (NO_DATA: headline, subline)".
   - Status stays `review`. Upstream should still keep boxes inside the page.
3. **The colour choice can't be changed per run inside Workflow Builder** (unchanged):
   - ASE is rejected on Assets;
   - `input[0]` text isn't delivered.
   The palette travels in the config PNG; Black/White is the default.

## 6. To finish the component

1. Run `check-upload.mjs` on `dist/upload-v1.1/` (6 tests OK), then the cloud runs in `VALIDATION-CHECKLIST.md`: tests 1–4 and the 1×/2× pair 5a/5b. Re-upload the Script file, and use PNG output.
2. Verify each download with its **own** reference files and `--algorithm shared-color-v1.1`, then fill in the result log.
3. Once all PASS: Color Detection is complete. Next step: Data Merge with the native Merge InDesign Data V2 node.
