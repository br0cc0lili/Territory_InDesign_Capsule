# Release plans

## Distribution options (Adobe UXP, InDesign)
| Route | Fit | Notes |
|---|---|---|
| **Admin Console managed package (enterprise distribution, UPIA)** | **Recommended** | IT adds the `.ccx` to a managed Creative Cloud package for a user group; central install/update/removal; org users only |
| Internal `.ccx` file | pilot only | double-click installs via Creative Cloud desktop; no Adobe review; manual updates; files can be forwarded — never with secrets |
| Creative Cloud Marketplace | not appropriate | public listing + Adobe review |

---

## Release A — Stable Original 1.0.1 — **GO**
**Owner:** product owner (content) + Territory Adobe System Administrator / IT (distribution).
**Approvals:** product owner (release go), Adobe System Administrator (managed package).
**Blockers:** none for macOS. Windows has never been tested → either release to macOS users only or pass step A4 first.

### A1. Artifact (no rebuild needed)
- `~/Downloads/PosterBatchGenerator_1.0.1.ccx` — SHA-256 `ac248e766785a69683f00e9ec3d352ff2c5e4d6207b8fcf0f4caecd97ffa103a`
  (`tools/release-a-ccx.sha256`). Its 10 files are byte-identical to commit `340d841` and to the copy installed on this Mac.
- Content check: id `com.bertelsmann.posterbatch`, version 1.0.1, panel "Poster Batch", permissions `localFileSystem:
  fullAccess`, `launchProcess: file` (no network, no `backend.config.json`).
- Copy the `.ccx` into the release location of the company repository/storage together with its SHA-256.

### A2. Reproducible rebuild (if the artifact is lost)
```
git clone https://github.com/br0cc0lili/Territory_InDesign_Capsule.git territory && cd territory
git show origin/handover:handover/tools/release-a-expected-files.sha256 > /tmp/release-a.sha256
git checkout 340d841 && cd plugin && shasum -a 256 -c /tmp/release-a.sha256      # all 10 must say OK
```
Package the folder with UXP Developer Tools (Add plugin → `manifest.json` → ••• → Package). The new `.ccx` hash differs
(zip metadata) — verify by unzipping and running the same `shasum -c`.

### A3. Clean-install validation (macOS)
1. A Mac/user account where the plugin was never installed; InDesign 2026 + Creative Cloud desktop signed in.
2. Quit InDesign; double-click the `.ccx` → Creative Cloud asks to install → confirm. Expect "installed" in CC desktop → Plugins.
3. Start InDesign → Window → Plugins (UXP) → **Poster Batch** opens.
4. Run a **non-client sample set** (template + small Excel + 3 photos): Inputs → Template → Generate → review → Export JPG.
   Check: one INDD and one JPG per product, no errors, no network prompts.
5. Update test: install the same `.ccx` again (no duplicate panel). Removal: CC desktop → Plugins → Manage → Uninstall.
6. Record result (date, machine, InDesign version) in the release notes.

### A4. Windows validation (first ever)
Repeat A3 on Windows 10/11 + InDesign 2026; watch for path handling (`\`, drive letters), Excel import, JPG export
location. Any failure → macOS-only release.

### A5. Distribution
Admin Console → Packages → create a managed package (InDesign + uploaded `.ccx`) for the designer group → deploy.
Pilot alternative: share the `.ccx` from internal storage with its SHA-256. Rollback: uninstall via CC desktop / remove from
the package. Note: 1.0.1 contains none of the later features (Subject Placement, Image Extension, Capsule, Auto Text Color,
Commit safety).

---

## Release B — Full Capsule 1.3.0 (Image Extension, Subject Detection, Placement, Adobe sign-in) — **NOT YET** (sign-in done; B1 rest, B3–B6 open)
**Owner:** receiving developer (engineering) + product owner (go/no-go) + Adobe System Administrator (credential, users,
distribution) + budget owner (Firefly credits).
**Approvals needed:** every deployment; turning the kill switch on; paid test runs; credential promotion; distribution.

### B1. Authentication (blocker)
- [x] Path decided: keep `require-adobe-auth`; `read_organizations` is not needed (plugin asks `openid,AdobeID`) — 2026-12-01.
- [x] `territory-capsule/api` + `auth-callback` deployed from `5a55513` (scoped, baseline diff clean) — 2026-12-01.
- [x] Live sign-in in InDesign (dev ID, build of `3eb2948`): sign-in incl. 6-digit code, `whoami` serverReady, org
      enforcement, kill switch on → "Territory · Connected" — 2026-12-01.
- [ ] Still to test live: close/reopen restore, plugin reload restore, sign-out, reconnect, unauthorised account,
      kill switch off → "Paused" → on (deploy-records/2026-12-01_AUTO_SIGNIN.md H1–H10).
- [ ] Credential: rename to "Poster Batch Capsule"; add designers as beta users or promote to production.

### B2. Permissions and access
- [ ] Designers added as beta users of the SPA credential (or credential promoted); verified with a non-admin colleague.
- [ ] Spend cap / quota on the gateway before widening the user group (OPEN_ISSUES #2).
- [ ] Shared-key remediation Phase 1–2 done (SECURITY_REMEDIATION.md); Phase 3 planned.

### B3. Paid Workflow validation (approved, disposable files, budget owner informed)
- [ ] One run each through the gateway: Detect with Creative Workflow, Workflow placement (shadow), Image Extension
      (single tile and tiled), Use existing; record Workflow run counts.

### B4. Product completeness
- [ ] Template Geometry protection (approved design, not built) — OPEN_ISSUES #6.
- [x] Release line chosen: `release/capsule-1.3.0` (`3eb2948`, contains every feature branch — BRANCHES.md).
- [ ] Merge it to `main` after review (approval).
- [ ] Regression on real templates (DANIS + Service), Auto Text Color, Commit/Export safety.

### B5. Platform
- [ ] Windows: install, sign-in (browser + Secure Storage → Windows credential store), paths, export.
- [ ] Coexistence with Original 1.0.1 (separate plugin ID and storage; never the same output folder at the same time).

### B6. Build and distribution
- [x] Tagged commit `capsule-1.3.0-stage-verified` (`3eb2948`). Build steps: RELEASE_NOTES.md §3.
- [ ] Manifest id `com.bertelsmann.posterbatch.capsule`, version 1.3.0; `team.config.json` (public values);
      **no `backend.config.json`**; per-file checksums recorded; `.ccx` SHA-256.
- [ ] Admin Console managed package to a pilot group first; rollback = kill switch off + remove package (Original stays).
