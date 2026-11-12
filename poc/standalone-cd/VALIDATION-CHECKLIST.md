# Workflow Builder validation checklist: Color Detection v1.1 (4 scenarios + 1×/2× resolution test)

**Algorithm:** `shared-color-v1.1`. It decides one shared colour for both roles: readability first, near tie ≤ 0.05 → dark/light dominance. What changed from v1:
- the dominance share is **area-weighted**, so it no longer depends on the render resolution;
- `shared.basis` names roles that couldn't be evaluated (NO_DATA).

For these four 1080 px tests the decisions are **identical to v1**; only the script differs. The decision now records `engine.algorithm`, which the `--algorithm` check below requires.

**Frozen at `shared-color-v1.1`** (tag; script `f9e4bfa41eceddb2`). It changes only if a cloud test reveals a real defect.

**Rollback reference:**
- tag `shared-color-v1` (`b09eb13`);
- its upload set, unchanged in `poc/standalone-cd/dist/upload/`;
- its checklist, in git at `48553c7`.
- Both upload sets are zipped in `dist/release/`, and both scripts rebuild byte-identically from their tags.

The input/output contract is in `COLOR-DETECTION-CONTRACT.md`.

Run every command from the `poc-ps-action` worktree root.

## 0. Before you start

- [ ] Use the files from **`poc/standalone-cd/dist/upload-v1.1/`**, not `upload/`, which is v1. Check that every test's background, config and expected file belong together and the script is the v1.1 build:
  ```bash
  node poc/standalone-cd/check-upload.mjs poc/standalone-cd/dist/upload-v1.1
  ```
  It must end with **`6 tests — UPLOAD SET OK`**. It also writes `MANIFEST.json` with every file's SHA-256.
  The script **`color-decision.js` must be `f9e4bfa41eceddb2`**; v1 was `d25290035dc1e97e`. **Re-upload the Script file in the workflow**, so the old v1 script isn't reused from an earlier run.
- [ ] One workflow, built once:

```
[Input Image]  testN-….background.png ──► Photoshop action V2 · Input Image
[Input Image]  testN-….config.png     ──► Photoshop action V2 · Assets
[Script]       color-decision.js      ──► Photoshop action V2 · Script     (Fonts, input[0]: empty)
Photoshop action V2 · Processed Image ──► [Output Image]  Output Formats: PNG
```

- [ ] For each test, swap only the two input images and run. Download the processed PNG **(a) from the Output Image node** and **(b) from Generation history**. Rename each download right away (e.g. `cloud-test3-a.png`) so it isn't confused with another test.

## Files per test (SHA-256, first 16)

| Test | Input Image | Assets | Expected | background · config |
|---|---|---|---|---|
| 1 both-white | `test1-both-white.background.png` | `test1-both-white.config.png` | `test1-both-white.expected.json` | `2cec37f3715c3d05` · `d008e9f7c710ab17` |
| 2 both-black | `test2-both-black.background.png` | `test2-both-black.config.png` | `test2-both-black.expected.json` | `fd216fe204544bac` · `12503b1492599a53` |
| 3 split-shared | `test3-split-shared.background.png` | `test3-split-shared.config.png` | `test3-split-shared.expected.json` | `e952a39cd8e04306` · `a519a68a44bfc191` |
| 4 review-low | `test4-review-low.background.png` | `test4-review-low.config.png` | `test4-review-low.expected.json` | `4639b88bea73442c` · `08f5175620bde325` |
| 5a resolution 1× | `test5a-resolution-1x.background.png` | `test5a-resolution-1x.config.png` | `test5a-resolution-1x.expected.json` | see `MANIFEST.json` |
| 5b resolution 2× | `test5b-resolution-2x.background.png` | `test5b-resolution-2x.config.png` | `test5b-resolution-2x.expected.json` | see `MANIFEST.json` |

- Tests 1–4: backgrounds, configs and expected files are byte-identical to v1.
- **Test 5 (new):**
  - Test 3's measured layout at 1× (1080 px; line boxes in px, 1 px/pt) and at 2×: the same background pixel-doubled to **2160 px**, with every line box ×2. `make-resolution-test.mjs` builds both.
  - **5b is the discriminating cloud case:** v1.1 keeps White at 2×, while v1 would pick **Audi Black** (dark share 0.48).

## Expected results

