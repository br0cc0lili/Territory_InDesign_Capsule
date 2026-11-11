# Workflow Builder validation checklist: standalone Color Detection (4 tests)

**Algorithm frozen** at commit `b09eb13` (local tag `shared-color-v1`). It decides one shared colour for both roles, readability first, with near-tie dominance. The checksums below refer to that build. Run every command from the `poc-ps-action` worktree root.

## 0. Before you start

- [ ] All files come from `poc/standalone-cd/dist/upload/`. Optional integrity check:
  ```bash
  shasum -a 256 poc/standalone-cd/dist/upload/* | cut -c1-16
  ```
  It should match the "SHA-256 (first 16)" column below. The same `color-decision.js` (`d25290035dc1e97e`) is used for every test.
- [ ] One workflow, built once:

```
[Input Image]  testN-….background.png ──► Photoshop action V2 · Input Image
[Input Image]  testN-….config.png     ──► Photoshop action V2 · Assets
[Script]       color-decision.js      ──► Photoshop action V2 · Script     (Fonts, input[0]: empty)
Photoshop action V2 · Processed Image ──► [Output Image]  Output Formats: PNG
```

- [ ] For each test, swap only the two input images, run, then download the processed PNG from the **Output Image node**. Optionally also download it from **Generation history**; both should pass.

## Files per test

| Test | Input Image | Assets | Expected file | SHA-256 (first 16): background · config |
|---|---|---|---|---|
| 1 both-white | `test1-both-white.background.png` | `test1-both-white.config.png` | `test1-both-white.expected.json` | `2cec37f3715c3d05` · `d008e9f7c710ab17` |
| 2 both-black | `test2-both-black.background.png` | `test2-both-black.config.png` | `test2-both-black.expected.json` | `fd216fe204544bac` · `12503b1492599a53` |
| 3 split-shared | `test3-split-shared.background.png` | `test3-split-shared.config.png` | `test3-split-shared.expected.json` | `e952a39cd8e04306` · `a519a68a44bfc191` |
| 4 review-low (optional) | `test4-review-low.background.png` | `test4-review-low.config.png` | `test4-review-low.expected.json` | `4639b88bea73442c` · `08f5175620bde325` |

## Expected results

| Test | Status | Shared colour (both roles) | Basis | Dark share | Headline | Subline | `configId` |
|---|---|---|---|---|---|---|---|
| 1 | **ok** | **White RGB** | only candidate readable in both roles | 1.00 | 11.69:1 OK | 12.05:1 OK | `both-white/layout/1/1wora0n.wxj9zz1qp2r69` |
| 2 | **ok** | **Audi Black RGB** | only candidate readable in both roles | 0.00 | 14.98:1 OK | 14.98:1 OK | `both-black/layout/2/ip5eo6.1ixwu6dyryusx` |
| 3 | **review** | **White RGB** | none readable in both roles → near tie (Δ 0.01 ≤ 0.05) → predominantly dark | 0.78 | 16.66:1 OK | **1.22:1 LOW** | `split-shared/layout/3/ed3tpn.13sea99vf418s` |
| 4 | **review** | **White RGB** | none readable in both roles → near tie (Δ 0.01 ≤ 0.05) → predominantly dark | 0.87 | 17.31:1 OK | **1.03:1 LOW** | `review-low/layout/4/5i0e6v.npgvrz154c2kn` |

All thresholds are 3:1 (large text). Each test must also show:
- XMP `schema` `territory.colorDecision/2` and `colorMode` `shared`;
- the processed image **visually identical** to the background: 1080 × 1080, no banner and no text.

## Verification commands (PASS = every line PASS and "RESULT: PASS")

```bash
node poc/photoshop-action-v2/verify-output.mjs <downloaded test 1 PNG> --input poc/standalone-cd/dist/upload/test1-both-white.background.png --expected poc/standalone-cd/dist/upload/test1-both-white.expected.json
```

```bash
node poc/photoshop-action-v2/verify-output.mjs <downloaded test 2 PNG> --input poc/standalone-cd/dist/upload/test2-both-black.background.png --expected poc/standalone-cd/dist/upload/test2-both-black.expected.json
```

```bash
node poc/photoshop-action-v2/verify-output.mjs <downloaded test 3 PNG> --input poc/standalone-cd/dist/upload/test3-split-shared.background.png --expected poc/standalone-cd/dist/upload/test3-split-shared.expected.json
```

```bash
node poc/photoshop-action-v2/verify-output.mjs <downloaded test 4 PNG> --input poc/standalone-cd/dist/upload/test4-review-low.background.png --expected poc/standalone-cd/dist/upload/test4-review-low.expected.json
```

Each run checks:
- the decision is in XMP;
- the decision equals the expected decision (status, shared colour, basis, dark share, per-role contrast and readability, warnings);
- there are no diagnostic carriers;
- the size is the same and the pixels are bit-identical.

To show the decision only, including `shared.basis`, `darkShare` and the `configId`:

```bash
node poc/photoshop-action-v2/decode-carrier.mjs <downloaded PNG>
```

## Result log

| Test | Run date | Download path (Output node / history) | verify-output RESULT | Notes |
|---|---|---|---|---|
| 1 both-white | | | ☐ PASS ☐ FAIL | |
| 2 both-black | | | ☐ PASS ☐ FAIL | |
| 3 split-shared | | | ☐ PASS ☐ FAIL | |
| 4 review-low | | | ☐ PASS ☐ FAIL | |

## If a check fails

| Failing line | Meaning | Next step |
|---|---|---|
| `decision in XMP: FAIL` | The platform stripped the metadata | Note the download path and the format, and try the other path. If both fail, the XMP carrier needs a fallback (see `COLOR-DECISION-HANDOVER.md`). |
| `decision = expected: FAIL` | Different decision | Send the `decode-carrier` output. Usually the Assets config is wrong (check `configId`) or the background was re-encoded (check `pixels`). |
| `pixels identical: FAIL` | The platform re-encoded the image or converted its profile | The verifier prints how large the difference is. Small differences can change contrast slightly. |
| The run fails: "Color Decision could not be written into the image metadata" | The cloud refused the XMP write | The node fails on purpose so no image goes out without a decision. Report the run ID. |
| Decision `status: error`, "no config" | Assets did not arrive | Check the Assets connection and file. |

Reference: the same four tests pass on desktop Photoshop 27.10 with this exact script and wiring.
