# Overhead: plane-overhead alerts

Alerts you when an aircraft flies over your location, with its callsign, aircraft type,
altitude (with climb/descent), speed, distance, registration and operator.
Data comes from free public ADS-B feeds (adsb.lol, falling back to airplanes.live), so no
radio is needed. If you run your own readsb/tar1090 receiver you can point it at that instead.

## 1. Web app (also installs on iPhone)
Live at https://khashoggi.github.io/overhead-plane-alerts/ (files are in the repo root).
Static files, no build step. Host the folder anywhere served over HTTPS
(GitHub Pages, Netlify, Cloudflare Pages), or try it locally with
`python3 -m http.server` in the repo root and open http://localhost:8000.

- Each time the app opens it updates your location and starts watching on its own
  (turn off "Update my location every time the app opens" in Settings to keep a fixed
  location you typed). Set the overhead radius (default 2 nm) and an altitude ceiling
  (default 20,000 ft, so airliners at cruise don't spam you).
- Tap **Enable alerts**. **Stop** pauses watching until you tap **Start watching** again. It checks every 10 seconds, shows a radar
  view and list, and keeps an alert history. Each plane alerts once per 30 minutes.

**iPhone:** open the hosted URL in Safari → Share → Add to Home Screen → open it from the
home screen → Enable alerts (iOS 16.4+). iOS only lets web apps run while open, so for
alerts while it's closed, use ntfy (below).

## 2. Always-on alerts: `scanner/plane_notifier.py`
Runs on any always-on computer (Mac, Raspberry Pi, server). Python 3.8+, no packages.

    python3 plane_notifier.py --lat 34.05 --lon -118.24 --ntfy-topic overhead-8f3k2a

Install the free **ntfy** app on your phone and subscribe to the same topic (choose
something hard to guess, since topics on ntfy.sh are public). Options:
`--radius-nm`, `--max-altitude-ft`, `--cooldown-minutes`, `--poll-seconds`,
`--source auto|adsb.lol|airplanes.live|local`, `--local-url`, `--config config.json`,
`--once -v` (single test poll).

## Fixing "blocked by browser" / HTTP 403: use a relay
The public feeds don't let web pages fetch from them directly, so the app needs a relay
that fetches flight data server-side. Pick one:

**A. Free cloud hosting with relay (Vercel): works anywhere**
1. Go to https://vercel.com/new, sign in with GitHub, and import this repo. Leave every setting at its default and press Deploy.
2. Open the `https://overhead-plane-alerts-….vercel.app` URL it gives you (on iPhone: Safari → Share → Add to Home Screen).
   The app and the relay (`api/aircraft.js`) share that address, so it uses the relay automatically.
(To keep using the GitHub Pages copy instead, paste the Vercel URL into Settings → Relay URL.
Optional: set env var `ALLOWED_ORIGIN` to limit which sites can use the relay.)

**B. Your own always-on computer (Mac, Raspberry Pi)**
    python3 scanner/plane_notifier.py --serve 8080 --lat YOUR_LAT --lon YOUR_LON --ntfy-topic YOUR_TOPIC
This sends ntfy push alerts 24/7 and serves the app at `http://<computer-name>.local:8080/`
on your Wi-Fi, where it uses the relay automatically.

## Airports on the radar
Nearby airports are drawn as red diamonds (bigger = larger airport), and the three
nearest are listed under the radar. Data: `airports.json`, built from the public-domain
OurAirports dataset (large and medium airports, plus small ones with an ICAO or IATA code).

## Navaids on the radar
VORs, VOR-DMEs, VORTACs, TACANs, DMEs and NDBs within radar range are drawn in orange
with chart-style symbols (hexagon = VOR, boxed = with DME, tabs = VORTAC/TACAN,
dotted ring = NDB, square = DME) and their identifier. Data: `navaids.json`, from OurAirports (public domain).

## Breadcrumb trails
Each aircraft leaves a fading dot trail of its recent positions (default 15 seconds).
Turn it on or off, or change its length, in Settings. While trails are on, the app
refreshes every 3 seconds instead of 10.

## Overhead-now photo
The "Overhead now" pane (right side on wide screens, under the radar on a phone) shows a
photo of the closest aircraft currently overhead, looked up by its ICAO hex code and
registration, trying in order:
1. Planespotters.net photo API
2. Airport-Data.com photo API
3. Free, keyless image search for the tail number: Openverse (openly licensed photos, including
   Flickr), then Wikimedia Commons. Only results that name the tail number are used.
4. A Wikipedia photo of the same aircraft type with a red NOT ACTUAL AIRCRAFT banner.
Photographers are credited and linked. The relay (`api/photo.js` on Vercel, or `/api/photo` from `scanner --serve`) is used if direct requests are blocked.

## Tap a target
Tap a plane on the radar (or a row in the list) to show its photo and details in the
side pane. Tap empty radar space or "Show overhead" to go back to the plane overhead.

## Special alerts
Separate alerts, anywhere within radar range, for emergency squawks (7500 hijack,
7600 radio failure, 7700 emergency), military aircraft, helicopters, and a watchlist
of tail numbers, callsigns or hex codes. Each can be switched off in Settings.
Emergency alerts go to ntfy at top priority.

## Log & stats
Every alert is logged on the device and kept for good. The Log & stats card shows today,
yesterday, the last 7 or 30 days, the last 12 months or everything, and exports any of them as CSV: how many planes passed overhead, the busiest hour,
an hour-by-hour bar chart (hover a bar for its count), and the most common types.

## Approach alerts
Using each plane's ground speed and track, the app predicts its closest approach to you.
If it will pass within your overhead radius within the warning time (default 60 s), you get
a heads-up such as "N37502 overhead in ~45 s from the W", and a dashed orange line on the
radar shows its predicted path to that point. Toggle and timing are in Settings.

## Map underlay
A faint dark street map (Esri World Dark Gray Canvas tiles, no API key needed) sits under the radar.
Switch it off in Settings.

## Radar sweep
A rotating green sweep beam (5 s per turn) runs over the radar. Switch it off in Settings.
It only runs while you're watching, briefly lights up each plane as the beam passes it,
and starts off by default if your device has "Reduce Motion" turned on.

## Weather layer
Rain and snow radar from RainViewer's free public API (no key) is drawn over the map,
refreshed every 10 minutes, with the radar time shown under the display. RainViewer's
free tiles stop at zoom level 7, so the weather is coarse (about 0.3 nm per pixel) at
close radar ranges. Toggle it in Settings.

## Clouds from the nearest METAR
The app reads the latest METAR from the nearest reporting airport (aviationweather.gov, free,
no key) every 15 minutes and animates the cloud picture on the radar, drifting with the
reported wind: clear sky shows nothing, FEW shows a few clouds, SCT scattered clouds, BKN many
more, and OVC a see-through overcast sheet. Only layers based below a set height (default
8,000 ft) count. All clouds are transparent so everything underneath stays visible. A Weather pane (under the photo, or below it on a phone) shows the station, flight
category (VFR/MVFR/IFR/LIFR), observation time, wind, visibility, weather, cloud layers,
temperature, dew point, altimeter, and the raw METAR text.

## Know the plane
Under the photo, the pane shows more about the selected (or overhead) plane:
- **Airline and route**, worked out from the callsign. It's the usual route for that flight number, and it's left
  out when the plane is nowhere near it. Routes come from the public-domain (CC0)
  [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data), downloaded from GitHub one
  airline at a time and kept for two weeks. Only the airline code is sent, never your location. Airlines get a colored
  badge with their two-letter code, because real logos are trademarks with no free license for apps.
- **Facts**: seats, engines, wingspan, length, top speed, and age when the feed includes the year built.
- **Charts** of altitude and speed for as long as the plane has been in range.
- **Can I see it?** A score from distance, size, haze, clouds below the plane, height above the horizon and daylight.
- **Sound**: how long it takes to reach you, and a rough loudness estimate.
- **Point me to it** (phones): hold the phone up and follow the arrow to the plane.
- **Share card**: a picture with the plane's details. It uses a photo only when one is under a free license, otherwise
  a drawing, and it leaves out your location.

## Logbook, replay and wall display
- The **Spotter's logbook** collects the types, airlines and airports of planes within 10 nm, with badges.
- **Replay** plays back the last hour or day on the radar. It records on the device, only while Overhead is watching.
- **Wall display** fills the screen with the radar, a clock and the nearest plane. Add `?wall` to the address to open it directly.
- **Places**: save spots such as home and work in Settings, and switch between them above the radar.

## More alert options
- **Rare planes**: the first time a type shows up, or the first in 30 days. Starts after three days and 50 planes.
- **Sun and Moon**: a warning when a plane may cross either one, up to three minutes ahead. Skipped under a cloudy sky.
- **Your own rules**, such as only A380s or anything below 3,000 ft, and a switch to mute everything else.
- **Quiet hours**, which only emergencies get through, and **spoken alerts**.

## Development
The calculations are in `extras.js` and `app.js`; run the tests with `node --test tests/*.test.js`.
`tools/build_data.py` rebuilds `airlines.json`, `route_airports.json` and `aircraft_facts.json`. Its sources are the
standing data above, the FAA Aircraft Characteristics Database, and `tools/type_extras.csv` (approximate seats and top
speeds, typed in by hand).
