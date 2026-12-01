/*
* Poster Batch Capsule — Adobe sign-in callback + one-time code pickup
* (package territory-capsule, action `auth-callback`; web, no Adobe auth, no secrets).
*
* Binding a browser login to ONE plugin session — the plugin keeps three random values in
* memory only:  state (goes through the browser), pollSecret and code_verifier (never leave
* the plugin, except pollSecret to this action over HTTPS).
*
*  1. POST {action:"start", id, pollHash}   id = b64url(sha256(state)), pollHash = b64url(sha256(pollSecret))
*     → stores capsule-auth.<id> = {p: pollHash}, 10 min, only if new.
*  2. Browser → IMS → GET ?code&state (or ?error&state). Accepted only for a started attempt
*     that has no result yet (single use); stored for 5 min; the browser is redirected to a
*     clean URL so the code does not stay in the address bar. Pages load nothing external
*     and send no referrer.
*  3. POST {action:"poll", id, pollSecret} → { status: "confirm" } once Adobe has answered.
*  4. POST {action:"poll", id, pollSecret, confirm} → the code is handed out once and deleted,
*     only if `confirm` is the 6-digit confirmation code (below).
* The plugin then exchanges code + code_verifier at Adobe IMS itself. A code without the
* verifier (PKCE) is worthless, and the access token never passes through this action.
*
* Confirmation code (stops attacker-initiated sign-ins): anyone can start an attempt with our
* public client id and send a signed-in designer the Adobe link; the designer's code would then
* be released to the attacker's poller. So when Adobe redirects here, a random 6-digit code is
* created and shown ONLY in the browser that completed the login ("Enter this code in InDesign").
* The code is released only to a poller that holds the attempt's pollSecret AND sends that
* 6-digit code — i.e. the plugin instance into which the designer types it. A browser click
* alone releases nothing. Wrong codes: at most AUTH_CONFIRM_TRIES guesses per attempt (atomic
* State slots, so parallel guessing does not help), then the attempt is destroyed.
*/
const crypto = require('crypto')
const { Core, State } = require('@adobe/aio-sdk')
const settings = require('./settings')

const B64_32 = /^[A-Za-z0-9_-]{43}$/ // 32 bytes, base64url, no padding
const CODE = /^[\x21-\x7e]{1,4096}$/
const ERR = /^[a-z_]{1,64}$/
const SIX = /^[0-9]{6}$/

const b64sha = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url')
const keyOf = (id) => `capsule-auth.${id}`
const showKeyOf = (ref) => `capsule-auth-show.${ref}`
const tryKeyOf = (id, n) => `capsule-auth.${id}.t${n}`
const newConfirmCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0')

function json (statusCode, body) {
  return { statusCode, headers: { 'Cache-Control': 'no-store' }, body }
}

const PAGES = {
  ok: ['Signed in', 'You are signed in to Poster Batch Capsule. You can close this tab and return to InDesign.'],
  cancelled: ['Sign-in cancelled', 'Nothing was changed. Return to InDesign to try again.'],
  expired: ['Sign-in link expired', 'This sign-in link is no longer valid. Return to InDesign and click “Sign in with Adobe” again.'],
  used: ['Already used', 'This sign-in link was already used. Return to InDesign.']
}

// Page showing the confirmation code (6 digits only, server-generated — never request text).
function confirmPage (code) {
  const shown = `${code.slice(0, 3)}&#8202;${code.slice(3)}`
  const r = page('expired')
  r.body = r.body
    .replace(/<title>[^<]*<\/title>/, '<title>Enter this code in InDesign · Poster Batch Capsule</title>')
    .replace(/<main>[\s\S]*<\/main>/, '<main><h1>Enter this code in InDesign</h1>' +
      `<p style="font-size:40px;letter-spacing:6px;font-weight:600;margin:16px 0">${shown}</p>` +
      '<p>Type it into Poster Batch Capsule in InDesign to finish signing in. It expires in 5 minutes.</p>' +
      '<p style="margin-top:12px"><strong>Never share this code.</strong> If you did not just click “Sign in with Adobe” in InDesign, close this tab — someone else may have sent you this link.</p></main>')
  return r
}

function page (kind) {
  const [title, text] = Object.prototype.hasOwnProperty.call(PAGES, kind) ? PAGES[kind] : PAGES.expired
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Poster Batch Capsule</title>` +
    '<style>body{font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#f5f5f5;color:#222}' +
    'main{max-width:420px;padding:32px;background:#fff;border-radius:8px;box-shadow:0 1px 4px rgba(0,0,0,.12)}h1{font-size:20px;margin:0 0 8px}p{margin:0}' +
    '@media (prefers-color-scheme:dark){body{background:#1e1e1e;color:#eee}main{background:#2b2b2b}}</style></head>' +
    `<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`
  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff'
    },
    body: html
  }
}

const redirect = (kind, ref) => ({ statusCode: 303, headers: { Location: `auth-callback?result=${kind}${ref ? `&ref=${ref}` : ''}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })

async function load (state, id) {
  const r = await state.get(keyOf(id))
  if (!r || !r.value) return null
  try { return JSON.parse(r.value) } catch (e) { return null }
}

