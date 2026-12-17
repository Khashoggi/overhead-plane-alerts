# Overhead: App Store listing (v1.0)

Paste these into App Store Connect. Character counts are shown in brackets and are within Apple's limits.
The same text works for the iOS/iPadOS and macOS versions.

## App name [22 / 30]
Overhead: Plane Alerts

Fallbacks if the name is taken: `Overhead – Plane Radar` [22], `Overhead: What's Flying By` [26]

## Subtitle [25 / 30]
See every plane above you

## Promotional text [165 / 170]
Open Overhead and it's already watching: a live radar of every plane within 10 nm, and an alert the moment one flies over you. Free, no ads, no account, no tracking.

(Promotional text can be changed at any time without a new review. Paste the description as is: App Store Connect keeps its line breaks.)

## Description [2,772 / 4,000]
Ever look up and wonder what that plane is? Overhead tells you, the moment it flies over.

Open the app and it finds where you are and starts watching right away. A live radar shows every aircraft around you, and you get an alert when one passes overhead, with its callsign, aircraft type, altitude, climb or descent, speed, distance and registration.

OPENS STRAIGHT TO YOUR SKY
• Overhead updates your location and starts watching every time you open it, with nothing to tap
• Moved since last time? The radar follows you to the new spot
• Prefer a fixed spot, like home? Type it in and turn off automatic location in Settings

LIVE RADAR
• Every aircraft within your chosen range (up to 40 nm), updated every few seconds
• Tail number and altitude labels, with breadcrumb trails showing where each plane came from
• Nearby airports and navaids drawn chart-style, plus the three closest airports
• A sweeping radar with dashed lines to planes predicted to pass over you

OVERHEAD ALERTS
• A notification when a plane enters your overhead radius (0.5 to 10 nm)
• Ignore airliners at cruise with an altitude ceiling
• Heads-up approach alerts up to five minutes before a plane reaches you
• Special alerts for helicopters, military aircraft, emergency squawks and your own watchlist
• Each plane alerts once, then stays quiet for as long as you choose

KNOW THE PLANE
• Tap any aircraft on the radar or in the list to see its registration, type and a photo when one is available
• Aircraft types in plain English: "B39M – Boeing 737 MAX 9", not just a code

WEATHER AND CLOUDS
• Full weather from the nearest airport's METAR: wind, visibility, clouds, temperature, pressure
• Low cloud layers drawn drifting across your radar, so you know if you'll actually see the plane

YOUR SKY, BY THE NUMBERS
• A log of every plane that passed over, with special alerts highlighted
• Busiest hours of the day and the most common aircraft types, for today, yesterday or the last 7 days

MADE FOR iPHONE, iPAD AND MAC
• Native notifications and location, with your screen kept awake while you watch
• Settings, log and location stay on your device

FREE, FOR THE FUN OF IT
Overhead is a free, non-commercial hobby project. There are no ads, subscriptions, in-app purchases, accounts or tracking. Flight positions come from free public ADS-B networks run by volunteers, and aircraft photos are credited to their photographers.

Alerts arrive while Overhead is open. Leave it running on an iPad, an old iPhone or your Mac to watch the sky all day.

Coverage depends on volunteer ADS-B receivers near you, so most airliners, business jets and many light aircraft appear, but some aircraft (and some regions) may not. Overhead is for fun and curiosity, not for navigation or flight safety.

## Keywords [95 / 100]
flight,tracker,radar,airplane,aircraft,aviation,spotting,ADS-B,airport,jet,helicopter,METAR,sky

(Words already in the name and subtitle, such as "plane", "overhead" and "alerts", are indexed
anyway, so they are left out here.)

## What's New in This Version
First release of Overhead. See every plane above you on a live radar and get an alert the
moment one flies over.

## URLs
- Support URL: https://github.com/khashoggi/overhead-plane-alerts/issues
- Marketing URL (optional): https://khashoggi.github.io/overhead-plane-alerts/
- Privacy Policy URL (required): https://khashoggi.github.io/overhead-plane-alerts/privacy.html
  (`privacy.html` in the repo root; live once this branch is merged and GitHub Pages is on)

Change these if you'd rather use your own domain or an email support page.

## Other fields
- Primary category: Travel. Secondary: Weather (or Utilities)
- Age rating: 4+ (no objectionable content; answer "None" throughout the questionnaire)
- Price: Free. In-app purchases: none
- Copyright: 2026 Karim Khashoggi
- Content rights: the app shows third-party content (aircraft photos from Planespotters.net,
  Airport-Data.com, Openverse and Wikimedia, always with the photographer's credit and a link).
  Answer "Yes, it contains third-party content" and that you have the right to show it through
  each service's public API terms.

## App Privacy ("nutrition label")
Recommended answer: **Data Not Collected.**

Why this holds: the app has no accounts, analytics, ads or developer server. Your location
is stored on the device and sent only to the public flight-data services (airplanes.live,
adsb.lol, adsb.fi) and the aviation weather service, as part of each request, to fetch the
planes and weather around you. Apple's definition of "collect" excludes data sent off the
device only to serve a request in real time and not kept by you or your partners.

If you want to be more conservative, declare instead:
Location → Precise Location → App Functionality, not linked to identity, not used for tracking.

The optional ntfy push topic (Settings) is a user-entered value sent to ntfy.sh only when
the user sets one up.

## Notes for App Review
Overhead shows aircraft flying near the user's location, from public ADS-B networks, and
alerts when one passes overhead. No login is needed.

1. Launch the app and allow location (or choose "Enter it myself" if asked).
2. The app finds your location and starts watching by itself. Aircraft appear on the radar
   and in the "Nearby aircraft" list within a few seconds. Tap a plane to see its details and photo.
3. If few planes are near you, open Settings and enter 37.6189, -122.3750 (San Francisco
   International Airport), then Save.
4. "Enable alerts" then "Test alert" shows a sample notification.

Location is used only to find aircraft and weather near the user. Alerts are delivered
while the app is open; the app does not run in the background.

## Screenshots
See `appstore/screenshots/`. Upload order is the file number.

| App Store Connect slot | Folder | Size |
|---|---|---|
| iPhone 6.9" display (Dynamic Island, large) | `iphone-6.9/` | 1320 × 2868 |
| iPhone 6.3" display (Dynamic Island, medium, required) | `iphone-6.3/` | 1206 × 2622 |
| iPhone Duo, outer display | `iphone-duo-outer/` | 1398 × 2034 |
| iPhone Duo, inner display | `iphone-duo-inner/` | 2007 × 2853 |
| iPad 13" display (required, the app runs on iPad) | `ipad-13/` | 2064 × 2752 |
| Mac | `mac/` | 2880 × 1800 |

`raw/` holds the same screens without captions or device frames, in case you prefer plain captures.

The aircraft photo in the screenshots is a real Wikimedia Commons photo, found by the app's own
photo search for registration N27539: "United Airlines Boeing 737-9 MAX N27539 on final approach to
Boston Oct 2024 1.jpg" by 4300streetcar, CC BY 4.0. The app shows that credit under the photo, which
meets the license. One caution: the photo shows an airline's livery. Apple sometimes questions
third-party trademarks in screenshots (guideline 5.2). If review objects, swap in a photo of a
general-aviation aircraft by changing the registration in `tools/capture.js`.
App icon: `appstore/app-icon-1024.png` (1024 × 1024, no transparency; Xcode also uses the copy
in the asset catalog).
