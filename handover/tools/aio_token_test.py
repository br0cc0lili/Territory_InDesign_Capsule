#!/usr/bin/env python3
"""Feasibility test: does an `aio login` user token pass App Builder's require-adobe-auth?

Calls ONLY the existing sample action `generate-asset` (require-adobe-auth: true). With an
accepted token it fetches a public Adobe Runtime page - no Workflow, no Firefly, no credits.

The access token is read from the aio CLI config into memory and sent only to the action
(and to Adobe IMS for user info). It is never printed, logged or written to a file.

Usage:  python3 aio_token_test.py <ACTION_BASE_URL> <IMS_ORG_ID>
  ACTION_BASE_URL  e.g. https://<namespace>.adobeio-static.net/api/v1/web/territory-app
  IMS_ORG_ID       e.g. 1234ABCD...@AdobeOrg
Prerequisite: `aio login > /dev/null` (the redirect hides the token aio prints).
"""
import base64, hashlib, json, subprocess, sys, time, urllib.request, urllib.error

def call(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read(400).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read(400).decode("utf-8", "replace")

def short(text, n=150):
    return " ".join(text.split())[:n]

def claims(token):
    try:
        part = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except Exception:
        return {}

def main():
    if len(sys.argv) != 3:
        print(__doc__); sys.exit(2)
    base, org = sys.argv[1].rstrip("/"), sys.argv[2]
    raw = subprocess.run(["aio", "config", "get", "ims.contexts.cli.access_token", "--json"],
                         capture_output=True, text=True).stdout.strip()
    tok = (json.loads(raw) or {}).get("token") if raw and raw != "null" else None
    exp = (json.loads(raw) or {}).get("expiry", 0) if tok else 0
    if not tok or exp / 1000 < time.time() + 60:
        print("No valid aio CLI token - run:  aio login > /dev/null"); sys.exit(1)
    c = claims(tok)
    uid = str(c.get("user_id", ""))
    print("Token (not shown): type=%s client_id=%s user=%s… (sha256 %s…) expires_in_h=%.1f scopes=%s" % (
        c.get("type"), c.get("client_id"), uid[:6], hashlib.sha256(uid.encode()).hexdigest()[:10],
        (exp / 1000 - time.time()) / 3600, c.get("scope")))
    url = base + "/generate-asset"
    tests = [
        ("A  no token (baseline, expect 401)", {}),
        ("B  user token + correct org (the test)", {"Authorization": "Bearer " + tok, "x-gw-ims-org-id": org}),
        ("C  user token, NO org header", {"Authorization": "Bearer " + tok}),
        ("D  user token + wrong org (expect 401)", {"Authorization": "Bearer " + tok, "x-gw-ims-org-id": "00000000000000000000000@AdobeOrg"}),
    ]
    for name, h in tests:
        s, body = call(url, h)
        print("%-42s HTTP %s  %s" % (name, s, short(body)))
    # identity as Adobe IMS reports it for this token (email masked)
    s, body = call("https://ims-na1.adobelogin.com/ims/userinfo/v2?client_id=%s" % c.get("client_id", ""), {"Authorization": "Bearer " + tok})
    try:
        u = json.loads(body); em = u.get("email", "")
        masked = (em[:2] + "…@" + em.split("@")[-1]) if "@" in em else "-"
        print("IMS userinfo: HTTP %s  sub matches token user_id: %s  email: %s  account_type: %s" % (
            s, u.get("sub") == c.get("user_id"), masked, u.get("account_type")))
    except Exception:
        print("IMS userinfo: HTTP %s  %s" % (s, short(body, 100)))
    tok = None

if __name__ == "__main__":
    main()
