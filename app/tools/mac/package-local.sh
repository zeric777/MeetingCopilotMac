#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -d "${NVM_DIR:-$HOME/.nvm}/versions/node/v22.22.3/bin" ]]; then
  export PATH="${NVM_DIR:-$HOME/.nvm}/versions/node/v22.22.3/bin:$PATH"
fi
npm run dist:mac
APP="$PWD/release/mac-arm64/MeetingCopilot.app"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"
plutil -lint "$APP/Contents/Info.plist"
