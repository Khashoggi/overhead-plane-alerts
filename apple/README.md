# Overhead for iPhone, iPad and Mac

A native SwiftUI app with the Overhead web app bundled inside it (served at overhead://app/).
It needs no hosting and no Vercel relay: the app fetches flight data (airplanes.live, adsb.lol,
adsb.fi), aircraft photos, image search and METARs natively, where browser CORS rules don't
apply. It adds native alerts (banners and sounds, even while the app is open), native location,
links opening in your browser, and keeps the iPhone screen awake.

Settings, the alert log and your location are stored inside the app (separately from the
browser version).

## Home Screen widget (iPhone and iPad)
Hold the Home Screen, tap Edit > Add Widget, and pick Overhead (small or medium). It shows the
last plane that flew over you and today's count. iOS suspends the app soon after you leave it, so
the widget is as fresh as the last time Overhead was open, and says so ("As of 3:42 PM"). If the
app hasn't run today the count is a dash.

The app and widget share data through an App Group named after the app's identifier. Set
`OVERHEAD_IOS_ID` in `project.yml` and the widget's identifier and the group follow.

## Menu bar (Mac)
The nearest plane shows in the menu bar; click it for the closest five and today's count. Close
the window and Overhead keeps watching and alerting from the menu bar, with no Dock icon. Turn
it off with Overhead > Show in Menu Bar; the app then quits when its window is closed.

## Build and install (needs a Mac with Xcode 15 or later)
1. `brew install xcodegen`
2. `cd apple && xcodegen generate && open Overhead.xcodeproj`
   First set `OVERHEAD_IOS_ID` in `project.yml` to an identifier unique to you.
3. In Xcode, select each target (OverheadiOS, OverheadWidget, OverheadMac) → Signing &
   Capabilities → choose your Team (a free Apple ID works for your own devices). Change the
   Mac app's bundle identifier from `com.example.overhead.mac` too.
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
