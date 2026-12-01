// Panel context: restore network access; report blocked attempts.
if (globalThis.__fvRealFetch) { globalThis.fetch = globalThis.__fvRealFetch; delete globalThis.__fvRealFetch; }
return JSON.stringify({ restored: true, blockedAttempts: globalThis.__fvBlocked || [] });
