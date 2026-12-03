# Poster Batch Capsule 1.3.0: Quick Start

> **Internal test build.** Release B is not approved yet (see `handover/RELEASE_CHECKLIST.md` on branch `handover`): only beta users can sign in, and no paid Firefly / Workflow run has been validated through the gateway. Every Detect, Placement update and Extend uses Adobe credits; use disposable test files.

## Install (once, ~2 min)

**You need:**
- A Mac with InDesign 2023+ and the Creative Cloud app (signed in).
- The font **Audi Type Extended Bold**.
- A **Territory Adobe account** that is a **beta user** of the "OAuth Single-Page App" credential (ask the project owner).

1. Download [`dist/PosterBatchCapsule_1.3.0.ccx`](../dist/PosterBatchCapsule_1.3.0.ccx).
2. Quit InDesign.
3. Double-click the `.ccx` (or right-click → **Open With → Creative Cloud**) → **Install** on the unverified-plugin warning.
4. Start InDesign → **Window → Plugins → Poster Batch Capsule**.
5. Click **Sign in with Adobe**, log in in the browser, type the **6-digit code** shown there into the panel. The header reads **Territory · Connected**.

Capsule installs **next to** the original Poster Batch Generator (different plugin id); it doesn't replace it. No `backend.config.json` is needed or allowed.
After 24 h the panel asks you to **Reconnect**.

**Update:** quit InDesign, double-click the newer `.ccx`. **Remove:** Creative Cloud → **Stock & Marketplace → Plugins → Manage plugins** → **Uninstall**.

## Use

1. **Inputs:** select the Excel sheet (sheet `AOZ+AOT`), the photos folder and an output folder.
2. **Template:** open the client template (`DANIS…` or `Service…`.indd) → **Prepare Copy of Current Document**. The original is never changed.
3. **Subject Placement:** **Detect with Creative Workflow** (finds the car in each photo), then keep **Auto Placement** or use **Custom Subject Frames**. Adjust a box via **⋯ → Edit Subject Placement…**.
4. **Match** → **Generate All .indd**. One `.indd` per product in `<output>/InDesign/`.
5. **Review:** fix each **⚠ Review** product, then **Commit .indd** (or **Commit All Ready .indd**). Fill photo gaps with **Extend All Images** or **⋯ → Extend**; **Use existing** reuses earlier generations at no cost.
6. **Export All Committed Images.** Final JPGs go to `<output>/output/<type>/<size>/`.

## Firefly workflows

[`plugin/workflow.config.json`](../plugin/workflow.config.json) (shipped in the `.ccx`) names the two published Firefly Workflow Builder workflows the panel uses. **Open Workflow ↗** opens them in the browser (runs nothing, no credits).

| Workflow | workflowId |
|---|---|
| Subject Detection (Territory-Adobe-SubjectPlacement) | `2d69b6ea-70a5-4119-b930-3d5e15ceff4e` |
| Image Extension (Expand Image canvas 3999 × 3999) | `6a7d8472-211f-4134-a5d0-e97033fe7c84` |

To get your own editable copy, import [`workflow/SubjectDetection.zip`](../workflow/SubjectDetection.zip) or [`workflow/ImageExtension.zip`](../workflow/ImageExtension.zip) in Workflow Builder → **Import graph**. `workflow.config.json` is plugin config, not a graph: don't import it.

Full details: [User Guide](USER_GUIDE.md) · [Image Extension workflow](IMAGE_EXTENSION_WORKFLOW.md) · [Installation Guide](INSTALL_GUIDE.md)

## For developers: rebuild the .ccx

```bash
tools/package-capsule.sh 1.3.0
```

Packs the committed `plugin/` with the Capsule identity (`com.bertelsmann.posterbatch.capsule`), refuses to ship `backend.config.json`, and writes the SHA-256 of the package and of every file next to it in `dist/`.
