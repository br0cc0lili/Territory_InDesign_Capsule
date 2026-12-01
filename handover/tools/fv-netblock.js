// Panel context: block ALL network requests (regression rounds must not call any backend) and record attempts.
globalThis.__fvBlocked = [];
if (!globalThis.__fvRealFetch) globalThis.__fvRealFetch = globalThis.fetch;
globalThis.fetch = async (u) => { globalThis.__fvBlocked.push(String(u).replace(/\?.*$/, "").replace(/^https:\/\/[^/]+/, "")); throw new Error("network blocked for the offline regression round"); };
return JSON.stringify({ blocked: true });
