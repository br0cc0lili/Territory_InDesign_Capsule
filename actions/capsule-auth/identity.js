/*
* Poster Batch Capsule — who is calling (after Adobe's require-adobe-auth validator).
*
* The validator in front of the `api` action has already checked the token's signature and
* validity, the user's membership of the org named in x-gw-ims-org-id and the workspace's
* product profiles. Here we only add checks it does not do:
*   - the org must be the Territory org (not any org the user happens to belong to),
*   - the token must be a user access token issued to OUR sign-in credential (not a token
*     from another Adobe app or the aio CLI), and not expired,
* and derive a stable, non-reversible user key (for the activity log). No user list.
* The token itself is never logged, stored or returned.
*/
const crypto = require('crypto')

function claimsOf (token) {
  const part = String(token || '').split('.')[1]
  if (!part) return null
  try { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) } catch (e) { return null }
}

function header (params, name) {
  const h = params.__ow_headers || {}
  const v = h[name]
  return typeof v === 'string' ? v : ''
}

/** { userKey } or { status, error } (error texts are safe to show). */
function identify (params, settings, now = Date.now()) {
  if (!settings.SPA_CLIENT_ID) return { status: 503, error: 'Adobe sign-in is not configured on the server yet' }
  const m = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header(params, 'authorization'))
  if (!m) return { status: 401, error: 'Sign in with Adobe' }
  if (header(params, 'x-gw-ims-org-id') !== settings.ORG_ID) return { status: 403, error: 'Wrong Adobe organisation' }
  const c = claimsOf(m[1])
  if (!c) return { status: 401, error: 'Sign in with Adobe' }
  if (c.type !== 'access_token' || c.client_id !== settings.SPA_CLIENT_ID) {
    return { status: 403, error: 'This Adobe token was not issued to Poster Batch Capsule' }
  }
  const created = Number(c.created_at); const life = Number(c.expires_in)
  if (!(created > 0 && life > 0) || created + life <= now) return { status: 401, error: 'Adobe sign-in expired — sign in again' }
  const userId = typeof c.user_id === 'string' ? c.user_id : ''
  if (!userId) return { status: 401, error: 'Sign in with Adobe' }
  return { userKey: crypto.createHash('sha256').update(userId).digest('hex').slice(0, 32), expiresAt: created + life }
}

module.exports = { identify, claimsOf }
