#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash app/tools/mac/package-local.sh
ln -sfn app/release/mac-arm64/MeetingCopilot.app MeetingCopilot.app
