# Standalone Color Detection in Workflow Builder (Photoshop Action V2)

A minimal workflow with no Data Merge, InDesign API or storage bridge. Script: `color-decision.js`.

## Selection rule (2026-11-11): one shared colour, intuitive first

- **Candidates:** Audi Black RGB and White RGB, with the original `Audi_Colour_Library_digital.ase` definitions.
- **Combined text area:** the sampled pixels of every zone of **both** roles. Zone sampling and WCAG/P10 scoring are unchanged.
- **Dark pixels:** a pixel counts as dark when White contrasts better with it than Audi Black (relative luminance below about 0.179).
- **Choice:**
  - **≥ 65 % dark** → **White**.
  - **≤ 35 % dark** → **Audi Black**.
  - **Mixed** → P10 scoring across the text areas: first more roles readable, then the higher P10 over the whole combined area, then the better worst role.
- **Readability guard:** if the chosen colour fails a role but another approved colour is readable in both, that colour is used.
- **LOW / REVIEW** only when the chosen shared colour misses a role's threshold (weakest-zone P10). Light and dark regions alone never trigger it.
- **XMP:** `territory.colorDecision/2`, `colorMode: "shared"`, `shared {id, name, basis, darkShare, margin, worstRole, ranking}`. The pixels are unchanged.
- **InDesign apply** refuses any decision that is not one shared colour.

## Files to upload (`poc/standalone-cd/dist/upload/`)

| File | Workflow Builder port |
|---|---|
| `color-decision.js` | **Script**, the same file for every test |
| `testN-….background.png` | **Input Image**: InDesign render of the test page with the text hidden; synthetic, no client imagery |
| `testN-….config.png` | **Assets**: the page's measured text lines (InDesign 21.6, Minion Pro), the Audi Black/White palette and a layout ID |
| `testN-….expected.json` | Not uploaded; used by the verification command |

## Connections (one run per test)

```
[Input Image]  testN-….background.png ──► Photoshop action V2 · Input Image
[Input Image]  testN-….config.png     ──► Photoshop action V2 · Assets
[Script]       color-decision.js      ──► Photoshop action V2 · Script
                                           (Fonts, input[0]: leave empty)
Photoshop action V2 · Processed Image ──► [Output Image]   Output Formats: PNG
```

## Expected results

| Test | Background and layout (measured) | Expected decision |
|---|---|---|
| 1 both-white | Dark texture; headline 80 pt, subline 34 pt near the top | **ok**: 100 % dark → **White** for both (11.69:1 / 12.05:1) |
| 2 both-black | Light texture; same layout | **ok**: 0 % dark → **Audi Black** for both (14.98:1 / 14.98:1) |
| 3 split-shared | Dark top / light bottom; headline 90 pt at the top, subline 40 pt at y ≈ 714 pt | **review**: 78 % dark (the larger headline) → **White** for both. Headline 16.66:1 OK; subline 1.22:1 **LOW**, because White genuinely fails on the light half |
| 4 review-low (optional) | Dark top; subline over fine black/white stripes | **review**: 87 % dark → **White** for both. Headline 17.31:1 OK, subline 1.03:1 LOW |

A mixed text area where the chosen colour passes both roles gives **ok without review**. This is covered by the automated tests (a mid-grey texture either side of the crossover).

The processed image must look **identical** to the background: no banner, no text, 1080 × 1080.

## Verify the downloaded output

```bash
node poc/photoshop-action-v2/verify-output.mjs <downloaded PNG> \
  --input poc/standalone-cd/dist/upload/test3-split-shared.background.png \
  --expected poc/standalone-cd/dist/upload/test3-split-shared.expected.json
```

Run it from the `poc-ps-action` worktree. It checks:
- the decision is in XMP and equals the expected decision, including the shared colour and margins;
- the `configId` is the test's layout ID;
- there are no diagnostic carriers;
- the size is the same and the pixels are bit-identical.

`node poc/photoshop-action-v2/decode-carrier.mjs <file>` prints only the decision.

## Verified locally (desktop Photoshop 27.10, the same wiring)

All four tests pass with `verify-output.mjs`: the decision equals the expected one; the XMP shows `shared`, its basis and its dark share; there are no diagnostic carriers; and the pixels are bit-identical.

## If something differs in the cloud

- **`decision in XMP: FAIL`:** Workflow Builder stripped the metadata. Note the download path and the format.
- **`pixels identical: FAIL`:** the platform re-encoded the image. The verifier prints how large the difference is.
- **The run fails with "Color Decision could not be written into the image metadata":** the cloud refused the XMP write. The node fails on purpose.
- **The decision is `error` "no config":** the Assets file didn't arrive.

## Regenerate (only if the layouts change)

```bash
node poc/standalone-cd/make-tests.mjs layouts poc/standalone-cd/dist
```

Run `measure-tests.idjs` in desktop InDesign; it uses a new, unsaved scratch document. Then:

```bash
node poc/standalone-cd/make-tests.mjs finalize poc/standalone-cd/dist
```
