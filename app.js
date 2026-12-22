/* Overhead: notifies you when an aircraft passes over your location. */
"use strict";
// app.js has two halves:
//  1. Pure logic (distance maths, classifying planes, alert rules, weather parsing).
//     It touches no browser APIs, so it is exported for Node tests at the bottom.
//  2. The browser app (inside `app()`): settings, polling the feeds, drawing the
//     radar canvas, the plane list, alerts, the photo pane, the weather pane and the log.
// Aircraft objects everywhere use the readsb v2 JSON field names: hex (ICAO address),
// flight (callsign), r (registration), t (type code), lat/lon, alt_baro (ft),
// gs (ground speed, kt), track (degrees), baro_rate (ft/min), squawk, dbFlags.

// Every setting and its default. Saved settings in localStorage are merged over these,
// so a new setting added in an update just picks up its default.
//   radiusNm     how close counts as "overhead" (nautical miles)
//   maxAltFt     ignore planes above this altitude (0 = no limit)
//   viewNm       radar range shown on screen
//   cooldownMin  minutes before the same plane can alert again
//   trailSec     how many seconds of breadcrumb trail to draw
//   approachSec  warn this many seconds before a plane reaches you
//   cloudMaxFt   only clouds with a base at or below this are drawn
//   sweep        rotating radar sweep (off by default if the OS asks for reduced motion)
//   alert*       extra alerts for emergencies, military aircraft and helicopters
//   watchlist    tail numbers / callsigns / hex codes that always get a special alert
//   source       "auto", a feed name, or "local" (your own receiver at localUrl)
//   relayUrl     optional relay server that fetches feeds for the browser (CORS)
//   ntfy         optional ntfy.sh topic for phone push alerts
//   autoLocate   refresh your location every time the app opens
//   places       saved places [{ id, name, lat, lon }]; place = id of the one in use, or null for "where I am"
//   rules        custom alert rules (see matchRule in extras.js); onlyRules mutes ordinary alerts
//   quiet*       no alerts between quietFrom and quietTo, except emergencies
//   speak        say alerts aloud
//   rareAlerts   alert for a type you've never seen, or haven't for a month
//   transits     alert when a plane may cross the Sun or Moon
const DEFAULTS = {
  lat: null, lon: null,
  radiusNm: 2, maxAltFt: 20000, viewNm: 10, cooldownMin: 30, trails: true, trailSec: 15,
  approach: true, approachSec: 60, mapUnderlay: true, weather: true, clouds: true, cloudMaxFt: 8000,
  sweep: !(typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches),
  alertEmergency: true, alertMilitary: true, alertHeli: true, watchlist: "",
  source: "auto", localUrl: "", relayUrl: "", ntfy: "", autoLocate: true,
  places: [], place: null, rules: [], onlyRules: false, quiet: false, quietFrom: "22:00", quietTo: "07:00",
  speak: false, rareAlerts: true, transits: true,
};
// Public feeds in the order "Automatic" tries them. The first that answers is remembered.
const SOURCES = {
  "airplanes.live": (lat, lon, r) => `https://api.airplanes.live/v2/point/${lat}/${lon}/${r}`,
  "adsb.lol": (lat, lon, r) => `https://api.adsb.lol/v2/point/${lat}/${lon}/${r}`,
  "adsb.fi": (lat, lon, r) => `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${r}`,
  "opensky": null, // special-cased: different format and a small free quota
};
// How often to poll the flight-data feed normally, in milliseconds.
const POLL_MS = 10000;
const TRAIL_POLL_MS = 3000; // faster updates while breadcrumb trails are on
const OPENSKY_POLL_MS = 240000; // anonymous OpenSky allows ~400 requests/day

/** Convert an OpenSky /states/all response into readsb-style aircraft objects. */
// OpenSky sends each plane as an array: [0] hex, [1] callsign, [5] lon, [6] lat,
// [7] baro altitude m, [8] on ground, [9] speed m/s, [10] track, [11] vertical rate m/s,
// [13] GPS altitude m. Convert metres to feet, m/s to knots and m/s to ft/min.
function fromOpenSky(d) {
  return (d.states || []).map(st => ({
    hex: st[0], flight: st[1], lon: st[5], lat: st[6],
    alt_baro: st[8] ? "ground" : (st[7] != null ? st[7] * 3.28084 : (st[13] != null ? st[13] * 3.28084 : undefined)),
    gs: st[9] != null ? st[9] * 1.94384 : undefined,
    track: st[10], baro_rate: st[11] != null ? st[11] * 196.85 : undefined,
  }));
}

/* ---------- pure logic (also used by tests) ---------- */

/** Great-circle (haversine) distance between two points, in nautical miles. */
function distanceNm(lat1, lon1, lat2, lon2) {
  // R is the Earth's mean radius in nautical miles.
  const R = 3440.065, rad = Math.PI / 180;
  const dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Initial compass bearing from point 1 to point 2, 0-360 degrees (0 = north, 90 = east). */
function bearingDeg(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * rad) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) -
            Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lon2 - lon1) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

/** Altitude in feet (barometric preferred, then GPS), "ground", or null if unknown. */
function altitudeOf(ac) {
  const a = ac.alt_baro ?? ac.alt_geom;
  return a === "ground" ? "ground" : (typeof a === "number" ? a : null);
}

/** Annotate aircraft with distance/bearing and whether they count as overhead. */
function classify(aircraft, s) {
  return aircraft
    .filter(ac => typeof ac.lat === "number" && typeof ac.lon === "number")
    .map(ac => {
      const dist = distanceNm(s.lat, s.lon, ac.lat, ac.lon);
      const alt = altitudeOf(ac);
      // Overhead = inside the alert radius, airborne, and below the altitude cap (if set).
      const overhead = dist <= s.radiusNm && alt !== "ground" &&
        !(s.maxAltFt > 0 && typeof alt === "number" && alt > s.maxAltFt);
      return { ac, dist, brg: bearingDeg(s.lat, s.lon, ac.lat, ac.lon), alt, overhead };
    })
    .sort((a, b) => a.dist - b.dist);
}

// ICAO type designator -> model name (aircraft_types.json, loaded by the app).
let TYPE_NAMES = {};
function setTypeNames(t) { TYPE_NAMES = t || {}; }
// Tidy an ALL-CAPS feed description ("BOEING 737-800") while leaving model numbers alone.
const titleCase = s => s.split(" ").map(w => /\d/.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase()).join(" ");
/** "B738 – Boeing 737-800" style label from the ICAO type code, falling back to whatever is known. */
function typeLabel(ac) {
  const name = TYPE_NAMES[ac.t] || (ac.desc ? titleCase(ac.desc) : "");
  if (ac.t && name) return `${ac.t} – ${name}`;
  return ac.t || name || "Unknown type";
}

/** Human-readable text for one plane: callsign, type, altitude (with ↑/↓ for climbing or
 *  descending faster than 300 ft/min), speed, plus the notification title, body and map link. */
function describe(p) {
  const ac = p.ac;
  // Best available name: callsign, else registration (tail number), else ICAO hex.
  const callsign = (ac.flight || "").trim() || ac.r || (ac.hex || "?").toUpperCase();
  const kind = typeLabel(ac);
  const alt = p.alt === "ground" ? "on ground" :
    p.alt == null ? "altitude unknown" : `${Math.round(p.alt).toLocaleString("en-US")} ft`;
  const rate = ac.baro_rate ?? ac.geom_rate;
  const trend = typeof rate === "number" ? (rate > 300 ? " ↑" : rate < -300 ? " ↓" : "") : "";
  const speed = typeof ac.gs === "number" ? `${Math.round(ac.gs)} kt (${Math.round(ac.gs * 1.15078)} mph)` : "speed unknown";
  // Bit 0 of dbFlags marks military aircraft in the readsb database.
  const extras = [ac.r && `Reg ${ac.r}`, ac.ownOp, (ac.dbFlags & 1) && "Military"].filter(Boolean);
  return {
    callsign, kind, alt: alt + trend, speed,
    title: `${callsign} overhead`,
    body: `${kind}\n${alt}${trend} · ${speed}\n${p.dist.toFixed(1)} nm away` + (extras.length ? `\n${extras.join(" · ")}` : ""),
    link: `https://globe.adsb.lol/?icao=${ac.hex || ""}`,
  };
}

/** Returns the overhead planes that should alert now, and updates `seen` (hex -> ms). */
function dueAlerts(planes, seen, cooldownMin, now) {
  const due = [];
  for (const p of planes) {
    if (!p.overhead) continue;
    // Each plane alerts once per cooldown; the hex address identifies it across polls.
    const key = p.ac.hex || describe(p).callsign;
    if (now - (seen[key] || 0) < cooldownMin * 60000) continue;
    seen[key] = now;
    due.push(p);
  }
  // Forget planes whose cooldown has expired so `seen` (saved in localStorage) stays small.
  for (const k of Object.keys(seen)) if (now - seen[k] > cooldownMin * 60000) delete seen[k];
  return due;
}

/** Airports ([code, name, lat, lon, size 1-3]) sorted by distance, within maxNm. */
function nearbyAirports(list, lat, lon, maxNm) {
  // Cheap first pass: one degree of latitude is 60 nm, so skip anything clearly too far
  // north or south before doing the trig.
  const dLat = maxNm / 60 + 0.1;
  return list
    .filter(a => Math.abs(a[2] - lat) <= dLat)
    .map(a => ({ code: a[0], name: a[1], size: a[4],
      dist: distanceNm(lat, lon, a[2], a[3]), brg: bearingDeg(lat, lon, a[2], a[3]) }))
    .filter(a => a.dist <= maxNm)
    .sort((a, b) => a.dist - b.dist);
}
/** Navaids ([ident, name, lat, lon, type, kHz]) within maxNm. */
function nearbyNavaids(list, lat, lon, maxNm) {
  const dLat = maxNm / 60 + 0.1;
  return list
    .filter(n => Math.abs(n[2] - lat) <= dLat)
    .map(n => ({ id: n[0], name: n[1], type: n[4], khz: n[5],
      dist: distanceNm(lat, lon, n[2], n[3]), brg: bearingDeg(lat, lon, n[2], n[3]) }))
    .filter(n => n.dist <= maxNm);
}
/**
 * Evenly spaced breadcrumb dots (one per `stepMs`) along a position history
 * [{t, lat, lon}] sorted by time, interpolating between reported positions.
 * Excludes the newest point (the aircraft icon sits there).
 */
