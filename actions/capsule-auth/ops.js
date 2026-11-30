/*
* Poster Batch Capsule — what the `api` gateway may run, and with which inputs.
*
* Each entry runs the EXISTING action code unchanged (same Workflows, same Firefly /
* Photoshop calls). Only `fields` are copied from the request; workflow / node IDs come from
* workflow-config.json (generated from app.config.yaml, checked by a test) — never from
* the request. `units` = paid generations this call can start (0 / absent = free).
*/
const W = require('./workflow-config.json')

function extensionUnits (input) {
  try {
    const canvasMath = require('../image-extension/canvas')
    const n = canvasMath.planTiles(input.working, { width: Number(W.extension.EXTENSION_CANVAS_WIDTH), height: Number(W.extension.EXTENSION_CANVAS_HEIGHT) }).length
    return n > 0 ? n : 1
  } catch (e) { return 1 } // invalid working target: the action rejects it (400) and the unit is refunded
}

const listUnits = (key) => (input) => (Array.isArray(input[key]) ? input[key].length : 1)

// Static require() calls (inside functions) so webpack bundles them.
const OPS = {
  'get-upload-url': { run: () => require('../get-upload-url/index.js').main, fields: ['planId', 'contentType'] },
  'expand-image': { run: () => require('../expand-image/index.js').main, fields: ['planId', 'contentType', 'prompt', 'storagePath', 'working'], credential: true, units: () => 1 },
  'expand-status': { run: () => require('../expand-status/index.js').main, fields: ['jobId'], credential: true },
  'firefly-auth-check': { run: () => require('../firefly-auth-check/index.js').main, fields: [], credential: true },
  'subject-upload-url': { run: () => require('../subject-upload-url/index.js').main, fields: ['contentType'] },
  'subject-mask': { run: () => require('../subject-mask/index.js').main, fields: ['contentType', 'storagePath'], credential: true, units: () => 1 },
  'subject-status': { run: () => require('../subject-status/index.js').main, fields: ['jobId', 'statusUrl'], credential: true },
  'workflow-image-url': { run: () => require('../workflow-image-url/index.js').main, fields: ['op', 'storagePath'] },
  'capsule-detect': { run: () => require('../capsule-detect/index.js').main, fields: ['storagePaths'], credential: true, config: W.capsuleDetect, units: listUnits('storagePaths') },
  'capsule-detect-status': { run: () => require('../capsule-detect-status/index.js').main, fields: ['jobId'], credential: true, config: W.capsuleDetect },
  'capsule-place': { run: () => require('../capsule-place/index.js').main, fields: ['runs'], credential: true, config: W.capsulePlace, units: listUnits('runs') },
  'capsule-place-status': { run: () => require('../capsule-place-status/index.js').main, fields: ['jobId', 'offset'], credential: true, config: W.capsulePlace },
  // Image Extension through the Creative Workflow (= package territory-app-extension)
  'extension-expand-image': { run: () => require('../extension-workflow/expand-image.js').main, fields: ['planId', 'contentType', 'prompt', 'storagePath', 'working'], credential: true, config: W.extension, units: extensionUnits },
  'extension-expand-status': { run: () => require('../extension-workflow/expand-status.js').main, fields: ['jobId', 'probe'], credential: true, config: W.extension }
}

module.exports = { OPS }
