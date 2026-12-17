#!/usr/bin/env python3
"""
Overhead plane notifier.

Polls ADS-B data for aircraft near a location and sends a notification
(phone push via ntfy.sh, plus the console) when a plane passes overhead,
with its callsign, type, altitude and speed.

No dependencies beyond Python 3.8+. No radio hardware needed: by default it
uses the free public adsb.lol feed, falling back to airplanes.live. If you run
your own receiver (readsb / dump1090 / tar1090), point it at that instead.

Usage:
    python3 plane_notifier.py --config config.json
    python3 plane_notifier.py --lat 34.05 --lon -118.24 --ntfy-topic my-secret-topic
    python3 plane_notifier.py --once --verbose      # one poll, print what it sees
"""
import argparse
import json
import math
import os
import sys
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
# Every setting the notifier understands, with its default. A config.json file
# and command-line flags override these (see load_config). lat/lon have no
# default on purpose: the script refuses to start alerting without a location.

DEFAULTS = {
    "lat": None,
    "lon": None,
    "radius_nm": 2.0,           # how close counts as "overhead" (nautical miles)
    "max_altitude_ft": 20000,   # ignore planes higher than this (null = no limit)
    # How often to ask the flight-data feed for planes, in seconds.
    "poll_seconds": 15,
    "cooldown_minutes": 30,     # don't re-alert for the same aircraft within this time
    "source": "auto",           # auto | adsb.lol | airplanes.live | local
    "local_url": "http://localhost/tar1090/data/aircraft.json",
    # Push notifications go to https://ntfy.sh/<topic>; anyone who knows the topic
    # name can read it, so pick something hard to guess.
    "ntfy_topic": None,         # e.g. "karim-planes-8f3k2"; subscribe in the ntfy app
    "ntfy_server": "https://ntfy.sh",
    # Planes reporting "ground" (taxiing at a nearby airport) are skipped unless True.
    "include_ground": False,
}

# Free public ADS-B feeds that answer "which aircraft are within r nm of a point".
# All three return readsb v2 JSON. In "auto" mode they are tried in this order
# until one answers. {lat}, {lon} and {r} are filled in by fetch_point.
PUBLIC_SOURCES = {
    "adsb.lol": "https://api.adsb.lol/v2/point/{lat}/{lon}/{r}",
    "airplanes.live": "https://api.airplanes.live/v2/point/{lat}/{lon}/{r}",
    "adsb.fi": "https://opendata.adsb.fi/api/v2/lat/{lat}/lon/{lon}/dist/{r}",
}

# Sent with every outgoing request so feed operators can tell what is calling them.
USER_AGENT = "overhead-plane-notifier/1.0"


def log(msg):
    """Print a message with a HH:MM:SS timestamp; flush so it shows up immediately in logs."""
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)


def http_get_json(url, timeout=15):
    """GET a URL and parse the response as JSON. Raises on network, HTTP or JSON errors."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def distance_nm(lat1, lon1, lat2, lon2):
    """Great-circle (haversine) distance between two lat/lon points, in nautical miles."""
    # Mean radius of the Earth in nautical miles.
    r_nm = 3440.065
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r_nm * math.asin(math.sqrt(a))


def fetch_point(lat, lon, r_nm, source="auto"):
    """Fetch aircraft within r_nm of a point from public feeds. Returns (aircraft, source_name)."""
    # "local" also lands here when the relay needs a public feed, so it tries all of them.
    names = list(PUBLIC_SOURCES) if source in ("auto", "local") else [source]
    errors = []
    for name in names:
        # Feeds want whole nautical miles; 4 decimal places of lat/lon is about 11 m, plenty.
        url = PUBLIC_SOURCES[name].format(lat=round(lat, 4), lon=round(lon, 4), r=int(r_nm))
        try:
            data = http_get_json(url)
            # adsb.lol / airplanes.live call the list "ac"; some readsb builds call it "aircraft".
            return data.get("ac") or data.get("aircraft") or [], name
        except Exception as e:  # try the next source
            errors.append(f"{name}: {e}")
    raise RuntimeError("all sources failed: " + "; ".join(errors))


def fetch_aircraft(cfg):
    """Return a list of aircraft dicts (readsb JSON format)."""
    # Your own receiver (tar1090/readsb) publishes every plane it hears in one file.
    if cfg["source"] == "local":
        data = http_get_json(cfg["local_url"])
        return data.get("aircraft", [])
    # Query a little wider than the alert radius so distance math is done locally.
    return fetch_point(cfg["lat"], cfg["lon"], max(1, math.ceil(cfg["radius_nm"]) + 1), cfg["source"])[0]


# Optional lookup table from ICAO type code to a friendly name, e.g.
# "B738" -> "Boeing 737-800". It lives at the repo root and is shared with the
# web app. If it is missing, labels fall back to the feed's own description.
def _load_type_names():
    """Load aircraft_types.json from the repo root, or return {} if it isn't there."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "aircraft_types.json")
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except OSError:
        return {}