function trailDots(list, now, keepMs, stepMs = 1000) {
  if (list.length < 2) return [];
  const newest = list[list.length - 1].t;
  const start = Math.max(list[0].t, now - keepMs);
  const dots = [];
  let i = 0;
    // Walk back from the newest pair of points until we find the pair that brackets
    // time t, then interpolate linearly between them.
  for (let t = newest - stepMs; t >= start; t -= stepMs) {
    while (i < list.length - 2 && list[list.length - 2 - i].t > t) i++;
    const b = list[list.length - 1 - i], a = list[list.length - 2 - i];
    if (!a || a.t > t) break;
    const f = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
    dots.push({ t, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
  }
  return dots;
}
// ICAO type codes of common helicopters, for the helicopter alert (in addition to
// the feed's own category "A7" = rotorcraft).
const HELI_TYPES = new Set(("H60 S70 R22 R44 R66 AS50 AS55 AS65 EC20 EC30 EC35 EC45 EC55 EC75 H160 B06 B505 B407 B427 B429 B430 " +
  "B412 B212 B222 B230 UH1 S76 S92 A109 A119 A139 A169 A189 H47 H64 MD60 H500 BK17 NH90 AS32 MI8 KA32 R300 EN48 CABR").split(" "));
// Transponder codes pilots set in an emergency.
const EMERGENCY_SQUAWKS = { "7500": "hijack", "7600": "radio failure", "7700": "emergency" };

/** Why an aircraft deserves a special alert (or null). Highest priority first. */
function specialKind(ac, s) {
  const sq = String(ac.squawk || "");
  if (s.alertEmergency !== false && (EMERGENCY_SQUAWKS[sq] || (ac.emergency && ac.emergency !== "none"))) {
    const what = EMERGENCY_SQUAWKS[sq] || String(ac.emergency).replace(/_/g, " ");
    // `tag` and `priority` are used for ntfy push alerts: an emoji tag, and urgency 1-5 (5 = max).
    return { kind: "emergency", label: `EMERGENCY${sq && EMERGENCY_SQUAWKS[sq] ? " " + sq : ""} (${what})`, emoji: "🚨", tag: "rotating_light", priority: 5 };
  }
  // Watchlist entries can be separated by spaces, commas or semicolons, and match
  // registration, callsign or hex code.
  const watch = String(s.watchlist || "").toUpperCase().split(/[\s,;]+/).filter(Boolean);
  const ids = [ac.r, (ac.flight || "").trim(), ac.hex].filter(Boolean).map(x => String(x).toUpperCase());
  if (watch.length && ids.some(id => watch.includes(id))) return { kind: "watch", label: "Watchlist", emoji: "⭐", tag: "star", priority: 4 };
  if (s.alertMilitary !== false && (ac.dbFlags & 1)) return { kind: "military", label: "Military", emoji: "🎖", tag: "military_helmet", priority: 4 };
  if (s.alertHeli !== false && (ac.category === "A7" || HELI_TYPES.has(ac.t))) return { kind: "heli", label: "Helicopter", emoji: "🚁", tag: "helicopter", priority: 4 };
  return null;
}

/**
 * Closest point of approach to (lat, lon) assuming constant ground speed and track.
 * Returns { t: seconds until CPA, d: CPA distance nm, lat, lon } or null if not moving / moving away.
 */
function approachOf(ac, lat, lon) {
  // Planes slower than 30 kt are on the ground or hovering; no useful prediction.
  if (typeof ac.gs !== "number" || typeof ac.track !== "number" || ac.gs < 30) return null;
  // Work on a flat local grid in nautical miles centred on you (fine over a few dozen nm).
  const kx = 60 * Math.cos(lat * Math.PI / 180);         // nm per degree of longitude
  const x = (ac.lon - lon) * kx, y = (ac.lat - lat) * 60;  // nm east / north of you
  const v = ac.gs / 3600, tr = ac.track * Math.PI / 180;   // nm per second
  const vx = v * Math.sin(tr), vy = v * Math.cos(tr);
  // Time when the plane is closest: minimise |position + velocity * t|.
  const t = -(x * vx + y * vy) / (v * v);
  // Negative time means the closest point is already behind it (moving away).
  if (t <= 0) return null;
  const cx = x + vx * t, cy = y + vy * t;
  return { t, d: Math.hypot(cx, cy), lat: lat + cy / 60, lon: lon + cx / kx };
}

/** Nearest METAR station (with an observation) to lat/lon from an aviationweather.gov JSON array. */
function nearestMetar(list, lat, lon) {
  return (list || []).filter(m => typeof m.lat === "number" && m.rawOb)
    .map(m => ({ m, d: distanceNm(lat, lon, m.lat, m.lon) })).sort((a, b) => a.d - b.d)[0] || null;
}
// How much of the sky each METAR cloud code covers, from 0 (clear) to 4 (overcast).
// VV (vertical visibility) means the sky is obscured, so it counts as overcast.
const COVER_RANK = { SKC: 0, CLR: 0, NSC: 0, NCD: 0, CAVOK: 0, FEW: 1, SCT: 2, BKN: 3, OVC: 4, OVX: 4, VV: 4 };
/** Cloud picture from a METAR: the densest layer with a base at or below maxFt. */
function cloudState(metar, maxFt) {
  const layers = ((metar && metar.clouds) || []).filter(c => c && c.cover)
    .map(c => ({ cover: c.cover, base: typeof c.base === "number" ? c.base : null }));
  const low = layers.filter(c => COVER_RANK[c.cover] > 0 && (c.base == null || c.base <= maxFt));
  const rank = low.reduce((r, c) => Math.max(r, COVER_RANK[c.cover] ?? 0), 0);
  return { level: ["clear", "few", "sct", "bkn", "ovc"][rank], layers, low };
}

/** Summaries for the daily log: hourly counts and most common types. */
function logStats(entries) {
  const hours = Array(24).fill(0), types = new Map();
  for (const e of entries) {
    hours[new Date(e.t).getHours()]++;
    const k = e.type || "Unknown";
    types.set(k, (types.get(k) || 0) + 1);
  }
  return { total: entries.length, hours, topTypes: [...types].sort((a, b) => b[1] - a[1]).slice(0, 5) };
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
/** Nearest 8-point compass direction for a bearing, e.g. 100 -> "E". */
const compass = deg => COMPASS[Math.round(deg / 45) % 8];

// Under Node (tests) export the pure functions; in the browser `module` doesn't exist.
if (typeof module !== "undefined") {
  module.exports = { distanceNm, bearingDeg, classify, describe, dueAlerts, fromOpenSky, nearbyAirports, nearbyNavaids, setTypeNames, typeLabel, trailDots, specialKind, logStats, approachOf, nearestMetar, cloudState };
}

/* ---------- browser app ---------- */

// Everything below only runs in a browser. It's wrapped in one function so its
// variables don't leak into the page's global scope.
if (typeof window !== "undefined") (function app() {
  // The calculations behind the plane details, look-up tools, logbook and rules (extras.js).
  const X = OverheadExtras;
  // Shorthand for document.getElementById.
  const $ = id => document.getElementById(id);
  // Persistent state lives in localStorage:
  //   overhead.settings     the settings object (merged over DEFAULTS)
  //   overhead.seen         hex -> last alert time, for the cooldown
  //   overhead.history      the alert log
  //   overhead.seenSpecial  last special-alert time per plane
  let settings = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem("overhead.settings") || "{}"));
  let seen = JSON.parse(localStorage.getItem("overhead.seen") || "{}");
  let history = JSON.parse(localStorage.getItem("overhead.history") || "[]");
  const seenSpecial = JSON.parse(localStorage.getItem("overhead.seenSpecial") || "{}");
  // The latest classified planes from the most recent poll (see classify()).
  let planes = [];
  let planeXY = [], selectedHex = null;   // tap-to-select on the radar
  // Breadcrumb trails: hex -> [{t, lat, lon}], kept for settings.trailSec seconds.
  const trails = new Map();
  /** Add each plane's newest position to its trail, and drop points older than the window. */
  function recordTrails() {
    const now = Date.now(), keep = (settings.trailSec || 15) * 1000;
    for (const p of planes) {
      const key = p.ac.hex; if (!key) continue;
      // seen_pos = seconds since this position was received, so back-date it.
      const t = now - (p.ac.seen_pos || 0) * 1000;
      const list = trails.get(key) || [];
      const last = list[list.length - 1];
      if (!last || last.lat !== p.ac.lat || last.lon !== p.ac.lon) list.push({ t, lat: p.ac.lat, lon: p.ac.lon });
      trails.set(key, list);
    }
    for (const [k, list] of trails) {
      // keep one point older than the window so the oldest dots can be interpolated
      while (list.length > 1 && now - list[1].t > keep) list.shift();
      if (now - list[list.length - 1].t > keep) trails.delete(k);
    }
  }
  // Reference data, loaded in the background; the radar redraws when each arrives.
  // airports: [code, name, lat, lon, size]; navaids: [ident, name, lat, lon, type, kHz].
  let airports = [];
  fetch("aircraft_types.json").then(r => r.json()).then(t => { setTypeNames(t); renderList(); }).catch(() => {});
  let navaids = [];
  fetch("navaids.json").then(r => r.json()).then(n => { navaids = n; draw(); }).catch(() => {});
  fetch("airports.json").then(r => r.json()).then(a => { airports = a; draw(); }).catch(() => {});
  // Airline names, the airports used by route files, and size/seats/speed by type (see tools/build_data.py).
  let airlines = {}, routeAirports = {}, facts = {};
  fetch("airlines.json").then(r => r.json()).then(a => { airlines = a; renderList(); }).catch(() => {});
  fetch("route_airports.json").then(r => r.json()).then(a => { routeAirports = a; }).catch(() => {});
  fetch("aircraft_facts.json").then(r => r.json()).then(f => { facts = f; }).catch(() => {});
  // timer = polling timer; wakeLock keeps the screen on; swReg = service worker registration.
  let timer = null, wakeLock = null, swReg = null;

  const nativeApp = !!window.__ovNative;   // running inside the iOS/Mac app shell
  // The service worker (sw.js) lets the web version open offline and show notifications.
  // The native apps serve files themselves, so they skip it.
  if (!nativeApp && navigator.serviceWorker) {
    try { navigator.serviceWorker.register("sw.js").then(r => (swReg = r)).catch(() => {}); } catch {}
  }

  // On iPhone, Safari only allows notifications for web apps added to the Home Screen,
  // so show a hint when the page is open in a normal Safari tab.
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (isIOS && !standalone && !nativeApp) $("iosHint").hidden = false;

  /** Update the status line at the top; cls colours the dot ("live" = green, "err" = red, none = idle). */
  function setStatus(text, cls) {
    $("statusText").textContent = text;
    $("dot").className = "dot" + (cls ? " " + cls : "");
  }

  /* settings form */
  /** Copy the current settings into the settings form's fields. */
  function fillForm() {
    $("lat").value = settings.lat ?? ""; $("lon").value = settings.lon ?? "";
    $("radius").value = settings.radiusNm; $("maxAlt").value = settings.maxAltFt;
    $("viewR").value = settings.viewNm; $("cooldown").value = settings.cooldownMin;
    $("alertEmergency").checked = settings.alertEmergency !== false; $("alertMilitary").checked = settings.alertMilitary !== false;
    $("alertHeli").checked = settings.alertHeli !== false; $("watchlist").value = settings.watchlist || "";
    $("approach").checked = settings.approach !== false; $("approachSec").value = settings.approachSec ?? DEFAULTS.approachSec;
    $("mapUnderlay").checked = settings.mapUnderlay !== false; $("weather").checked = settings.weather !== false;
    $("clouds_on").checked = settings.clouds !== false; $("cloudMaxFt").value = settings.cloudMaxFt ?? DEFAULTS.cloudMaxFt; $("sweep_on").checked = settings.sweep !== false;
    $("autoLocate").checked = settings.autoLocate !== false; $("trails").checked = settings.trails !== false; $("trailSec").value = settings.trailSec ?? DEFAULTS.trailSec;
    $("source").value = settings.source; $("localUrl").value = settings.localUrl; $("relayUrl").value = settings.relayUrl || "";
    $("ntfy").value = settings.ntfy; $("localBox").hidden = settings.source !== "local";
    for (const id of ["quiet", "speak", "onlyRules", "rareAlerts", "transits"]) $(id).checked = !!settings[id];
    $("quietFrom").value = settings.quietFrom; $("quietTo").value = settings.quietTo;
  }
  /** Read the settings form back into `settings` (with defaults and minimums) and save it. */
  function readForm() {
    // Parse a number field; fall back to the default if it's empty or invalid.
    const num = (id, d) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : d; };
    settings = {
      ...settings,   // places and rules aren't form fields; they're edited by their own buttons
      lat: num("lat", null), lon: num("lon", null),
      radiusNm: num("radius", DEFAULTS.radiusNm), maxAltFt: num("maxAlt", DEFAULTS.maxAltFt),
      viewNm: num("viewR", DEFAULTS.viewNm), cooldownMin: num("cooldown", DEFAULTS.cooldownMin),
      alertEmergency: $("alertEmergency").checked, alertMilitary: $("alertMilitary").checked,
      alertHeli: $("alertHeli").checked, watchlist: $("watchlist").value.trim(),
      approach: $("approach").checked, approachSec: Math.max(10, num("approachSec", DEFAULTS.approachSec)),
      mapUnderlay: $("mapUnderlay").checked, weather: $("weather").checked,
      clouds: $("clouds_on").checked, cloudMaxFt: Math.max(500, num("cloudMaxFt", DEFAULTS.cloudMaxFt)), sweep: $("sweep_on").checked,
      autoLocate: $("autoLocate").checked, trails: $("trails").checked, trailSec: Math.max(3, num("trailSec", DEFAULTS.trailSec)),
      source: $("source").value, localUrl: $("localUrl").value.trim(), relayUrl: $("relayUrl").value.trim(), ntfy: $("ntfy").value.trim(),
      quiet: $("quiet").checked, quietFrom: $("quietFrom").value || DEFAULTS.quietFrom, quietTo: $("quietTo").value || DEFAULTS.quietTo,
      speak: $("speak").checked, onlyRules: $("onlyRules").checked, rareAlerts: $("rareAlerts").checked, transits: $("transits").checked,
    };
    // Coordinates typed over a saved place mean you're no longer at that place.
    const at = currentPlace();
    if (at && (at.lat !== settings.lat || at.lon !== settings.lon)) settings.place = null;
    saveSettings();
  }
  function saveSettings() { localStorage.setItem("overhead.settings", JSON.stringify(settings)); }
  // Sliders: show the value beside each label and apply changes right away.
  // Each slider id -> how to show its value next to the label.
  const SLIDER_TEXT = {
    radius: v => `${v} nm`, viewR: v => `${v} nm`, cooldown: v => `${v} min`,
    maxAlt: v => (+v === 0 ? "no limit" : `${(+v).toLocaleString("en-US")} ft`),
    trailSec: v => `${v} s`, approachSec: v => `${v} s`,
  };
  /** Refresh every slider's value label. */
  function showSliders() { for (const [id, f] of Object.entries(SLIDER_TEXT)) $(id + "Val").textContent = f($(id).value); }
  // "input" fires while dragging (live preview); "change" fires on release, when it's
  // worth redrawing the list and restarting the poll timer with the new settings.
  for (const id of Object.keys(SLIDER_TEXT)) {
    $(id).addEventListener("input", () => { showSliders(); readForm(); draw(); });
    $(id).addEventListener("change", () => { readForm(); draw(); renderList(); if (running) schedule(); });
  }
  fillForm(); showSliders();

  // Checkboxes and fields that take effect as soon as they change.
  $("sweep_on").onchange = () => { readForm(); startSweep(); };
  $("clouds_on").onchange = () => { readForm(); refreshMetar(true); setupClouds(); };
  $("cloudMaxFt").onchange = () => { readForm(); setupClouds(); };
  $("weather").onchange = () => { readForm(); draw(); };
  $("mapUnderlay").onchange = () => { readForm(); draw(); };
  $("autoLocate").onchange = () => readForm();
  for (const id of ["quiet", "quietFrom", "quietTo", "onlyRules", "rareAlerts", "transits"]) $(id).onchange = () => readForm();
  // Saying something straight away confirms it works, and browsers only allow speech after a tap.
  $("speak").onchange = () => { readForm(); if (settings.speak) speak("Spoken alerts are on."); };
  $("trails").onchange = () => { readForm(); draw(); if (running) schedule(); };
  $("source").onchange = () => ($("localBox").hidden = $("source").value !== "local");
  // Save: apply everything, flash "Saved", and poll at once if watching.
  $("saveBtn").onclick = () => {
    readForm(); $("saved").textContent = "Saved"; setTimeout(() => ($("saved").textContent = ""), 1500);
    renderPlaces(); draw(); refreshMetar(true); if (running) poll().then(schedule);
  };
  // Location: one helper used by the Settings button and the first-run prompt.
  // ok(lat, lon) or fail(message) is called exactly once; `guard` is our own 20 s
  // timeout in case the browser never answers (some never call back at all).
  function locate(ok, fail) {
    if (!navigator.geolocation) return fail("Location isn't available here. Type your latitude and longitude instead.");
    let done = false;
    const once = f => (...a) => { if (!done) { done = true; clearTimeout(guard); f(...a); } };
    const guard = setTimeout(once(() => fail("Couldn't get your location: it took too long.")), 20000);
    navigator.geolocation.getCurrentPosition(
      once(pos => ok(pos.coords.latitude, pos.coords.longitude)),
      once(err => fail("Couldn't get your location" + (err && err.message ? `: ${err.message}` : "."))),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }
  /** Use a new location: fill the form, save, redraw, refresh weather, and start
   *  (or restart) watching from there. */
  function applyLocation(lat, lon, place = null) {
    $("lat").value = (+lat).toFixed(5); $("lon").value = (+lon).toFixed(5);
    settings.place = place;
    readForm(); renderPlaces(); draw(); refreshMetar(true);
    lastFix = Date.now();
    if (running) poll().then(schedule); else startWatching();
  }
  // Settings > "Use my current location".
  $("locBtn").onclick = () => {
    $("locBtn").textContent = "Locating…";
    locate((lat, lon) => { $("locBtn").textContent = "Use my current location"; applyLocation(lat, lon); },
           msg => { $("locBtn").textContent = "Use my current location"; $("saved").textContent = msg; });
  };

  // First-run prompt: ask for a location right away instead of sending people to Settings.
  function askForLocation() {
    const dlg = $("locDialog");
    $("locMsg").textContent = ""; $("locManual").hidden = true;
    if (!dlg.open) dlg.showModal ? dlg.showModal() : dlg.setAttribute("open", "");
  }
  /** Close the location dialog (with a fallback for browsers without <dialog> support). */
  function closeLocDialog() { const dlg = $("locDialog"); dlg.close ? dlg.close() : dlg.removeAttribute("open"); }
  // Dialog buttons: use the device location, or type coordinates by hand.
  $("locUse").onclick = () => {
    $("locUse").disabled = true; $("locMsg").textContent = "Finding your location…";
    locate((lat, lon) => { $("locUse").disabled = false; applyLocation(lat, lon); closeLocDialog(); },
           msg => { $("locUse").disabled = false; $("locMsg").textContent = msg; $("locManual").hidden = false; });
  };
  $("locType").onclick = () => { $("locManual").hidden = false; $("dLat").focus(); };
  $("locSave").onclick = () => {
    const lat = parseFloat($("dLat").value), lon = parseFloat($("dLon").value);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) { $("locMsg").textContent = "Enter a latitude (−90 to 90) and longitude (−180 to 180), like 34.05 and −118.24."; return; }
    applyLocation(lat, lon); closeLocDialog();
  };

  /* notifications */
  /** The alerts button reads "Alerts on" once notification permission is granted. */
  function updateNotifBtn() {
    const ok = "Notification" in window && Notification.permission === "granted";
    $("notifBtn").textContent = ok ? "Alerts on" : "Enable alerts";
    $("notifBtn").disabled = ok;
  }
  updateNotifBtn();
  $("notifBtn").onclick = async () => {
    if (!("Notification" in window)) {
      return alert(isIOS ? "Add Overhead to your Home Screen first, then open it from there to enable alerts."
                         : "This browser doesn't support notifications.");
    }
    await Notification.requestPermission();
    updateNotifBtn();
  };

  /** Send one alert everywhere it should go: a system notification (via the service
   *  worker on the web, or the native shim in the apps), an ntfy push if a topic is set,
   *  and a vibration (longer for emergencies). `special` is a specialKind() result or similar. */
  async function sendAlert(d, special) {
    // Quiet hours: nothing but emergencies gets through (it's all still in the log).
    if (!d.test && !(special && special.kind === "emergency") && X.isQuiet(settings, new Date())) return;
    if (settings.speak && d.say) speak(d.say);
    if ("Notification" in window && Notification.permission === "granted") {
      // tag = title, so a repeat alert for the same plane replaces the old one instead of stacking.
      const opts = { body: d.body, icon: "icon-192.png", badge: "icon-192.png", tag: d.title, data: { url: d.link } };
      try {
        // Notifications via the service worker work in more places (Android Chrome needs it).
        const reg = nativeApp ? null : swReg || (await navigator.serviceWorker?.getRegistration());
        if (reg) await reg.showNotification(d.title, opts); else new Notification(d.title, opts);
      } catch (e) { console.warn("notification failed", e); }
    }
    if (settings.ntfy) {
      fetch(`https://ntfy.sh/${encodeURIComponent(settings.ntfy)}`, {
        method: "POST", body: d.body,
        // header values must be plain ASCII: drop emoji from the title
        headers: { Title: d.title.replace(/[^\x20-\x7E]/g, "").trim(), Tags: special ? `${special.tag},airplane` : "airplane",
                   Priority: String(special ? special.priority : 3), Click: d.link },
      }).catch(e => console.warn("ntfy failed", e));
    }
    if (navigator.vibrate) navigator.vibrate(special && special.kind === "emergency" ? [400, 100, 400, 100, 400] : [200, 100, 200]);
  }
  // "Send test alert" button: a made-up plane so you can check alerts work.
  $("testBtn").onclick = () => sendAlert({
    test: true, say: "United Airlines Boeing 737-900 overhead, 8,500 feet, from the west.",
    title: "UAL1234 overhead", link: "https://globe.adsb.lol/",
    body: "Boeing 737-900 (B739)\n8,500 ft ↓ · 245 kt (282 mph)\n0.8 nm away",
  });

  /* data */
  /** Fetch JSON with no caching, cookies or referrer. A network-level failure in the
   *  browser almost always means the site doesn't allow cross-origin requests (CORS),
   *  so say that; HTTP errors include the server's own error message if it sent one. */
  async function fetchJSON(url) {
    let r;
    try {
      r = await fetch(url, { cache: "no-store", referrerPolicy: "no-referrer", credentials: "omit" });
    } catch (e) {
      throw new Error("blocked by browser (no CORS)");
    }
    if (!r.ok) {
      let msg = `HTTP ${r.status}`;
      try { const j = await r.json(); if (j.error) msg += ` (${j.error})`; } catch {}
      throw new Error(msg);
    }
    return r.json();
  }
  // A relay (scanner --serve on your computer, or the Vercel api/aircraft function) fetches feeds server-side.
  // In the iOS/Mac app the native shell answers the same /api/... paths itself (window.__ovRelay).
  // Pages served by our own relay (anything but GitHub Pages over http/https) can use same-origin /api/.
  const servedByRelay = !/github\.io$/.test(location.hostname) && location.protocol.startsWith("http");
  // Which relay to use, in order: the native app's built-in one, the one set in Settings,
  // or the server this page came from. Empty string = no relay available.
  const relayBase = () => (window.__ovRelay || settings.relayUrl || (servedByRelay ? location.origin : "")).replace(/\/$/, "");
  /** Fetch aircraft around the saved location from one named source: "relay",
   *  "opensky", or a key of SOURCES. Always returns readsb-style aircraft objects. */
  async function fetchFrom(name) {
    const lat = settings.lat, lon = settings.lon;
    if (name === "relay") {
      if (!relayBase()) throw new Error("no relay URL set");
      // Ask for a little more than the radar range, capped at the relay's 50 nm limit.
      const r = Math.min(50, Math.ceil(Math.max(settings.viewNm, settings.radiusNm)) + 1);
      const d = await fetchJSON(`${relayBase()}/api/aircraft?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&r=${r}`);
      return d.ac || [];
    }
    if (name === "opensky") {
      // OpenSky wants a lat/lon box rather than a radius. A degree of longitude
      // shrinks with latitude, hence the cos().
      const dLat = settings.viewNm / 60, dLon = dLat / Math.cos(lat * Math.PI / 180);
      const q = `lamin=${(lat - dLat).toFixed(3)}&lomin=${(lon - dLon).toFixed(3)}&lamax=${(lat + dLat).toFixed(3)}&lomax=${(lon + dLon).toFixed(3)}`;
      return fromOpenSky(await fetchJSON(`https://opensky-network.org/api/states/all?${q}`));
    }
    const r = Math.min(250, Math.ceil(Math.max(settings.viewNm, settings.radiusNm)) + 1);
    const d = await fetchJSON(SOURCES[name](lat.toFixed(4), lon.toFixed(4), r));
    return d.ac || d.aircraft || [];
  }
  // The source that worked last time is tried first next time (remembered across launches).
  let workingSource = localStorage.getItem("overhead.workingSource");
  // The source that answered the latest poll, shown in the status line.
  let activeSource = null;
  /** Get the aircraft list from the chosen source, or in "auto" mode from the relay
   *  (if any) and then each public feed in turn. Throws with every source's error if all fail. */
  async function fetchAircraft() {
    if (settings.source === "local") {
      activeSource = "local";
      const d = await fetchJSON(settings.localUrl);
      return d.aircraft || d.ac || [];
    }
    let names = settings.source === "auto"
      ? [...(relayBase() ? ["relay"] : []), ...Object.keys(SOURCES)] : [settings.source];
    if (settings.source === "auto" && workingSource && names.includes(workingSource)) {
      names = [workingSource, ...names.filter(n => n !== workingSource)];
    }
    const errors = [];
    for (const n of names) {
      try {
        const ac = await fetchFrom(n);
        activeSource = n;
        if (workingSource !== n) { workingSource = n; localStorage.setItem("overhead.workingSource", n); }
        return ac;
      } catch (e) { errors.push(`${n}: ${e.message}`); }
    }
    activeSource = null;
    throw new Error(errors.join(" · "));
  }
  // Feeds like OpenSky don't include aircraft type: look it up (best effort, cached).
  const typeCache = JSON.parse(localStorage.getItem("overhead.types") || "{}");
  // Fills in type, description, registration and owner from hexdb.io when the feed left
  // them out. Failures are cached as null so a plane is only looked up once.
  async function enrich(ac) {
    if (ac.t || !ac.hex) return;
    const hex = ac.hex.toLowerCase();
    if (!(hex in typeCache)) {
      try {
        const d = await fetchJSON(`https://hexdb.io/api/v1/aircraft/${hex}`);
        typeCache[hex] = { t: d.ICAOTypeCode, desc: [d.Manufacturer, d.Type].filter(Boolean).join(" "), r: d.Registration, ownOp: d.RegisteredOwners };
      } catch { typeCache[hex] = null; }
      localStorage.setItem("overhead.types", JSON.stringify(typeCache));
    }
    // Only fill gaps; never overwrite what the feed itself said.
    if (typeCache[hex]) for (const [k, v] of Object.entries(typeCache[hex])) if (v && !ac[k]) ac[k] = v;
  }

  /** Queue the next poll. Polls are slower for OpenSky (tight free quota) and faster while
   *  trails are on (smoother dots). Uses setTimeout, not setInterval, so polls never overlap. */
  function schedule() {
    clearTimeout(timer);
    if (!running) return;
    timer = setTimeout(async () => { await poll(); schedule(); },
      activeSource === "opensky" ? OPENSKY_POLL_MS : settings.trails ? TRAIL_POLL_MS : POLL_MS);
  }

  /** One update cycle: fetch planes, fire any alerts that are due (overhead, special and
   *  approach), save the log, then refresh the list, log, radar and photo pane. */
  async function poll() {
    if (settings.lat == null || settings.lon == null) {
      setStatus("Set your location to start", "err"); askForLocation(); return;
    }
    try {
      planes = classify(await fetchAircraft(), settings);
      recordTrails(); recordProfiles(); recordFrame();
      const due = dueAlerts(planes, seen, settings.cooldownMin, Date.now());
      localStorage.setItem("overhead.seen", JSON.stringify(seen));
      // Every alert is also recorded in the log (newest first).
      const logEntry = (p, d, kind) => {
        const e = { t: Date.now(), title: d.title, body: d.body, link: d.link,
          kind, hex: p.ac.hex, r: p.ac.r, cs: (p.ac.flight || "").trim(), type: p.ac.t, alt: p.alt,
          airline: d.airline && d.airline.name, from: d.leg && d.leg.from[0], to: d.leg && d.leg.to[0] };
        history.unshift(e); keepForever(e);
      };
      // 1. Overhead alerts: planes inside the radius that haven't alerted within the cooldown.
      for (const p of due) {
        await enrich(p.ac);
        const d = await fullDescribe(p), sp = flagFor(p);
        if (sp) d.title = `${sp.emoji} ${d.title} · ${sp.label}`;
        logEntry(p, d, "overhead");
        if (!muted(sp)) sendAlert(d, sp);
      }
      // 2. Special alerts (emergency, watchlist, military, helicopter): anywhere on the radar.
      // special alerts fire anywhere within radar range, once per aircraft per cooldown
      const now = Date.now();
      for (const p of planes) {
        if (p.dist > settings.viewNm || p.overhead) continue;
        const sp = flagFor(p);
        if (!sp || muted(sp)) continue;
        const key = `${sp.kind}:${p.ac.hex}`;
        if (now - (seenSpecial[key] || 0) < settings.cooldownMin * 60000) continue;
        seenSpecial[key] = now;
        await enrich(p.ac);
        const d = await fullDescribe(p, "nearby");
        d.say = `${sp.label}. ${d.say}`;
        d.title = `${sp.emoji} ${sp.label}: ${p.ac.r || d.callsign} ${p.dist.toFixed(1)} nm ${compass(p.brg)}`;
        logEntry(p, d, sp.kind);
        sendAlert(d, sp);
      }
      // 3. Approach alerts: see approachOf(). Skipped if the plane already alerted as overhead.
      // approach alerts: predicted to pass within the overhead radius soon
      if (settings.approach !== false) for (const p of planes) {
        if (p.overhead || p.alt === "ground") continue;
        if (settings.maxAltFt > 0 && typeof p.alt === "number" && p.alt > settings.maxAltFt) continue;
        const a = approachOf(p.ac, settings.lat, settings.lon);
        if (!a || a.d > settings.radiusNm || a.t > (settings.approachSec || 60)) continue;
        const key = `approach:${p.ac.hex}`;
        if (now - (seenSpecial[key] || 0) < settings.cooldownMin * 60000) continue;
        if (now - (seen[p.ac.hex] || 0) < settings.cooldownMin * 60000) continue; // already alerted overhead
        seenSpecial[key] = now;
        await enrich(p.ac);
        // Round the countdown to 5 s (minimum 5) so it doesn't look falsely precise.
        const secs = Math.max(5, Math.round(a.t / 5) * 5);
        const d = await fullDescribe(p, `overhead in about ${secs} seconds`), sp = flagFor(p);
        const from = compass(p.brg);
        d.title = `${sp ? sp.emoji + " " : ""}${p.ac.r || d.callsign} overhead in ~${secs} s from the ${from}`;
        // Replace the "x nm away" line with where it will pass and where it is now.
        d.body = d.body.replace(/\n[^\n]*nm away/, `\nPasses ${a.d.toFixed(1)} nm from you, now ${p.dist.toFixed(1)} nm ${from}`);
        logEntry(p, d, "approach");
        if (!muted(sp)) sendAlert(d, { kind: "approach", tag: "eyes", priority: 4 });
      }
      // 4. Logbook, and an alert when it shows a type is new or seldom seen here.
      for (const p of planes) {
        const rare = await logPlane(p, now);
        if (!rare || !settings.rareAlerts || settings.onlyRules) continue;
        const d = await fullDescribe(p, "nearby"), name = TYPE_NAMES[p.ac.t] || p.ac.t;
        const what = rare.kind === "first" ? `First ${name} you've seen` : `${name}: first in ${rare.days} days`;
        d.title = `✨ ${what}`; d.say = `${what}. ${d.say}`;
        logEntry(p, d, "rare");
        sendAlert(d, { kind: "rare", tag: "sparkles", priority: 4 });
      }
      // 5. Sun and Moon crossings, unless the nearest airport reports a mostly cloudy sky.
      if (settings.transits && !settings.onlyRules && !overcast()) for (const p of planes) {
        if (seenSpecial[`transit:${p.ac.hex}`]) continue;
        const tr = X.transitOf(p, Date.now(), settings.lat, settings.lon, groundFt());
        if (!tr || tr.sec < 5) continue;
        seenSpecial[`transit:${p.ac.hex}`] = now;
        const d = await fullDescribe(p, "nearby"), secs = Math.round(tr.sec), at = (tr.body === "Sun" ? X.sunAt : X.moonAt)(Date.now(), settings.lat, settings.lon);
        d.title = `${tr.body === "Sun" ? "☀️" : "🌙"} ${p.ac.r || d.callsign} may cross the ${tr.body} in ~${secs} s`;
        d.body = `${X.lookText(at)}\n${d.body}` + (tr.body === "Sun" ? "\nNever look at the Sun, or point a camera at it, without a solar filter." : "");
        d.say = `Plane may cross the ${tr.body} in ${secs} seconds. ${X.lookText(at).replace(/ \(.*/, "")}.`;
        logEntry(p, d, "transit");
        sendAlert(d, { kind: "transit", tag: tr.body === "Sun" ? "sunny" : "crescent_moon", priority: 4 });
      }
      // Forget expired special/approach keys, and keep at most 31 days / 5,000 log entries.
      for (const k of Object.keys(seenSpecial)) if (now - seenSpecial[k] > settings.cooldownMin * 60000) delete seenSpecial[k];
      localStorage.setItem("overhead.seenSpecial", JSON.stringify(seenSpecial));
      history = history.filter(h => now - h.t < 31 * 86400000).slice(0, 5000);
      localStorage.setItem("overhead.history", JSON.stringify(history));
      const n = planes.filter(p => p.overhead).length;
      setStatus(`Live via ${activeSource} · ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`, "live");
      $("count").textContent = `${planes.length} within ${settings.viewNm} nm${n ? ` · ${n} overhead` : ""}`;
    } catch (e) {
      setStatus("Can't reach flight data: " + e.message, "err");
    }
    renderList(); renderLog(); draw(); renderPhoto(); renderBook(); renderWall();
  }

  // True while watching (polling); toggled by the Start/Stop button.
  let running = false;
  /** Start polling, the radar sweep and cloud animation, and keep the screen awake. */
  async function startWatching() {
    if (running) return;
    readForm();
    if (settings.lat == null || settings.lon == null) { setStatus("Set your location to start", "err"); askForLocation(); return; }
    running = true; startSweep(); startClouds();
    $("startBtn").textContent = "Stop";
    await poll(); schedule();
    // Screen Wake Lock keeps the phone from sleeping while the radar is open (where supported).
    try { if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen"); } catch {}
  }
  /** Stop polling and animations and let the screen sleep again. */
  function stopWatching() {
    running = false; clearTimeout(timer); startSweep(); startClouds();
    $("startBtn").textContent = "Start watching"; setStatus("Paused");
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }
  $("startBtn").onclick = () => (running ? stopWatching() : startWatching());

  // Every launch: refresh the location quietly and start watching on its own.
  // With a saved location, watching starts at once and moves when the new fix arrives.
  // With none, the location prompt appears only if the automatic attempt fails.
  // lastFix = when we last got a location; locating = an automatic attempt is in progress.
  let lastFix = 0, locating = false;
  /** Quietly get a fresh location and apply it. Only if there's no saved location at all
   *  does a failure open the location prompt (with the error and the manual fields). */
  function autoLocate() {
    if (locating || settings.autoLocate === false || settings.place) return;
    locating = true;
    // Ignore the answer if a saved place was picked while waiting for it.
    locate((lat, lon) => { locating = false; if (!settings.place) applyLocation(lat, lon); },
           msg => {
             locating = false;
             if (settings.lat == null) { setStatus("Set your location to start", "err"); askForLocation(); $("locMsg").textContent = msg; $("locManual").hidden = false; }
           });
  }
  /** What to do when the app opens (see the comment above). */
  function launch() {
    if (settings.lat != null && settings.lon != null) startWatching();
    else if (settings.autoLocate !== false) setStatus("Finding your location…");
    if (settings.autoLocate !== false) autoLocate();
    else if (settings.lat == null) setTimeout(askForLocation, 300);
  }
  // Returning to the app: browsers throttle or freeze timers in the background, so poll
  // right away, and ask for a new wake lock (it is dropped whenever the page is hidden).
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    // coming back after a while counts as opening the app again
    if (Date.now() - lastFix > 10 * 60000) autoLocate();
    if (running) {
      await poll(); schedule();
      try { if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen"); } catch {}
    }
  });

  /* rendering */
  // Escape text for safe insertion into HTML (feed data is untrusted).
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  /** Rebuild the plane list under the radar: up to 30 planes within radar range, nearest
   *  first, with overhead planes and the selected plane highlighted. Tapping the callsign
   *  opens the live map; tapping elsewhere on a row selects the plane. */
  function renderList() {
    const shown = shownPlanes().filter(p => p.dist <= settings.viewNm).slice(0, 30);
    $("list").innerHTML = shown.length ? shown.map(p => {
      const d = describe(p);
      return `<div class="plane${p.overhead ? " over" : ""}${p.ac.hex === selectedHex ? " sel" : ""}" data-hex="${esc(p.ac.hex || "")}">
        <div><div class="cs"><a href="${esc(d.link)}" target="_blank" rel="noopener">${esc(d.callsign)}</a>${p.overhead ? '<span class="badge">OVERHEAD</span>' : ""}</div>
        <div class="kind">${airlineTag(p.ac)}${esc(d.kind)}</div></div>
        <div class="nums"><div>${esc(d.alt)}</div><div class="kind">${esc(d.speed)} · ${p.dist.toFixed(1)} nm</div></div>
      </div>`;
    }).join("") : `<div class="muted" style="padding-top:8px">No aircraft within ${settings.viewNm} nm right now.</div>`;
  }
  // Right-side pane: photo of the closest aircraft currently overhead (Planespotters.net).
  const photoCache = new Map(); // hex -> photo object, or null if none
  // Hex of the plane whose photo is on screen, so repeated polls only refresh its text.
  let photoShownFor = null;
  // Photo sources, in order: 1. Planespotters.net, 2. Airport-Data.com (both by hex/registration),
  // 3. keyless image search by registration (Openverse, Wikimedia Commons), 4. a Wikipedia photo of the same type flagged as not the actual aircraft.
  /** Try each URL in order and return the first JSON answer (used for "direct, then relay"). */
  async function tryJSON(urls) {
    for (const u of urls) { try { return await fetchJSON(u); } catch {} }
    throw new Error("unreachable");
  }
  /** Find a photo for an aircraft, going down the list of sources above. Returns a photo
   *  object {src, thumb?, link, credit, site, generic?}, null if the sources answered but
   *  had nothing, or undefined if none could be reached (so we try again later). */
  async function fetchPhoto(ac) {
    const hex = (ac.hex || "").toLowerCase();
    if (photoCache.has(hex)) return photoCache.get(hex);
    const reg = encodeURIComponent(ac.r || "");
    // Each source is tried directly first, then through the relay if the browser blocks it.
    const relay = relayBase() ? `${relayBase()}/api/photo?hex=${encodeURIComponent(hex)}&reg=${reg}` : null;
    let reached = false, ph = null;
    try {
      const d = await tryJSON([`https://api.planespotters.net/pub/photos/hex/${encodeURIComponent(hex)}${ac.r ? `?reg=${reg}` : ""}`, relay].filter(Boolean));
      reached = true;
      const p = (d.photos || [])[0];
      if (p) ph = { src: (p.thumbnail_large || p.thumbnail).src, link: p.link, credit: `© ${p.photographer}`, site: "Planespotters.net" };
    } catch {}
    if (!ph) try {
      const d = await tryJSON([`https://airport-data.com/api/ac_thumb.json?m=${hex.toUpperCase()}&n=1${ac.r ? `&r=${reg}` : ""}`,
                               relay && relay + "&src=airportdata"].filter(Boolean));
      reached = true;
      const p = (d.data || [])[0];
      // Airport-Data links a small thumbnail; drop "/thumbnails/" for the full-size image
      // (the thumbnail stays as a fallback in case that fails to load).
      if (p && p.image) ph = { src: p.image.replace("/thumbnails/", "/"), thumb: p.image, link: p.link, credit: `© ${p.photographer}`, site: "Airport-Data.com" };
    } catch {}
    // 3. free, keyless image search by tail number: Openverse (openly licensed photos, incl. Flickr)
    if (!ph && ac.r) ph = await openversePhoto(ac.r);
    // 3b. then Wikimedia Commons photos tagged with this registration
    if (!ph && ac.r) ph = await commonsPhoto(ac.r);
    // 4. generic photo of the same type, shown with a NOT ACTUAL AIRCRAFT banner
    if (!ph) ph = await typePhoto(ac);
    // Only cache a definite answer; if nothing was reachable, try again next time.
    if (ph || reached) photoCache.set(hex, ph);
    return ph || (reached ? null : undefined);
  }
  /** Openverse search for photos of this exact tail number (dashes ignored when matching). */
  async function openversePhoto(reg) {
    const want = reg.toUpperCase().replace(/-/g, "");
    const urls = [`https://api.openverse.org/v1/images/?q=${encodeURIComponent(reg)}&page_size=10&mature=false`,
                  relayBase() && `${relayBase()}/api/imagesearch?reg=${encodeURIComponent(reg)}`].filter(Boolean);
    try {
      const d = await tryJSON(urls);
      const norm = x => String(x || "").toUpperCase().replace(/-/g, "");
      // only accept results whose title or tags actually mention the tail number
      const p = (d.results || []).find(r => norm(r.title).includes(want) || (r.tags || []).some(t => norm(t.name) === want));
      if (!p) return null;
      // Turn Openverse's licence code into a readable credit, e.g. "CC BY-SA 2.0".
      const l = String(p.license || "").toLowerCase();
      const lic = !l ? "" : l === "pdm" ? "Public domain" : l === "cc0" ? "CC0" : `CC ${l.toUpperCase()} ${p.license_version || ""}`.trim();
      return { src: p.url, thumb: p.thumbnail, link: p.foreign_landing_url || p.url,
               free: ["by", "by-sa", "cc0", "pdm"].includes(l),   // may be reused on a share card
               credit: `© ${p.creator || "unknown"}${lic ? ` (${lic})` : ""}`, site: p.source ? `${p.source} via Openverse` : "Openverse" };
    } catch { return null; }
  }
  // Wikimedia Commons: free-licensed photos, searched by registration (no key needed).
  async function commonsPhoto(reg) {
    try {
      const want = reg.toUpperCase().replace(/-/g, "");
      const d = await fetchJSON(`https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search` +
        `&gsrnamespace=6&gsrsearch=${encodeURIComponent(`"${reg}"`)}&gsrlimit=8&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=800`);
      const pages = Object.values((d.query || {}).pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
      // The file name must mention the registration and be an image (not a PDF or video).
      const page = pages.find(p => p.title.toUpperCase().replace(/-/g, "").includes(want) && /\.(jpe?g|png|webp)$/i.test(p.title));
      const ii = page && (page.imageinfo || [])[0];
      if (!ii) return null;
      const meta = ii.extmetadata || {};
      // The artist field is HTML; strip the tags for the credit line.
      const artist = ((meta.Artist || {}).value || "").replace(/<[^>]*>/g, "").trim() || "Wikimedia Commons contributor";
      const lic = (meta.LicenseShortName || {}).value || "";
      return { src: ii.thumburl || ii.url, link: ii.descriptionurl, free: /^(CC BY(-SA)? \d|CC0|Public domain)/i.test(lic), credit: `© ${artist}${lic ? ` (${lic})` : ""}`, site: "Wikimedia Commons" };
    } catch { return null; }
  }
  // Type name -> example photo (or null), so each model is only looked up once.
  const typePhotoCache = new Map();
  /** Example photo of the same aircraft model: the lead image of the top Wikipedia search
   *  result for "<model name> aircraft". Marked generic so it gets the NOT ACTUAL banner. */
  async function typePhoto(ac) {
    // Some names list variants ("A / B"); search for the first one.
    const name = (TYPE_NAMES[ac.t] || (ac.desc ? titleCase(ac.desc) : "")).split(" / ")[0];
    if (!name) return null;
    if (typePhotoCache.has(name)) return typePhotoCache.get(name);
    let ph = null;
    try {
      const q = encodeURIComponent(`${name} aircraft`);
      const d = await fetchJSON(`https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrsearch=${q}` +
        `&gsrlimit=1&prop=pageimages|info&piprop=thumbnail&pithumbsize=800&inprop=url`);
      const page = Object.values((d.query || {}).pages || {})[0];
      if (page && page.thumbnail) ph = { src: page.thumbnail.source, link: page.fullurl, credit: `${name} (example photo)`, site: "Wikipedia", generic: true };
    } catch {}
    typePhotoCache.set(name, ph);
    return ph;
  }
  /** Fill the right-hand pane with the selected plane, or else the closest overhead plane:
   *  its photo (from fetchPhoto), credit, and registration/type/altitude/speed/distance. */
  async function renderPhoto() {
    const box = $("photoBody"), planes = shownPlanes();
    let p = selectedHex && planes.find(x => x.ac.hex === selectedHex);
    if (selectedHex && !p) selectedHex = null;   // selected plane left the area
    $("paneTitle").textContent = p ? "Selected aircraft" : "Overhead now";
    $("paneClear").hidden = !p;
    if (!p) p = planes.filter(x => x.overhead).sort((a, b) => a.dist - b.dist)[0];
    renderDetails(p);
    if (!p) { photoShownFor = null; box.innerHTML = '<div class="noimg">No aircraft overhead right now.<br>Tap a plane on the radar to see it here.</div>'; return; }
    await enrich(p.ac);
    const d = describe(p);
    const hex = p.ac.hex;
    const info = `<div class="reg">${esc(p.ac.r || d.callsign)}</div>
      <div>${esc(d.kind)}</div>
      <div class="muted">${p.ac.r && d.callsign !== p.ac.r ? esc(d.callsign) + " · " : ""}${esc(d.alt)} · ${esc(d.speed)} · ${p.dist.toFixed(1)} nm</div>`;
    if (photoShownFor === hex) { box.querySelector(".info").innerHTML = info; return; }
    photoShownFor = hex;
    box.innerHTML = `<div class="noimg">Loading photo…</div><div class="info">${info}</div>`;
    const ph = await fetchPhoto(p.ac);
    // Another plane may have been chosen while this photo loaded; if so, drop this one.
    if (photoShownFor !== hex) return;
    // If the full-size image fails to load, the onerror handler swaps in the thumbnail once.
    const img = ph ? `<a class="phwrap" href="${esc(ph.link)}" target="_blank" rel="noopener"><img class="ph" src="${esc(ph.src)}"
        ${ph.thumb ? `onerror="this.onerror=null;this.src='${esc(ph.thumb)}'"` : ""} alt="${ph.generic ? "Example photo of the same type" : "Photo of " + esc(p.ac.r || d.callsign)}">
        ${ph.generic ? `<div class="notactual">NOT ACTUAL AIRCRAFT ${esc(p.ac.r || d.callsign)}<br><small>Same type, different plane</small></div>` : ""}</a>
      <div class="credit">${esc(ph.credit)} · <a href="${esc(ph.link)}" target="_blank" rel="noopener">${esc(ph.site)}</a></div>`
      : `<div class="noimg">${ph === null ? "No photo of this aircraft yet." : "Couldn't load photo."}</div>`;
    box.innerHTML = img + `<div class="info">${info}</div>`;
  }

  /** Select a plane by hex (or clear with null). On narrow screens, scroll the photo pane into view. */
  function select(hex) {
    selectedHex = hex || null; draw(); renderPhoto(); renderList();
    if (hex && window.matchMedia("(max-width: 999px)").matches) $("photoPane").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  // Tap on the radar: pick the plane drawn nearest the tap. The canvas is drawn at a
  // higher resolution than it's shown, so scale the tap position into canvas pixels.
  $("radar").addEventListener("click", e => {
    const c = $("radar"), r = c.getBoundingClientRect();
    const x = (e.clientX - r.left) * (c.width / r.width), y = (e.clientY - r.top) * (c.height / r.height);
    let best = null, bestD = 60;   // tap tolerance in canvas pixels
    for (const pt of planeXY) { const d = Math.hypot(pt.x - x, pt.y - y); if (d < bestD) { bestD = d; best = pt; } }
    select(best ? best.hex : null);
  });
  // Tap on a list row selects that plane (links inside the row still just open).
  $("list").addEventListener("click", e => {
    if (e.target.closest("a")) return;
    const row = e.target.closest("[data-hex]"); if (row) select(row.dataset.hex);
  });
  $("paneClear").onclick = () => select(null);

  /** Start and end times (ms) for the log's period picker: today, yesterday or the last 7 days. */
  function logRange() {
    if (LONG_RANGES[$("logRange").value]) return [LONG_RANGES[$("logRange").value](), Infinity];
    const v = $("logRange").value, d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const day = 86400000, start = d0.getTime();
    return v === "yesterday" ? [start - day, start] : v === "week" ? [start - 6 * day, Infinity] : [start, Infinity];
  }
  // Hour number -> "3 PM" (or "15" etc.) in the user's own locale.
  const hourName = h => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" });
  /** Draw the Log tab for the chosen period: a summary line, an hour-by-hour bar chart and
   *  the top 5 types (counting overhead passes only), and the list of every alert. */
  function renderLog() {
    const [from, to] = logRange();
    const entries = (longLog || history).filter(h => h.t >= from && h.t < to);
    const over = entries.filter(h => (h.kind || "overhead") === "overhead");
    const st = logStats(over);
    const max = Math.max(1, ...st.hours);
    const busiest = st.total ? st.hours.indexOf(Math.max(...st.hours)) : -1;
    const specials = entries.length - over.length;
    $("logSummary").textContent = st.total
      ? `${st.total} plane${st.total === 1 ? "" : "s"} overhead · busiest hour ${hourName(busiest)}–${hourName((busiest + 1) % 24)}` +
        (specials ? ` · ${specials} special alert${specials === 1 ? "" : "s"}` : "")
      : (specials ? `${specials} special alert${specials === 1 ? "" : "s"}, no planes overhead yet` : "No planes overhead in this period yet.");
    $("hourBars").innerHTML = st.hours.map((n, h) =>
      `<div class="hb" title="${hourName(h)}: ${n} plane${n === 1 ? "" : "s"}"><i style="height:${n ? Math.max(4, (n / max) * 100) : 0}%"></i></div>`).join("");
    $("hourAxis").hidden = $("hourBars").hidden = !st.total;
    $("topTypes").innerHTML = st.topTypes.map(([t, n]) =>
      `<div class="tt"><span>${esc(TYPE_NAMES[t] ? `${t} – ${TYPE_NAMES[t]}` : t)}</span><span class="ttbar"><i style="width:${(n / st.topTypes[0][1]) * 100}%"></i></span><b>${n}</b></div>`).join("");
    $("log").innerHTML = entries.length ? entries.slice(0, 200).map(h =>
      `<div class="${h.kind && h.kind !== "overhead" ? "special " + h.kind : ""}"><b>${esc(h.title)}</b> <span class="muted">${new Date(h.t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span><br>${esc(h.body).replace(/\n/g, " · ")}</div>`
    ).join("") : '<div class="muted">No alerts in this period.</div>';
  }
  $("logRange").onchange = loadLog;

  // Map underlay: Esri World Dark Gray Canvas tiles (no API key needed), drawn faintly inside the radar circle.
  // Tile key "z/x/y" -> Image; capped at 300 tiles, oldest dropped first.
  const tileCache = new Map();
  /** The map tile at zoom z, column x, row y, or null until it has loaded (loading it
   *  triggers a redraw). */
  function tileImg(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let img = tileCache.get(key);
    if (!img) {
      img = new Image();
      img.referrerPolicy = "no-referrer";
      img.onload = () => draw();
      img.src = `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`;
      tileCache.set(key, img);
      if (tileCache.size > 300) tileCache.delete(tileCache.keys().next().value);
    }
    return img.complete && img.naturalWidth ? img : null;
  }
  // Draw slippy-map tiles (z/x/y, tileSize px each) centred on your location, clipped to the radar circle.
  // The maths: convert your lat/lon to "world pixel" coordinates in Web Mercator at zoom z,
  // work out how many canvas pixels one tile pixel covers at the current radar range (k),
  // then draw every tile that overlaps the canvas, offset so your location is at the centre.
  function drawTiles(g, C, R, z, tileSize, alpha, getImg) {
    const lat = settings.lat, lon = settings.lon;
    const pxPerNm = R / settings.viewNm;
    const nmPerPxZ0 = 156543.03392 * Math.cos(lat * Math.PI / 180) / 1852;    // nm per 256-px-tile pixel at zoom 0
    const k = nmPerPxZ0 * 256 / tileSize / 2 ** z * pxPerNm;                   // canvas px per tile px
    // n = size of the whole world in pixels at this zoom; (wpx, wpy) = you, in those pixels.
    const n = tileSize * 2 ** z;
    const wpx = (lon + 180) / 360 * n;
    const sl = Math.sin(lat * Math.PI / 180);
    const wpy = (0.5 - Math.log((1 + sl) / (1 - sl)) / (4 * Math.PI)) * n;
    // Half the canvas width, measured in tile pixels.
    const half = C / k;
    g.save();
    g.beginPath(); g.arc(C, C, R, 0, 2 * Math.PI); g.clip();
    g.globalAlpha = alpha; g.imageSmoothingQuality = "high";
    for (let tx = Math.floor((wpx - half) / tileSize); tx <= Math.floor((wpx + half) / tileSize); tx++) {
      for (let ty = Math.floor((wpy - half) / tileSize); ty <= Math.floor((wpy + half) / tileSize); ty++) {
        if (ty < 0 || ty >= 2 ** z) continue;
        // Wrap x around the date line; rows above/below the map (ty out of range) are skipped.
        const img = getImg(z, ((tx % 2 ** z) + 2 ** z) % 2 ** z, ty);
        if (img) g.drawImage(img, C + (tx * tileSize - wpx) * k, C + (ty * tileSize - wpy) * k, tileSize * k + 0.5, tileSize * k + 0.5);
      }
    }
    g.restore();
  }
  /** Draw the dark street map under the radar at the zoom that best fits the radar range. */
  function drawMap(g, C, R) {
    const pxPerNm = R / settings.viewNm;
    const nmPerTilePxZ0 = 156543.03392 * Math.cos(settings.lat * Math.PI / 180) / 1852;
    // pick the zoom where a tile pixel is ~1-1.4 canvas pixels (service max zoom 16)
    let z = Math.ceil(Math.log2(nmPerTilePxZ0 * pxPerNm));
    if (nmPerTilePxZ0 / 2 ** z * pxPerNm > 1.4) z++;
    z = Math.max(3, Math.min(16, z));
    drawTiles(g, C, R, z, 256, 0.55, tileImg);
  }

  // Weather layer: RainViewer precipitation radar (free, no key; max zoom 7, refreshed every 10 min).
  // wx = the latest radar frame (host + path from RainViewer); fetched = when we last checked.
  let wx = { host: null, path: null, time: 0, fetched: 0 };
  const wxCache = new Map();
  /** Check for a newer weather radar frame at most every 5 minutes; clears cached tiles when it changes. */
  async function refreshWeather() {
    if (settings.weather === false || Date.now() - wx.fetched < 5 * 60000) return;
    wx.fetched = Date.now();
    try {
      const d = await fetchJSON("https://api.rainviewer.com/public/weather-maps.json");
      const last = ((d.radar || {}).past || []).slice(-1)[0];
      if (last && last.path !== wx.path) { wx = { host: d.host, path: last.path, time: last.time, fetched: wx.fetched }; wxCache.clear(); draw(); }
    } catch { wx.fetched = Date.now() - 4 * 60000; }   // retry in about a minute
  }
  /** A weather radar tile for the current frame, or null until loaded (like tileImg). */
  function wxImg(z, x, y) {
    const key = `${wx.path}/${z}/${x}/${y}`;
    let img = wxCache.get(key);
    if (!img) {
      img = new Image();
      img.referrerPolicy = "no-referrer";
      img.onload = () => draw();
      img.src = `${wx.host}${wx.path}/512/${z}/${x}/${y}/2/1_1.png`;   // 512 px, Universal Blue, smoothed, snow
      wxCache.set(key, img);
    }
    return img.complete && img.naturalWidth ? img : null;
  }
  /** Overlay rain/snow at zoom 7 (RainViewer's limit), scaled to fit the radar. */
  function drawWeather(g, C, R) {
    if (!wx.path) return;
    drawTiles(g, C, R, 7, 512, 0.7, wxImg);
  }

  // Cloud layer from the nearest METAR: drifting clouds for FEW/SCT/BKN layers below cloudMaxFt,
  // a see-through overcast sheet for OVC. Drawn on its own canvas between the radar and the sweep.
  // metar = the nearest station's latest report (plus its distance); fetched every 15 min.
  let metar = null, metarFetched = 0;
  /** Fetch METARs around you (directly, else via the relay), keep the nearest station's,
   *  and rebuild the cloud layer. force = ignore the 15-minute wait (e.g. after moving). */
  async function refreshMetar(force) {
    if (settings.lat == null) return;   // the METAR pane shows even when the cloud layer is off
    if (!force && Date.now() - metarFetched < 15 * 60000) return;
    metarFetched = Date.now();
    const box = [settings.lat - 1, settings.lon - 1, settings.lat + 1, settings.lon + 1].map(v => v.toFixed(2)).join(",");
    try {
      const list = await tryJSON([`https://aviationweather.gov/api/data/metar?bbox=${box}&format=json`,
        relayBase() && `${relayBase()}/api/metar?lat=${settings.lat.toFixed(3)}&lon=${settings.lon.toFixed(3)}`].filter(Boolean));
      const n = nearestMetar(list, settings.lat, settings.lon);
      metar = n ? { ...n.m, dist: n.d } : null;
    } catch { metarFetched = Date.now() - 13 * 60000; }   // retry in ~2 minutes
    setupClouds();
  }
  // Four soft cloud images drawn once at startup from overlapping white radial gradients,
  // with puff positions varied by index so they don't all look the same. The cloud layer
  // stamps these around instead of drawing clouds from scratch every frame.
  const cloudSprites = (() => {
    if (typeof document === "undefined") return [];
    const out = [];
    for (let v = 0; v < 4; v++) {
      const c = document.createElement("canvas"); c.width = c.height = 240;
      const g = c.getContext("2d");
      const puffs = 5 + v * 2;
      for (let i = 0; i < puffs; i++) {
        const a = (i / puffs) * 2 * Math.PI + v, r = 30 + ((i * 37 + v * 13) % 40);
        const x = 120 + Math.cos(a) * (35 + (i % 3) * 12), y = 120 + Math.sin(a) * (22 + (i % 2) * 10);
        const grad = g.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, "rgba(255,255,255,0.55)"); grad.addColorStop(0.6, "rgba(235,240,248,0.3)"); grad.addColorStop(1, "rgba(235,240,248,0)");
        g.fillStyle = grad; g.beginPath(); g.arc(x, y, r, 0, 2 * Math.PI); g.fill();
      }
      out.push(c);
    }
    return out;
  })();
  // clouds = positions/sizes of the drifting cloud sprites; cloudLevel = current sky
  // category; cloudFrame/cloudLast = animation frame handle and last frame time.
  let clouds = [], cloudLevel = "clear", cloudFrame = null, cloudLast = 0;
  /** Rebuild the cloud layer for the current METAR. Clouds are only re-scattered when the
   *  sky category changes, so they don't jump around on every refresh. */
  function setupClouds() {
    const st = metar ? cloudState(metar, settings.cloudMaxFt || 8000) : { level: "clear", layers: [], low: [] };
    if (st.level !== cloudLevel || !clouds.length) {
      cloudLevel = st.level;
      const count = { clear: 0, few: 8, sct: 24, bkn: 64, ovc: 10 }[cloudLevel];   // ~1/3 are inside the radar at any moment
      // Clouds are scattered over an area 200 px larger than the 1040 px canvas on every
      // side, so they can drift in from off-screen. Overcast uses fewer, bigger clouds.
      const W = 1040, span = W + 400;
      clouds = Array.from({ length: count }, (_, i) => ({
        x: Math.random() * span - 200, y: Math.random() * span - 200,
        s: (cloudLevel === "ovc" ? 2.2 : 0.8) + Math.random() * 0.8, v: i % cloudSprites.length,
      }));
    }
    renderMetarLine(st);
    startClouds();
  }
  /** Fill the weather pane with the nearest METAR decoded into plain language
   *  (wind, visibility, clouds, temperature, pressure), plus the raw report. */
  function renderMetarPane() {
    const pane = $("metarPane");
    if (!metar) { pane.hidden = true; return; }
    pane.hidden = false;
    const m = metar;
    $("mpStation").textContent = m.icaoId;
    $("mpName").textContent = `${m.name ? m.name + " · " : ""}${m.dist.toFixed(1)} nm away`;
    $("mpCat").innerHTML = m.fltCat ? `<span class="cat ${esc(m.fltCat)}">${esc(m.fltCat)}</span>` : "";
    // Temperature in both Celsius and Fahrenheit.
    const f = c => `${Math.round(c)}°C / ${Math.round(c * 9 / 5 + 32)}°F`;
    const rows = [];
    if (m.obsTime) {
      // obsTime is in seconds since 1970 (Unix time).
      const mins = Math.round((Date.now() / 1000 - m.obsTime) / 60);
      rows.push(["Observed", `${new Date(m.obsTime * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} (${mins} min ago)`]);
    }
    if (m.wdir != null || m.wspd != null) {
      const calm = m.wspd === 0;
      rows.push(["Wind", calm ? "Calm" : `${m.wdir === "VRB" ? "Variable" : String(m.wdir).padStart(3, "0") + "°"} at ${m.wspd} kt${m.wgst ? `, gusting ${m.wgst} kt` : ""}`]);
    }
    if (m.visib != null) rows.push(["Visibility", `${m.visib} statute mi`]);
    if (m.wxString) rows.push(["Weather", m.wxString]);
    const names = { FEW: "Few", SCT: "Scattered", BKN: "Broken", OVC: "Overcast", OVX: "Obscured", VV: "Vertical vis.", CLR: "Clear", SKC: "Clear", CAVOK: "CAVOK", NSC: "No sig. cloud", NCD: "No cloud detected" };
    const layers = (m.clouds || []).filter(c => c && c.cover);
    rows.push(["Clouds", layers.length ? layers.map(c => `${esc(names[c.cover] || c.cover)}${c.base != null ? ` ${c.base.toLocaleString("en-US")} ft` : ""}`).join("<br>") : "None reported"]);
    if (m.temp != null) rows.push(["Temperature", f(m.temp)]);
    if (m.dewp != null) rows.push(["Dew point", f(m.dewp)]);
    // aviationweather.gov gives the altimeter setting in hPa; US pilots use inHg.
    if (m.altim != null) rows.push(["Altimeter", `${(m.altim * 0.02953).toFixed(2)} inHg (${Math.round(m.altim)} hPa)`]);
    // Cloud rows already contain <br> and escaped text; everything else is escaped here.
    $("mpFields").innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${k === "Clouds" ? v : esc(v)}</dd>`).join("");
    $("mpRaw").textContent = m.rawOb || "";
  }
  /** The one-line weather summary under the radar (also refreshes the weather pane). */
  function renderMetarLine(st) {
    const el = $("metarLine");
    renderMetarPane();
    if (settings.clouds === false || !metar) { el.textContent = ""; return; }
    const fmt = c => `${c.cover}${c.base != null ? " " + c.base.toLocaleString("en-US") : ""}`;
    const sky = st.layers.length ? st.layers.map(fmt).join(" · ") : "sky clear";
    const wind = metar.wdir != null && metar.wspd != null ? ` · wind ${metar.wdir === "VRB" ? "VRB" : String(metar.wdir).padStart(3, "0") + "°"} ${metar.wspd} kt` : "";
    const t = metar.obsTime ? new Date(metar.obsTime * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
    el.textContent = `${metar.icaoId} ${t}: ${sky}${wind} · clouds shown below ${(settings.cloudMaxFt || 8000).toLocaleString("en-US")} ft`;
    el.title = metar.rawOb || "";
  }
  /** Start (or stop) the cloud animation on its own canvas. It only animates while
   *  watching and when the system doesn't ask for reduced motion; otherwise one still frame. */
  function startClouds() {
    cancelAnimationFrame(cloudFrame);
    const c = $("clouds"), g = c.getContext("2d"), W = c.width, C = W / 2, R = W / 2 - 30;
    const on = settings.clouds !== false && cloudLevel !== "clear";
    if (!on) { g.clearRect(0, 0, W, W); return; }
    // drift toward where the wind blows (METAR gives where it comes from)
    const from = typeof metar?.wdir === "number" ? metar.wdir : 250;
    const kt = typeof metar?.wspd === "number" ? metar.wspd : 6;
    const dir = (from + 180) * Math.PI / 180, speed = 6 + kt * 1.2;   // canvas px per second (stylised)
    const vx = Math.sin(dir) * speed, vy = -Math.cos(dir) * speed, span = W + 400;
    const paint = now => {
      // dt = seconds since the last frame, capped so a long pause doesn't make clouds jump.
      const dt = cloudLast ? Math.min(0.1, (now - cloudLast) / 1000) : 0; cloudLast = now;
      g.clearRect(0, 0, W, W);
      g.save(); g.beginPath(); g.arc(C, C, R, 0, 2 * Math.PI); g.clip();
      if (cloudLevel === "ovc") { g.fillStyle = "rgba(205, 214, 228, 0.22)"; g.fillRect(0, 0, W, W); }
      g.globalAlpha = cloudLevel === "ovc" ? 0.25 : cloudLevel === "bkn" ? 0.4 : 0.5;
      for (const cl of clouds) {
        // Move each cloud and wrap it around the edges, so the sky never runs out of clouds.
        cl.x = ((cl.x + vx * dt + 200) % span + span) % span - 200;
        cl.y = ((cl.y + vy * dt + 200) % span + span) % span - 200;
        const sz = 240 * cl.s;
        g.drawImage(cloudSprites[cl.v], cl.x - sz / 2, cl.y - sz / 2, sz, sz);
      }
      g.restore();
      if (running && !matchMedia("(prefers-reduced-motion: reduce)").matches) cloudFrame = requestAnimationFrame(paint);
      else cloudLast = 0;
    };
    cloudFrame = requestAnimationFrame(paint);
  }

  // Radar sweep: a rotating beam on its own overlay canvas, so the radar itself isn't redrawn every frame.
  let sweepFrame = null;
  const SWEEP_MS = 5000;   // one rotation (20% slower than the original 4 s)
  function startSweep() {
    const c = $("sweep"), g = c.getContext("2d"), W = c.width, C = W / 2, R = W / 2 - 30;
    cancelAnimationFrame(sweepFrame);
    g.clearRect(0, 0, W, W);
    if (settings.sweep === false || !running) return;   // only sweeps while watching
    const frame = now => {
      const ang = ((now % SWEEP_MS) / SWEEP_MS) * 2 * Math.PI - Math.PI / 2;   // starts at north, clockwise
      g.clearRect(0, 0, W, W);
      if (typeof g.createConicGradient === "function") {   // fading wedge behind the beam
        const grad = g.createConicGradient(ang - Math.PI / 3, C, C);
        grad.addColorStop(0, "rgba(79, 209, 165, 0)");
        grad.addColorStop(1 / 6, "rgba(79, 209, 165, 0.22)");
        grad.addColorStop(1 / 6 + 0.0001, "rgba(79, 209, 165, 0)");
        grad.addColorStop(1, "rgba(79, 209, 165, 0)");
        g.fillStyle = grad; g.beginPath(); g.moveTo(C, C); g.arc(C, C, R, ang - Math.PI / 3, ang); g.closePath(); g.fill();
      }
      // planes "painted" by the beam glow briefly, fading over HIT_MS
      const HIT_MS = 900;
      for (const pt of planeXY) {
        // How long ago (ms) the beam passed this plane, from the angle between them.
        const phi = Math.atan2(pt.y - C, pt.x - C);
        const behind = ((ang - phi) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        const since = (behind / (2 * Math.PI)) * SWEEP_MS;
        if (since > HIT_MS) continue;
        const f = 1 - since / HIT_MS;
        const glow = g.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, 34);
        glow.addColorStop(0, `rgba(180, 255, 220, ${0.75 * f})`);
        glow.addColorStop(1, "rgba(79, 209, 165, 0)");
        g.fillStyle = glow; g.beginPath(); g.arc(pt.x, pt.y, 34, 0, 2 * Math.PI); g.fill();
        g.strokeStyle = `rgba(200, 255, 230, ${f})`; g.lineWidth = 3;
        g.beginPath(); g.arc(pt.x, pt.y, 22 + 10 * (1 - f), 0, 2 * Math.PI); g.stroke();
      }
      g.strokeStyle = "rgba(79, 209, 165, 0.85)"; g.lineWidth = 3;
      g.beginPath(); g.moveTo(C, C); g.lineTo(C + R * Math.cos(ang), C + R * Math.sin(ang)); g.stroke();
      sweepFrame = requestAnimationFrame(frame);
    };
    sweepFrame = requestAnimationFrame(frame);
  }

  /** Draw the radar canvas from scratch, back to front: map, weather, range rings and
   *  compass, overhead zone, you, navaids, airports, trails, then planes with labels.
   *  C is the centre in canvas pixels and R the radius of the outer ring (= viewNm).
   *  Anything at distance d and bearing b is drawn at radius d / viewNm * R, angle b,
   *  with north up. Colours come from the CSS variables in index.html. */
  function draw() {
    const c = $("radar"), g = c.getContext("2d"), W = c.width, C = W / 2, R = W / 2 - 30;
    const planes = shownPlanes();   // live planes, or the past during a replay
    // Read colours from the stylesheet so the canvas matches the page's theme.
    const css = getComputedStyle(document.documentElement);
    const col = n => css.getPropertyValue(n).trim();
    g.clearRect(0, 0, W, W);
    if (settings.mapUnderlay !== false && settings.lat != null) drawMap(g, C, R);
    refreshMetar();
    const showWx = settings.weather !== false && settings.lat != null;
    if (showWx) { refreshWeather(); drawWeather(g, C, R); }
    $("wxCredit").hidden = !(showWx && wx.path);
    if (showWx && wx.path) $("wxTime").textContent = new Date(wx.time * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    $("mapCredit").hidden = !(settings.mapUnderlay !== false && settings.lat != null);
    g.strokeStyle = col("--line"); g.lineWidth = 2; g.fillStyle = col("--muted"); g.font = "24px -apple-system, sans-serif";
    for (let i = 1; i <= 4; i++) { g.beginPath(); g.arc(C, C, (R * i) / 4, 0, 2 * Math.PI); g.stroke(); }
    g.beginPath(); g.moveTo(C - R, C); g.lineTo(C + R, C); g.moveTo(C, C - R); g.lineTo(C, C + R); g.stroke();
    // compass markers and range-ring distances
    g.font = "bold 26px -apple-system, sans-serif"; g.fillStyle = col("--text"); g.textBaseline = "middle"; g.textAlign = "center";
    g.fillText("N", C, 14); g.fillText("S", C, W - 12); g.fillText("E", W - 12, C); g.fillText("W", 12, C);
    g.font = "20px -apple-system, sans-serif"; g.fillStyle = col("--muted"); g.textAlign = "left"; g.textBaseline = "alphabetic";
    const fmtNm = v => (Math.round(v * 10) / 10).toString();
    for (let i = 1; i <= 4; i++) {           // labels along the NE diagonal, clear of the N/E axes
      const rr = (R * i) / 4, a = -Math.PI / 4;
      g.fillText(`${fmtNm((settings.viewNm * i) / 4)}${i === 4 ? " nm" : ""}`, C + rr * Math.cos(a) + 4, C + rr * Math.sin(a) - 4);
    }
    for (let d = 0; d < 360; d += 30) {      // tick marks every 30 degrees on the outer ring
      if (d % 90 === 0) continue;
      const a = (d - 90) * Math.PI / 180;
      g.beginPath(); g.moveTo(C + (R - 10) * Math.cos(a), C + (R - 10) * Math.sin(a)); g.lineTo(C + R * Math.cos(a), C + R * Math.sin(a)); g.stroke();
    }
    // overhead zone: shaded, dashed circle of the alert radius, and a dot for you at the centre
    const zr = Math.min(1, settings.radiusNm / settings.viewNm) * R;
    g.fillStyle = "rgba(245,184,75,0.10)"; g.strokeStyle = col("--warn");
    g.beginPath(); g.arc(C, C, zr, 0, 2 * Math.PI); g.fill(); g.setLineDash([8, 8]); g.stroke(); g.setLineDash([]);
    g.fillStyle = col("--accent"); g.beginPath(); g.arc(C, C, 9, 0, 2 * Math.PI); g.fill();
    // navaids (orange, chart-style symbols)
    const NAV = "#ff8c1a";
    if (settings.lat != null) for (const n of nearbyNavaids(navaids, settings.lat, settings.lon, settings.viewNm)) {
      const rr = (n.dist / settings.viewNm) * R, ang = (n.brg - 90) * Math.PI / 180;
      const x = C + rr * Math.cos(ang), y = C + rr * Math.sin(ang);
      g.strokeStyle = NAV; g.fillStyle = NAV; g.lineWidth = 3;
      // Helper: outline a hexagon of radius r around the navaid.
      const hex = r => { g.beginPath(); for (let i = 0; i < 6; i++) { const t = Math.PI / 3 * i; g.lineTo(x + r * Math.cos(t), y + r * Math.sin(t)); } g.closePath(); g.stroke(); };
      if (n.type === "N" || n.type === "ND") {            // NDB: dot inside dotted ring
        g.beginPath(); g.arc(x, y, 4, 0, 2 * Math.PI); g.fill();
        g.setLineDash([3, 4]); g.beginPath(); g.arc(x, y, 12, 0, 2 * Math.PI); g.stroke(); g.setLineDash([]);
        if (n.type === "ND") g.strokeRect(x - 15, y - 15, 30, 30);
      } else if (n.type === "D") {                         // DME: square
        g.strokeRect(x - 11, y - 11, 22, 22);
      } else {                                             // VOR family: hexagon
        if (n.type !== "T") hex(12);
        g.beginPath(); g.arc(x, y, 2.5, 0, 2 * Math.PI); g.fill();
        if (n.type === "VD") g.strokeRect(x - 15, y - 13, 30, 26);
        if (n.type === "VT" || n.type === "T") {           // VORTAC/TACAN: three tabs
          for (const t of [30, 150, 270]) {
            const a = t * Math.PI / 180; g.save(); g.translate(x + 14 * Math.cos(a), y + 14 * Math.sin(a)); g.rotate(a + Math.PI / 2);
            g.fillRect(-7, -3, 14, 6); g.restore();
          }
        }
      }
      // label on the left so it doesn't collide with an airport code on the right
      g.textAlign = "right"; g.textBaseline = "middle"; g.font = "bold 22px -apple-system, sans-serif";
      g.fillText(n.id, x - 22, y); g.textBaseline = "alphabetic";
    }
    // airports (within radar range): red diamonds sized by airport size (1 small - 3 large)
    // airports (within radar range)
    // The wider 1.5x search feeds the "Nearest airports" line, which can list ones just off the radar.
    const near = settings.lat != null ? nearbyAirports(airports, settings.lat, settings.lon, settings.viewNm * 1.5) : [];
    for (const a of near) {
      if (a.dist > settings.viewNm) continue;
      const rr = (a.dist / settings.viewNm) * R, ang = (a.brg - 90) * Math.PI / 180;
      const x = C + rr * Math.cos(ang), y = C + rr * Math.sin(ang), sz = 5 + a.size * 3;
      g.strokeStyle = col("--alert"); g.lineWidth = a.size === 3 ? 4 : 3; g.globalAlpha = a.size === 1 ? 0.6 : 0.95;
      g.beginPath(); g.moveTo(x, y - sz); g.lineTo(x + sz, y); g.lineTo(x, y + sz); g.lineTo(x - sz, y); g.closePath(); g.stroke();
      g.fillStyle = col("--alert"); g.textAlign = "left"; g.textBaseline = "middle";
      g.font = `${a.size === 3 ? "bold 26" : a.size === 2 ? "bold 24" : "22"}px -apple-system, sans-serif`;
      g.fillText(a.code, x + sz + 6, y); g.globalAlpha = 1; g.textBaseline = "alphabetic";
    }
    $("airportsLine").textContent = near.length
      ? "Nearest airports: " + near.slice(0, 3).map(a => `${a.code} ${a.dist.toFixed(1)} nm ${compass(a.brg)}`).join(" · ")
      : (airports.length && settings.lat != null ? `No airports within ${Math.round(settings.viewNm * 1.5)} nm` : "");
    g.lineWidth = 2;
    // breadcrumb trails (older dots fade out)
    if (settings.trails !== false && settings.lat != null && !replay) {
      const now = Date.now(), keep = (settings.trailSec || 15) * 1000;
      const overheadHex = new Set(planes.filter(p => p.overhead).map(p => p.ac.hex));
      for (const [hex, list] of trails) {
        g.fillStyle = overheadHex.has(hex) ? col("--warn") : col("--text");
        // Sample the path finely, then keep one dot every DOT_GAP pixels so dots are evenly spaced.
        const DOT_GAP = 14, newest = list[list.length - 1];
        const toXY = pt => {
          const d = distanceNm(settings.lat, settings.lon, pt.lat, pt.lon);
          const rr = (d / settings.viewNm) * R, a = (bearingDeg(settings.lat, settings.lon, pt.lat, pt.lon) - 90) * Math.PI / 180;
          return { x: C + rr * Math.cos(a), y: C + rr * Math.sin(a), d };
        };
        // Walk the trail from newest to oldest, measuring how far the line has gone on screen.
        let prev = toXY(newest), travelled = 0;
        for (const pt of trailDots(list, now, keep, 100)) {
          const p2 = toXY(pt);
          travelled += Math.hypot(p2.x - prev.x, p2.y - prev.y); prev = p2;
          if (travelled < DOT_GAP) continue;
          travelled -= DOT_GAP;
          if (p2.d > settings.viewNm) continue;
          // Older dots are fainter.
          g.globalAlpha = 0.25 + 0.6 * (1 - (now - pt.t) / keep);
          g.beginPath(); g.arc(p2.x, p2.y, 3.5, 0, 2 * Math.PI); g.fill();
        }
      }
      g.globalAlpha = 1;
    }
    // planes
    planeXY = [];
    for (const p of planes) {
      if (p.dist > settings.viewNm) continue;
      const rr = (p.dist / settings.viewNm) * R, a = (p.brg - 90) * Math.PI / 180;
      const x = C + rr * Math.cos(a), y = C + rr * Math.sin(a);
      const color = p.overhead ? col("--warn") : col("--text");
      // Remember where each plane was drawn, for tap-to-select and the sweep glow.
      planeXY.push({ hex: p.ac.hex, x, y });
      if (settings.approach !== false && !p.overhead) {   // dashed line to predicted closest approach
        const ap = approachOf(p.ac, settings.lat, settings.lon);
          // Shown a bit earlier than the alert (3x the warning time) so you can see it coming.
        if (ap && ap.d <= settings.radiusNm && ap.t <= (settings.approachSec || 60) * 3) {
          const dd = distanceNm(settings.lat, settings.lon, ap.lat, ap.lon), ab = (bearingDeg(settings.lat, settings.lon, ap.lat, ap.lon) - 90) * Math.PI / 180;
          const r2 = Math.min(dd / settings.viewNm, 1) * R;
          g.strokeStyle = col("--warn"); g.setLineDash([10, 8]); g.lineWidth = 2;
          g.beginPath(); g.moveTo(x, y); g.lineTo(C + r2 * Math.cos(ab), C + r2 * Math.sin(ab)); g.stroke(); g.setLineDash([]);
        }
      }
      if (p.ac.hex && p.ac.hex === selectedHex) {   // selected target ring
        g.strokeStyle = "#ffffff"; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 30, 0, 2 * Math.PI); g.stroke(); g.lineWidth = 2;
      }
      // Plane arrow, rotated to its track (direction of travel); 0 = pointing north.
      g.save(); g.translate(x, y); g.rotate(((p.ac.track ?? p.ac.true_heading ?? 0) * Math.PI) / 180);
      g.fillStyle = color; g.beginPath();
      g.moveTo(0, -18); g.lineTo(12, 14); g.lineTo(0, 7); g.lineTo(-12, 14); g.closePath(); g.fill(); g.restore();
      g.fillStyle = color; g.textAlign = "left"; g.font = "22px -apple-system, sans-serif";
      // tail number (N-number) in white, falling back to callsign
      const cs = p.ac.r || describe(p).callsign;
      g.fillStyle = "#ffffff"; g.fillText(cs, x + 18, y - 8);
      if (typeof p.alt === "number") {   // altitude in feet, orange
        g.fillStyle = "#ff8c1a"; g.font = "bold 22px -apple-system, sans-serif";
        g.fillText(`${Math.round(p.alt)}'`, x + 18 + g.measureText(cs + " ").width, y - 8);
      }
    }
  }

  /* ---------- long-term storage ---------- */

  // IndexedDB holds what is too big for localStorage:
  //   log     every alert ever logged, indexed by time (localStorage keeps only the last 31 days)
  //   frames  where every plane was, every 10 s for the last 24 hours, for the replay
  //   kv      cached route files, and small markers
  // Everything still works without it (private browsing can block it), minus the long history.
  const dbReady = new Promise(resolve => {
    try {
      const rq = indexedDB.open("overhead", 1);
      rq.onupgradeneeded = () => {
        rq.result.createObjectStore("log", { autoIncrement: true }).createIndex("t", "t");
        rq.result.createObjectStore("frames", { keyPath: "t" });
        rq.result.createObjectStore("kv");
      };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  /** Run one IndexedDB request and return its result, or undefined if anything goes wrong. */
  async function dbDo(store, mode, fn) {
    const db = await dbReady;
    if (!db) return undefined;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(store, mode), rq = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(rq.result);
        tx.onerror = tx.onabort = () => { console.warn("storage failed", tx.error); resolve(undefined); };
      } catch (e) { console.warn("storage failed", e); resolve(undefined); }
    });
  }
  // Ask the browser not to clear the logbook and history when space runs low.
  try { navigator.storage?.persist?.().catch(() => {}); } catch {}

  /** Add an alert to the permanent log (and to the list on screen, if a long range is showing). */
  function keepForever(e) {
    if (longLog) longLog.unshift(e);
    dbDo("log", "readwrite", s => s.add(e));
  }
  // First run of this version: copy the existing 31-day log into the permanent one.
  // Read `history` now, before new alerts are added, so nothing is copied twice.
  const oldLog = history.slice();
  dbDo("kv", "readonly", s => s.get("logCopied")).then(async done => {
    if (done || !(await dbReady)) return;
    await dbDo("log", "readwrite", s => { let rq = s.count(); for (const e of oldLog) rq = s.add(e); return rq; });
    dbDo("kv", "readwrite", s => s.put(true, "logCopied"));
  });

  // Log ranges longer than the 31 days in localStorage: how far back each one starts.
  const daysAgo = n => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - n); return d.getTime(); };
  const LONG_RANGES = { month: () => daysAgo(29), year: () => daysAgo(364), all: () => 0 };
  let longLog = null;   // entries for the long range on screen, newest first; null = use `history`
  /** Show the chosen log range, reading the permanent log first when the range needs it. */
  async function loadLog() {
    const range = $("logRange").value, from = LONG_RANGES[range];
    longLog = null;
    if (from) {
      const rows = await dbDo("log", "readonly", s => s.index("t").getAll(IDBKeyRange.lowerBound(from())));
      if ($("logRange").value !== range) return;   // changed again meanwhile
      if (rows) longLog = rows.reverse();
    }
    renderLog();
  }
  $("csvBtn").onclick = () => {
    const [from, to] = logRange(), rows = (longLog || history).filter(h => h.t >= from && h.t < to);
    if (!rows.length) { note("logNote", "Nothing to export in this period."); return; }
    // The leading mark tells Excel the file is UTF-8.
    shareFile(`overhead-${$("logRange").value}.csv`, new Blob(["\uFEFF" + X.toCSV(rows)], { type: "text/csv" }), "logNote");
  };
  /** Show a short message in an element for a few seconds. */
  function note(id, text) { const el = $(id); el.textContent = text; clearTimeout(el.noteTimer); el.noteTimer = setTimeout(() => (el.textContent = ""), 4000); }

  /** Hand a file to the person: the native share sheet in the apps, the browser's on phones,
   *  and a download everywhere else. */
  async function shareFile(name, blob, noteId) {
    if (window.__ovShare) {
      const b64 = await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result.split(",")[1]); r.readAsDataURL(blob); });
      return window.__ovShare(name, blob.type, b64);
    }
    const file = new File([blob], name, { type: blob.type });
    if (matchMedia("(pointer: coarse)").matches && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === "AbortError") return; }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    note(noteId, `Saved ${name}`);
  }

  /** Say something aloud: the phone's own voice in the apps, the browser's elsewhere. */
  function speak(text) {
    if (window.__ovSpeak) return window.__ovSpeak(text);
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text); u.lang = "en-US";
    speechSynthesis.speak(u);
  }

  /* ---------- airline and route ---------- */

  // Routes come from the public-domain Virtual Radar Server list on GitHub, one file per
  // airline. Only the airline's code is requested, never your location or the flight, and
  // each file is kept for two weeks.
  const ROUTE_URL = "https://raw.githubusercontent.com/vradarserver/standing-data/main/routes/schema-01/";
  const routeFiles = new Map();   // file name -> promise of its text ("" = no such file, null = couldn't load)
  function routeFile(name) {
    if (!routeFiles.has(name)) routeFiles.set(name, (async () => {
      const kept = await dbDo("kv", "readonly", s => s.get("route:" + name));
      if (kept && Date.now() - kept.t < 14 * 86400000) return kept.text;
      try {
        const r = await fetch(`${ROUTE_URL}${name[0]}/${name}.csv`, { referrerPolicy: "no-referrer", credentials: "omit" });
        if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
        const text = r.ok ? await r.text() : "";
        dbDo("kv", "readwrite", s => s.put({ t: Date.now(), text }, "route:" + name));
        return text;
      } catch {
        // Offline or busy: use an old copy if there is one, and try again in 10 minutes.
        setTimeout(() => routeFiles.delete(name), 600000);
        return kept ? kept.text : null;
      }
    })());
    return routeFiles.get(name);
  }
  const routeCodes = new Map();   // callsign -> airport codes, or null if it has no listed route
  /** The leg a plane is flying (see routeLeg in extras.js), or null if unknown. */
  async function routeOf(p) {
    const cs = X.parseCallsign(p.ac.flight);
    if (!cs) return null;
    if (!routeCodes.has(cs.key)) {
      // The biggest airlines are split into one file per first digit.
      const text = (await routeFile(`${cs.code}-all`)) || (await routeFile(`${cs.code}-${cs.number[0]}`));
      if (text == null) return null;
      routeCodes.set(cs.key, X.routeInFile(text, cs.key));
    }
    return X.routeLeg(routeCodes.get(cs.key), routeAirports, p.ac.lat, p.ac.lon);
  }

  /** describe() plus airline and route, for alerts and the log. An alert can't wait long for a
   *  route, so it goes out without one after 2.5 seconds. `lead` starts the spoken text. */
  async function fullDescribe(p, lead) {
    const d = describe(p);
    d.airline = X.airlineOf(p.ac, airlines);
    d.leg = await Promise.race([routeOf(p).catch(() => null), new Promise(r => setTimeout(r, 2500, null))]);
    const extra = [d.airline && d.airline.name, d.leg && X.routeWords(d.leg)].filter(Boolean).join(" · ");
    if (extra) d.body = `${extra}\n${d.body}`;
    d.say = X.spokenAlert(p, { typeName: (TYPE_NAMES[p.ac.t] || "").split(" / ")[0], airline: d.airline, leg: d.leg, lead });
    return d;
  }

  const isHeli = ac => ac.category === "A7" || HELI_TYPES.has(ac.t);
  /** Why a plane gets a special alert: an emergency first, then your own rules, then the rest. */
  function flagFor(p) {
    const sp = specialKind(p.ac, settings);
    if (sp && sp.kind === "emergency") return sp;
    const r = X.matchRule(p, settings.rules, isHeli);
    return r ? { kind: "rule", label: r.name || X.ruleText(r), emoji: "🔔", tag: "bell", priority: 4 } : sp;
  }
  /** With "only my rules" on, everything else is logged but silent (except emergencies and the watchlist). */
  const muted = sp => settings.onlyRules && !(sp && ["emergency", "rule", "watch"].includes(sp.kind));

  // Airline badge: its two-letter code on a colour worked out from the airline's code, so each
  // airline always looks the same. Real logos are trademarks with no free licence for apps.
  const hueOf = code => [...code].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const airlineBadge = a => `<span class="al" style="background:hsl(${hueOf(a.code)} 55% 32%)">${esc(a.iata || a.code)}</span>`;
  function airlineTag(ac) { const a = X.airlineOf(ac, airlines); return a ? `${airlineBadge(a)}${esc(a.name)} · ` : ""; }

  /* ---------- details of the selected plane ---------- */

  /** Your height above sea level in feet, from the nearest weather station (metres). */
  const groundFt = () => (metar && typeof metar.elev === "number" ? metar.elev * 3.28084 : 0);
  /** True when a broken or overcast layer hides the sky, so Sun and Moon alerts are pointless. */
  const overcast = () => !!((metar && metar.clouds) || []).some(c => c && COVER_RANK[c.cover] >= 3);

  // Altitude and speed of each plane while it's in range: hex -> [{ t, alt, gs }], up to an hour.
  const profiles = new Map();
  function recordProfiles() {
    const now = Date.now();
    for (const p of planes) {
      if (!p.ac.hex || typeof p.alt !== "number") continue;
      const list = profiles.get(p.ac.hex) || [];
      if (!list.length || now - list[list.length - 1].t >= 5000) list.push({ t: now, alt: p.alt, gs: p.ac.gs });
      while (now - list[0].t > 3600000) list.shift();
      profiles.set(p.ac.hex, list);
    }
    for (const [hex, list] of profiles) if (now - list[list.length - 1].t > 600000) profiles.delete(hex);
  }

  let detailPlane = null;   // the plane whose details are on screen
  /** Fill the panel under the photo: route, whether you can see and hear it, facts and charts. */
  async function renderDetails(p) {
    $("details").hidden = !p;
    if (!p) { detailPlane = null; return; }
    const fresh = !detailPlane || detailPlane.ac.hex !== p.ac.hex;
    detailPlane = p;
    if (fresh) { $("dRoute").innerHTML = ""; $("detailNote").textContent = ""; }
    const f = facts[p.ac.t], look = X.lookAngles(p, groundFt()), al = X.airlineOf(p.ac, airlines);
    $("dAirline").innerHTML = al ? `${airlineBadge(al)}<b>${esc(al.name)}</b>` : p.ac.ownOp ? esc(titleCase(p.ac.ownOp)) : "";

    const rows = [];
    if (look && p.alt !== "ground") {
      const v = X.visibility(p, { look, metar, spanFt: f && f[2], sunEl: X.sunAt(Date.now(), settings.lat, settings.lon).el });
      rows.push(`<div class="see"><b>Can I see it?</b><span>${esc(v.verdict)} · ${v.score}/100</span></div>
        <div class="meter" role="img" aria-label="${v.score} out of 100"><i style="width:${v.score}%"></i></div>
        <div class="muted">${esc(X.lookText(look))}${v.why ? `. It's ${esc(v.why)}` : ""}${v.hasWeather ? "" : ". No weather report nearby, so clouds aren't counted"}.</div>`);
      const s = X.soundOf(p, look, { f, heli: isHeli(p.ac), tempC: metar && metar.temp });
      if (s) rows.push(`<div class="see"><b>Sound</b><span>${s.audible ? `about ${s.db} dB` : "Too quiet to hear"}</span></div>
        <div class="muted">${s.audible ? `Roughly ${esc(s.like)}. What it does now, you hear ${s.delay < 1.5 ? "about a second" : `${Math.round(s.delay)} seconds`} later.`
          : `It's ${(look.slant / 5280).toFixed(1)} miles from you in a straight line.`}</div>`);
      const tr = !replay && X.transitOf(p, Date.now(), settings.lat, settings.lon, groundFt());
      if (tr) rows.push(`<div class="see"><b>${tr.body === "Sun" ? "☀️ Sun" : "🌙 Moon"} crossing</b><span>in ~${Math.round(tr.sec)} s</span></div>`);
    }
    $("dSky").innerHTML = rows.join("");
    const list = X.factRows(f, p.ac, new Date().getFullYear());
    $("dFacts").innerHTML = list.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("");
    $("dFactsBox").hidden = !list.length;
    renderProfile(p.ac.hex);

    const leg = await routeOf(p).catch(() => null);
    if (detailPlane !== p) return;   // another plane was picked, or a newer update is on its way
    $("dRoute").innerHTML = !leg ? "" : `<div class="rt"><div><b>${esc(leg.from[0])}</b><span>${esc(leg.from[1])}</span></div>
        <div class="rtbar"><i style="width:${Math.round(100 * leg.done / (leg.done + leg.left))}%"></i></div>
        <div><b>${esc(leg.to[0])}</b><span>${esc(leg.to[1])}</span></div></div>
      <div class="muted">Usual route for this flight number · ${Math.round(leg.direct).toLocaleString("en-US")} nm, ${Math.round(leg.left).toLocaleString("en-US")} nm to go</div>`;
  }

  /** Altitude and speed charts, one above the other. Left alone while a finger or pointer is on them. */
  function renderProfile(hex) {
    const box = $("dProfile");
    if (box.matches(":hover") && box.dataset.shows === hex) return;
    box.dataset.shows = hex;
    const pts = profiles.get(hex) || [];
    box.innerHTML = pts.length < 3 ? '<div class="muted">The altitude and speed charts fill in while the plane is in range.</div>'
      : lineChart(pts, "alt", "Altitude", "ft") + lineChart(pts, "gs", "Ground speed", "kt");
  }
  /** One small line chart as SVG. The points travel with it (data-pts) for the hover readout. */
  function lineChart(all, key, title, unit) {
    const pts = all.filter(p => typeof p[key] === "number");
    if (pts.length < 3) return "";
    const W = 320, H = 84, L = 2, R = 8, T = 8, B = 6, t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    let lo = Math.min(...pts.map(p => p[key])), hi = Math.max(...pts.map(p => p[key]));
    // Level flight should look level, so never zoom in on less than 1,000 ft or 40 kt.
    const least = key === "alt" ? 1000 : 40, mid = (lo + hi) / 2;
    if (hi - lo < least) { lo = Math.max(0, mid - least / 2); hi = lo + least; }
    const x = t => L + (t - t0) / (t1 - t0) * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const xy = pts.map(p => [+x(p.t).toFixed(1), +y(p[key]).toFixed(1), Math.round(p[key]), p.t]);
    const clock = t => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), fmt = v => Math.round(v).toLocaleString("en-US");
    const last = xy[xy.length - 1];
    return `<figure class="lc" data-unit="${unit}" data-pts='${JSON.stringify(xy)}'>
      <figcaption><span>${title}</span><b data-now="${fmt(last[2])} ${unit}">${fmt(last[2])} ${unit}</b></figcaption>
      <div class="lcp"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}: from ${fmt(xy[0][2])} to ${fmt(last[2])} ${unit}">
        <line class="gl" x1="0" x2="${W}" y1="${y(hi)}" y2="${y(hi)}"/><line class="gl" x1="0" x2="${W}" y1="${y(lo)}" y2="${y(lo)}"/>
        <polyline points="${xy.map(p => p[0] + "," + p[1]).join(" ")}"/><circle class="end" cx="${last[0]}" cy="${last[1]}" r="4"/>
        <line class="ch" y1="0" y2="${H}" hidden/><circle class="hov" r="4" hidden/></svg>
        <span class="hi">${fmt(hi)}</span><span class="lo">${fmt(lo)}</span></div>
      <div class="lcx"><span>${clock(t0)}</span><span>${clock(t1)}</span></div></figure>`;
  }
  // Hover or drag along a chart to read any point; the value appears in its heading.
  $("dProfile").addEventListener("pointermove", e => {
    const fig = e.target.closest(".lc"); if (!fig) return;
    const svg = fig.querySelector("svg"), r = svg.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * 320;
    const pt = JSON.parse(fig.dataset.pts).reduce((a, b) => (Math.abs(b[0] - px) < Math.abs(a[0] - px) ? b : a));
    const line = svg.querySelector(".ch"), dot = svg.querySelector(".hov");
    line.removeAttribute("hidden"); dot.removeAttribute("hidden");
    line.setAttribute("x1", pt[0]); line.setAttribute("x2", pt[0]); dot.setAttribute("cx", pt[0]); dot.setAttribute("cy", pt[1]);
    fig.querySelector("figcaption b").textContent = `${pt[2].toLocaleString("en-US")} ${fig.dataset.unit} at ${new Date(pt[3]).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  });
  $("dProfile").addEventListener("pointerleave", () => { if (detailPlane) renderProfile(detailPlane.ac.hex); });

  /* ---------- share card ---------- */

  /** Load an image so it can be drawn on a canvas and exported; null if the site doesn't allow it. */
  const loadImage = src => new Promise(ok => {
    const img = new Image(); img.crossOrigin = "anonymous"; img.referrerPolicy = "no-referrer";
    const timer = setTimeout(ok, 8000, null);
    img.onload = () => { clearTimeout(timer); ok(img); }; img.onerror = () => { clearTimeout(timer); ok(null); };
    img.src = src;
  });
  /** A photo of this exact plane under a free licence. Planespotters and Airport-Data photos
   *  belong to their photographers and may not be copied, so they never go on a card. */
  async function freePhoto(reg) {
    for (const find of [commonsPhoto, openversePhoto]) {
      const ph = reg && await find(reg);
      if (!ph || !ph.free) continue;
      const img = await loadImage(ph.src) || (ph.thumb && await loadImage(ph.thumb));
      if (img) return { img, credit: `${ph.credit}, ${ph.site}` };
    }
    return null;
  }
  $("shareBtn").onclick = async () => {
    const p = detailPlane; if (!p) return;
    $("shareBtn").disabled = true; $("detailNote").textContent = "Making the card…";
    try {
      const blob = await shareCard(p);
      $("detailNote").textContent = "";
      await shareFile(`overhead-${(p.ac.r || describe(p).callsign).replace(/[^A-Za-z0-9-]/g, "")}.png`, blob, "detailNote");
    } catch (e) { console.warn(e); note("detailNote", "Couldn't make the card."); }
    $("shareBtn").disabled = false;
  };
  /** Draw a 1080 x 1350 picture of a plane: photo or drawing, name, route and numbers. It
   *  leaves out your location and the plane's distance and direction from you. */
  async function shareCard(p) {
    const d = describe(p), al = X.airlineOf(p.ac, airlines);
    const [ph, leg] = await Promise.all([freePhoto(p.ac.r), routeOf(p).catch(() => null)]);
    const c = document.createElement("canvas"), W = c.width = 1080, H = c.height = 1350, g = c.getContext("2d"), PH = 720;
    const font = (px, w = 400) => (g.font = `${w} ${px}px -apple-system, "Segoe UI", Roboto, sans-serif`);
    // Shrink text until it fits, so long names stay on the card.
    const fit = (text, x, y, max, px, w) => { do font(px, w); while (g.measureText(text).width > max && (px -= 2) > 18); g.fillText(text, x, y); };
    g.fillStyle = "#0b1220"; g.fillRect(0, 0, W, H);
    if (ph) {
      const k = Math.max(W / ph.img.width, PH / ph.img.height), w = ph.img.width * k, h = ph.img.height * k;
      g.save(); g.beginPath(); g.rect(0, 0, W, PH); g.clip(); g.drawImage(ph.img, (W - w) / 2, (PH - h) / 2, w, h); g.restore();
      g.fillStyle = "rgba(11,18,32,.75)"; g.fillRect(0, PH - 44, W, 44);
      g.fillStyle = "#c5cfe3"; fit(`Photo: ${ph.credit}`, 24, PH - 15, W - 48, 22);
    } else {   // radar rings with the plane pointing the way it's flying
      g.strokeStyle = "#22304d"; g.lineWidth = 3;
      for (const r of [110, 220, 330]) { g.beginPath(); g.arc(W / 2, PH / 2, r, 0, 2 * Math.PI); g.stroke(); }
      g.save(); g.translate(W / 2, PH / 2); g.rotate((p.ac.track || 0) * Math.PI / 180); g.scale(9, 9);
      g.fillStyle = "#f5b84b"; g.beginPath(); g.moveTo(0, -18); g.lineTo(12, 14); g.lineTo(0, 7); g.lineTo(-12, 14); g.closePath(); g.fill(); g.restore();
    }
    g.fillStyle = "#e6ecf7"; fit(TYPE_NAMES[p.ac.t] || d.kind, 60, PH + 100, W - 120, 64, 800);
    g.fillStyle = "#8a99b8"; fit([al && al.name, d.callsign, p.ac.r !== d.callsign && p.ac.r].filter(Boolean).join(" · "), 60, PH + 158, W - 120, 36);
    if (leg) { g.fillStyle = "#4fd1a5"; fit(X.routeLabel(leg), 60, PH + 222, W - 120, 40, 600); }
    const stats = [["Altitude", d.alt], ["Speed", typeof p.ac.gs === "number" ? `${Math.round(p.ac.gs)} kt` : "Unknown"],
      ["Seen", new Date(replay ? replay.t : Date.now()).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })]];
    stats.forEach(([k, v], i) => {
      const x = 60 + i * 325;
      g.fillStyle = "#121b2e"; g.beginPath(); g.roundRect ? g.roundRect(x, PH + 270, 305, 170, 24) : g.rect(x, PH + 270, 305, 170); g.fill();
      g.fillStyle = "#8a99b8"; font(28); g.fillText(k, x + 26, PH + 326);
      g.fillStyle = "#e6ecf7"; fit(v, x + 26, PH + 394, 255, 44, 700);
    });
    g.fillStyle = "#8a99b8"; font(28); g.fillText("✈ Seen with Overhead", 60, H - 60);
    return new Promise((ok, fail) => c.toBlob(b => (b ? ok(b) : fail(new Error("no image"))), "image/png"));
  }

  /* ---------- point to find ---------- */

  // The apps read the phone's motion sensors natively and call __ovMotion(matrix, north).
  // Browsers have orientation events instead. Desktops have neither, so the button stays hidden.
  const canFind = !!window.__ovMotionStart || (!nativeApp && "DeviceOrientationEvent" in window && matchMedia("(pointer: coarse)").matches);
  $("findBtn").hidden = !canFind;
  let finding = null;   // { hex, stop } while the finder is open
  $("findBtn").onclick = async () => {
    const p = detailPlane; if (!p) return;
    // iPhone browsers ask before sharing motion data, and only right after a tap.
    if (!window.__ovMotionStart && typeof DeviceOrientationEvent.requestPermission === "function") {
      const ok = await DeviceOrientationEvent.requestPermission().catch(() => "denied");
      if (ok !== "granted") { note("detailNote", "Motion access is off, so the arrow can't work. " + X.lookText(X.lookAngles(p, groundFt()) || { az: p.brg, el: 0 }) + "."); return; }
    }
    openFinder(p.ac.hex);
  };
  function openFinder(hex) {
    const box = $("finder"), msg = $("finderMsg"), arrow = $("finderArrow");
    box.hidden = false; box.classList.remove("on");
    msg.textContent = "Hold your phone up and look through it, like taking a photo."; arrow.style.opacity = 0.2;
    let got = false;
    /** One sensor reading: aim the arrow. m = device-to-world matrix, north = compass correction. */
    const update = (m, north) => {
      const p = planes.find(x => x.ac.hex === hex);
      if (!p) { msg.textContent = "That plane has left your area."; arrow.style.opacity = 0.2; box.classList.remove("on"); return; }
      got = true;
      // Move the plane along its track since its last report, so the arrow doesn't lag.
      const age = (Date.now() - polledAt) / 1000 + (p.ac.seen_pos || 0);
      const look = X.lookAngles(X.ahead(p, Math.min(30, age), settings.lat, settings.lon), groundFt());
      if (!look) { msg.textContent = "This plane isn't sending its altitude."; return; }
      const angle = (screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0;
      const to = X.pointer(m, look.az, look.el, angle, north), there = to.off < 10;
      box.classList.toggle("on", there);
      arrow.style.opacity = 1; arrow.style.transform = there ? "scale(.7)" : `rotate(${to.turn}deg)`;
      msg.textContent = there ? "There it is!" : `${Math.round(to.off)}° away`;
      $("finderInfo").textContent = `${p.ac.r || describe(p).callsign} · ${X.lookText(look)}`;
    };
    let stop;
    if (window.__ovMotionStart) {
      window.__ovMotion = update; window.__ovMotionStart(settings.lat, settings.lon);
      stop = () => { window.__ovMotionStop(); window.__ovMotion = null; };
    } else {
      // iPhone browsers: alpha starts from an arbitrary direction and the compass heading comes
      // separately, reliable while the phone is fairly flat. Learn the difference then, and keep it.
      let shift = null;
      const onAngles = e => {
        if (e.alpha == null) return;
        let alpha = e.alpha;
        if (typeof e.webkitCompassHeading === "number") {
          if (Math.abs(e.beta) < 50 || shift == null) shift = 360 - e.webkitCompassHeading - e.alpha;
          alpha += shift;
        } else if (!e.absolute) return;
        update(X.matrixFromAngles(alpha, e.beta, e.gamma), 0);
      };
      const type = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
      window.addEventListener(type, onAngles);
      stop = () => window.removeEventListener(type, onAngles);
    }
    const timer = setTimeout(() => { if (!got) msg.textContent = "No compass reading from this device. " + ($("finderInfo").textContent || ""); }, 4000);
    finding = { hex, stop: () => { clearTimeout(timer); stop(); } };
  }
  function closeFinder() { if (finding) finding.stop(); finding = null; $("finder").hidden = true; }
  $("finderClose").onclick = closeFinder;

  /* ---------- logbook ---------- */

  // The logbook lives in localStorage (it stays small). Start it from the existing log, so
  // types you've already met don't count as new.
  let book = JSON.parse(localStorage.getItem("overhead.book") || "null"), bookChanged = true;
  if (!book) {
    // The log only has planes that passed overhead, but the logbook collects from farther out, so
    // the three quiet days before "first ever" alerts still start now.
    book = X.newBook(Date.now());
    for (const h of history.slice().reverse()) X.addToBook(book, { hex: h.hex || h.title, type: h.type }, h.t);
  }
  const saveBook = () => { localStorage.setItem("overhead.book", JSON.stringify(book)); bookChanged = true; };
  /** Put an airborne plane within 10 nm (or the radar range, if smaller) in the logbook.
   *  Returns why its type is unusual, or null (see rarity in extras.js). */
  async function logPlane(p, now) {
    const hex = p.ac.hex;
    if (!hex || p.alt === "ground" || p.dist > Math.min(10, settings.viewNm) || (book.today.includes(hex) && sameDay(now))) return null;
    // Some feeds leave out the type. Look it up in the background and log the plane next time round.
    if (!p.ac.t && !(hex.toLowerCase() in typeCache)) { enrich(p.ac); return null; }
    await enrich(p.ac);
    const rare = X.rarity(book, p.ac.t, now), al = X.airlineOf(p.ac, airlines);
    if (!X.addToBook(book, { hex, type: p.ac.t, airline: al && al.code, military: !!(p.ac.dbFlags & 1), heli: isHeli(p.ac) }, now)) return null;
    saveBook();
    routeOf(p).then(leg => { if (leg) { X.addRouteToBook(book, leg, now); saveBook(); } }).catch(() => {});
    return rare;
  }
  const sameDay = now => { const d = new Date(now); return book.day === `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  /** Draw the logbook card, only when something changed. */
  function renderBook(force) {
    if (!bookChanged && !force) return;
    bookChanged = false;
    const count = o => Object.keys(o).length, all = X.badges(book), won = all.filter(b => b.done).length;
    $("bookTiles").innerHTML = [["Planes", book.planes], ["Types", count(book.types)], ["Airlines", count(book.airlines)], ["Airports", count(book.airports)]]
      .map(([k, n]) => `<div><b>${n.toLocaleString("en-US")}</b><span>${k}</span></div>`).join("");
    $("badgeCount").textContent = `${won} of ${all.length} badges`;
    $("badges").innerHTML = all.map(b => `<div class="bdg${b.done ? " won" : ""}" title="${esc(b.how)}"><i>${b.emoji}</i><b>${esc(b.name)}</b>
      <span>${b.done ? esc(b.how) : `${esc(b.how)} (${b.have.toLocaleString("en-US")} of ${b.need.toLocaleString("en-US")})`}</span></div>`).join("");
    // The three collections, most seen first.
    const list = (o, name) => Object.entries(o).sort((a, b) => b[1].n - a[1].n).map(([k, e]) =>
      `<div><span>${esc(name(k))}</span><b>${e.n.toLocaleString("en-US")}</b></div>`).join("") || '<div class="muted">None yet.</div>';
    const towns = {}; for (const a of Object.values(routeAirports)) towns[a[0]] = a[1];
    $("bookTypes").innerHTML = list(book.types, k => (TYPE_NAMES[k] ? `${TYPE_NAMES[k]} (${k})` : k));
    $("bookAirlines").innerHTML = list(book.airlines, k => (airlines[k] ? airlines[k][0] : k));
    $("bookAirports").innerHTML = list(book.airports, k => (towns[k] ? `${towns[k]} (${k})` : k));
  }
  // Names load after the first drawing, so refresh the lists when they're opened.
  $("bookLists").addEventListener("toggle", () => renderBook(true), true);

  /* ---------- replay ---------- */

  const FRAME_MS = 10000, KEEP_FRAMES_MS = 86400000;
  let lastFrame = 0, lastPrune = 0, polledAt = 0;
  /** Save where every plane on the radar is, every 10 seconds, and drop frames over a day old. */
  function recordFrame() {
    const now = polledAt = Date.now();
    if (now - lastFrame < FRAME_MS - 500) return;
    lastFrame = now;
    const list = planes.filter(p => p.dist <= settings.viewNm && p.alt !== "ground" && p.ac.hex).map(({ ac }) =>
      [ac.hex, (ac.flight || "").trim(), ac.r || "", ac.t || "", +ac.lat.toFixed(5), +ac.lon.toFixed(5), altitudeOf(ac), Math.round(ac.track ?? -1), Math.round(ac.gs ?? -1), ac.dbFlags || 0]);
    dbDo("frames", "readwrite", s => s.put({ t: now, p: list }));
    if (now - lastPrune > 600000) { lastPrune = now; dbDo("frames", "readwrite", s => s.delete(IDBKeyRange.upperBound(now - KEEP_FRAMES_MS))); }
  }
  let replay = null;   // { frames, i, t, speed, playing, planes, last } while replaying
  const shownPlanes = () => (replay ? replay.planes : planes);
  /** The planes at the replay's current moment, gliding between the saved positions. */
  function replayPlanes() {
    const { frames, t } = replay;
    let i = replay.i;
    while (i + 1 < frames.length && frames[i + 1].t <= t) i++;
    while (i > 0 && frames[i].t > t) i--;
    replay.i = i;
    const a = frames[i], b = frames[i + 1], gap = b ? b.t - a.t : 0, f = b && gap <= 30000 ? (t - a.t) / gap : 0;
    const next = new Map(f ? b.p.map(x => [x[0], x]) : []);
    return classify(a.p.map(x => {
      const n = next.get(x[0]) || x, mix = k => x[k] + (n[k] - x[k]) * f;
      return { hex: x[0], flight: x[1], r: x[2] || undefined, t: x[3] || undefined, lat: mix(4), lon: mix(5),
        alt_baro: typeof x[6] === "number" && typeof n[6] === "number" ? mix(6) : x[6] ?? undefined,
        track: x[7] < 0 ? undefined : x[7], gs: x[8] < 0 ? undefined : x[8], dbFlags: x[9] };
    }), settings);
  }
  async function openReplay() {
    const span = +$("replaySpan").value * 3600000;
    const frames = await dbDo("frames", "readonly", s => s.getAll(IDBKeyRange.lowerBound(Date.now() - span)));
    if (!frames || frames.length < 2) {
      $("replayTime").textContent = "Nothing recorded yet. Overhead records while it's watching."; $("replayBar").hidden = false; return;
    }
    replay = { frames, i: 0, t: frames[0].t, playing: true, planes: [], last: 0 };
    $("replaySeek").min = frames[0].t; $("replaySeek").max = frames[frames.length - 1].t; $("replaySeek").step = 1000;
    $("replayBar").hidden = false; $("replayBtn").textContent = "Back to live";
    showReplay(); requestAnimationFrame(stepReplay);
  }
  function closeReplay() {
    replay = null; $("replayBar").hidden = true; $("replayBtn").textContent = "Replay"; $("replayTime").textContent = "";
    draw(); renderList(); renderPhoto();
  }
  /** Draw the radar as it was at replay.t. */
  function showReplay() {
    replay.planes = replayPlanes();
    $("replaySeek").value = replay.t; $("replayPlay").textContent = replay.playing ? "Pause" : "Play";
    $("replayTime").textContent = new Date(replay.t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit", second: "2-digit" });
    draw(); renderList();
  }
  function stepReplay(now) {
    if (!replay) return;
    const dt = replay.last ? now - replay.last : 0;
    if (dt >= 100 || !replay.last) {   // ten redraws a second is smooth enough here
      replay.last = now;
      if (replay.playing) {
        replay.t += dt * +$("replaySpeed").value;
        // Skip over time when the app wasn't watching.
        const b = replay.frames[replay.i + 1];
        if (b && b.t - replay.frames[replay.i].t > 30000 && replay.t < b.t) replay.t = b.t;
        const end = replay.frames[replay.frames.length - 1].t;
        if (replay.t >= end) { replay.t = end; replay.playing = false; }
        showReplay();
      }
    }
    requestAnimationFrame(stepReplay);
  }
  $("replayBtn").onclick = () => (replay || !$("replayBar").hidden ? closeReplay() : openReplay());
  $("replaySpan").onchange = () => { replay = null; openReplay(); };
  $("replaySeek").oninput = () => { if (replay) { replay.t = +$("replaySeek").value; replay.playing = false; showReplay(); } };
  $("replayPlay").onclick = () => {
    if (!replay) return;
    replay.playing = !replay.playing;
    if (replay.playing && replay.t >= replay.frames[replay.frames.length - 1].t) replay.t = replay.frames[0].t;
    showReplay();
  };

  /* ---------- places and rules ---------- */

  function currentPlace() { return (settings.places || []).find(p => p.id === settings.place) || null; }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  /** Refresh the place picker above the radar and the list in Settings. */
  function renderPlaces() {
    const list = settings.places || [];
    $("placeSel").innerHTML = `<option value="">📍 Where I am</option>` + list.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("") +
      `<option value="+">Add a place…</option>`;
    $("placeSel").value = currentPlace() ? settings.place : "";
    $("placeList").innerHTML = list.map(p => `<div class="item"><span>${esc(p.name)} <span class="muted">${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}</span></span>
      <button data-id="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">Delete</button></div>`).join("") || '<div class="muted">No saved places yet.</div>';
  }
  $("placeSel").onchange = () => {
    const v = $("placeSel").value;
    if (v === "+") { renderPlaces(); $("settingsBox").open = true; $("placeName").scrollIntoView({ block: "center" }); $("placeName").focus(); return; }
    if (replay) closeReplay();
    trails.clear();
    const p = settings.places.find(x => x.id === v);
    if (p) return applyLocation(p.lat, p.lon, p.id);
    settings.place = null; saveSettings();
    setStatus("Finding your location…");
    locate((lat, lon) => { if (!settings.place) applyLocation(lat, lon); }, msg => setStatus(msg, "err"));
  };
  $("placeAdd").onclick = () => {
    const name = $("placeName").value.trim(), lat = parseFloat($("lat").value), lon = parseFloat($("lon").value);
    if (!name) { note("placeNote", "Give the place a name first."); return; }
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) { note("placeNote", "Enter its latitude and longitude above first."); return; }
    const p = { id: newId(), name: name.slice(0, 30), lat, lon };
    settings.places = [...(settings.places || []), p]; $("placeName").value = "";
    applyLocation(lat, lon, p.id); note("placeNote", `Saved ${p.name}. Overhead is now watching there.`);
  };
  $("placeList").onclick = e => {
    const id = e.target.dataset.id; if (!id) return;
    settings.places = settings.places.filter(p => p.id !== id);
    if (settings.place === id) settings.place = null;
    saveSettings(); renderPlaces();
  };

  function renderRules() {
    $("ruleList").innerHTML = (settings.rules || []).map(r => `<div class="item"><span>${r.name ? `<b>${esc(r.name)}</b> ` : ""}<span class="muted">${esc(X.ruleText(r))}</span></span>
      <button data-id="${esc(r.id)}" aria-label="Delete rule">Delete</button></div>`).join("") || '<div class="muted">No rules yet.</div>';
  }
  $("ruleAdd").onclick = () => {
    const n = id => { const v = parseFloat($(id).value); return Number.isFinite(v) && v >= 0 ? v : null; };
    const r = { id: newId(), name: $("ruleName").value.trim().slice(0, 40), types: $("ruleTypes").value.trim().toUpperCase(), airlines: $("ruleAirlines").value.trim().toUpperCase(),
      kind: $("ruleKind").value, below: n("ruleBelow"), above: n("ruleAbove"), within: n("ruleWithin") };
    if (X.ruleText(r) === X.ruleText({})) { note("ruleNote", "Fill in at least one condition."); return; }
    settings.rules = [...(settings.rules || []), r]; saveSettings(); renderRules();
    for (const id of ["ruleName", "ruleTypes", "ruleAirlines", "ruleKind", "ruleBelow", "ruleAbove", "ruleWithin"]) $(id).value = "";
    note("ruleNote", "Rule added.");
  };
  $("ruleList").onclick = e => {
    const id = e.target.dataset.id; if (!id) return;
    settings.rules = settings.rules.filter(r => r.id !== id); saveSettings(); renderRules();
  };

  /* ---------- wall display ---------- */

  // Moves the radar into a full-screen layout with a clock and the nearest plane in large type.
  // Add ?wall to the address to open straight into it, for a TV or a kiosk.
  const radarHome = document.querySelector(".radarWrap").parentNode, radarNext = document.querySelector(".radarWrap").nextSibling;
  let wallTimer = null;
  function openWall() {
    if (!$("wall").hidden) return;
    $("wall").hidden = false; document.body.classList.add("walled");
    $("wallRadar").append(document.querySelector(".radarWrap"));
    document.documentElement.requestFullscreen?.().catch(() => {});   // the layout fills the window even if this is refused
    wallTimer = setInterval(wallClock, 1000); wallClock(); renderWall();
    if (!running) startWatching();
  }
  function closeWall() {
    if ($("wall").hidden) return;
    $("wall").hidden = true; document.body.classList.remove("walled"); clearInterval(wallTimer);
    radarHome.insertBefore(document.querySelector(".radarWrap"), radarNext);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  const wallClock = () => ($("wallClock").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
  /** The nearest airborne plane beside (or under) the wall radar. */
  async function renderWall() {
    if ($("wall").hidden) return;
    const p = planes.find(x => x.alt !== "ground" && x.dist <= settings.viewNm);
    const n = planes.filter(x => x.alt !== "ground" && x.dist <= settings.viewNm).length;
    $("wallCount").textContent = `${n} plane${n === 1 ? "" : "s"} within ${settings.viewNm} nm`;
    if (!p) { $("wallPlane").innerHTML = '<div class="wk">Quiet skies</div>'; return; }
    const d = describe(p), al = X.airlineOf(p.ac, airlines), leg = await routeOf(p).catch(() => null);
    $("wallPlane").innerHTML = `<div class="wl${p.overhead ? " over" : ""}">${p.overhead ? "Overhead now" : "Nearest plane"}</div>
      <div class="wc">${esc(d.callsign)}</div><div class="wk">${esc(TYPE_NAMES[p.ac.t] || d.kind)}</div>
      ${al ? `<div class="wk">${esc(al.name)}</div>` : ""}${leg ? `<div class="wr">${esc(leg.from[1])} → ${esc(leg.to[1])}</div>` : ""}
      <div class="wn">${esc(d.alt)}<br>${p.dist.toFixed(1)} nm ${X.windName(p.brg)}</div>`;
  }
  $("wallBtn").onclick = openWall;
  $("wallClose").onclick = closeWall;
  document.addEventListener("keydown", e => { if (e.key === "Escape") { closeWall(); closeFinder(); } });
  // Leaving full screen with the browser's own control closes the wall display too.
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) closeWall(); });
  if (new URLSearchParams(location.search).has("wall")) setTimeout(openWall, 0);

  // First paint with whatever is saved, then locate and start watching (see launch()).
  renderPlaces(); renderRules(); renderBook(true); renderLog(); draw();
  if (settings.lat != null) setStatus("Ready");
  launch();
})();
