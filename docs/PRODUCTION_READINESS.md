# Workflow placement: production readiness (2026-11-19)

Scope: the original plugin on branch `dev/phase-g-integration`, the Stage actions `capsule-place` / `capsule-place-status` (v0.0.2), and the published workflow **SubjectPlacement-StoredSubject-TEST** `0af4149c-70c1-4f9c-8c6a-bfd5ab718c16`. That workflow is reused unchanged for development and production. No workflow is created, modified or republished.

## 1. The redundant Detect Focal Point call (future optimisation, not a blocker)

**Why it is unnecessary.** The workflow is: Input images → Detect Focal Point → Execute Script (input 0), plus Input text → Execute Script (input 1).
- Every request the plugin sends carries the stored Capsule subject (`request.subject`) and the adjustments. The Execute Script then computes the plan from them and **ignores** input 0 (`plan.subjectInput: "request"`, verified on the canvas and live).
- The detection still runs for every run, which is **per photo × Template Set**: a photo used in DANIS and SERVICE is uploaded once but detected twice. Its result is discarded.
- The only time a fresh detection is wanted is when the user explicitly re-detects. That already goes through the separate Subject Detection workflow (`capsule-detect`).

**Is a text-only Execute Script workflow supported? Not verified.**
- The Workflow Builder canvas accepts Input text → Execute Script on its own; the Execute Script node takes any input.
- The batch API (`POST /batch/execute`) is asset-oriented: results come per `asset_index`, and status counts `assets`. Whether a run with only a text input, and no image node, is accepted has not been tested.
- Testing it needs a new workflow, which is out of scope and needs separate approval.

**Backend changes it would need** (none made now):
1. `capsule-place`: accept runs without `storagePath` when `request.subject` is present, and build batch inputs with only the text node (`buildPlacementBatch`). New inputs: `PLACEMENT_WORKFLOW_ID` of the text-only workflow, `PLACEMENT_TEXT_NODE_ID`, `PLACEMENT_SCRIPT_NODE_ID`, with no image node.
2. `capsule-place-status`: nothing to delete for such runs; result extraction unchanged.
3. Plugin (`workflowplacement.js runPlacement`): skip the photo upload when every run of a photo has a stored subject. The pixel size and format are read locally anyway.
4. A scoped Stage deploy of the two actions, then a canvas test and one live test, as for the current workflow.

**Savings:** per run, one Detect Focal Point call (Adobe AI service usage/credits), one photo upload and one presigned read URL, and roughly the detection time. Per photo, the upload. Most importantly, **no client photo pixels leave the plugin** for placement. Requests would then contain only numbers and layout keys.

## 2. Review

**Error handling**
- Behaviour:
  - Generate never waits for or depends on the workflow. It only reads stored plans.
  - A failed or partial batch records `lastError` per photo × Template Set, and the earlier plan, if any, stays. There are no automatic batch retries.
  - Status polling tolerates 5 consecutive errors and times out after 15 minutes.
  - Plans are validated twice: by the backend (`planProblems`, against their request) and by the plugin (`verifyForApply`: stored subject, adjustments, photo, mode, value-by-value recomputation). In InDesign, each page is also checked against the live layout.
  - Anything that doesn't verify is placed locally, and the reason is written to `generation_log.csv`.
- Gap: a photo that changed while a batch ran is reported and not stored, as intended.

**API authentication and security**
- Behaviour:
  - The Adobe OAuth server-to-server credential is used only inside Runtime (`include-ims-credentials`) and is never in the plugin.
  - The plugin authenticates with the shared `x-plugin-key` (`backend.config.json`, git-ignored). Smoke tests: no key or a wrong key → 401 on all actions.
  - Job IDs are random (`CPJ_` + 16 hex). Upload claims stop one upload from being used by two jobs. Storage paths are validated (`subject/uploads/SUB_…`, under 60 minutes old). Read URLs live 15 minutes. Request size is capped at 64 KB and runs at 50 per job.
- **Gap (production):** the plugin key is a shared secret inside every installed plugin, so anyone with the plugin files can call the Stage/Production actions.
  - Before wide rollout: rotate it per environment and keep Production's key out of the repo and test copies.
  - Consider per-user authentication (Adobe IMS user token, `require-adobe-auth`) or rate limits.

**Temporary upload cleanup**
- Behaviour: uploads and claims are deleted when the job finishes (`capsule-place-status`), or immediately when `capsule-place` fails. Verified live: the uploads gave 404 afterwards.
- **Gap:** if the plugin stops polling (panel closed, 15-minute timeout, network loss), or an upload URL was issued but never used, the files stay in App Builder Files. There is no scheduled cleanup.
- Recommendation (a backend change, needs approval): a scheduled Runtime action (alarm trigger) that deletes `subject/uploads/*` older than 1 hour and `capsule-place/claims/*` and old job records after a set period.

**Client data privacy**
- Behaviour: the requests are opaque. Product IDs `P01…`, photo `I1`; no headlines, product, file, folder or template names; no page names or product warnings. A send guard refuses any request that contains them. The plugin's local files keep the real names.
- Still sent to Adobe:
  - the photo pixels (until the optimisation in 1);
  - the numeric geometry, the stored subject and adjustments with edit timestamps, the template type and layout keys.
- Backend logs contain counts and job and batch IDs only, and error texts quote opaque IDs and storage paths.
- Adobe keeps batch inputs and results according to its own retention.
- Note: storage paths contain a timestamp, not names.

**Workflow plan caching**
- `<output folder>/placement_plans.json` holds one item per photo × Template Set. Each item has the opaque request, the local ID mapping and fingerprints, the plan, the batch, and the shadow comparison.
- `requestHash` covers the request, the mapping and the fingerprints (photo, template geometry, each product's copy). `runStatus` returns `current` / `stale` / `missing`.
- At Generate, `verifyForApply` checks again against the current Capsule data and photo. The cache is per output folder: a new output folder starts without plans, so Generate places locally until Check Placement runs there.

**Local fallback behaviour**
- Local placement (`placement.js`, unchanged) is the default. It is used:
  - for every Fill layout (Content-Aware Fit);
  - for every photo whose plan is missing, stale, failed, computed from the workflow's own detection, or different from the plugin's own calculation;
  - for every page whose live layout differs from the plan (frame, text areas, red frame, policy, photo proportions), or where InDesign doesn't take the bounds.
- A fallback is logged with its reason and is **not** a Review warning: the local result is the original, valid placement.
