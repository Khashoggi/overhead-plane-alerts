# Overhead for iPhone, iPad and Mac

A native SwiftUI app that hosts the Overhead web app full screen, with native alerts
(banners and sounds through the system notification center, even while the app is open),
location access, links opening in your browser, and the iPhone screen kept awake.
On first launch it asks for your Overhead address on Vercel (change it later in
the Mac app's Settings, or from the error screen on iPhone).

## Build and install (needs a Mac with Xcode 15 or later)
1. `brew install xcodegen`
2. `cd apple && xcodegen generate && open Overhead.xcodeproj`
3. In Xcode, select each target (OverheadiOS, OverheadMac) → Signing & Capabilities →
   choose your Team (a free Apple ID works for your own devices) and change the bundle
   identifiers from `com.example.overhead.*` to something unique to you.
4. iPhone: plug it in (or pair it over Wi-Fi), pick it as the run destination, press Run.
   Turn on Developer Mode on the phone when asked. With a free Apple ID the app must be
   re-installed every 7 days; a paid developer account ($99/yr) removes that limit and
   allows TestFlight.
5. Mac: pick "My Mac" and press Run, or Product → Archive to export a signed app.

GitHub Actions (`.github/workflows/apple.yml`) builds both apps on every change and
publishes an unsigned Mac build as a downloadable artifact. To open it: unzip, then
right-click Overhead.app → Open (macOS warns because it isn't signed).

## Limits
iOS suspends apps in the background, so alerts arrive while Overhead is open on screen.
For alerts around the clock, keep using `scanner/plane_notifier.py` with the ntfy app.
