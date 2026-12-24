#!/bin/bash
# 仅对本次编译使用虚拟文件映射，避开部分CLT版本重复定义SwiftBridging。
MEETING_SWIFT_FLAGS=()
MEETING_SWIFT_INC="$(cd "$(dirname "$(xcrun -f swiftc)")/../include/swift" && pwd)"
mkdir -p build/toolchain
if [[ -f "$MEETING_SWIFT_INC/module.modulemap" && -f "$MEETING_SWIFT_INC/bridging.modulemap" ]]; then
  : > build/toolchain/empty.modulemap
  python3 - "$MEETING_SWIFT_INC" "$PWD/build/toolchain" <<'PY'
import json,sys
from pathlib import Path
root=Path(sys.argv[2])
(root/'overlay.json').write_text(json.dumps({'version':0,'case-sensitive':'false','roots':[{'name':sys.argv[1],'type':'directory','contents':[{'name':'module.modulemap','type':'file','external-contents':str(root/'empty.modulemap')}]}]}))
PY
  MEETING_SWIFT_FLAGS=(-vfsoverlay "$PWD/build/toolchain/overlay.json" -Xcc -ivfsoverlay -Xcc "$PWD/build/toolchain/overlay.json")
fi
