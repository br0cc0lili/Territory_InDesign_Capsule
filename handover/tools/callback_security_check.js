// Offline security analysis of territory-capsule/auth-callback (the real callback.js, fake State).
// Run from ~/territory-app-auth:  node <this file>
const path = require("path"), crypto = require("crypto");
const callback = require(path.join(process.cwd(), "actions/capsule-auth/callback.js"));
const settings = require(path.join(process.cwd(), "actions/capsule-auth/settings.js"));
const store = new Map();
const state = {
  async get(k) { const e = store.get(k); if (!e) return undefined; if (Date.now() > e.exp) { store.delete(k); return undefined; } return { value: e.v }; },
  // check + write in one step, like aio-lib-state's server-side conditional put (409 on conflict)
  async put(k, v, o = {}) { const e = store.get(k); const has = !!(e && Date.now() <= e.exp); if (o.ifNotExists && has) return null; if (o.ifExists && !has) return null; store.set(k, { v, exp: Date.now() + (o.ttl || 60) * 1000 }); return k; },
  async delete(k) { return store.delete(k) ? k : null; },
};
const cb = (p) => callback.main(p, { state, settings });
const rnd = () => crypto.randomBytes(32).toString("base64url");
const sha = (s) => crypto.createHash("sha256").update(s).digest("base64url");
const out = (ok, m) => console.log((ok ? "SAFE   " : "EXPOSED") + "  " + m);
// the 6-digit code the browser page shows (only the browser that completed the login sees it)
const shown = async (redir) => { if (!redir.headers || !/result=confirm/.test(redir.headers.Location || "")) return null; const ref = new URL(redir.headers.Location, "https://x/").searchParams.get("ref"); const pg = await cb({ __ow_method: "get", result: "confirm", ref }); const m = /font-weight:600[^>]*>(\d{3})&#8202;(\d{3})</.exec(pg.body); return m ? m[1] + m[2] : null; };
const pickup = async (who, k) => { let r = await cb({ __ow_method: "post", action: "poll", id: sha(who.st), pollSecret: who.sec }); if (r.body && r.body.status === "confirm" && k) r = await cb({ __ow_method: "post", action: "poll", id: sha(who.st), pollSecret: who.sec, confirm: k }); return r; };
(async () => {
  // legitimate plugin P starts; the victim's browser returns with P's state
  const P = { st: rnd(), sec: rnd() };
  await cb({ __ow_method: "post", action: "start", id: sha(P.st), pollHash: sha(P.sec) });
  // 1 session binding: someone who knows only the id (e.g. from logs) cannot collect
  const kP = await shown(await cb({ __ow_method: "get", code: "VICTIM_CODE_1", state: P.st }));
  const steal = await cb({ __ow_method: "post", action: "poll", id: sha(P.st), pollSecret: rnd() });
  out(steal.statusCode === 403, "binding: poll without the plugin's pollSecret is refused (" + steal.statusCode + ")");
  // 2 replay
  const first = await pickup(P, kP);
  const again = await pickup(P, kP);
  const reGet = await cb({ __ow_method: "get", code: "OTHER", state: P.st });
  out(first.body.code === "VICTIM_CODE_1" && again.statusCode === 404 && /expired|used/.test(reGet.headers.Location), "replay: code handed out once; second poll 404; later redirect not stored");
  // 3 expiry
  const E = { st: rnd(), sec: rnd() };
  await cb({ __ow_method: "post", action: "start", id: sha(E.st), pollHash: sha(E.sec) });
  await cb({ __ow_method: "get", code: "C", state: E.st });
  store.get("capsule-auth." + sha(E.st)).exp = Date.now() - 1; // simulate the 5-min code TTL passing
  const late = await cb({ __ow_method: "post", action: "poll", id: sha(E.st), pollSecret: E.sec });
  out(late.statusCode === 404, `expiry: a code not collected within ${settings.AUTH_CODE_TTL}s is gone (${late.statusCode}); attempts expire after ${settings.AUTH_ATTEMPT_TTL}s`);
  // 4 account substitution: attacker tries to push HIS code into the victim's waiting plugin
  const V = { st: rnd(), sec: rnd() };
  await cb({ __ow_method: "post", action: "start", id: sha(V.st), pollHash: sha(V.sec) });
  const inj = await cb({ __ow_method: "get", code: "ATTACKER_CODE", state: rnd() }); // attacker does not know V.st
  const hijackStart = await cb({ __ow_method: "post", action: "start", id: sha(V.st), pollHash: sha(rnd()) });
  out(/expired/.test(inj.headers.Location) && hijackStart.statusCode === 409, "substitution: without the victim's state nothing is stored; an attempt cannot be re-registered");
  // 5 attacker-initiated login (phishing): attacker registers HIS attempt, the victim opens the link
  const A = { st: rnd(), sec: rnd() };
  await cb({ __ow_method: "post", action: "start", id: sha(A.st), pollHash: sha(A.sec) });   // anyone may call start
  await cb({ __ow_method: "get", code: "VICTIM_CODE_2", state: A.st });                       // victim's browser, already signed in to Adobe
  const got = await cb({ __ow_method: "post", action: "poll", id: sha(A.st), pollSecret: A.sec });
  const leaked = !!(got.body && got.body.code);
  out(!leaked, "attacker-initiated login: plain pickup by the attacker → " + (leaked ? "victim's code DELIVERED" : `'${got.body && got.body.status}' — no code without the browser-only confirmation code`));
  const guesses = await Promise.all(Array.from({ length: 30 }, (_, i) => cb({ __ow_method: "post", action: "poll", id: sha(A.st), pollSecret: A.sec, confirm: String(i).padStart(6, "0") })));
  const evaluated = guesses.filter((r) => r.body && (r.body.status === "wrong-code" || r.body.status === "done")).length;
  out(!guesses.some((r) => r.body && r.body.code) && evaluated <= settings.AUTH_CONFIRM_TRIES, `attacker guessing: 30 parallel guesses → ${evaluated} evaluated (limit ${settings.AUTH_CONFIRM_TRIES}), no code released, attempt destroyed`);
})();
