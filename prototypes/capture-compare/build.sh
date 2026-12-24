#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
source app/tools/mac/toolchain.sh
TASK_BUILD="$PWD/build/capture-compare"
mkdir -p "$TASK_BUILD"
xcrun swiftc "${MEETING_SWIFT_FLAGS[@]}" -parse-as-library -swift-version 5 -warnings-as-errors -O -target arm64-apple-macos14.0 prototypes/capture-compare/Sources/CaptureCore.swift prototypes/capture-compare/Tests/CoreTests.swift -o "$TASK_BUILD/CoreTests" -framework AppKit
"$TASK_BUILD/CoreTests"
xcrun swiftc "${MEETING_SWIFT_FLAGS[@]}" -parse-as-library -swift-version 5 -warnings-as-errors -O -target arm64-apple-macos14.0 prototypes/capture-compare/Sources/*.swift -o "$TASK_BUILD/CaptureCompare" -framework AppKit -framework ScreenCaptureKit -framework Carbon -framework ImageIO
# Reuse the existing native gate with parent-death cleanup in the companion copy.
python3 - <<'WATCHER_SOURCE'
from pathlib import Path
s=Path('app/native/mac/ScreenshotBridge.m').read_text()
s=s.replace('#include <assert.h>','#include <assert.h>\n#include <unistd.h>')
s=s.replace('static CFMachPortRef tap;','static CFMachPortRef tap;\nstatic pid_t watchParent;')
s=s.replace('    if (!CGPreflightListenEventAccess())','    watchParent=getppid();\n    if (!CGPreflightListenEventAccess())')
s=s.replace('        if (!gate.armed) return;','        if(getppid()!=watchParent)exit(0);\n        if (!gate.armed) return;')
Path('build/capture-compare/ScreenshotWatcher.m').write_text(s)
WATCHER_SOURCE
xcrun clang -fobjc-arc -O2 -Wall -Wextra -Wno-unused-parameter -Wno-incompatible-pointer-types -mmacosx-version-min=14.0 "$TASK_BUILD/ScreenshotWatcher.m" -o "$TASK_BUILD/ScreenshotBridge" -framework AppKit -framework ApplicationServices -framework ImageIO
codesign --force --sign - "$TASK_BUILD/ScreenshotBridge"
"$TASK_BUILD/ScreenshotBridge" --self-test
python3 - "$PWD" <<'PY'
from pathlib import Path
import plistlib,sys,shutil
root=Path(sys.argv[1]);build=root/'build/capture-compare'
for suffix,identifier in [('', 'dev.meetingcopilot.capturecompare'),('.Tests','dev.meetingcopilot.capturecompare.Tests')]:
 app=build/f'CaptureCompare{suffix}.app';contents=app/'Contents';(contents/'MacOS').mkdir(parents=True,exist_ok=True);(contents/'Resources').mkdir(exist_ok=True)
 shutil.copy2(build/'CaptureCompare',contents/'MacOS/CaptureCompare')
 shutil.copy2(build/'ScreenshotBridge',contents/'Resources/ScreenshotBridge')
 info={'CFBundleIdentifier':identifier,'CFBundleName':'截图双答工具'+suffix,'CFBundleDisplayName':'截图双答工具'+suffix,'CFBundleExecutable':'CaptureCompare','CFBundlePackageType':'APPL','CFBundleVersion':'1','CFBundleShortVersionString':'0.1','LSMinimumSystemVersion':'14.0','LSUIElement':True,'NSHighResolutionCapable':True,'NSScreenCaptureUsageDescription':'仅在你按下自己设置的截屏快捷键时截取所选窗口或屏幕，复制后交给你已配置的DeepSeek和Codex。','MeetingAppPath':str(root/'MeetingCopilot.app')}
 (contents/'Info.plist').write_bytes(plistlib.dumps(info))
PY
for TASK_APP in "$TASK_BUILD/CaptureCompare.app" "$TASK_BUILD/CaptureCompare.Tests.app"; do
 codesign --force --deep --sign - "$TASK_APP"
 codesign --verify --deep --strict "$TASK_APP"
 plutil -lint "$TASK_APP/Contents/Info.plist"
done
ln -sfn build/capture-compare/CaptureCompare.app CaptureCompare.app
