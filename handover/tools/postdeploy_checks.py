#!/usr/bin/env python3
"""Non-paid post-deployment checks for territory-capsule (no Workflow, no Firefly).
The aio CLI token is read into memory only; it is never printed or stored."""
import base64, hashlib, json, os, secrets, subprocess, sys, urllib.request, urllib.error

BASE = "https://44531-territoryautomation-stage.adobeio-static.net/api/v1/web/territory-capsule"  # callback = registered redirect host
API = "https://44531-territoryautomation-stage.adobeioruntime.net/api/v1/web/territory-capsule/api"  # direct host: the CDN turns 403 into an HTML 503
ORG = sys.argv[1]
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k): return None
opener = urllib.request.build_opener(NoRedirect)

def req(method, url, body=None, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    h = {"Content-Type": "application/json"} if body is not None else {}
    h.update(headers or {})
    r = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with opener.open(r, timeout=60) as res: return res.status, dict(res.headers), res.read(2000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read(2000).decode("utf-8", "replace")

def short(t, n=110): return " ".join(t.split())[:n]
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
sha = lambda s: b64(hashlib.sha256(s.encode()).digest())
results = []
def check(name, ok, detail=""):
    results.append(ok); print(("PASS " if ok else "FAIL ") + name + (("  — " + detail) if detail else ""))

# ---- auth-callback (public) ----
s, h, b = req("GET", BASE + "/auth-callback?result=ok")
check("callback result page 200 + no-store + no-referrer + CSP", s == 200 and "return to InDesign" in b and h.get("Cache-Control") == "no-store" and h.get("Referrer-Policy") == "no-referrer" and "default-src 'none'" in h.get("Content-Security-Policy", ""), f"HTTP {s}")
s, h, b = req("GET", BASE + "/auth-callback?result=constructor")
check("prototype name → generic 'expired' page", s == 200 and "expired" in b.lower(), f"HTTP {s}")
s, h, b = req("GET", BASE + "/auth-callback?code=abc&state=" + b64(secrets.token_bytes(32)))
check("redirect for an unknown attempt → 303 to the expired page, nothing stored", s == 303 and h.get("Location", "").endswith("result=expired"), f"HTTP {s} {h.get('Location','')}")
s, h, b = req("POST", BASE + "/auth-callback", {"action": "start", "id": "short", "pollHash": "x"})
check("invalid start → 400", s == 400, f"HTTP {s} {short(b)}")
state, secret = b64(secrets.token_bytes(32)), b64(secrets.token_bytes(32))
s1, _, b1 = req("POST", BASE + "/auth-callback", {"action": "start", "id": sha(state), "pollHash": sha(secret)})
s2, _, b2 = req("POST", BASE + "/auth-callback", {"action": "start", "id": sha(state), "pollHash": sha(b64(secrets.token_bytes(32)))})
s3, _, b3 = req("POST", BASE + "/auth-callback", {"action": "poll", "id": sha(state), "pollSecret": secret})
s4, _, b4 = req("POST", BASE + "/auth-callback", {"action": "poll", "id": sha(state), "pollSecret": b64(secrets.token_bytes(32))})
check("start 201 → second start 409 → poll pending → wrong pollSecret refused (403; the CDN shows it as 503)", s1 == 201 and s2 == 409 and s3 == 200 and s4 in (403, 503) and '"pending"' in b3, f"{s1},{s2},{s3}:{short(b3,40)},{s4}")

# ---- api (Adobe auth) ----
raw = subprocess.run(["aio", "config", "get", "ims.contexts.cli.access_token", "--json"], capture_output=True, text=True).stdout.strip()
tok = (json.loads(raw) or {}).get("token") if raw and raw != "null" else None
s, _, b = req("POST", API, {"action": "whoami"})
check("no token → rejected by Adobe's validator (401)", s == 401, f"HTTP {s} {short(b)}")
s, _, b = req("POST", API, {"action": "whoami", "__ow_headers": {"authorization": "Bearer forged", "x-gw-ims-org-id": ORG}})
check("forged __ow_headers in the body → refused (400 per OpenWhisk) or 401", s in (400, 401), f"HTTP {s} {short(b)}")
if tok:
    s, _, b = req("POST", API, {"action": "whoami"}, {"Authorization": "Bearer " + tok, "x-gw-ims-org-id": "00000000000000000000000@AdobeOrg"})
    check("valid Adobe token, wrong org → rejected (401/403)", s in (401, 403), f"HTTP {s} {short(b)}")
    s, _, b = req("POST", API, {"action": "whoami", "__ims_env": "stage", "__ims_oauth_s2s": {"client_id": "x", "client_secret": "y", "org_id": ORG}}, {"Authorization": "Bearer " + tok, "x-gw-ims-org-id": ORG})
    check("valid Adobe token of ANOTHER app (aio CLI), Territory org → passes Adobe's validator, refused by our client check (403)", s == 403 and "not issued to Poster Batch Capsule" in b, f"HTTP {s} {short(b)}")
    s, _, b = req("POST", API, {"action": "capsule-detect", "input": {"storagePaths": ["x"]}}, {"Authorization": "Bearer " + tok, "x-gw-ims-org-id": ORG})
    check("paid action with the CLI token → refused before anything runs (403)", s == 403, f"HTTP {s} {short(b)}")
else:
    print("SKIP token checks — no valid aio CLI login")
tok = None
print(f"{sum(results)}/{len(results)} passed")
