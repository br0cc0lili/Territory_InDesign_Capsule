/*
* Poster Batch Capsule — usage limits in App Builder State (aio-lib-state).
*
* capsule-cfg                      JSON { enabled, perUserDaily, globalDaily } (admin-set; defaults in settings.js)
* capsule-q.u.<userKey>.<yyyymmdd> units used by one user today (UTC)
* capsule-q.g.<yyyymmdd>           units used by everyone today (UTC)
*
* Units are reserved BEFORE the paid call and refunded when the existing action rejects
* the request (4xx = nothing generated). State has no atomic increment: two calls landing in
* the same instant can overshoot a limit by one call — acceptable for a credit guard.
* State errors fail closed (no paid call).
*/
const TTL = 2 * 24 * 3600

const day = (now) => new Date(now).toISOString().slice(0, 10).replace(/-/g, '')
const userKeyName = (userKey, now) => `capsule-q.u.${userKey}.${day(now)}`
const globalKeyName = (now) => `capsule-q.g.${day(now)}`

async function readInt (state, key) {
  const r = await state.get(key)
  const n = r ? parseInt(r.value, 10) : 0
  return Number.isFinite(n) && n > 0 ? n : 0
}

const count = (v, d) => (Number.isInteger(v) && v >= 0 ? v : d)

/** Live config: State value merged over defaults. Throws if State is unreachable. */
async function readConfig (state, defaults) {
  const r = await state.get('capsule-cfg')
  let raw = {}
  if (r && r.value) { try { raw = JSON.parse(r.value) || {} } catch (e) { raw = {} } }
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    perUserDaily: count(raw.perUserDaily, defaults.perUserDaily),
    globalDaily: count(raw.globalDaily, defaults.globalDaily)
  }
}

async function usage (state, userKey, now) {
  return { user: await readInt(state, userKeyName(userKey, now)), global: await readInt(state, globalKeyName(now)) }
}

/** { ok:true } or { ok:false, status, error }. */
async function reserve (state, cfg, userKey, units, now) {
  const u = await usage(state, userKey, now)
  if (u.user + units > cfg.perUserDaily) {
    return { ok: false, status: 429, error: `Your daily limit is reached (${u.user} of ${cfg.perUserDaily} used today, this needs ${units}). It resets at 00:00 UTC.` }
  }
  if (u.global + units > cfg.globalDaily) {
    return { ok: false, status: 429, error: 'The team\'s daily limit is reached. It resets at 00:00 UTC.' }
  }
  await state.put(userKeyName(userKey, now), String(u.user + units), { ttl: TTL })
  await state.put(globalKeyName(now), String(u.global + units), { ttl: TTL })
  return { ok: true }
}

async function refund (state, userKey, units, now) {
  const u = await usage(state, userKey, now)
  await state.put(userKeyName(userKey, now), String(Math.max(0, u.user - units)), { ttl: TTL })
  await state.put(globalKeyName(now), String(Math.max(0, u.global - units)), { ttl: TTL })
}

module.exports = { readConfig, usage, reserve, refund, userKeyName, globalKeyName }
