# Overhead for Android

A native Android app (Kotlin, no extra libraries) that wraps the Overhead web app, the same way the iOS/Mac apps in `apple/` do.

- The web app from the repository root (`index.html`, `app.js`, the JSON data and icons) is copied into the APK at build time and served from inside the app at `https://appassets.androidplatform.net/`. Nothing needs hosting: no GitHub Pages, no Vercel.
- Flight data (airplanes.live → adsb.lol → adsb.fi), aircraft photos (Planespotters, Airport-Data.com), Openverse image search and METAR weather are fetched natively by `AppServer.kt`, which answers the page's `/api/...` requests exactly like the Vercel relay. Native requests aren't blocked by CORS.
- Location comes from Android's location services through a small bridge (the same idea as the iOS app's), so the "Where are you?" prompt on first launch and the "Use my current location" button work.
- Plane alerts become real Android notifications (`Alerts.kt`). Tapping one opens the flight's live-map link.
- Scanning continues while the app is in the background until Android reclaims it.

- The Home Screen widget (`PlaneWidget.kt`) shows the last plane overhead and today's count. Hold the Home Screen, tap Widgets, and pick Overhead. It updates while Overhead is watching, and shows the time of its last update.

## Install without Android Studio

Every push to `main` builds the APK in GitHub Actions (`.github/workflows/android.yml`) and publishes it as the **android-latest** release:

1. On your Android phone, open <https://github.com/khashoggi/overhead-plane-alerts/releases/tag/android-latest> and tap **Overhead.apk**.
2. When Android asks, allow your browser to install unknown apps, then tap **Install**.
3. Open Overhead, allow location when asked, and allow notifications when you turn alerts on.

Builds from other branches are attached to their workflow run as the **Overhead-android** artifact (a zip holding the APK).

Every build is signed with the same key (`app/sideload.keystore`, kept in the repo on purpose), so a new APK installs over the old one and keeps your settings. That key only suits a personal sideloaded app: sign with your own key before publishing anywhere.

## Build locally

Open the `android` folder in Android Studio, or run `./gradlew assembleRelease` in it (JDK 17 and the Android SDK needed). The APK is at `app/build/outputs/apk/release/app-release.apk`.
