/*
* Poster Batch Capsule — server-side verification of an Adobe IMS user access token
* (replaces Adobe's require-adobe-auth validator, which needs the read_organizations scope that
* IMS refuses for our Single-Page App client).
*
* A request is accepted only if ALL of these hold — nothing taken from the client is trusted:
*   1. Signature: RS256, key id of the IMS access-token key family (ims_na1-key-at-N), public key
*      from Adobe's published JWKS (fixed URL = IMS jwks_uri; header fields such as x5u/jku are
*      never followed).
*   2. Claims (from the verified token): as = ims-na1, type = access_token, client_id = OUR SPA
*      client (audience), created_at not in the future, created_at + expires_in in the future,
*      lifetime sane, scope contains openid, user_id well-formed.
*   3. Online check at Adobe (documented userinfo endpoint): the token is still accepted by IMS
*      (expired / revoked → refused) and its subject equals the verified user_id. Cached per
*      token for USERINFO_CACHE_S; IMS unreachable → fail closed (503).
* Result: a stable, verified Adobe user id (user_id = userinfo sub) + its sha256 key.
*/
const crypto = require('crypto')

const cache = { jwks: null, jwksAt: 0, lastRefetch: 0, tokens: new Map() }
const MAX_CACHED_TOKENS = 500

const sha256hex = (s) => crypto.createHash('sha256').update(String(s)).digest('hex')
const USER_ID = /^[A-Za-z0-9]{8,64}@[A-Za-z0-9.]{2,64}$/

function part (p) {
  if (!p || !/^[A-Za-z0-9_-]+$/.test(p)) return null
  try { const v = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); return v && typeof v === 'object' ? v : null } catch (e) { return null }
}

async function loadJwks (s, f, now, force) {
  const fresh = cache.jwks && now - cache.jwksAt < s.JWKS_TTL_S * 1000
  if (fresh && !force) return cache.jwks
  if (force && now - cache.lastRefetch < s.JWKS_REFETCH_MIN_S * 1000 && cache.jwks) return cache.jwks
  cache.lastRefetch = now
  const r = await f(s.IMS_JWKS_URL, { headers: { Accept: 'application/json' } })
  if (!r.ok) throw new Error('jwks HTTP ' + r.status)
  const j = await r.json()
  if (!j || !Array.isArray(j.keys)) throw new Error('jwks malformed')
  cache.jwks = j.keys; cache.jwksAt = now
  return cache.jwks
}

const deny = (status, error) => ({ status, error })

/** { userId, userKey, expiresAt } or { status, error } (texts are safe to show). */
async function verifyImsToken (token, s, deps = {}) {
  const f = deps.fetch || fetch
  const now = deps.now || Date.now()
  if (!s.SPA_CLIENT_ID) return deny(503, 'Adobe sign-in is not configured on the server yet')
  const t = String(token || '')
  if (t.length > 8192) return deny(401, 'Sign in with Adobe')
  const [h, p, sig] = t.split('.')
  const header = part(h); const claims = part(p)
  if (!header || !claims || !sig || !/^[A-Za-z0-9_-]+$/.test(sig) || t.split('.').length !== 3) return deny(401, 'Sign in with Adobe')

  // 1. signature (only RS256, only the access-token key family, only keys from the fixed JWKS URL)
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !s.ACCESS_TOKEN_KID.test(header.kid)) return deny(401, 'Sign in with Adobe')
  let keys
  try { keys = await loadJwks(s, f, now, false) } catch (e) { return deny(503, 'Adobe sign-in check unavailable — try again later') }
  let jwk = keys.find((k) => k && k.kid === header.kid)
  if (!jwk) {
    try { keys = await loadJwks(s, f, now, true) } catch (e) { return deny(503, 'Adobe sign-in check unavailable — try again later') }
    jwk = keys.find((k) => k && k.kid === header.kid)
  }
  if (!jwk || jwk.kty !== 'RSA' || (jwk.alg && jwk.alg !== 'RS256')) return deny(401, 'Sign in with Adobe')
  let ok = false
  try { ok = crypto.verify('RSA-SHA256', Buffer.from(h + '.' + p), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(sig, 'base64url')) } catch (e) { ok = false }
  if (!ok) return deny(401, 'Sign in with Adobe')

  // 2. claims of the verified token
  if (claims.as !== s.IMS_AS || claims.type !== 'access_token') return deny(401, 'Sign in with Adobe')
  if (claims.client_id !== s.SPA_CLIENT_ID) return deny(403, 'This Adobe token was not issued to Poster Batch Capsule')
  const created = Number(claims.created_at); const life = Number(claims.expires_in)
  if (!(created > 0 && life > 0) || life > s.MAX_TOKEN_LIFETIME_S * 1000) return deny(401, 'Sign in with Adobe')
  if (created > now + s.CLOCK_SKEW_S * 1000) return deny(401, 'Sign in with Adobe')
  if (created + life <= now) return deny(401, 'Adobe sign-in expired — sign in again')
  const scopes = String(claims.scope || '').split(/[ ,]+/)
  if (!scopes.includes('openid')) return deny(401, 'Sign in with Adobe')
  const userId = typeof claims.user_id === 'string' ? claims.user_id : ''
  if (!USER_ID.test(userId)) return deny(401, 'Sign in with Adobe')

  // 3. online check at Adobe (expiry / revocation / subject), cached per token
  const tk = sha256hex(t)
  const hit = cache.tokens.get(tk)
  if (!(hit && hit.until > now && hit.userId === userId)) {
    let r
    try {
      r = await f(`${s.IMS_HOST}/ims/userinfo/v2?client_id=${encodeURIComponent(s.SPA_CLIENT_ID)}`, { headers: { Authorization: 'Bearer ' + t } })
    } catch (e) { return deny(503, 'Adobe sign-in check unavailable — try again later') }
    if (r.status === 401 || r.status === 403) { cache.tokens.delete(tk); return deny(401, 'Adobe sign-in expired or was revoked — sign in again') }
    if (!r.ok) return deny(503, 'Adobe sign-in check unavailable — try again later')
    let u = null
    try { u = await r.json() } catch (e) { u = null }
    if (!u || u.sub !== userId) return deny(401, 'Sign in with Adobe')
    if (cache.tokens.size >= MAX_CACHED_TOKENS) cache.tokens.delete(cache.tokens.keys().next().value)
    cache.tokens.set(tk, { userId, until: Math.min(now + s.USERINFO_CACHE_S * 1000, created + life) })
  }
  return { userId, userKey: sha256hex(userId), expiresAt: created + life }
}

function bearer (params) {
  const h = (params && params.__ow_headers) || {}
  const m = /^Bearer ([A-Za-z0-9._-]+)$/.exec(typeof h.authorization === 'string' ? h.authorization : '')
  return m ? m[1] : ''
}

module.exports = { verifyImsToken, bearer, sha256hex, USER_ID, _cache: cache }