| Test | Status | Shared colour (both roles) | Basis | Dark share | Headline | Subline |
|---|---|---|---|---|---|---|
| 1 | **ok** | **White RGB** | only candidate readable in both roles | 1.00 | 11.69:1 OK | 12.05:1 OK |
| 2 | **ok** | **Audi Black RGB** | only candidate readable in both roles | 0.00 | 14.98:1 OK | 14.98:1 OK |
| 3 | **review** | **White RGB** | none readable in both roles → near tie (Δ 0.01 ≤ 0.05) → predominantly dark | 0.78 | 16.66:1 OK | **1.22:1 LOW** |
| 4 | **review** | **White RGB** | none readable in both roles → near tie (Δ 0.01 ≤ 0.05) → predominantly dark | 0.87 | 17.31:1 OK | **1.03:1 LOW** |
| 5a (1080 px) | **review** | **White RGB** | none readable in both roles → near tie (Δ 0.01 ≤ 0.05) → predominantly dark | 0.78 | 16.66:1 OK | **1.22:1 LOW** |
| 5b (2160 px) | **review** | **White RGB** | the same as 5a | 0.79 | 16.66:1 OK | **1.22:1 LOW** |

- **Tests 3, 4 and 5 are the decisive cloud cases:** they exercise the near-tie/dominance branch and LOW/REVIEW, and none has been cloud-verified yet.
- **5a and 5b must decide identically.** The dark share is 0.78 vs 0.79 through sampling rounding; colour, basis, contrasts and status are equal.
- Every output must also have:
  - schema `territory.colorDecision/2`, `colorMode: shared`, `engine.algorithm: shared-color-v1.1`;
  - an image that is bit-identical to the background: 1080 × 1080, no banner, no text.

## Verification commands: each test with **its own** reference files

PASS = every line PASS and "RESULT: PASS".

```bash
node poc/photoshop-action-v2/verify-output.mjs <cloud test 1 PNG> --input poc/standalone-cd/dist/upload-v1.1/test1-both-white.background.png --expected poc/standalone-cd/dist/upload-v1.1/test1-both-white.expected.json --algorithm shared-color-v1.1
```

```bash
node poc/photoshop-action-v2/verify-output.mjs <cloud test 2 PNG> --input poc/standalone-cd/dist/upload-v1.1/test2-both-black.background.png --expected poc/standalone-cd/dist/upload-v1.1/test2-both-black.expected.json --algorithm shared-color-v1.1
```

```bash
node poc/photoshop-action-v2/verify-output.mjs <cloud test 3 PNG> --input poc/standalone-cd/dist/upload-v1.1/test3-split-shared.background.png --expected poc/standalone-cd/dist/upload-v1.1/test3-split-shared.expected.json --algorithm shared-color-v1.1
```

```bash
node poc/photoshop-action-v2/verify-output.mjs <cloud test 4 PNG> --input poc/standalone-cd/dist/upload-v1.1/test4-review-low.background.png --expected poc/standalone-cd/dist/upload-v1.1/test4-review-low.expected.json --algorithm shared-color-v1.1
```

```bash
node poc/photoshop-action-v2/verify-output.mjs <cloud test 5a PNG> --input poc/standalone-cd/dist/upload-v1.1/test5a-resolution-1x.background.png --expected poc/standalone-cd/dist/upload-v1.1/test5a-resolution-1x.expected.json --algorithm shared-color-v1.1
```

```bash
node poc/photoshop-action-v2/verify-output.mjs <cloud test 5b PNG> --input poc/standalone-cd/dist/upload-v1.1/test5b-resolution-2x.background.png --expected poc/standalone-cd/dist/upload-v1.1/test5b-resolution-2x.expected.json --algorithm shared-color-v1.1
```

For 5b, also check `same size: 2160×2160`. A 1080 output would mean the platform downscaled the image.

Lines checked:
- `decision in XMP`;
- `decision = expected`: status, shared colour, basis, dark share, per-role contrast and readability, warnings;
- `engine` and `algorithm`: **FAIL means the v1 script was still connected**;
- `no diagnostic carriers`;
- `same size`;
- `pixels identical`.

To show only the decision: `node poc/photoshop-action-v2/decode-carrier.mjs <PNG>`.

## Result log

