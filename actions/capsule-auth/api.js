/*
* Poster Batch Capsule — authenticated gateway (package territory-capsule, action `api`).
*
* app.config.yaml: web, require-adobe-auth: true, include-ims-credentials: true.
* Request (POST JSON): { action: "<op>" | "whoami", input: { ... } }
*   headers: Authorization: Bearer <user token from the plugin's Adobe sign-in>,
*            x-gw-ims-org-id: <Territory org>
*
* Order: Adobe validator (token, org membership, product profiles) → identity.js (Territory org,
* our client_id, expiry) → kill switch → per-user / global limit reserved → existing action.
*
* Why the params are rebuilt: require-adobe-auth turns this action into a sequence, and
* `final: true` cannot protect default params there — any request field could override
* them. So this action reads NOTHING from its params except
*   - __ow_headers (set by the platform, checked by the validator) and
*   - __ims_oauth_s2s (the workspace credential). A caller can only replace it with another
*     credential of the Territory org (checked) — which they would already have to own.
* Workflow / node IDs, limits and the kill switch come from code and State. The existing action
* gets a fresh params object: allowed input fields + those constants + the credential + a
* one-time random value used as both PLUGIN_SHARED_KEY and x-plugin-key, so its unchanged
* key check passes without the shared key existing in this package.
*/
const crypto = require('crypto')
const { Core, State } = require('@adobe/aio-sdk')
const settings = require('./settings')
const { identify } = require('./identity')
const limits = require('./limits')
const { OPS } = require('./ops')

const PROTECTED = /^(__|[A-Z])/ // never accepted as an input field name

const reply = (statusCode, body) => ({ statusCode, headers: { 'Cache-Control': 'no-store' }, body })
const statusOf = (res) => Number((res && (res.statusCode || (res.error && res.error.statusCode))) || 200)

function credentialOk (c, orgId) {
  return !!(c && typeof c === 'object' && (c.org_id || c.orgId) === orgId && (c.client_id || c.clientId) && (c.client_secret || c.clientSecret))
}

function innerParams (op, input, credential) {
  const k = crypto.randomBytes(32).toString('hex')
  const p = { LOG_LEVEL: 'info', ...(op.config || {}) }
  for (const f of op.fields) {
    if (!PROTECTED.test(f) && Object.prototype.hasOwnProperty.call(input, f)) p[f] = input[f]
  }
  if (op.credential) p.__ims_oauth_s2s = credential
  p.PLUGIN_SHARED_KEY = k
  p.__ow_headers = { 'x-plugin-key': k }
  p.__ow_method = 'post'
  return p
}

async function main (params, deps = {}) {
  const logger = Core.Logger('capsule-api', { level: 'info' })
  const now = deps.now || Date.now()
  const who = identify(params, deps.settings || settings, now)
  if (who.status) return reply(who.status, { error: who.error })
  const s = deps.settings || settings

  const name = String(params.action || '')
  const op = OPS[name]
  if (name !== 'whoami' && !op) return reply(400, { error: 'unknown action' })
  const input = params.input && typeof params.input === 'object' && !Array.isArray(params.input) ? params.input : {}
  const units = op && op.units ? op.units(input) : 0
  if (!Number.isInteger(units) || units < 0 || units > s.MAX_UNITS_PER_CALL) return reply(400, { error: 'request too large' })

  let state, cfg
  try {
    state = deps.state || await State.init()
    cfg = await limits.readConfig(state, s.DEFAULT_LIMITS)
  } catch (e) {
    logger.error('capsule-api: usage store unavailable')
    return reply(503, { error: 'Usage limits are unavailable — nothing was started. Try again later.' })
  }

  if (name === 'whoami') {
    const u = await limits.usage(state, who.userKey, now).catch(() => null)
    return reply(200, {
      signedIn: true,
      user: who.userKey.slice(0, 8),
      expiresAt: who.expiresAt,
      enabled: cfg.enabled,
      usedToday: u ? u.user : null,
      perUserDaily: cfg.perUserDaily,
      serverReady: credentialOk(params.__ims_oauth_s2s, s.ORG_ID)
    })
  }
  if (!cfg.enabled) return reply(503, { error: 'Poster Batch Capsule is paused by the administrator — nothing was started.' })
  if (op.credential && !credentialOk(params.__ims_oauth_s2s, s.ORG_ID)) {
    logger.error('capsule-api: workspace credential missing or not of the Territory org')
    return reply(503, { error: 'Server credential unavailable — nothing was started.' })
  }

  if (units > 0) {
    let r
    try { r = await limits.reserve(state, cfg, who.userKey, units, now) } catch (e) {
      return reply(503, { error: 'Usage limits are unavailable — nothing was started. Try again later.' })
    }
    if (!r.ok) {
      logger.info(`capsule-api ${name} user=${who.userKey.slice(0, 8)} limit=${r.status}`)
      return reply(r.status, { error: r.error })
    }
  }

  let res
  try {
    res = await (deps.run ? deps.run(name) : op.run())(innerParams(op, input, params.__ims_oauth_s2s))
  } catch (e) {
    logger.error(`capsule-api ${name}: action failed`)
    res = { error: { statusCode: 500, body: { error: 'server error' } } }
  }
  const status = statusOf(res)
  if (units > 0 && status >= 400 && status < 500) {
    try { await limits.refund(state, who.userKey, units, now) } catch (e) { logger.warn('capsule-api: refund failed') }
  }
  logger.info(`capsule-api ${name} user=${who.userKey.slice(0, 8)} units=${units} status=${status}`)
  return res
}

module.exports = { main, innerParams, credentialOk }
