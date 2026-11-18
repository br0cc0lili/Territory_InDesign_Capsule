/*
* Workflow subject detection — temporary READ URL for an uploaded photo.
*
* Flow (verification of the published Firefly Creative Production workflow):
*   1. subject-upload-url (unchanged) -> the photo is PUT to App Builder Files
*      under subject/uploads/SUB_<12 hex>-<ms>.(jpg|png)
*   2. workflow-image-url { storagePath }            -> { readUrl, expiresInSeconds, storageType }
*      The Workflow API fetches the photo through readUrl (presigned GET,
*      Azure Blob = "external" presigned URL for the input-files node).
*   3. workflow-image-url { storagePath, op: "delete" } -> the photo is removed
*
* Restrictions (no other App Builder file can be exposed):
*   - only the exact file-name format subject-upload-url creates, nothing else
*     under any prefix, no "..", no query/hash characters;
*   - only uploads issued in the last MAX_AGE_MINUTES (the issue time is in
*     the name), and only if the file exists and is not empty / oversized;
*   - read-only URL, valid READ_URL_SECONDS (15 minutes, below the 30-minute limit).
* The signed URL is returned to the caller only; it is never logged.
*
* Header: x-plugin-key (same gate as the other plugin actions). No Adobe
* credential is used here — the Workflow API call itself is made elsewhere.
*/

const { Core, Files } = require('@adobe/aio-sdk')
const { errorResponse } = require('../utils')
const { checkPluginKey, safeParams } = require('../image-extension/gate')

const READ_URL_SECONDS = 15 * 60
const MAX_AGE_MINUTES = 60
const MAX_BYTES = 50 * 1024 * 1024
// Exactly what subject-upload-url issues: subject/uploads/SUB_<6 random bytes hex>-<Date.now()>.<ext>
const UPLOAD_NAME = /^subject\/uploads\/SUB_[0-9a-f]{12}-(\d{13})\.(jpg|png)$/

/** { issuedAt } if the path is a recent subject upload, else { error }. */
function checkStoragePath (storagePath, now) {
  const m = UPLOAD_NAME.exec(String(storagePath || ''))
  if (!m) return { error: 'invalid storagePath' }
  const issuedAt = Number(m[1])
  const t = now === undefined ? Date.now() : now
  if (issuedAt > t + 5 * 60 * 1000) return { error: 'invalid storagePath' } // issued in the future
  if (t - issuedAt > MAX_AGE_MINUTES * 60 * 1000) return { error: 'upload expired' }
  return { issuedAt }
}

async function main (params, deps) {
  const logger = Core.Logger('workflow-image-url', { level: params.LOG_LEVEL || 'info' })
  logger.debug(safeParams(params))

  const gate = checkPluginKey(params)
  if (gate) return errorResponse(401, gate, logger)
  const op = params.op === undefined ? 'read-url' : String(params.op)
  if (op !== 'read-url' && op !== 'delete') return errorResponse(400, 'invalid op (use "read-url" or "delete")', logger)
  const path = checkStoragePath(params.storagePath, deps && deps.now)
  if (path.error) return errorResponse(400, path.error, logger)
  const storagePath = String(params.storagePath)

  try {
    const files = (deps && deps.files) || await Files.init()
    const found = await files.list(storagePath)
    const info = found && found.length === 1 ? found[0] : null
    if (op === 'delete') {
      if (info) await files.delete(storagePath)
      logger.info(`workflow upload deleted: ${storagePath} (${info ? 'removed' : 'already gone'})`)
      return { statusCode: 200, body: { storagePath, deleted: !!info } }
    }
    if (!info) return errorResponse(404, 'upload not found', logger)
    const size = Number(info.contentLength || 0)
    if (!(size > 0) || size > MAX_BYTES) return errorResponse(400, 'upload is empty or too large', logger)
    const readUrl = await files.generatePresignURL(storagePath, { expiryInSeconds: READ_URL_SECONDS, permissions: 'r' })
    logger.info(`workflow read URL issued: ${storagePath} (${size} bytes, ${READ_URL_SECONDS} s)`)
    return {
      statusCode: 200,
      body: { readUrl, storagePath, expiresInSeconds: READ_URL_SECONDS, storageType: 'external', contentLength: size }
    }
  } catch (error) {
    logger.error(`workflow-image-url failed for ${storagePath}: ${error && error.message ? error.message : error}`)
    return errorResponse(500, op === 'delete' ? 'could not delete the upload' : 'could not create a read URL', logger)
  }
}

exports.main = main
exports.checkStoragePath = checkStoragePath
exports.READ_URL_SECONDS = READ_URL_SECONDS
exports.MAX_AGE_MINUTES = MAX_AGE_MINUTES
