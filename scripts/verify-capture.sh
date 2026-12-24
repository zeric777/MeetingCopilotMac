#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/verify.sh
bash prototypes/capture-compare/verify.sh