TYPE_NAMES = _load_type_names()


def type_label(ac):
    """'B738 – Boeing 737-800' style label from the ICAO type designator."""
    code = ac.get("t")
    desc = ac.get("desc") or ""
    # Prefer our table; otherwise tidy the feed's ALL-CAPS "desc" ("BOEING 737-800"),
    # capitalising words but leaving model numbers like "737-800" alone.
    name = TYPE_NAMES.get(code) or " ".join(w if any(c.isdigit() for c in w) else w.capitalize() for w in desc.split())
    if code and name:
        return f"{code} – {name}"
    return code or name or "Unknown type"


def describe(ac, dist):
    """Build the notification for one aircraft: returns (title, body text, tracking link)."""
    # Best available name: flight callsign, else registration (tail number), else ICAO hex code.
    callsign = (ac.get("flight") or "").strip() or ac.get("r") or ac.get("hex", "?").upper()
    kind = type_label(ac)

    # Barometric altitude is what pilots and ATC use; fall back to GPS altitude.
    alt = ac.get("alt_baro", ac.get("alt_geom"))
    if alt == "ground":
        alt_s = "on ground"
    elif isinstance(alt, (int, float)):
        alt_s = f"{int(alt):,} ft"
    else:
        alt_s = "altitude unknown"

    # Ground speed in knots; also shown in mph because most people think in mph.
    gs = ac.get("gs")
    spd_s = f"{gs:.0f} kt ({gs * 1.15078:.0f} mph)" if isinstance(gs, (int, float)) else "speed unknown"

    # Vertical rate in ft/min. Anything within ±300 ft/min counts as level flight.
    rate = ac.get("baro_rate") or ac.get("geom_rate")
    trend = ""
    if isinstance(rate, (int, float)):
        trend = " climbing" if rate > 300 else " descending" if rate < -300 else " level"

    extras = []
    if ac.get("r"):
        extras.append(f"Reg {ac['r']}")
    if ac.get("ownOp"):
        extras.append(ac["ownOp"])
    # Bit 0 of dbFlags marks military aircraft in the readsb database.
    if ac.get("dbFlags", 0) & 1:
        extras.append("MILITARY")

    title = f"✈ {callsign} overhead"
    lines = [
        f"Aircraft: {kind}",
        f"Altitude: {alt_s}{trend}",
        f"Speed: {spd_s}",
        f"Distance: {dist:.1f} nm",
    ]
    if extras:
        lines.append(" · ".join(extras))
    # Tapping the notification opens this plane on the adsb.lol live map.
    link = f"https://globe.adsb.lol/?icao={ac.get('hex', '')}"
    return title, "\n".join(lines), link


