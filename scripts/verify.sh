#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../app"
if [[ -d "${NVM_DIR:-$HOME/.nvm}/versions/node/v22.22.3/bin" ]]; then export PATH="${NVM_DIR:-$HOME/.nvm}/versions/node/v22.22.3/bin:$PATH"; fi
mkdir -p ../build
python3 - <<'PY'
from pathlib import Path
import hashlib,json
paths=[p for folder in ['src','electron','shared','native/mac','test','tools/mac'] for p in Path(folder).rglob('*') if p.is_file() and p.suffix in ['.ts','.tsx','.css','.swift','.m','.py','.sh','.mjs']]
paths += [Path(p) for p in ['package.json','package-lock.json','electron-builder.yml','electron.vite.config.ts','tsconfig.node.json','tsconfig.web.json']]
Path('../build/port-final-sources.json').write_text(json.dumps({str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths},indent=2))
PY
npm run verify
npm run test:python
python3 tools/mac/check-parity.py
bash tools/mac/package-local.sh
python3 tools/mac/packaged-smoke.py
python3 - <<'PY'
from pathlib import Path
import hashlib,json
files=json.loads(Path('../build/port-final-sources.json').read_text())
assert all(hashlib.sha256(Path(p).read_bytes()).hexdigest()==digest for p,digest in files.items()), 'source changed during verification'
print('PASS final source freeze:',len(files),'files')
PY
ln -sfn app/release/mac-arm64/MeetingCopilot.app ../MeetingCopilot.app
