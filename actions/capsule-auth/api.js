/*
* Poster Batch Capsule — authenticated gateway (package territory-capsule, action `api`).
*
* app.config.yaml: web, require-adobe-auth: FALSE (replaced by imsverify.js — Adobe's validator needs
* read_organizations, which IMS refuses for our SPA client), include-ims-credentials: true, final: true
* (request params can no longer override the injected credential or __ims_env).
* Request (POST JSON): { action: "<op>" | "whoami", input: { ... } }
*   header: Authorization: Bearer <user token from the plugin's Adobe sign-in>
*
* Order: imsverify.js (signature against Adobe's published keys, as/type/our client_id/expiry,
* online IMS userinfo check: still valid + same subject) → access list (allowlist.js, default deny,
* fail closed) → kill switch (fail closed) → existing action code.
*
* The existing action gets a fresh params object: allowed input fields + constants from code + the
* injected credential + a one-time random value used as both PLUGIN_SHARED_KEY and x-plugin-key, so
* its unchanged key check passes without the shared key existing in this package. __ims_env is the
* constant settings.IMS_ENV. Nothing from the request can reach server configuration.
*/
const crypto = require('crypto')
const { Core, State } = require('@adobe/aio-sdk')
const settings = require('./settings')
const { verifyImsToken, bearer } = require('./imsverify')
const allowlist = require('./allowlist')
const { OPS } = require('./ops')

// Never accepted as input field names: platform / credential / config names.
const PLATFORM_OR_CONFIG = /^(__|[A-Z])/ // __ow_*, __ims_*, PLUGIN_SHARED_KEY, CAPSULE_* …
const CREDENTIAL_NAMES = /^(client_?id|client_?secret|org_?id|scopes)$/i // read by aio-lib-core-auth before __ims_oauth_s2s
const isProtected = (f) => PLATFORM_OR_CONFIG.test(f) || CREDENTIAL_NAMES.test(f)

const reply = (statusCode, body) => ({ statusCode, headers: { 'Cache-Control': 'no-store' }, body })
const statusOf = (res) => Number((res && (res.statusCode || (res.error && res.error.statusCode))) || 200)

// Every outcome leaves this action as a normal web response ({ statusCode, body }), never as
// { error } / a throw: Adobe I/O Runtime keeps activation records only for FAILED blocking calls,
// and a failed sequence record includes the validator step, which carries the request (and the
// user's Authorization header) to this action. Same HTTP status and body for the plugin.
function asWebResponse (res) {
  if (res && res.error && typeof res.error === 'object') {
    const e = res.error
    return { statusCode: Number(e.statusCode) || 500, headers: { ...(e.headers || {}), 'Cache-Control': 'no-store' }, body: e.body !== undefined ? e.body : { error: 'server error' } }
  }
  if (!res || typeof res !== 'object') return reply(500, { error: 'server error' })
  return res
}
const isText = (v) => typeof v === 'string' && v.length > 0

function credentialOk (c, orgId) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false
  return (c.org_id || c.orgId) === orgId && isText(c.client_id || c.clientId) && isText(c.client_secret || c.clientSecret)
}

function innerParams (op, input, credential, s) {
  const k = crypto.randomBytes(32).toString('hex')
  const p = { LOG_LEVEL: 'info', ...(op.config || {}) }
  for (const f of op.fields) {
    if (!isProtected(f) && Object.prototype.hasOwnProperty.call(input, f)) p[f] = input[f]
  }
  if (op.credential) { p.__ims_oauth_s2s = credential; p.__ims_env = s.IMS_ENV }
  p.PLUGIN_SHARED_KEY = k
  p.__ow_headers = { 'x-plugin-key': k }
  p.__ow_method = 'post'
  return p
}