| Test | Run (UTC) | Download (a) Output node / (b) history | verify-output RESULT | Notes |
|---|---|---|---|---|
| 1 both-white | | | ☐ PASS ☐ FAIL | |
| 2 both-black | | | ☐ PASS ☐ FAIL | |
| 3 split-shared | | | ☐ PASS ☐ FAIL | |
| 4 review-low | | | ☐ PASS ☐ FAIL | |
| 5a resolution 1× | | | ☐ PASS ☐ FAIL | |
| 5b resolution 2× | | | ☐ PASS ☐ FAIL | 5a and 5b must show the same shared colour |

## Reference results (not cloud)

- **Desktop Photoshop 27.10, 2026-11-12:** the `upload-v1.1` script and files, with the same wiring. **All six (1–4, 5a, 5b) pass with `--algorithm shared-color-v1.1`**: decision as expected, XMP present, bit-identical pixels, 5b at 2160 × 2160.
- **`check-upload.mjs`:** the set is consistent. A swapped config or expected file is detected (negative test).
- **Automated:** 123 tests. The v1.1 regression tests (`test/poc/layout-sizes.test.ts`) fail 6 of 10 on the v1 code and pass on v1.1.

## Earlier cloud runs (v1 era), reconciled 2026-11-12

Source: the downloads in `~/Downloads`. All of them report host **Photoshop 27.11.0**, the Workflow Builder service (desktop is 27.10). Times are file times (UTC; this Mac runs on UTC).

| Download | Time | Decision in the file | Script that produced it | verify-output (own references) |
|---|---|---|---|---|
| `marderabwehr_background_1080-667727f3…png` | 11-11 14:05 | schema **v1**, per role: White 7.8 / White 6.68 (`marderabwehr/black-white`) | Per-role production script (Run 4) | XMP ✅, pixels bit-identical ✅. Today's expected file is the v2 format, so `decision = expected` doesn't apply |
| `test2-white-black.background-1544…png` | 11-11 15:58 | schema **v1**: White / Audi Black | Per-role standalone set (`77d393a`) | **PASS** (`expected-white-black.json`) |
| `test1-both-white.background-3f69…png` | 11-11 16:16:58 | schema **v1**: White / White | **Old per-role script**: shared colour had been committed at 16:08, but the workflow still had the earlier script | XMP ✅, pixels ✅ |
| `test1-both-white.background-27e9…png` | 11-11 16:35:13 | schema **v2**, shared White 11.69 / 12.05 | **Frozen behaviour**, see below | **PASS** (test 1 references) |
| `test2-both-black.background-fd53…png` | 11-11 16:38:09 | schema **v2**, shared Audi Black 14.98 / 14.98 | **Frozen behaviour**, see below | **PASS** with the **test 2** references. The FAIL in the earlier screenshot came from test 1's background and expected file: 3,499,200 channel values differ |

Did tests 1 and 2 use the frozen algorithm?
- Their full decisions, including `shared.basis`, `darkShare`, `margin` and `ranking`, are **identical to the frozen expected files**.
- The basis wording first appears in `6e54c77`; earlier versions (`62fb42b`, `cc1a88b`) used different text. Both downloads are later than the freeze (`b09eb13`, 16:29:10).
- `6e54c77` and `b09eb13` differ only in the near-tie branch, which tests 1 and 2 don't reach. So the outputs are exactly what the frozen algorithm produces, but v1 recorded no version, so the script file itself can't be proven.
- **v1.1 closes this gap with `engine.algorithm`.**
- **Tests 3 and 4:** no cloud output was found, so the near-tie branch and LOW/REVIEW have **not** been cloud-verified. Test 5 is new.

## If a check fails

| Failing line | Meaning | Next step |
|---|---|---|
| `algorithm: FAIL` (not recorded) | The v1 script ran | Re-upload `upload-v1.1/color-decision.js` (`f9e4bfa4…`) on the Script port |
| `decision in XMP: FAIL` | Metadata was stripped | Note the download path (a/b) and the format; try the other path |
| `decision = expected: FAIL` | Different decision, or another test's reference files | Check that `--input`/`--expected` belong to the same test; send the `decode-carrier` output |
| `pixels identical: FAIL` | Re-encoded, or the wrong `--input` | Check `--input` first; otherwise the verifier prints how large the difference is |
| The run fails: "Color Decision could not be written into the image metadata" | The cloud refused the XMP write | Report the run ID |
