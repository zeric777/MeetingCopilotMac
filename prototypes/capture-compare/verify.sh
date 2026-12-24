#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
bash prototypes/capture-compare/build.sh
python3 - <<'PY'
import json,os,subprocess
from pathlib import Path
root=Path.cwd();app=root/'build/capture-compare/CaptureCompare.Tests.app/Contents/MacOS/CaptureCompare'
subprocess.run([str(app)],check=True,timeout=5) # no test flag must exit, no UI/permissions
out=root/'build/capture-compare/verification';out.mkdir(parents=True,exist_ok=True,mode=0o700);out.chmod(0o700)
env=dict(os.environ,MC_CAPTURE_ROOT=str(out))
subprocess.run([str(app),'--shortcut-test'],env=env,check=True,timeout=20)
shortcut=json.loads((out/'shortcut.json').read_text());assert all(shortcut.values()),shortcut
print('PASS first-run shortcut: unbound start, refused keys, bind, restart, taken-key fallback, rebind')
result=subprocess.run([str(app),'--smoke'],env=env,check=True,timeout=30,capture_output=True,text=True)
(out/'process.log').write_text(result.stdout+result.stderr)
v=json.loads((out/'smoke.json').read_text())
assert v['screenAllowed'], 'Screen Recording not available; actual capture checks are blocked, no grant was requested'
assert v['hotkey'] and v['privateClipboardPNG'] and v['unprotected']['nonDark']>0,v
assert v['nativeUnprotected']['exit']==0 and v['nativeUnprotected']['image']['nonDark']>0,v
assert v['realModelRequests']==0 and v['synthetic'],v
# The protected image is an observed comparison result, not a required bypass success.
print('PASS own synthetic window: SCK/native control capture, protected-path comparison, private clipboard, test launch guard')
PY
python3 prototypes/capture-compare/Tests/handoff-smoke.py
