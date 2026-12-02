#!/bin/zsh
# Packages Poster Batch Capsule as an installable .ccx, following the
# handover's RELEASE_NOTES §3: the committed plugin/ (git archive, so no
# untracked or ignored files), with the Capsule identity set at build time:
#   id com.bertelsmann.posterbatch.capsule · name/label "Poster Batch Capsule"
# Never ships backend.config.json (the shared key). Writes
# dist/PosterBatchCapsule_<version>.ccx and its SHA-256 files.
# Usage: tools/package-capsule.sh [version]   (default 1.3.0)
set -euo pipefail
VERSION="${1:-1.3.0}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
git -C "$REPO" archive HEAD plugin | tar -x -C "$WORK"
cd "$WORK/plugin"
[[ ! -e backend.config.json ]] || { echo "backend.config.json found: never ship the shared key"; exit 1; }
rm -f backend.config.example.json
python3 - "$VERSION" <<'PY'
import json, sys
m = json.load(open("manifest.json"))
m["id"] = "com.bertelsmann.posterbatch.capsule"
m["name"] = "Poster Batch Capsule"
m["version"] = sys.argv[1]
for e in m.get("entrypoints", []):
    if e.get("type") == "panel":
        e["label"] = {"default": "Poster Batch Capsule"}
json.dump(m, open("manifest.json", "w"), indent=4, ensure_ascii=False)
open("manifest.json", "a").write("\n")
PY
OUT="$REPO/dist/PosterBatchCapsule_${VERSION}.ccx"
mkdir -p "$REPO/dist"
rm -f "$OUT"
zip -q -r -X "$OUT" . -x "*.DS_Store" -x "*/.*" -x ".*"
find . -type f | sort | xargs shasum -a 256 > "$REPO/dist/PosterBatchCapsule_${VERSION}.files.sha256"
(cd "$REPO/dist" && shasum -a 256 "PosterBatchCapsule_${VERSION}.ccx" > "PosterBatchCapsule_${VERSION}.ccx.sha256")
echo "$OUT"
