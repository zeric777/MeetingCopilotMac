#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
source tools/mac/toolchain.sh
mkdir -p native
cat > native/helper-info.plist <<'PLIST'
<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.meetingcopilot.mac.port.speech</string>
<key>CFBundleName</key><string>MeetingCopilot Speech</string>
<key>NSSpeechRecognitionUsageDescription</key><string>在本机识别你明确开始采集的会议音频，音频不上传。</string>
<key>NSScreenCaptureUsageDescription</key><string>在你点击开始后读取电脑播放音频，画面丢弃。</string>
</dict></plist>
PLIST
xcrun swiftc "${MEETING_SWIFT_FLAGS[@]}" -warnings-as-errors -swift-version 5 -O -module-cache-path "$PWD/build/module-cache" \
  native/mac/AppleSpeech.swift -target arm64-apple-macos14.0 -o native/AppleSpeechHelper \
  -framework Speech -framework AVFoundation -framework ScreenCaptureKit -framework CoreMedia \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$PWD/native/helper-info.plist"
codesign --force --sign - native/AppleSpeechHelper
native/AppleSpeechHelper --self-test
xcrun clang -fobjc-arc -O2 -Wall -Wextra -Wno-unused-parameter -Wno-incompatible-pointer-types -mmacosx-version-min=14.0 \
  native/mac/ScreenshotBridge.m -o native/ScreenshotBridge -framework AppKit -framework ApplicationServices -framework ImageIO
codesign --force --sign - native/ScreenshotBridge
native/ScreenshotBridge --self-test
xcrun clang -fobjc-arc -O2 -Wall -Wextra -Wno-unused-parameter -mmacosx-version-min=14.0 native/mac/InputSourceBridge.m -o native/InputSourceBridge -framework Foundation -framework Carbon
codesign --force --sign - native/InputSourceBridge
native/InputSourceBridge --self-test