function sameHash (a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b))
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

async function main (params, deps = {}) {
  const logger = Core.Logger('capsule-auth-callback', { level: 'info' })
  const s = deps.settings || settings
  const method = String(params.__ow_method || 'get').toLowerCase()
  let state
  try { state = deps.state || await State.init() } catch (e) {
    return method === 'post' ? json(503, { error: 'sign-in service unavailable' }) : page('expired')
  }

  try {
    if (method === 'post') {
      const action = String(params.action || '')
      if (action === 'start') {
        if (!B64_32.test(String(params.id || '')) || !B64_32.test(String(params.pollHash || ''))) return json(400, { error: 'invalid request' })
        const ok = await state.put(keyOf(params.id), JSON.stringify({ p: params.pollHash }), { ttl: s.AUTH_ATTEMPT_TTL, ifNotExists: true })
        return ok ? json(201, { ok: true, expiresIn: s.AUTH_ATTEMPT_TTL }) : json(409, { error: 'attempt exists' })
      }
      if (action === 'poll') {
        if (!B64_32.test(String(params.id || '')) || !B64_32.test(String(params.pollSecret || ''))) return json(400, { error: 'invalid request' })
        const rec = await load(state, params.id)
        if (!rec) return json(404, { status: 'expired' })
        if (!sameHash(b64sha(params.pollSecret), rec.p)) return json(403, { error: 'not your sign-in' })
        if (rec.e) { await state.delete(keyOf(params.id)); return json(200, { status: 'error', error: rec.e }) }
        if (!rec.c) return json(200, { status: 'pending' })
        if (params.confirm === undefined) return json(200, { status: 'confirm', tries: s.AUTH_CONFIRM_TRIES })
        if (!SIX.test(String(params.confirm))) return json(400, { error: 'the confirmation code has 6 digits' })
        // claim one guess slot atomically (ifNotExists) — parallel guesses cannot exceed the limit
        let slot = -1
        for (let n = 0; n < s.AUTH_CONFIRM_TRIES && slot < 0; n++) {
          if (await state.put(tryKeyOf(params.id, n), '1', { ttl: s.AUTH_CODE_TTL, ifNotExists: true })) slot = n
        }
        const destroy = async () => { await state.delete(keyOf(params.id)); if (rec.r) await state.delete(showKeyOf(rec.r)) }
        if (slot < 0) { await destroy(); return json(403, { status: 'locked', error: 'too many wrong codes — sign in again' }) }
        if (rec.k && sameHash(b64sha(String(params.confirm)), rec.k)) {
          await destroy()
          logger.info('sign-in callback: code released after confirmation')
          return json(200, { status: 'done', code: rec.c })
        }
        const left = s.AUTH_CONFIRM_TRIES - 1 - slot
        if (left <= 0) { await destroy(); return json(403, { status: 'locked', error: 'too many wrong codes — sign in again' }) }
        return json(403, { status: 'wrong-code', error: 'wrong confirmation code', tries: left })
      }
      return json(400, { error: 'invalid request' })
    }

    // GET: the browser, either redirected here by Adobe IMS or after our own redirect
    if (params.result === 'confirm') {
      const ref = String(params.ref || '')
      if (!B64_32.test(ref)) return page('expired')
      const r = await state.get(showKeyOf(ref))
      return r && SIX.test(String(r.value)) ? confirmPage(String(r.value)) : page('expired')
    }
    if (params.result) return page(String(params.result))
    const st = String(params.state || '')
    if (!st || st.length > 128) return page('expired')
    const id = b64sha(st)
    const rec = await load(state, id)
    if (!rec) return redirect('expired')
    if (rec.c || rec.e) return redirect('used')
    let confirmCode = null
    if (params.code !== undefined) {
      if (!CODE.test(String(params.code))) return redirect('expired')
      rec.c = String(params.code)
      confirmCode = (deps.newConfirmCode || newConfirmCode)()
      rec.k = b64sha(confirmCode)
      rec.r = crypto.randomBytes(32).toString('base64url')
    } else {
      rec.e = ERR.test(String(params.error || '')) ? String(params.error) : 'sign_in_failed'
    }
    const saved = await state.put(keyOf(id), JSON.stringify(rec), { ttl: s.AUTH_CODE_TTL, ifExists: true })
    if (!saved) return redirect('expired')
    logger.info(`sign-in callback: ${rec.c ? 'code received, waiting for confirmation' : 'error ' + rec.e}`)
    if (!rec.c) return redirect('cancelled')
    await state.put(showKeyOf(rec.r), confirmCode, { ttl: s.AUTH_CODE_TTL })
    return redirect('confirm', rec.r)
  } catch (e) {
    logger.error('sign-in callback: storage error')
    return method === 'post' ? json(503, { error: 'sign-in service unavailable' }) : page('expired')
  }
}

// Never fails as an activation (failed blocking calls are recorded by Runtime — see api.js).
async function safeMain (params, deps) {
  try { return await main(params, deps) } catch (e) { return json(503, { error: 'sign-in service unavailable' }) }
}

module.exports = { main: safeMain, page }
