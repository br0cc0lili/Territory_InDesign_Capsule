#!/usr/bin/env node
/*
* Poster Batch Capsule — administrator pause switch (App Builder State key `capsule-cfg`).
*
*   node scripts/capsule-killswitch.js status   → enabled / paused / not set (= enabled)
*   node scripts/capsule-killswitch.js off      → pause: the gateway refuses all actions (503)
*   node scripts/capsule-killswitch.js on       → resume
*
* Uses the namespace credentials from this app's .env (AIO_runtime_namespace / AIO_runtime_auth),
* read into memory only — never printed. Same State store the deployed `territory-capsule/api`
* action reads. Run from the app folder (where .env is).
*/
const path = require('path')

const KEY = 'capsule-cfg'

async function main (argv) {
  const cmd = argv[2]
  if (!['status', 'on', 'off'].includes(cmd)) {
    console.log('usage: node scripts/capsule-killswitch.js status | on | off')
    return 2
  }
  require('dotenv').config({ path: path.join(process.cwd(), '.env'), quiet: true })
  // App Builder writes AIO_runtime_namespace / AIO_runtime_auth (upper case accepted too)
  const namespace = process.env.AIO_runtime_namespace || process.env.AIO_RUNTIME_NAMESPACE
  const auth = process.env.AIO_runtime_auth || process.env.AIO_RUNTIME_AUTH
  if (!namespace || !auth) {
    console.log('AIO_runtime_namespace / AIO_runtime_auth not found in .env (run from the app folder)')
    return 1
  }
  const { State } = require('@adobe/aio-sdk')
  const state = await State.init({ ow: { namespace, auth } })
  if (cmd === 'on' || cmd === 'off') {
    await state.put(KEY, JSON.stringify({ enabled: cmd === 'on' }), { ttl: 365 * 24 * 3600 })
  }
  const r = await state.get(KEY)
  let shown = 'not set (enabled)'
  if (r && r.value) {
    try { const v = JSON.parse(r.value); shown = v.enabled === false ? 'PAUSED' : v.enabled === true ? 'enabled' : 'UNREADABLE (the gateway refuses new work)' } catch (e) { shown = 'UNREADABLE (the gateway refuses new work)' }
  }
  console.log(`Poster Batch Capsule (${namespace}): ${shown}`)
  return 0
}

if (require.main === module) {
  main(process.argv).then((code) => process.exit(code), (e) => { console.log('failed: ' + String((e && e.message) || e).slice(0, 200)); process.exit(1) })
}

module.exports = { main, KEY }