// Kill switch: State key capsule-cfg = {"enabled": false} pauses everything.
// 'on'      key absent (never set) or {"enabled": true} / {} — read successfully
// 'off'     {"enabled": false}
// 'unknown' State unreachable or the value unreadable / not a boolean → FAIL CLOSED:
//           nothing that can start Workflow runs is allowed (api main).
async function killSwitch (state, logger) {
  try {
    if (!state) throw new Error('no state')
    const r = await state.get('capsule-cfg')
    if (!r || r.value === undefined || r.value === null || r.value === '') return 'on'
    const cfg = JSON.parse(r.value)
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('not an object')
    if (cfg.enabled === false) return 'off'
    if (cfg.enabled === true || cfg.enabled === undefined) return 'on'
    throw new Error('enabled is not a boolean')
  } catch (e) {
    logger.error('capsule-api: kill switch could not be verified — refusing anything that can start work')
    return 'unknown'
  }
}

async function main (params, deps = {}) {
  const logger = Core.Logger('capsule-api', { level: 'info' })
  const s = deps.settings || settings
  // 1. who: Adobe IMS token verified here (signature, claims, our client id, online IMS check)
  const who = await verifyImsToken(bearer(params), s, deps)
  if (who.status) return reply(who.status, { error: who.error })

  const name = String(params.action || '')
  const op = Object.prototype.hasOwnProperty.call(OPS, name) ? OPS[name] : null // no prototype names (constructor, __proto__)
  if (name !== 'whoami' && !op) return reply(400, { error: 'unknown action' })
  const input = params.input && typeof params.input === 'object' && !Array.isArray(params.input) ? params.input : {}

  // 2. may this verified Adobe account use the plugin? (administrator's access list, read every time)
  let state = deps.state || null
  if (!state) { try { state = await State.init() } catch (e) { state = null } }
  const access = state ? await allowlist.check(state, who.userKey) : 'unknown'
  if (access === 'unknown') {
    logger.error('capsule-api: access list unreadable — refusing')
    return reply(503, { error: 'The access list can\'t be checked right now — nothing was started. Try again in a few minutes.' })
  }
  if (access !== 'allowed') {
    logger.info(`capsule-api ${name} user=${who.userKey.slice(0, 8)} not on the access list`)
    return reply(403, { error: 'This Adobe account is not on the Poster Batch Capsule access list. Send your Capsule ID to your Territory admin.', notAllowed: true, userId: who.userId })
  }
  const sw = await killSwitch(state, logger)

  if (name === 'whoami') {
    // enabled: true / false / null (= could not be verified; new work is refused until it can)
    return reply(200, { signedIn: true, allowed: true, user: who.userKey.slice(0, 8), expiresAt: who.expiresAt, enabled: sw === 'on' ? true : sw === 'off' ? false : null, serverReady: credentialOk(params.__ims_oauth_s2s, s.ORG_ID) })
  }
  if (sw === 'off') return reply(503, { error: 'Poster Batch Capsule is paused by the administrator — nothing was started.' })
  if (sw !== 'on' && !op.readOnly) return reply(503, { error: 'The administrator\'s pause switch can\'t be checked right now — nothing was started. Try again in a few minutes.' })
  if (op.credential && !credentialOk(params.__ims_oauth_s2s, s.ORG_ID)) {
    logger.error('capsule-api: workspace credential missing or not of the Territory org')
    return reply(503, { error: 'Server credential unavailable — nothing was started.' })
  }

  let res
  try {
    res = await (deps.run ? deps.run(name) : op.run())(innerParams(op, input, params.__ims_oauth_s2s, s))
  } catch (e) {
    logger.error(`capsule-api ${name}: action failed`)
    res = reply(500, { error: 'server error' })
  }
  logger.info(`capsule-api ${name} user=${who.userKey.slice(0, 8)} status=${statusOf(res)}`)
  return asWebResponse(res)
}

// Last line of defence for the same reason: nothing escapes as a thrown error.
async function safeMain (params, deps) {
  try { return await main(params, deps) } catch (e) { return reply(500, { error: 'server error' }) }
}

module.exports = { main: safeMain, innerParams, credentialOk, isProtected, asWebResponse }
