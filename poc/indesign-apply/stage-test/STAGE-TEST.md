# Stage cloud test: InDesign `measure` → Photoshop Action V2 → InDesign `apply`

Status: prepared and rehearsed locally, **not executed on Stage**. Nothing has been registered, deployed or changed.

## What gets tested

| Item | Value |
|---|---|
| Test document | `dist/tcd-stage-test.indd`, plus an IDML copy |
| Test document content | Disposable and synthetic (no client imagery): 2 pages of 1080 × 1080 pt, both images embedded, Minion Pro |
| Capability | `../dist/apply-color-decision.zip` (`territory/color-decision` 0.2.0, UXP) with two operations: `measure` and `apply` |
| Colours | Audi Black RGB and White RGB, swatch definitions verbatim from `Audi_Colour_Library_digital.ase`. Headline and subline are decided independently, with LOW/REVIEW unchanged. |
| Expected result | Page 1: White / White. Page 2: headline **White**, subline **Audi Black** |

## InDesign API requirements

Source: AdobeDocs/ffs-indesign-API, `static/indesignapi.json` and the custom-scripts guides.

| Requirement | Status |
|---|---|
| Host `https://indesign.adobe.io`. Headers: `Authorization: Bearer`, `x-api-key` (client ID), `x-gw-ims-org-id` | Implemented in `stage-run.mjs` |
| OAuth server-to-server token on a project that has **InDesign API – Firefly Services** | Stage workspace has it ✅. **The local Stage secret is rejected (`invalid_client`)** ❌ |
| Register: `POST /v3/scripts`, multipart `file` = ZIP (≤ 5 MB) → `{ url: /v3/{id}/{name}, capability, version }` | Bundle 41 KB ✅ · **needs approval** |
| Manifest: `manifestVersion` 1.0.0, `name` (3–255 characters, `[A-Za-z0-9-_./]`), `version` x.y.z, `host.app` `indesign`, optional `appVersionStrategy`, `apiEntryPoints[].language` | ✅ Updated to the current format (`id`, `latest_version`, `uxpscript`) |
| Execute: `POST /v3/{id}/{name}` with `{ assets: [{ source: { url }, destination }], params, outputs? }`, payload ≤ 1 MB → `{ jobId, statusUrl }` | ✅ |
| Script input: `script.args[0] = "parameters={params, workingFolder, jobID, assets}"`. Windows working folder | ✅ Parsed by `runWithArgs`; Windows `file:///c:/…` URLs handled |
| Script output: exactly `{ status, assetsToBeUploaded[], dataURL }`, or `{ status: "FAILURE", errorCode, errorString }` | ✅ Fixed: the earlier version returned an extra `data` field |
| Status: `GET /v3/status/{id}` → `not_started` / `running` / `succeeded` (`outputs`, `dataURL`) / `failed` (`errors`) | ✅ Polled by `stage-run.mjs` |
| **Input assets: presigned GET URLs** on AWS S3, Azure, Dropbox, AEM, GCP, Box or Frame.io. Adobe states that "only a specific set of origins/domains are supported" and that others must be allow-listed | ❌ **No storage chosen yet** |
| Outputs: without `outputs`, results go to Adobe temporary Azure storage (presigned, 12–24 h) | ✅ Enough for the test |
| Rate limit 250 requests/min; status calls limited separately (1000/min); retry only on 5xx | ✅ |
| Fonts: server fonts, or font files sent as assets (`Document Fonts` folder) | ⚠ Minion Pro is assumed to be on the server. If it isn't, the fallback font changes the geometry, but measure and apply see the same thing |

## Blockers

1. **Credentials:** the Stage OAuth client secret in the local `.env` is rejected (`invalid_client`), probably because it was rotated. Someone needs to put the current secret into the git-ignored `.env`. That is your action; I won't change credentials.
2. **Approval to register** `territory/color-decision` on Stage. It is a one-time `POST /v3/scripts`, removable with `DELETE /v3/scripts/{name}`.
3. **Input storage:** presigned GET URLs for the test INDD (and later the processed PNGs) on a supported store. Options, quickest first:
   - **(a)** a Dropbox temporary link (`dl.dropboxusercontent.com`);
   - **(b)** an Azure Blob SAS URL or S3 presigned URL from an existing account;
   - **(c)** App Builder Files presigned URLs (Azure) generated inside the Stage app. Local generation failed earlier, and the domain may need allow-listing.
4. **Photoshop step:**
   - For this test it is **manual in Workflow Builder**: Input Image = Assets = `color-input-<n>.png`.
   - Automating it needs the Workflow Builder API (batch execute) or Photoshop API v2. **Neither is on the Stage workspace yet.**

## Steps

