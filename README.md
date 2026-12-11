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

- Settings → "Use my current location" (or type lat/lon), set the overhead radius
  (default 2 nm) and an altitude ceiling (default 20,000 ft, so airliners at cruise don't spam you).
- Tap **Start watching**, then **Enable alerts**. It checks every 10 seconds, shows a radar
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
