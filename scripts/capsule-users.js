#!/usr/bin/env node
/*
* Poster Batch Capsule — administrator access list (App Builder State, see actions/capsule-auth/allowlist.js).
*
*   node scripts/capsule-users.js list
*   node scripts/capsule-users.js add <AdobeUserId> --label "Jane Designer" [--by "Admin name"]
*   node scripts/capsule-users.js remove <AdobeUserId | 64-hex key>
*   node scripts/capsule-users.js check <AdobeUserId>
*   node scripts/capsule-users.js audit [count]
*
* The Adobe user id is what the plugin shows a signed-in user who is not on the list ("Capsule ID",
* e.g. 1A2B3C4D5E6F7A8B9C0D1E2F@AdobeID). It is an identifier, not a secret — but never add a user
* based on an e-mail address or a screenshot from an unknown sender: confirm with the person.
* Changes take effect on the next request (no redeploy). Requires this app's .env (namespace
* credentials) — whoever can run this can change access; nobody else can.
*/
const path = require('path')
const os = require('os')
const allowlist = require('../actions/capsule-auth/allowlist')

function arg (argv, name) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }

async function run (argv, state, print) {
  const [cmd, target] = argv
  const by = arg(argv, '--by') || (() => { try { return os.userInfo().username } catch (e) { return 'admin' } })()
  switch (cmd) {
    case 'list': {
      const rows = await allowlist.list(state)
      print(`${rows.length} user(s) on the access list`)
      for (const r of rows) print(`  ${r.enabled ? 'allowed' : 'DISABLED'}  ${r.label || '(no label)'}  ${r.userId || ''}  key ${r.userKey.slice(0, 12)}…  added ${r.addedAt || '?'} by ${r.addedBy || '?'}`)
      return 0
    }
    case 'add': {
      if (!target) { print('usage: add <AdobeUserId> --label "Name"'); return 2 }
      const label = arg(argv, '--label')
      if (!label) { print('add needs --label "Name" (who this Adobe account belongs to)'); return 2 }
      const { userKey, rec } = await allowlist.add(state, target, label, by)
      print(`added: ${rec.label} (${target}) key ${userKey.slice(0, 12)}… — effective immediately`)
      return 0
    }
    case 'remove': {
      if (!target) { print('usage: remove <AdobeUserId | key>'); return 2 }
      const r = await allowlist.remove(state, target, by)
      print(r.existed ? `removed key ${r.userKey.slice(0, 12)}… — access ends with the next request` : `not on the list (key ${r.userKey.slice(0, 12)}…) — nothing removed`)
      return 0
    }
    case 'check': {
      if (!target) { print('usage: check <AdobeUserId>'); return 2 }
      print(`${target}: ${await allowlist.check(state, allowlist.userKeyOf(target))}`)
      return 0
    }
    case 'audit': {
      const n = Math.min(500, Math.max(1, Number(target) || 50))
      for (const e of await allowlist.auditLog(state, n)) print(`  ${e.at}  ${e.op}  ${e.label || ''}  key ${e.userKey}…  by ${e.by || '?'}`)
      return 0
    }
    default:
      print('usage: capsule-users.js list | add <AdobeUserId> --label "Name" | remove <id|key> | check <id> | audit [n]')
      return 2
  }
}

async function main () {
  require('dotenv').config({ path: path.join(process.cwd(), '.env'), quiet: true })
  const namespace = process.env.AIO_runtime_namespace || process.env.AIO_RUNTIME_NAMESPACE
  const auth = process.env.AIO_runtime_auth || process.env.AIO_RUNTIME_AUTH
  const argv = process.argv.slice(2)
  if (!argv[0] || !['list', 'add', 'remove', 'check', 'audit'].includes(argv[0])) return run(argv, null, console.log)
  if (!namespace || !auth) { console.log('AIO_runtime_namespace / AIO_runtime_auth not found in .env (run from the app folder)'); return 1 }
  const { State } = require('@adobe/aio-sdk')
  const state = await State.init({ ow: { namespace, auth } })
  return run(argv, state, console.log)
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { console.log('failed: ' + String((e && e.message) || e).slice(0, 200)); process.exit(1) })
}

module.exports = { run }