0. `node poc/indesign-apply/build.mjs`, then `node poc/indesign-apply/stage-test/make-test-doc.mjs poc/indesign-apply/stage-test/dist` and run its `.idjs` in desktop InDesign. Already done; both files are in `dist/`.
1. **Preflight (read-only, after the secret is fixed):** `node stage-run.mjs preflight --env <stage>/.env`. This fetches a token, `GET /v3/app-versions` and `GET /v3/scripts`.
2. **Register (after approval):** `node stage-run.mjs register --env … --confirm`. The returned URL is stored in `dist/.state.json`.
3. Upload `tcd-stage-test.indd` to the chosen storage and get a presigned GET URL.
4. **Job 1, measure:** `node stage-run.mjs measure --env … --indd-url <url> --confirm`. Expected:
   - `succeeded`;
   - outputs `color-input-1.png`, `color-input-2.png` and `layout-report.json`;
   - two pages `measured`, with layout IDs `layout/<page>/<geometry>.<render digest>`.
5. **Photoshop Action V2 in Workflow Builder, once per page:**
   - Script: `color-decision.js`, unchanged.
   - **Input Image and Assets: the same** `color-input-<n>.png`.
   - Output: PNG.
   - Check with `node poc/photoshop-action-v2/verify-output.mjs <processed> --input <color-input> --expected none`. The decision must be present, its `configId` must equal the layout ID, and the pixels must be identical.
   - Page 2 must be headline White / subline Audi Black.
6. Upload `processed-1.png` and `processed-2.png`, and get presigned GET URLs.
7. **Job 2, apply:** `node stage-run.mjs apply --env … --indd-url <url> --decision 1=<url> --decision 2=<url> --confirm`. Expected:
   - `succeeded`;
   - `tcd-stage-test.colored.indd` and `color-decision-report.json`;
   - both pages `applied` (page 2: White / Audi Black).
8. **Negative test:** run the same command with `--swap`. Both pages must be `skipped`, with "decision is for config layout/2/…, expected layout/1/…".
9. **Clean up (optional):** `DELETE /v3/scripts/territory/color-decision`.

## Already verified locally (desktop InDesign 21.6 / Photoshop 27.10, through the same `runWithArgs` entry)

- **Job 1:** returned `{"status":"SUCCESS","assetsToBeUploaded":[color-input-1.png, color-input-2.png, layout-report.json],"dataURL":"layout-report.json"}`.
- **Photoshop:**
  - Page 1: White 10.62:1 / White 11.3:1.
  - Page 2: White 16.6:1 / **Audi Black 17.12:1**.
  - The `configId` equals the layout ID.
- **Job 2:** SUCCESS; both pages applied with exactly those swatches. Swapped decisions: both pages refused.
- **Fingerprint scenarios** (`e2e-local.mjs`, each run on a fresh reopen):

| Change | Result |
|---|---|
| Unchanged | applied |
| Headline text edited | page 1 refused |
| Image moved | page 2 refused |
| Image replaced | page 2 refused |
| Image extended (bounds) | page 1 refused |
| Page height changed | both refused |

## Orchestrating measure → Photoshop Action V2 → apply

| Option | Fit | Needs |
|---|---|---|
| **A. App Builder orchestrator action on Stage** (recommended for the next step) | Fully automated: InDesign API job 1 → for each page, run Photoshop via the **Workflow Builder API** (`POST /batch/execute`, published workflow, `node_id` → presigned URLs) or **Photoshop API v2** `execute-actions` with the same script → InDesign API job 2 | Workflow Builder API or Photoshop API added to the Stage workspace; storage (App Builder Files / Azure); approval to deploy |
| B. Workflow Builder graph only | Not possible today: no InDesign script node | — |
| C. Custom Nodes "InDesign measure" and "InDesign apply" wrapping the same capability, with Photoshop Action V2 between them in one Workflow Builder graph | Target state, designer-facing in Capsules | Org catalog permission (blocked) |
| D. Manual Workflow Builder Photoshop step between two InDesign API jobs | This Stage test | Storage only |

Note that the color-input PNG must reach **both** ports of the Photoshop node. In Workflow Builder, one input node can connect to two ports, and Run 2 already proved Assets accepts PNG. In the API (A), it is the same presigned URL in `image.source` and `additionalContents[0]`.

## Minimum cloud text fitting (before `measure`)

The plugin (`render.js` `fitHeadlineToFrame`, @ c19c056) fits only the **headline paragraph**:
1. hyphenation off (story and paragraphs), auto-sizing off;
2. record each headline style run's size and leading;
3. binary-search a scale in [`TEXT_FIT.minScale`, 1] (`largestFittingScale`) until the frame does not overset **and** no word is split across lines (`wordSplitAcrossLines` on lines rebuilt from story indices);
4. if nothing fits even at the minimum scale, the template size is kept and Review flags it.

The minimum cloud version is a third operation `fit`, or `measure` with `fit: true`, in the same capability:
- **reuse** the pure helpers `largestFittingScale`, `wordSplitAcrossLines`, `linesFromStarts` and the `TEXT_FIT` constants, copied as-is;
- **port** the DOM part (about 80 lines) with the same rules;
- **run it before measuring**, so the geometry describes the fitted layout.

Without it, `measure` measures whatever the INDD already contains; fitting is done by the plugin or the template. The populated text itself (Merge InDesign data or InDesign API data merge) also has to happen before fitting.
