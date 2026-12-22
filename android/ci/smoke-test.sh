#!/usr/bin/env bash
# Installs the APK on an emulator, opens the app and checks the page through the WebView's DevTools socket.
set -euo pipefail
PKG=com.example.overhead
# Install over any existing copy (-r), then pre-grant location so no permission
# dialog blocks the test.
adb install -r Overhead.apk
adb shell pm grant $PKG android.permission.ACCESS_FINE_LOCATION
adb shell pm grant $PKG android.permission.ACCESS_COARSE_LOCATION
# Put the emulator's GPS at Heathrow so there is plenty of traffic to find.
adb emu geo fix -0.4543 51.4700 || true          # Heathrow
# Launch the app and wait for it to load, then repeat the GPS fix (some emulator
# images ignore a fix sent before the app starts listening).
adb shell am start -W -n $PKG/.MainActivity
sleep 15
adb emu geo fix -0.4543 51.4700 || true
# Debuggable WebViews expose a DevTools socket; find it and forward it to
# localhost:9222 so smoke.mjs can talk to the page.
SOCK=$(adb shell cat /proc/net/unix | grep -o 'webview_devtools_remote_[0-9]*' | head -n 1)
echo "DevTools socket: $SOCK"
adb forward tcp:9222 "localabstract:$SOCK"
node android/ci/smoke.mjs
# Save a screenshot as a build artifact for a visual check.
adb exec-out screencap -p > screenshot.png
adb shell am start -W -n $PKG/.PreviewActivity
sleep 4
adb exec-out screencap -p > w.png
convert w.png -resize 700x -quality 60 w.jpg || (sudo apt-get install -y imagemagick >/dev/null && convert w.png -resize 700x -quality 60 w.jpg)
bash preview/emit.sh android w.jpg
echo "::notice title=awidget::$(adb shell dumpsys appwidget | grep -i overhead | head -5 | tr '\n' ' ')"
