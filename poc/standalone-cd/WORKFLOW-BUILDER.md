# Standalone Color Detection in Workflow Builder (Photoshop Action V2)

A minimal workflow with no Data Merge, InDesign API or storage bridge. It uses the validated script `color-decision.js`, unchanged:
- default colours Audi Black RGB + White RGB, with the original `Audi_Colour_Library_digital.ase` definitions;
- headline and subline decided independently, with the weakest-zone P10 algorithm and LOW/REVIEW warnings;
- the decision is written into the output image's XMP, and the pixels are unchanged.

## Files to upload (`poc/standalone-cd/dist/upload/`)

| File | Workflow Builder port |
|---|---|
| `color-decision.js` | **Script**, the same file for every test |
| `test1-both-white.background.png` | **Input Image** |
| `test1-both-white.config.png` | **Assets** |
| `test2-white-black.background.png` | **Input Image** |
| `test2-white-black.config.png` | **Assets** |
| `test3-review-low.background.png` | **Input Image** (optional test) |
| `test3-review-low.config.png` | **Assets** (optional test) |
| `test*.expected.json` | Not uploaded; used by the verification command |

About the files:
- Each background is the InDesign render of a test page with the text frame hidden. The backgrounds are synthetic, with no client imagery.
- Each config PNG contains that page's **measured** text lines (InDesign 21.6, Minion Pro), the Audi Black/White palette and a layout ID. These are not the Marderabwehr coordinates.

## Connections (one run per test)

```
[Input Image]  testN-….background.png ──► Photoshop action V2 · Input Image
[Input Image]  testN-….config.png     ──► Photoshop action V2 · Assets
[Script]       color-decision.js      ──► Photoshop action V2 · Script
                                           (Fonts, input[0]: leave empty)
Photoshop action V2 · Processed Image ──► [Output Image]   Output Formats: PNG
```

This is the same wiring as the earlier passing cloud runs: Assets takes a PNG, and the config is read from its text chunk. Use one workflow and swap the two input files between tests, or duplicate it per test.

## Expected results

| Test | Layout (measured) | Expected decision |
|---|---|---|
| 1 both-white | Dark textured background; headline 80 pt and subline 34 pt, one line each, near the top | **ok**: headline **White RGB 11.69:1**, subline **White RGB 12.05:1** |
| 2 white-black | Dark top, light bottom; headline 90 pt at the top, subline 40 pt at y ≈ 714 pt | **ok**: headline **White RGB 16.66:1**, subline **Audi Black RGB 17.27:1** |
| 3 review-low (optional) | Dark top; subline 34 pt over fine black/white stripes | **review**: headline White RGB 17.31:1 OK, subline Audi Black RGB 1.05:1 **LOW** (the best approved colour is still chosen, and the run is flagged) |

The processed image must look **identical** to the background: no banner, no text, 1080 × 1080.

## Verify the downloaded output

```bash
node poc/photoshop-action-v2/verify-output.mjs <downloaded PNG> \
  --input poc/standalone-cd/dist/upload/test2-white-black.background.png \
  --expected poc/standalone-cd/dist/upload/test2-white-black.expected.json
```

Run it from the `poc-ps-action` worktree. It checks:
- the decision is in the XMP (`tcd:ColorDecision`) and equals the expected decision;
- the `configId` is the test's layout ID;
- there are no diagnostic carriers;
- the size is the same and the pixels are bit-identical (for PNG).

To only print the decision:

```bash
node poc/photoshop-action-v2/decode-carrier.mjs <downloaded PNG>
```

## Already verified locally

All three tests passed on desktop Photoshop 27.10, with the unchanged script and the same wiring, using `verify-output.mjs`:
- decision equals the expected decision;
- `configId` equals the test's layout ID;
- no diagnostic carriers;
- pixels bit-identical.

## If something differs in the cloud

- **`decision in XMP: FAIL`:** Workflow Builder stripped the metadata. Note the download path (Output node or Generation history) and the format.
- **`pixels identical: FAIL`:** the platform re-encoded the image or converted its colour profile. The verifier prints how large the difference is.
- **The run fails with "Color Decision could not be written into the image metadata":** the cloud refused the XMP write. The node fails on purpose so that no image goes out without a decision.
- **The decision is `error` "no config":** the Assets file didn't arrive. Check the Assets connection.

## Regenerate (only if the layouts change)

```bash
node poc/standalone-cd/make-tests.mjs layouts poc/standalone-cd/dist
```

Run the generated `measure-tests.idjs` in desktop InDesign; it measures in a new, unsaved scratch document. Then:

```bash
node poc/standalone-cd/make-tests.mjs finalize poc/standalone-cd/dist
```