def notify_ntfy(cfg, title, body, link):
    """Send one push notification through ntfy (https://ntfy.sh or a self-hosted server)."""
    # ntfy takes the message body as the POST data and everything else as headers.
    url = f"{cfg['ntfy_server'].rstrip('/')}/{cfg['ntfy_topic']}"
    req = urllib.request.Request(
        url,
        data=body.encode("utf-8"),
        headers={
            "Title": title.replace("✈", "").strip(),  # HTTP headers must be ASCII
            "Tags": "airplane",
            "Click": link,
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )
    urllib.request.urlopen(req, timeout=10).read()


def notify(cfg, title, body, link):
    """Always print the alert, and also push it to the phone if an ntfy topic is set.
    A failed push is logged but never stops the watch loop."""
    print("\n" + title + "\n" + body + "\n" + link + "\n", flush=True)
    if cfg.get("ntfy_topic"):
        try:
            notify_ntfy(cfg, title, body, link)
        except Exception as e:
            log(f"ntfy send failed: {e}")


def overhead(cfg, aircraft):
    """Yield (ac, distance) for aircraft that count as overhead."""
    for ac in aircraft:
        # Some aircraft broadcast no position (e.g. Mode S only); they can't be placed, so skip them.
        lat, lon = ac.get("lat"), ac.get("lon")
        if lat is None or lon is None:
            continue
        alt = ac.get("alt_baro", ac.get("alt_geom"))
        if alt == "ground" and not cfg["include_ground"]:
            continue
        # max_altitude_ft of 0/None means "no altitude limit".
        if cfg["max_altitude_ft"] and isinstance(alt, (int, float)) and alt > cfg["max_altitude_ft"]:
            continue
        d = distance_nm(cfg["lat"], cfg["lon"], lat, lon)
        if d <= cfg["radius_nm"]:
            yield ac, d


def run(cfg, once=False, verbose=False):
    """Main watch loop: poll the feed, alert on new overhead planes, sleep, repeat.
    With once=True it does a single poll and returns (handy for testing)."""
    seen = {}  # hex -> last alert time
    cooldown = cfg["cooldown_minutes"] * 60
    log(f"Watching {cfg['lat']}, {cfg['lon']} within {cfg['radius_nm']} nm"
        f" (below {cfg['max_altitude_ft'] or 'any'} ft), source={cfg['source']},"
        f" push={'ntfy:' + cfg['ntfy_topic'] if cfg.get('ntfy_topic') else 'console only'}")
    while True:
        try:
            aircraft = fetch_aircraft(cfg)
            hits = list(overhead(cfg, aircraft))
            if verbose:
                log(f"{len(aircraft)} aircraft in query area, {len(hits)} overhead")
            now = time.time()
            # Closest plane first, so if several pass at once the nearest alert arrives first.
            for ac, d in sorted(hits, key=lambda x: x[1]):
                # Each aircraft has a unique ICAO 24-bit "hex" address; it's how we spot repeats.
                key = ac.get("hex")
                if key and now - seen.get(key, 0) < cooldown:
                    continue
                seen[key] = now
                notify(cfg, *describe(ac, d))
            # Forget planes whose cooldown has expired so the dict doesn't grow forever.
            seen = {k: t for k, t in seen.items() if now - t < cooldown}
        except Exception as e:
            # Network hiccups and feed outages are normal; log them and try again next poll.
            log(f"poll error: {e}")
        if once:
            return
        time.sleep(cfg["poll_seconds"])


# ---------------------------------------------------------------------------
# Relay server (--serve). Browsers can't call most flight-data feeds directly
# (they block cross-origin requests), so this small HTTP server serves the web
# app from the repo root and fetches flight data, weather and photos on its
# behalf. Run it on a computer at home and open it from any device on the Wi-Fi.
# ---------------------------------------------------------------------------
# The web app's files live one folder up from scanner/.
WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
# Short-lived cache of feed responses, shared by all request threads, so several
# open browser tabs polling the same spot cost one upstream request every 5 s.
_cache = {}
_cache_lock = threading.Lock()


class RelayHandler(SimpleHTTPRequestHandler):
    """Serves the web app and /api/aircraft?lat=&lon=&r= (flight data with CORS allowed)."""
    # Set by serve() before the server starts; class-level so every handler sees it.
    cfg = None

    def __init__(self, *a, **kw):
        # Serve static files from the repo root instead of the current directory.
        super().__init__(*a, directory=WEB_DIR, **kw)

    def log_message(self, fmt, *args):
        """Silence the default one-line-per-request access log."""
        pass

    def end_headers(self):
        """Allow any origin, so the web app works even when loaded from another address."""
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def do_GET(self):
        """Route a GET: /api/metar, /api/photo and /api/aircraft are handled here,
        anything else is served as a static file from the web app folder."""
        url = urllib.parse.urlparse(self.path)
        # /api/metar?lat=&lon= : current weather reports (METARs) from airports within
        # about 1 degree of the location, from the US Aviation Weather Center.
        if url.path.rstrip("/") == "/api/metar":
            q = urllib.parse.parse_qs(url.query)
            try:
                lat, lon = float(q["lat"][0]), float(q["lon"][0])
                bbox = ",".join(f"{v:.2f}" for v in (lat - 1, lon - 1, lat + 1, lon + 1))
                return self._json(200, http_get_json(f"https://aviationweather.gov/api/data/metar?bbox={bbox}&format=json"))
            except (KeyError, ValueError):
                return self._json(400, {"error": "need lat, lon"})
            except Exception as e:
                return self._json(502, {"error": str(e)})
        if url.path.rstrip("/") == "/api/photo":
            return self._photo(urllib.parse.parse_qs(url.query))
        if url.path.rstrip("/") != "/api/aircraft":
            # Never expose the scanner folder (it may contain config.json with your ntfy topic).
            if url.path.startswith("/scanner"):
                return self.send_error(404)
            return super().do_GET()
        # /api/aircraft?lat=&lon=&r= : planes within r nm (clamped to 1..50) of the point.
        q = urllib.parse.parse_qs(url.query)
        try:
            lat, lon = float(q["lat"][0]), float(q["lon"][0])
            r = min(50, max(1, math.ceil(float(q.get("r", ["10"])[0]))))
        except (KeyError, ValueError):
            return self._json(400, {"error": "need lat, lon, r"})
        # Rounding to 0.01 degree (about 1 km) lets nearby requests share a cache entry.
        key = (round(lat, 2), round(lon, 2), r)
        with _cache_lock:
            hit = _cache.get(key)
        if hit and time.time() - hit[0] < 5:
            body = hit[1]
        else:
            try:
                # With a local receiver, return everything it hears; the app filters by distance.
                if self.cfg["source"] == "local":
                    ac, src = http_get_json(self.cfg["local_url"]).get("aircraft", []), "local"
                else:
                    ac, src = fetch_point(lat, lon, r, self.cfg["source"])
            except Exception as e:
                return self._json(502, {"error": str(e)})
            body = json.dumps({"ac": ac, "source": src}).encode()
            with _cache_lock:
                _cache[key] = (time.time(), body)
        self._send(200, body)

    def _photo(self, q):
        """/api/photo?hex=&reg=[&src=airportdata] : proxy a plane-photo lookup by ICAO hex
        and optional registration, from Planespotters (default) or Airport-Data.com."""
        import re
        hex_ = q.get("hex", [""])[0].lower()
        reg = q.get("reg", [""])[0].upper()
        # Validate strictly before putting user input into an upstream URL.
        if not re.fullmatch(r"[0-9a-f]{6}", hex_) or (reg and not re.fullmatch(r"[A-Z0-9-]{1,10}", reg)):
            return self._json(400, {"error": "need hex"})
        if q.get("src", [""])[0] == "airportdata":
            upstream = f"https://airport-data.com/api/ac_thumb.json?m={hex_.upper()}&n=1" + (f"&r={reg}" if reg else "")
        else:
            upstream = f"https://api.planespotters.net/pub/photos/hex/{hex_}" + (f"?reg={reg}" if reg else "")
        try:
            data = http_get_json(upstream)
        except Exception as e:
            return self._json(502, {"error": str(e)})
        self._json(200, data)

    def _json(self, code, obj):
        """Send obj as a JSON response with the given HTTP status."""
        self._send(code, json.dumps(obj).encode())

    def _send(self, code, body):
        """Send raw JSON bytes. no-store stops browsers caching live flight data."""
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def serve(cfg, port, verbose):
    """Run the relay + web app server on the given port, forever. If a location is
    configured, the alert loop also runs in a background thread."""
    RelayHandler.cfg = cfg
    # 0.0.0.0 = listen on every network interface so phones on the same Wi-Fi can connect.
    srv = ThreadingHTTPServer(("0.0.0.0", port), RelayHandler)
    host = os.uname().nodename if hasattr(os, "uname") else "this-computer"
    log(f"Relay + web app on http://{host}:{port}/ (use this address on devices on your Wi-Fi)")
    if cfg["lat"] is not None and cfg["lon"] is not None:
        threading.Thread(target=run, args=(cfg, False, verbose), daemon=True).start()
    else:
        log("No --lat/--lon given: serving the app and relay only, no background alerts")
    srv.serve_forever()


def load_config(args, need_location=True):
    """Merge settings: DEFAULTS, then config.json, then command-line flags (highest wins).
    Exits with a message if the location is missing (when required) or the source is unknown."""
    cfg = dict(DEFAULTS)
    if args.config:
        with open(args.config) as f:
            # Keys starting with "_" are treated as comments in config.json and ignored.
            cfg.update({k: v for k, v in json.load(f).items() if not k.startswith("_")})
    for k in ("lat", "lon", "radius_nm", "max_altitude_ft", "poll_seconds",
              "cooldown_minutes", "source", "local_url", "ntfy_topic", "ntfy_server"):
        # argparse sets unspecified flags to None, so only flags the user actually typed override.
        v = getattr(args, k)
        if v is not None:
            cfg[k] = v
    if need_location and (cfg["lat"] is None or cfg["lon"] is None):
        sys.exit("Set your location: --lat/--lon or \"lat\"/\"lon\" in config.json")
    if cfg["source"] not in ("auto", "local", *PUBLIC_SOURCES):
        sys.exit(f"Unknown source {cfg['source']!r}")
    return cfg


def main():
    """Parse command-line flags, then either run the relay server (--serve) or the watch loop."""
    p = argparse.ArgumentParser(description="Notify when a plane flies overhead.")
    p.add_argument("--config")
    p.add_argument("--lat", type=float)
    p.add_argument("--lon", type=float)
    p.add_argument("--radius-nm", dest="radius_nm", type=float)
    p.add_argument("--max-altitude-ft", dest="max_altitude_ft", type=int)
    p.add_argument("--poll-seconds", dest="poll_seconds", type=int)
    p.add_argument("--cooldown-minutes", dest="cooldown_minutes", type=int)
    p.add_argument("--source", choices=["auto", "local", *PUBLIC_SOURCES])
    p.add_argument("--local-url", dest="local_url")
    p.add_argument("--ntfy-topic", dest="ntfy_topic")
    p.add_argument("--ntfy-server", dest="ntfy_server")
    p.add_argument("--once", action="store_true", help="poll once and exit")
    p.add_argument("--serve", type=int, metavar="PORT",
                   help="also serve the web app and a flight-data relay on this port (e.g. 8080)")
    p.add_argument("--verbose", "-v", action="store_true")
    args = p.parse_args()
    try:
        if args.serve:
            serve(load_config(args, need_location=False), args.serve, args.verbose)
        else:
            run(load_config(args), once=args.once, verbose=args.verbose)
    # Ctrl+C: exit quietly instead of printing a traceback.
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
