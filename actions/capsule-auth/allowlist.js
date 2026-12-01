/*
* Poster Batch Capsule — administrator-controlled access list (App Builder State).
*
*   capsule-user.<sha256(user_id)>   JSON { userId, label, addedAt, addedBy, enabled }
*   capsule-audit.<ts>.<rand>        JSON { at, op, userKey (prefix), label, by }   (365 days)
*
* Default deny: a verified Adobe user without an entry has no access. The gateway reads the entry
* on EVERY request (no cache), so removing a user takes effect immediately. If State cannot be
* read the gateway refuses the request (fail closed). Only holders of the Runtime namespace
* credentials (.env) can change the list — there is no administrative web endpoint.
*
* The list proves "an administrator approved this Adobe account" — NOT current membership of the
* Territory organisation. Remove leavers explicitly (their enterprise Adobe ID normally stops
* signing in once the account is disabled, but personal Adobe IDs keep working).
*/
const crypto = require('crypto')

const USER_ID = /^[A-Za-z0-9]{8,64}@[A-Za-z0-9.]{2,64}$/
const keyOf = (userKey) => `capsule-user.${userKey}`
const userKeyOf = (userId) => crypto.createHash('sha256').update(String(userId)).digest('hex')
const YEAR = 365 * 24 * 3600

/** 'allowed' | 'denied' | 'unknown' (State unreadable or entry corrupt → caller fails closed). */
async function check (state, userKey) {
  if (!/^[0-9a-f]{64}$/.test(String(userKey))) return 'denied'
  let r
  try { r = await state.get(keyOf(userKey)) } catch (e) { return 'unknown' }
  if (!r || r.value === undefined || r.value === null || r.value === '') return 'denied'
  let rec
  try { rec = JSON.parse(r.value) } catch (e) { return 'unknown' }
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return 'unknown'
  return rec.enabled === true ? 'allowed' : 'denied'
}

async function audit (state, entry, now) {
  const at = now || Date.now()
  const key = `capsule-audit.${String(at).padStart(14, '0')}.${crypto.randomBytes(4).toString('hex')}`
  await state.put(key, JSON.stringify(Object.assign({ at: new Date(at).toISOString() }, entry)), { ttl: YEAR })
}

const cleanLabel = (s) => String(s || '').replace(/[^\p{L}\p{N} .,'()@_-]/gu, '').slice(0, 80)

async function add (state, userId, label, by, now) {
  if (!USER_ID.test(String(userId))) throw new Error('not an Adobe user id (expected e.g. 1A2B3C4D5E6F7A8B9C0D1E2F@AdobeID)')
  const userKey = userKeyOf(userId)
  const rec = { userId, label: cleanLabel(label), addedAt: new Date(now || Date.now()).toISOString(), addedBy: cleanLabel(by), enabled: true }
  await state.put(keyOf(userKey), JSON.stringify(rec), { ttl: YEAR })
  await audit(state, { op: 'add', userKey: userKey.slice(0, 12), label: rec.label, by: rec.addedBy }, now)
  return { userKey, rec }
}

async function remove (state, idOrKey, by, now) {
  const userKey = /^[0-9a-f]{64}$/.test(String(idOrKey)) ? String(idOrKey) : userKeyOf(idOrKey)
  const r = await state.get(keyOf(userKey)).catch(() => null)
  const label = r && r.value ? (() => { try { return JSON.parse(r.value).label } catch (e) { return '' } })() : ''
  const existed = await state.delete(keyOf(userKey))
  await audit(state, { op: 'remove', userKey: userKey.slice(0, 12), label, by: cleanLabel(by), existed: !!existed }, now)
  return { userKey, existed: !!existed }
}

async function list (state) {
  const out = []
  for await (const { keys } of state.list({ match: 'capsule-user.*' })) {
    for (const k of keys) {
      const r = await state.get(k)
      let rec = {}
      try { rec = JSON.parse(r && r.value) || {} } catch (e) { rec = { corrupt: true } }
      out.push({ userKey: k.slice('capsule-user.'.length), userId: rec.userId, label: rec.label, addedAt: rec.addedAt, addedBy: rec.addedBy, enabled: rec.enabled === true })
    }
  }
  return out.sort((a, b) => String(a.label).localeCompare(String(b.label)))
}

async function auditLog (state, limit = 50) {
  const keys = []
  for await (const { keys: ks } of state.list({ match: 'capsule-audit.*' })) keys.push(...ks)
  keys.sort().reverse()
  const out = []
  for (const k of keys.slice(0, limit)) {
    const r = await state.get(k)
    try { out.push(JSON.parse(r.value)) } catch (e) { out.push({ at: k, op: 'unreadable' }) }
  }
  return out
}

module.exports = { check, add, remove, list, auditLog, keyOf, userKeyOf, USER_ID }
