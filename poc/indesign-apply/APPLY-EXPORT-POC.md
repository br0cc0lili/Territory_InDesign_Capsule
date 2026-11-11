# PoC: Apply + Save INDD + Export JPG/PNG in one InDesign Custom Script execution

Status 2026-11-11: **local PoC, bundle 0.4.0, not registered.**
- Stage runs 0.3.1, also backed up at `stage-test/dist/backup/territory-color-decision-0.3.1.zip`.
- The colour algorithm is frozen at `b09eb13` and unchanged.
- The plugin and the Custom Nodes are unchanged.

## Implementation (`src/capability.js`, apply operation)

Existing 0.3.1 behaviour, reused as-is:
- **Decisions:** `decisionImages` per page (measured decisions only).
- **Layout check:** cannot be bypassed. The `configId` must be `layout/<page>/<geometry>.<render digest>` and must still match the page.
- **One shared colour** for headline and subline; LOW/REVIEW is kept.

New in 0.4.0:
1. **No overwriting:** `outputDocument` must differ from `targetDocument`, otherwise the job fails. The template is opened, coloured in memory, and **saved as a new INDD**.
2. **`export: { formats: ["jpg","png"], resolution, prefix }`:** after the save, the **same in-memory document**, i.e. the saved state, is exported page by page.
   - Formats: JPG (maximum quality, RGB) and PNG (RGB, opaque, anti-aliased).
   - File names: `<prefix|output name>-p<page>.<ext>`.
   - The application's export preferences are restored afterwards.
   - **Only coloured pages (applied or review) are exported.** Refused pages get no campaign asset and are reported with `notExported`.
3. **Report** (`color-decision-report.json`, returned as `dataURL`): per page the status, applied colours, warnings or the refusal reason, and the exported files.
   - `summary.status`: `ok` (all applied), **`review`** (any LOW role), or `incomplete` (any page refused).
   - `failOnSkipped: true` turns `incomplete` into a job FAILURE.
4. **Returned files:** `assetsToBeUploaded` = the new INDD, every exported JPG/PNG, and the report.

## Local results (desktop InDesign 21.6.0.57)

Setup:
- The **exact 0.4.0 bundle code** ran through the API entry (`runWithArgs('parameters=…')`), using `stage-test/rehearse-export.mjs`.
- Test document: the clean disposable INDD.
- Decisions: a genuine `measure` run, then the unchanged `color-decision.psjs` in Photoshop.

| Job | Result |
|---|---|
| **OK + REVIEW** (pages 1 and 2) | SUCCESS, `summary.status: review`. Page 1 **applied** (White / White). Page 2 **review** (White / White; subline 1.23:1 LOW). New `tcd-stage-test.colored.indd` plus `-p1/-p2.jpg/.png` and the report. |
| **Stale:** page-1 headline edited after measuring | Page 1 **refused** ("layout changed since Color Detection"), no export. Page 2 review and exported. `incomplete` |
| **Mismatched:** decisions swapped between pages | Both pages refused, 0 exports. `incomplete` |
| **Synthetic standalone decision** (`both-white/layout/…`) | Page 1 refused ("not bound to a measured layout"), page 2 exported. `incomplete` |
| **outputDocument = targetDocument** | Rejected: "the template is never overwritten" |
| **Source INDD integrity** (all jobs) | Unchanged (SHA-256 before = after) |
| **Exports match the saved INDD** | Each saved INDD was reopened, its text colours read back, and its pages re-exported. The re-export is **pixel-identical** to the job's PNG for every exported page. A refused page keeps the template colour (Black / Black). |
| **Text really coloured in the exports** | Near-white pixels in the measured text lines: 0 % in the text-less background, **12.6 % (page 1) and 14.8 % (page 2)** in both PNG and JPG; 1080 × 1080 |

Automated tests: `test/poc/apply-export.test.ts` covers export only for coloured pages, file naming, format validation and restoring the preferences. 113/113 tests pass.

## Proposed cloud execution contract

```http
POST https://indesign.adobe.io/v3/{script_id}/territory/color-decision     (bundle ≥ 0.4.0)
```

```json
{
  "assets": [
    { "source": { "url": "<presigned GET: populated + fitted INDD>" }, "destination": "campaign.indd" },
    { "source": { "url": "<presigned GET: processed page 1 (Photoshop action V2 output)>" }, "destination": "processed-1.png" },
    { "source": { "url": "<presigned GET: processed page 2>" }, "destination": "processed-2.png" }
  ],
  "params": {
    "targetDocument": "campaign.indd",
    "outputDocument": "campaign.colored.indd",
    "decisionImages": { "1": "processed-1.png", "2": "processed-2.png" },
    "export": { "formats": ["jpg", "png"], "resolution": 72 },
    "failOnSkipped": false,
    "generalSettings": { "fonts": { "missingFontStrategy": "fail" } }
  }
}
```

