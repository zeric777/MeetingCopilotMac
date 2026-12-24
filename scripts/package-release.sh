#!/bin/bash
# Builds both apps and puts them into one disk image: build/release/MeetingCopilot-Mac-<version>.dmg
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${1:?usage: scripts/package-release.sh <version>}"
bash scripts/build.sh
bash prototypes/capture-compare/build.sh
OUT="$PWD/build/release"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/meetingcopilot-dmg.XXXXXX")"
trap 'rm -rf "${STAGE:?}"' EXIT
mkdir -p "$OUT"
chmod 755 "$STAGE"
ditto app/release/mac-arm64/MeetingCopilot.app "$STAGE/MeetingCopilot.app"
ditto build/capture-compare/CaptureCompare.app "$STAGE/截图双答工具.app"
ln -s /Applications "$STAGE/Applications"
cp docs/INSTALL.txt "$STAGE/先看我：安装说明.txt"
mkdir "$STAGE/许可"
cp LICENSE THIRD_PARTY_NOTICES.md "$STAGE/许可/"
cp app/node_modules/electron/dist/LICENSE "$STAGE/许可/Electron-LICENSE.txt"
cp app/node_modules/electron/dist/LICENSES.chromium.html "$STAGE/许可/Chromium-LICENSES.html"
for APP in "$STAGE/MeetingCopilot.app" "$STAGE/截图双答工具.app"; do codesign --verify --deep --strict "$APP"; done
# A published build must not carry the builder's home folder.
if grep -rlaF "$HOME/" "$STAGE"; then echo "Personal path found in the files above" >&2; exit 1; fi
DMG="$OUT/MeetingCopilot-Mac-$VERSION.dmg"
hdiutil create -volname "MeetingCopilot $VERSION" -srcfolder "$STAGE" -fs HFS+ -format ULFO -ov "$DMG" >/dev/null
hdiutil verify "$DMG" >/dev/null 2>&1
(cd "$OUT" && shasum -a 256 "$(basename "$DMG")" | tee "$(basename "$DMG").sha256")
