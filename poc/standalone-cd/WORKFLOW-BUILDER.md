# Standalone Color Detection in Workflow Builder (Photoshop Action V2)

A minimal workflow with no Data Merge, InDesign API or storage bridge. Script: `color-decision.js`.

## Selection rule (since 2026-11-11): one shared colour for headline and subline

- **Candidates:** Audi Black RGB and White RGB, with the original `Audi_Colour_Library_digital.ase` definitions.
- **Scoring:** unchanged weakest-zone P10. Every visible line and every zone of both roles is scored, for every candidate.
- **Choice:** the candidate whose **worst role** has the largest margin (score ÷ threshold) is applied to **both** roles. Ties go to the higher worst score, then the higher overall P10. Average contrast alone never decides.
- **Not readable:** if the chosen colour doesn't reach the threshold on a role, that role is **LOW** and the status is **review**. The best shared colour is still returned.
- **Output:** the decision is XMP `territory.colorDecision/2` with `colorMode: "shared"` and `shared {id, name, margin, worstRole, ranking}`. The pixels are unchanged.
- **InDesign apply** refuses any decision that is not one shared colour: different colours per role, a v1 decision, or a mismatching `shared.id`.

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
| 1 both-white | Dark texture; headline 80 pt, subline 34 pt near the top | **ok**: White for both. Headline 11.69:1, subline 12.05:1 (margin 3.9) |
| 2 both-black | Light texture; same layout | **ok**: Audi Black for both. 14.98:1 / 14.98:1 (margin 4.99) |
| 3 split-shared | Dark top / light bottom; headline 90 pt at the top, subline 40 pt at y ≈ 714 pt | **review**: Audi Black for both (margin 0.42 against White 0.41). Headline 1.26:1 **LOW**, subline 17.27:1 OK. **No longer White / Black.** |
| 4 review-low (optional) | Dark top; subline over fine black/white stripes | **review**: Audi Black for both. Headline 1.21:1 LOW, subline 1.05:1 LOW |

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

All four tests pass with `verify-output.mjs`: the decision equals the expected one, `schema` is v2, `colorMode` is `shared`, there are no diagnostic carriers, and the pixels are bit-identical.

The InDesign apply step (desktop InDesign 21.6, local chain) applied White/White on the dark page and Audi Black/Audi Black (review) on the split page.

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
