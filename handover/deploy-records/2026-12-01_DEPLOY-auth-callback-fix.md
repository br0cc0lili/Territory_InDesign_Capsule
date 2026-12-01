# 2026-12-01 — Stage: territory-capsule/auth-callback security fix (approved, scoped)
- Source: backend `auth/capsule-gateway` @ 5a55513 (callback.js: browser-only 6-digit confirmation code, 3 atomic tries;
  never ends as a failed activation). Command: `aio app deploy --action territory-capsule/auth-callback`.
- Pre-check: CLI filter simulation → only `territory-capsule/auth-callback`; packages re-saved by name (0 params).
- Result: auth-callback 0.0.1 → 0.0.2; `api` and `__secured_api` unchanged (0.0.1, same params/annotations); the 19
  territory-app / extension actions identical; log forwarding unchanged; kill switch PAUSED throughout.
- Live non-paid checks (synthetic values): 12/12 — confirmation page, no code without confirmation, wrong-code count,
  single release, replay 404, attacker pickup/guessing blocked. Gateway regression 10/10. Activation records: 0 tokens.
- Rollback: `aio app deploy --action territory-capsule/auth-callback` from 02670ac (re-opens the weakness — not advised).
