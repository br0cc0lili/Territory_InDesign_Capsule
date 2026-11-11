# Standalone Color Detection in Workflow Builder (Photoshop Action V2)

A minimal workflow with no Data Merge, InDesign API or storage bridge. Script: `color-decision.js`.

## Selection rule (final, 2026-11-11): one shared colour, readability first

- **Candidates:** Audi Black RGB and White RGB, with the original `Audi_Colour_Library_digital.ase` definitions.
- **Per role:** scoring is unchanged. A role is readable when its weakest-zone P10 (every visible line, every zone) reaches its threshold.

Decision priority:
1. Determine which candidates are readable in **both** headline and subline.
2. **Exactly one** is readable in both → always that colour.
3. **Several** are readable in both → overall dark/light dominance of the combined text area (all sampled zones of both roles; a pixel counts as dark when White contrasts better than Audi Black):
   - mostly dark → **White**;
   - mostly light → **Audi Black**;
   - exactly even → the better P10 over the whole area.
4. **None** is readable in both → the best weakest-region contrast (the worst role's weakest-zone P10 ÷ its threshold, the *normalised weakest-role score*); tiebreak: overall P10 of the combined text area.
   - **Near tie:** if the candidates' normalised scores differ by **≤ 0.05** (0.15:1 at the 3:1 threshold, 0.225:1 at 4.5:1), the difference is visually negligible, so dark/light dominance picks among them (mostly dark → White, mostly light → Audi Black).
   - **Meaningful difference:** a larger gap keeps the more readable colour, even against dominance.

What it produces:
- **LOW / REVIEW** only when the final colour misses a role's threshold.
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

| Test | Background and layout (measured) | Readable in both roles | Expected decision |
|---|---|---|---|
| 1 both-white | Dark texture; headline 80 pt, subline 34 pt near the top | White only | **ok**: **White** for both (11.69:1 / 12.05:1) |
| 2 both-black | Light texture; same layout | Audi Black only | **ok**: **Audi Black** for both (14.98:1 / 14.98:1) |
| 3 split-shared | Dark top / light bottom; headline 90 pt at the top, subline 40 pt at y ≈ 714 pt | neither | **review**: near tie (normalised 0.42 vs 0.41, Δ 0.01 ≤ 0.05) and 78 % dark → **White** for both. Headline 16.66:1 OK, subline 1.22:1 **LOW** |
| 4 review-low (optional) | Dark top; subline over fine black/white stripes | neither | **review**: near tie and 87 % dark → **White** for both. Headline 17.31:1 OK, subline 1.03:1 LOW |

The automated tests also cover a **meaningful** difference with neither colour readable (Audi Black 0.74 vs White 0.33): Audi Black is kept although the area is mostly dark. They also cover the "several readable" branch: mid-dark → White, mid-light → Audi Black, and a light/dark texture → White. All of them are **ok without review**.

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

All four tests pass with `verify-output.mjs`: the decision equals the expected one; the XMP v2 shows `shared` and its basis; there are no diagnostic carriers; and the pixels are bit-identical.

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