About the request:
- The **decisions must come from `measure` of this same INDD**, then Photoshop action V2.
- Include linked images and fonts (`Document Fonts/…`) as further assets, or embed them.
- `outputs` is optional:
  - **without it**, every file goes to Adobe temporary storage, and the status lists a presigned URL per file (retained 12 h per usage notes; links "valid for 24hrs" per the guide);
  - **with it**, give one presigned **PUT** per file on AWS, Azure or Dropbox. `source` must equal our file names: `campaign.colored.indd`, `campaign.colored-p1.jpg`, `campaign.colored-p1.png`, …, `color-decision-report.json`.

**Response:** `{ jobId, statusUrl }`. Then `GET /v3/status/{id}` → `succeeded` with:
- `outputs`, one URL per file, paginated beyond 10;
- the report via `data`/`dataURL`: inline if small, a presigned URL if it is between 250 KB and 20 MB.

The script returns `FAILURE` for a missing `targetDocument`, the overwrite attempt, or `failOnSkipped` with refused pages.

## Limitations and open points

### InDesign API (Custom Scripts), from the docs

| Topic | Documented | Impact |
|---|---|---|
| Multiple output files | ✅ `assetsToBeUploaded` array; up to 1000 input and output assets per job; status pagination > 10 | One job can return the INDD, every JPG/PNG and the report |
| Saving INDD / exporting from a custom script | ✅ in principle: Adobe's samples save and export (IDML, HTML5 per the changelog). **JPG/PNG `exportFile` from a UXP custom script is not explicitly documented.** | **Verify in the first Stage run** (needs 0.4.0 registered) |
| Output storage | Temporary Adobe storage (12 h retention / 24 h links), or own presigned PUT on **AWS, Azure, Dropbox only** | Download promptly, or give `outputs` |
| Input storage | Presigned GET on AWS, Azure, Dropbox, **AEM, Frame.io**, GCP, Box. Adobe notes that non-standard domains need allow-listing | Still the open blocker for any cloud run |
| Limits | Payload ≤ 1 MB; asset ≤ 2 GB; bundle ZIP ≤ 5 MB; 250 requests/min | Fine for this use |
| Fonts | Server fonts, or fonts supplied as assets; `missingFontStrategy` fallback/fail | Use **`fail`** for deliverables, or the geometry and exports may not match the design |
| Links | Must be in the working folder (or relinked) | Missing links would export low-resolution proxies. **Next step:** make the script fail when a link is missing or out of date before exporting. |
| Execution time limits | Not found in the docs | Clarify with Adobe |

### Adobe Production Workflow (Workflow Builder)

- **No InDesign script node.** This Apply + Save + Export step can't run as a native node. Options: an orchestrator (App Builder action) calling the InDesign API, or a Custom Node wrapper once catalog access is approved.
- **Handing Workflow Builder outputs to the InDesign API:** Workflow Builder output nodes can write to **AEM / Frame.io**, which are supported InDesign API **input** sources. If the organisation uses AEM or Frame.io, **no separate storage bridge is demonstrably required**: the orchestrator passes their download URLs. Otherwise presigned storage (S3, Azure, Dropbox) is needed.
- **Text fitting before `measure`** has no cloud implementation yet (port of the plugin's headline fitting).

## Handover note for an Adobe FDE

- **What it is:** UXP custom script `territory/color-decision`, version 0.3.1 on Stage (InDesign 21.6 pinned); 0.4.0 is a local PoC. Two operations:
  - **`measure`:** per page, the rendered background without the text frame, plus the measured headline/subline line boxes and a layout fingerprint, as a PNG `iTXt` chunk.
  - **`apply`:** applies one shared text colour from the XMP decision of the Photoshop action V2 output. It verifies the fingerprint, saves a new INDD and (in 0.4.0) exports JPG/PNG.
- **Contract:**
  - **Input:** `script.args[0] = "parameters={params, workingFolder, jobID, assets}"`.
  - **Return:** `{status, assetsToBeUploaded, dataURL}`.
- **Observed platform behaviour (please confirm):**
  1. The manifest only accepted `appVersionStrategy` in **upper case** (the docs show lower case).
  2. `GET /v3/scripts/{name}` lists **all retained versions, oldest first**; `GET /v3/scripts` lists only the latest.
  3. The execute URL (script ID) stayed the same across a version update.
  4. Execution always uses the latest version.
- **Questions for Adobe:**
  - Is JPG/PNG `exportFile` from UXP custom scripts supported and recommended, and are there quality or colour-management differences from the Rendition API?
  - What is the execution time limit per job?
  - Which input domains are allow-listed by default (App Builder Files, AEM, Frame.io)?
  - Is there a supported way to run a **specific** script version, or to roll back to one?
  - Is a Workflow Builder node for InDesign custom scripts planned?
- **Code:** branch `poc/photoshop-action-color-detection`:
  - InDesign side: `poc/indesign-apply/`;
  - Photoshop side: `poc/photoshop-action-v2/` (algorithm tag `shared-color-v1`);
  - Stage tools: `poc/indesign-apply/stage-test/` (runner with dry-run guards, backups, rehearsal scripts).
