# Designer colour selection for Color Detection

Status 2026-11-11. The Photoshop action V2 pipeline and the algorithm are unchanged. Nothing has been deployed or registered.

## Goal

1. A designer uploads the client's palette file (ASE now; ACO, CSV and JSON later).
2. The real colours are parsed and previewed.
3. The designer selects several allowed colours from visible swatches, as in the InDesign plugin.
4. Color Detection runs with only those colours, deciding headline and subline independently.
5. Original names and RGB/CMYK definitions are kept.

## Can Workflow Builder or Capsules do this on their own? No, not points 1–3

Sources: Adobe help pages for Workflow Builder and Capsules, plus the Workflow Builder API spec, as of 2026-11.

| # | Requirement | Native support | Evidence |
|---|---|---|---|
| 1 | Upload an ASE file | **Not documented.** Input nodes are Input Image, Input Text and Input Video; Capsules also accept CSV files. | "Use input and output nodes"; "Use published capsules" |
| 2 | Parse and preview the colours | **No.** No node or control renders swatches. Capsule CSV editing shows plain text. | "Use published capsules" (Edit CSV) |
| 3 | Multi-select from visible swatches | **No.** Capsules expose only the options of existing nodes (inputs, files, node options). There is no checkbox list, dropdown or colour picker. Catalog parameters are typed `string`, `number`, `boolean`, `object` or `array`. | Capsule pages; `CatalogParameter` in the API spec |
| 4 | Run with the selection, roles independent | **Yes, already.** Photoshop action V2 with `color-decision.js`; the config takes `palette.selectedIds`. | Run 2 in the cloud; tests |
| 5 | Keep the original definitions | **Yes, already.** The config carries swatches exactly as in the file, and InDesign creates them in their own model. | Tests (CMYK C40 K100) |

A custom node would not help either: its parameters have the same scalar types, and registration is blocked.

### The closest you can get natively, and its limits

The whole approved palette would be built into the script. The designer would type the colour names into an Input Text field, or tick `yes`/`no` in a palette CSV in the Capsule.

- The designer never sees the colours.
- Names must be typed or edited exactly.
- The ASE has to be converted to CSV beforehand.
- It only works if text or CSV inputs reach the script at all; Run 5 in `CLOUD-TEST.md` will show.

It is acceptable as a stopgap, but it is not the designer experience you described.

## Recommendation: a small designer page, in two stages, with no custom node

### Stage A: built now as a local prototype (`poc/palette-picker/`)

`dist/palette-picker.html` is one self-contained page. It opens from disk, makes no network calls and uploads nothing.

- **1 and 2:** load an `.ase` or palette `.json` file. Swatches appear grouped as chips, with their real colour, the original name and values as defined in the file (`RGB 245 · 5 · 55`, `CMYK 40 · 0 · 0 · 100 %`), and spot or global type. ACO and CSV show a clear "planned" message.
- **3:** click chips to select several colours; select all and clear are available.
- **Layout:** choose a text layout (the Marderabwehr preset, or load a layout JSON). An optional background preview shows the text lines that get scored.
- **4 and 5:** "Download config for Assets" produces the config PNG in exactly the format the production script reads. It contains the **whole palette with original definitions**, plus `selectedIds` and a `configId`. The page re-reads the PNG to check it before download.
- **Result check:** drop the processed image from Workflow Builder onto the page. It shows each role's decision (colour, contrast, OK/LOW) and draws sample text in the chosen colours. It also flags when the image was made with a different selection.

The designer flow today: choose colours in the page, download the config PNG, and drop it into the Assets field of the Capsule (or workflow), then run.

How it was verified:
- **Browser:** both Audi ASE files loaded (14 and 16 swatches), values shown exactly as written, selection by clicking chips, config self-check passed, the decision read back from a processed image, phone width and dark mode correct, no console errors.
- **Tests:** synthetic ASE → selection → config PNG → **unchanged** production script → headline White / subline Black, both kept in CMYK. Swatches that were not selected never compete.

### Stage B: a "Run" button through the Workflow Builder API

The same page, hosted in the existing Stage App Builder app, plus two small web actions.

- **`submit`:**
  1. Store the background and the config PNG in App Builder Files. Its presigned URLs are on Azure (`windows.net`), a storage provider the Workflow Builder API supports.
  2. Call `POST /batch/execute` on the published workflow, mapping the node IDs: Input Image → background, config input → config PNG.
- **`status`:** call `GET /batch/{id}/status` and the executions endpoint to get the outputs. Decode the decision from the processed image (the decoder already exists) and show it in the page.
- **Auth:**
  - The Workflow Builder API uses OAuth server-to-server credentials: client credentials, plus the `x-api-key`, `x-gw-ims-org-id` and `x-gw-ims-user-id` headers.
  - Tokens and the client secret stay in the action (backend only).
  - The page itself is protected by Adobe IMS login.
- **Needed before Stage B (not done):**
  - an admin adds **Workflow Builder API** to the Stage workspace (it currently has Firefly API and InDesign API);
  - the Color Detection workflow is published in Workflow Builder, giving the workflow ID and node IDs;
  - your go-ahead to deploy.
- **The pipeline stays as it is:** the same Photoshop action V2 node and `color-decision.js`. The page only fills the Assets input, and the decision still travels as XMP to InDesign.

### Alternative: the InDesign plugin as the picker

The plugin already loads ASE files and has the swatch selection UI. A small addition, "Export Color Detection config" or "Run in Workflow Builder" calling the Stage B actions, would give designers the same experience without a new page. This is not done, because it requires a plugin change.

## More palette formats

All of these keep the original model and values.

- **ACO** (Photoshop swatches): version 1 and 2 blocks; RGB, HSB, CMYK, Lab and Gray as 16-bit values; names from version 2. Converting to the shared swatch model is a small parser.
- **CSV:** proposed columns `name, model, v1, v2, v3, v4, group, type`, with `hex` as a shorthand for RGB.
- **JSON:** supported now as `[{ name, model, values (0–1), group?, type? }]`, or the same list wrapped in `{ "swatches": [...] }`.

## Next

1. Run 4: confirm that XMP survives the real pipeline. This is the prerequisite for everything here.
2. Designers try Stage A with the Capsule. Use it from disk; it needs no deployment.
3. If you approve Stage B: add the Workflow Builder API to Stage, publish the workflow, then build the two actions and the hosted page.
