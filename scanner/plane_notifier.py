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

DEFAULTS = {
    "lat": None,
    "lon": None,
    "radius_nm": 2.0,           # how close counts as "overhead" (nautical miles)
    "max_altitude_ft": 20000,   # ignore planes higher than this (null = no limit)
    "poll_seconds": 15,
    "cooldown_minutes": 30,     # don't re-alert for the same aircraft within this time
    "source": "auto",           # auto | adsb.lol | airplanes.live | local
    "local_url": "http://localhost/tar1090/data/aircraft.json",
    "ntfy_topic": None,         # e.g. "karim-planes-8f3k2"; subscribe in the ntfy app
    "ntfy_server": "https://ntfy.sh",
    "include_ground": False,
}

PUBLIC_SOURCES = {
    "adsb.lol": "https://api.adsb.lol/v2/point/{lat}/{lon}/{r}",
    "airplanes.live": "https://api.airplanes.live/v2/point/{lat}/{lon}/{r}",
    "adsb.fi": "https://opendata.adsb.fi/api/v2/lat/{lat}/lon/{lon}/dist/{r}",
}

USER_AGENT = "overhead-plane-notifier/1.0"


def log(msg):
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)


def http_get_json(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def distance_nm(lat1, lon1, lat2, lon2):
    r_nm = 3440.065
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r_nm * math.asin(math.sqrt(a))


def fetch_point(lat, lon, r_nm, source="auto"):
    """Fetch aircraft within r_nm of a point from public feeds. Returns (aircraft, source_name)."""
    names = list(PUBLIC_SOURCES) if source in ("auto", "local") else [source]
    errors = []
    for name in names:
        url = PUBLIC_SOURCES[name].format(lat=round(lat, 4), lon=round(lon, 4), r=int(r_nm))
        try:
            data = http_get_json(url)
            return data.get("ac") or data.get("aircraft") or [], name
        except Exception as e:  # try the next source
            errors.append(f"{name}: {e}")
    raise RuntimeError("all sources failed: " + "; ".join(errors))


def fetch_aircraft(cfg):
    """Return a list of aircraft dicts (readsb JSON format)."""
    if cfg["source"] == "local":
        data = http_get_json(cfg["local_url"])
        return data.get("aircraft", [])
    # Query a little wider than the alert radius so distance math is done locally.
    return fetch_point(cfg["lat"], cfg["lon"], max(1, math.ceil(cfg["radius_nm"]) + 1), cfg["source"])[0]


def _load_type_names():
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
    name = TYPE_NAMES.get(code) or " ".join(w if any(c.isdigit() for c in w) else w.capitalize() for w in desc.split())
    if code and name:
        return f"{code} – {name}"
    return code or name or "Unknown type"


def describe(ac, dist):
    callsign = (ac.get("flight") or "").strip() or ac.get("r") or ac.get("hex", "?").upper()
    kind = type_label(ac)

    alt = ac.get("alt_baro", ac.get("alt_geom"))
    if alt == "ground":
        alt_s = "on ground"
    elif isinstance(alt, (int, float)):
        alt_s = f"{int(alt):,} ft"
    else:
        alt_s = "altitude unknown"

    gs = ac.get("gs")
    spd_s = f"{gs:.0f} kt ({gs * 1.15078:.0f} mph)" if isinstance(gs, (int, float)) else "speed unknown"

    rate = ac.get("baro_rate") or ac.get("geom_rate")
    trend = ""
    if isinstance(rate, (int, float)):
        trend = " climbing" if rate > 300 else " descending" if rate < -300 else " level"

    extras = []
    if ac.get("r"):
        extras.append(f"Reg {ac['r']}")
    if ac.get("ownOp"):
        extras.append(ac["ownOp"])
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
    link = f"https://globe.adsb.lol/?icao={ac.get('hex', '')}"
    return title, "\n".join(lines), link


def notify_ntfy(cfg, title, body, link):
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
    print("\n" + title + "\n" + body + "\n" + link + "\n", flush=True)
    if cfg.get("ntfy_topic"):
        try:
            notify_ntfy(cfg, title, body, link)
        except Exception as e:
            log(f"ntfy send failed: {e}")


def overhead(cfg, aircraft):
    """Yield (ac, distance) for aircraft that count as overhead."""
    for ac in aircraft:
        lat, lon = ac.get("lat"), ac.get("lon")
        if lat is None or lon is None:
            continue
        alt = ac.get("alt_baro", ac.get("alt_geom"))
        if alt == "ground" and not cfg["include_ground"]:
            continue
        if cfg["max_altitude_ft"] and isinstance(alt, (int, float)) and alt > cfg["max_altitude_ft"]:
            continue
        d = distance_nm(cfg["lat"], cfg["lon"], lat, lon)
        if d <= cfg["radius_nm"]:
            yield ac, d


def run(cfg, once=False, verbose=False):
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
            for ac, d in sorted(hits, key=lambda x: x[1]):
                key = ac.get("hex")
                if key and now - seen.get(key, 0) < cooldown:
                    continue
                seen[key] = now
                notify(cfg, *describe(ac, d))
            seen = {k: t for k, t in seen.items() if now - t < cooldown}
        except Exception as e:
            log(f"poll error: {e}")
        if once:
            return
        time.sleep(cfg["poll_seconds"])


WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
_cache = {}
_cache_lock = threading.Lock()


class RelayHandler(SimpleHTTPRequestHandler):
    """Serves the web app and /api/aircraft?lat=&lon=&r= (flight data with CORS allowed)."""
    cfg = None

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=WEB_DIR, **kw)

    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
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
            if url.path.startswith("/scanner"):
                return self.send_error(404)
            return super().do_GET()
        q = urllib.parse.parse_qs(url.query)
        try:
            lat, lon = float(q["lat"][0]), float(q["lon"][0])
            r = min(50, max(1, math.ceil(float(q.get("r", ["10"])[0]))))
        except (KeyError, ValueError):
            return self._json(400, {"error": "need lat, lon, r"})
        key = (round(lat, 2), round(lon, 2), r)
        with _cache_lock:
            hit = _cache.get(key)
        if hit and time.time() - hit[0] < 5:
            body = hit[1]
        else:
            try:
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
        import re
        hex_ = q.get("hex", [""])[0].lower()
        reg = q.get("reg", [""])[0].upper()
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
        self._send(code, json.dumps(obj).encode())

    def _send(self, code, body):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def serve(cfg, port, verbose):
    RelayHandler.cfg = cfg
    srv = ThreadingHTTPServer(("0.0.0.0", port), RelayHandler)
    host = os.uname().nodename if hasattr(os, "uname") else "this-computer"
    log(f"Relay + web app on http://{host}:{port}/ (use this address on devices on your Wi-Fi)")
    if cfg["lat"] is not None and cfg["lon"] is not None:
        threading.Thread(target=run, args=(cfg, False, verbose), daemon=True).start()
    else:
        log("No --lat/--lon given: serving the app and relay only, no background alerts")
    srv.serve_forever()


def load_config(args, need_location=True):
    cfg = dict(DEFAULTS)
    if args.config:
        with open(args.config) as f:
            cfg.update({k: v for k, v in json.load(f).items() if not k.startswith("_")})
    for k in ("lat", "lon", "radius_nm", "max_altitude_ft", "poll_seconds",
              "cooldown_minutes", "source", "local_url", "ntfy_topic", "ntfy_server"):
        v = getattr(args, k)
        if v is not None:
            cfg[k] = v
    if need_location and (cfg["lat"] is None or cfg["lon"] is None):
        sys.exit("Set your location: --lat/--lon or \"lat\"/\"lon\" in config.json")
    if cfg["source"] not in ("auto", "local", *PUBLIC_SOURCES):
        sys.exit(f"Unknown source {cfg['source']!r}")
    return cfg


def main():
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
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
