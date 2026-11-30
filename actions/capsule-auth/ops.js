/*
* Poster Batch Capsule — what the `api` gateway may run, and with which inputs.
*
* Exactly the actions the Capsule plugin calls (workflowdetect.js, workflowplacement.js and
* Image Extension through the Creative Workflow). Each entry runs the EXISTING action code
* unchanged (same Workflows). Only `fields` are copied from the request; workflow / node IDs
* come from workflow-config.json (generated from app.config.yaml, checked by a test) —
* never from the request.
*
* readOnly: only reads the result of an already started (already paid) job — it may cancel an
* overdue batch and delete uploads, but never starts Workflow runs. Only these keep working when
* the kill switch can't be read (api.js). extension-expand-status is NOT read-only: a poll starts
* the next tile's run.
*/
const W = require('./workflow-config.json')

// Static require() calls (inside functions) so webpack bundles them.
const OPS = {
  'subject-upload-url': { run: () => require('../subject-upload-url/index.js').main, fields: ['contentType'] },
  'capsule-detect': { run: () => require('../capsule-detect/index.js').main, fields: ['storagePaths'], credential: true, config: W.capsuleDetect },
  'capsule-detect-status': { run: () => require('../capsule-detect-status/index.js').main, fields: ['jobId'], credential: true, config: W.capsuleDetect, readOnly: true },
  'capsule-place': { run: () => require('../capsule-place/index.js').main, fields: ['runs'], credential: true, config: W.capsulePlace },
  'capsule-place-status': { run: () => require('../capsule-place-status/index.js').main, fields: ['jobId', 'offset'], credential: true, config: W.capsulePlace, readOnly: true },
  // Image Extension through the Creative Workflow (= package territory-app-extension)
  'get-upload-url': { run: () => require('../get-upload-url/index.js').main, fields: ['planId', 'contentType'] },
  'extension-expand-image': { run: () => require('../extension-workflow/expand-image.js').main, fields: ['planId', 'contentType', 'prompt', 'storagePath', 'working'], credential: true, config: W.extension },
  'extension-expand-status': { run: () => require('../extension-workflow/expand-status.js').main, fields: ['jobId', 'probe'], credential: true, config: W.extension }
}

module.exports = { OPS }
