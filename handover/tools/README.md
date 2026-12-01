# Operational tools (copied from the non-versioned `Territory_Dev_Tools/`)

None of these files contains a secret. Scripts that need credentials read `.env` (backend checkout) or the aio CLI login into
memory and never print values. Run backend-related scripts **from the backend checkout** (they use its `.env` via the aio CLI).

| File | Use |
|---|---|
| `runtime-baseline.js` | Read-only Runtime fingerprint: `node <path>/runtime-baseline.js out.json [before.json]` — names, versions, hashes of code/parameters/annotations, parameter **names** only; with a second file prints every difference. Run before and after every deploy |
| `runtime-baseline-2026-12-01.json` | Reference fingerprint at handover (22 entities, 3 packages, no package parameters) |
| `postdeploy_checks.py` | Non-paid live checks of `territory-capsule` (callback pages, rejections, forged headers): `python3 -I postdeploy_checks.py <ORG_ID>`. Update the URLs if the namespace changes. Uses the aio CLI token in memory |
| `callback_security_check.js` | Offline replay of the sign-in relay attacks (binding, replay, expiry, substitution, attacker-initiated login, guessing) against `actions/capsule-auth/callback.js`: run from the backend checkout |
| `aio_token_test.py` | Read-only check whether a user token passes `require-adobe-auth` on the sample `generate-asset` action |
| `udt.js`, `cdp.js` | Drive UXP Developer Tools from Node: `node udt.js load <manifest.json>` / `unload`; `node cdp.js -e "<js>"` evaluates in the loaded panel. Needs `all/node_modules` with `@adobe/uxp-devtools-core@2.3.0` and `ws@7.5.5` next to the scripts, and the UXP Developer Tools app running (service port 14001) |
| `fv-netblock.js`, `fv-netrestore.js` | Block / restore all network calls inside a loaded panel during offline host tests (run via `cdp.js` after the panel has initialised) |
| `release-a-ccx.sha256`, `release-a-expected-files.sha256` | Release A verification (RELEASE_CHECKLIST.md) |
| `coexistence-baselines/` | Checksums of the Original install/storage and TEST plugin/storage on the owner's Mac (proof they were never modified) |
| `branch_audit.py` | Read-only branch audit of a mirror clone: `git clone --mirror <repo> a.git && python3 -I branch_audit.py a.git` → per branch: tip, commits not on any other branch ("uniq"), branches containing it. Use before deleting any branch (BRANCHES.md §5) |
| `../deploy-records/runtime-baseline-2026-12-01-final.json` | Fingerprint after the final handover deploy (`__secured_api` 0.0.2, `auth-callback` 0.0.2, 19 existing actions unchanged) — compare with this one from now on |
