#!/usr/bin/env bash
# Installs the APK on an emulator, opens the app and checks the page through the WebView's DevTools socket.
set -euo pipefail
PKG=com.example.overhead
adb install -r Overhead.apk
adb shell pm grant $PKG android.permission.ACCESS_FINE_LOCATION
adb shell pm grant $PKG android.permission.ACCESS_COARSE_LOCATION
adb emu geo fix -0.4543 51.4700 || true          # Heathrow
adb shell am start -W -n $PKG/.MainActivity
sleep 15
adb emu geo fix -0.4543 51.4700 || true
SOCK=$(adb shell cat /proc/net/unix | grep -o 'webview_devtools_remote_[0-9]*' | head -n 1)
echo "DevTools socket: $SOCK"
adb forward tcp:9222 "localabstract:$SOCK"
node android/ci/smoke.mjs
adb exec-out screencap -p > screenshot.png
