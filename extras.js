/* Overhead extras: the calculations behind the plane details, look-up tools, logbook and rules. */
"use strict";
// Everything here is pure logic: no page, no network, no storage. The browser gets it as
// the global `OverheadExtras`, and Node gets it as a module for tests/extras.test.js.
// "Planes" are the objects made by classify() in app.js: { ac, dist (nm), brg, alt, overhead }.
const OverheadExtras = (() => {
  const RAD = Math.PI / 180, FT_PER_NM = 6076.12;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const callsignOf = ac => (ac.flight || "").trim().toUpperCase();

  /* ---------- airline and route ---------- */

  /** Split an airline callsign into code and number, with leading zeros dropped the way the
   *  route files do it ("BAW0012" -> BAW 12). Null for private planes, which fly under their
   *  registration ("N123AB"). */
  function parseCallsign(cs) {
    const m = /^([A-Z]{3})(\d[A-Z0-9]{0,4})$/.exec(String(cs || "").trim().toUpperCase());
    if (!m) return null;
    let number = m[2].replace(/^0+/, "");
    if (!/^\d/.test(number)) number = "0" + number;
    return { code: m[1], number, key: m[1] + number };
  }

  /** The airline flying this plane: { code, iata, name }, or null. `airlines` is airlines.json. */
  function airlineOf(ac, airlines) {
    const c = parseCallsign(ac.flight);
    // A few countries' registrations look like callsigns once the dash is gone.
    if (!c || callsignOf(ac) === String(ac.r || "").toUpperCase().replace(/-/g, "")) return null;
    const a = airlines && airlines[c.code];
    return a ? { code: c.code, name: a[0], iata: a[1] || "" } : null;
  }

  /** Airport codes for one callsign from a route file ("Callsign,Code,Number,AirlineCode,AirportCodes"). */
  function routeInFile(csv, key) {
    const at = csv.indexOf(`\n${key},`);
    if (at < 0) return null;
    const end = csv.indexOf("\n", at + 1);
    const codes = csv.slice(at + 1, end < 0 ? undefined : end).trim().split(",")[4];
    return codes ? codes.split("-") : null;
  }

  /** Distance in nautical miles (same formula as app.js, repeated so this file stands alone). */
  function nm(lat1, lon1, lat2, lon2) {
    const a = Math.sin((lat2 - lat1) * RAD / 2) ** 2 +
      Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin((lon2 - lon1) * RAD / 2) ** 2;
    return 2 * 3440.065 * Math.asin(Math.sqrt(Math.min(1, a)));
  }

  /** The leg of a route the plane is most likely on, or null if it isn't near any of them.
   *  Airlines reuse flight numbers, so a listed route can be out of date. A plane far off the
   *  line between two airports isn't flying between them. `airports` is route_airports.json. */
  function routeLeg(codes, airports, lat, lon) {
    let best = null;
    for (let i = 0; i + 1 < (codes || []).length; i++) {
      const a = airports[codes[i]], b = airports[codes[i + 1]];
      if (!a || !b) continue;
      const direct = nm(a[2], a[3], b[2], b[3]);
      const done = nm(a[2], a[3], lat, lon), left = nm(lat, lon, b[2], b[3]);
      const detour = done + left - direct;
      if (detour > Math.max(80, direct * 0.2)) continue;
      if (!best || detour < best.detour) best = { from: a, to: b, direct, done, left, detour };
    }
    return best;
  }
  /** "Los Angeles (LAX) → Tokyo (HND)" */
  const routeLabel = leg => `${leg.from[1]} (${leg.from[0]}) → ${leg.to[1]} (${leg.to[0]})`;
  /** "Los Angeles to Tokyo", for speech and alert text. */
  const routeWords = leg => `${leg.from[1]} to ${leg.to[1]}`;

  /* ---------- aircraft facts ---------- */

  const ENGINE_KIND = { J: "jet", T: "turbine", P: "piston", E: "electric" };
  /** Facts about a plane as [label, value] rows. `f` is its aircraft_facts.json entry:
   *  [engines, engine kind, wingspan ft, length ft, seats, top speed kt], any of them null. */
  function factRows(f, ac, year) {
    const rows = [], [n, kind, span, length, seats, top] = f || [];
    const built = parseInt(ac && ac.year, 10);
    if (built > 1900 && built <= year) {
      const age = year - built;
      rows.push(["Age", age < 1 ? `New (built ${built})` : `${age} year${age === 1 ? "" : "s"} (built ${built})`]);
    }
    if (seats) rows.push(["Seats", `About ${seats}`]);
    if (n) rows.push(["Engines", `${n}${ENGINE_KIND[kind] ? " " + ENGINE_KIND[kind] : ""}`]);
    const size = ft => `${ft} ft (${Math.round(ft * 0.3048)} m)`;
    if (span) rows.push(["Wingspan", size(span)]);
    if (length) rows.push(["Length", size(length)]);
    if (top) rows.push(["Top speed", `About ${top} kt (${Math.round(top * 1.15078)} mph)`]);
    return rows;
  }

  /* ---------- where a plane is in the sky ---------- */

  /** Direction and distance to a plane as seen from the ground: az (0 = north), el (degrees
   *  above the horizon) and slant (ft). groundFt is your height above sea level. */
  function lookAngles(p, groundFt = 0) {
    const geom = p.ac.alt_geom, alt = typeof geom === "number" ? geom : p.alt;
    if (typeof alt !== "number") return null;
    const across = p.dist * FT_PER_NM;
    // The ground curves away under a distant plane, by across² / (2 × Earth's radius).
    const up = Math.max(0, alt - groundFt) - across * across / (2 * 20902231);
    return { az: p.brg, el: Math.atan2(up, across) / RAD, slant: Math.hypot(across, up), agl: Math.max(0, alt - groundFt) };
  }

  const WINDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  const windName = deg => WINDS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
  /** "Look west, 35° up", with a hand measure: a fist at arm's length covers about 10°. */
  function lookText(look) {
    const el = Math.round(look.el);
    if (el >= 75) return "Look almost straight up";
    if (el < 1) return `Look ${windName(look.az)}, right at the horizon`;
    const fists = Math.round(el / 5) / 2;
    return `Look ${windName(look.az)}, ${el}° up` + (fists >= 1 ? ` (${fists} fist${fists === 1 ? "" : "s"} above the horizon)` : "");
  }

  /* ---------- Sun and Moon ---------- */

  // Moon position: the largest terms of the series in Meeus, "Astronomical Algorithms" ch. 47.
  // Rows are multiples of D, M, M', F, then the sine term (longitude, 1e-6 degrees) and
  // the cosine term (distance, 1e-3 km). Good to about 0.02 degrees.
  const MOON_LON = [
    [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111], [2, 0, 0, 0, 658314, -2955968],
    [0, 0, 2, 0, 213618, -569925], [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149],
    [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138], [2, 0, 1, 0, 53322, -170733],
    [2, -1, 0, 0, 45758, -204586], [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
    [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321], [0, 0, 1, 2, -12528, 0], [0, 0, 1, -2, 10980, 79661],
    [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210], [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208],
    [2, 1, 0, 0, -6766, 30824], [1, 0, -1, 0, -5163, -8379], [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
    [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650], [2, 0, -3, 0, 3665, 14403]];
  const MOON_LAT = [
    [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237], [2, 0, -1, 1, 55413],
    [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198], [2, 0, 1, -1, 9266], [0, 0, 2, -1, 8822],
    [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324], [2, 0, 1, 1, 4200], [2, 1, 0, -1, -3359], [2, -1, -1, 1, 2463],
    [2, -1, 0, 1, 2211], [2, -1, -1, -1, 2065]];

  /** Days since noon on 1 January 2000 (UTC). */
  const j2000 = ms => ms / 86400000 + 2440587.5 - 2451545;
  // Astronomers' uniform time runs about 69 s ahead of UTC, enough to matter for the Moon.
  const centuries = ms => (j2000(ms) + 69 / 86400) / 36525;

  /** The Moon's ecliptic longitude and latitude (degrees) and distance (km). */
  function moonEcliptic(ms) {
    const T = centuries(ms), T2 = T * T, s = d => Math.sin(d * RAD), c = d => Math.cos(d * RAD);
    const L = 218.3164477 + 481267.88123421 * T - 0.0015786 * T2;
    const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T2;
    const M = 357.5291092 + 35999.0502909 * T;
    const Mm = 134.9633964 + 477198.8675055 * T + 0.0087414 * T2;
    const F = 93.272095 + 483202.0175233 * T - 0.0036539 * T2;
    // Terms with the Sun's anomaly M shrink slowly as the Earth's orbit gets rounder.
    const E = 1 - 0.002516 * T;
    let lon = 3958 * s(119.75 + 131.849 * T) + 1962 * s(L - F) + 318 * s(53.09 + 479264.29 * T), dist = 0;
    for (const [d, m, mm, f, sl, cr] of MOON_LON) {
      const a = d * D + m * M + mm * Mm + f * F, k = m ? E : 1;
      lon += sl * k * s(a); dist += cr * k * c(a);
    }
    let lat = -2235 * s(L) + 382 * s(313.45 + 481266.484 * T) + 175 * s(119.75 + 131.849 * T - F) +
      175 * s(119.75 + 131.849 * T + F) + 127 * s(L - Mm) - 115 * s(L + Mm);
    for (const [d, m, mm, f, sb] of MOON_LAT) lat += sb * (m ? E : 1) * s(d * D + m * M + mm * Mm + f * F);
    return { lon: (((L + lon / 1e6) % 360) + 360) % 360, lat: lat / 1e6, dist: 385000.56 + dist / 1000 };
  }

  /** The Sun's ecliptic longitude (degrees), good to about 0.01 degrees. */
  function sunEcliptic(ms) {
    const T = centuries(ms), M = (357.52911 + 35999.05029 * T) * RAD;
    const C = (1.914602 - 0.004817 * T) * Math.sin(M) + 0.019993 * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
    return { lon: (((280.46646 + 36000.76983 * T + C - 0.00569) % 360) + 360) % 360, lat: 0, dist: 149597871 };
  }

  /** Where something at an ecliptic position appears from (lat, lon): az and el in degrees. */
  function toSky(ecl, ms, lat, lon) {
    const eps = (23.439291 - 0.0130042 * centuries(ms)) * RAD, l = ecl.lon * RAD, b = ecl.lat * RAD;
    const ra = Math.atan2(Math.sin(l) * Math.cos(eps) - Math.tan(b) * Math.sin(eps), Math.cos(l));
    const dec = Math.asin(Math.sin(b) * Math.cos(eps) + Math.cos(b) * Math.sin(eps) * Math.sin(l));
    const H = (280.46061837 + 360.98564736629 * j2000(ms) + lon) * RAD - ra, p = lat * RAD;
    let el = Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(H));
    const az = Math.atan2(-Math.cos(dec) * Math.sin(H), Math.sin(dec) * Math.cos(p) - Math.cos(dec) * Math.sin(p) * Math.cos(H));
    // Parallax: you stand on the surface, not at the Earth's centre, which lowers the Moon by up to 1 degree.
    el -= Math.asin(6371 / ecl.dist * Math.cos(el));
    el /= RAD;
    // Refraction: air bends light, lifting everything a little (Bennett's formula, in arcminutes).
    if (el > -1) el += 1.02 / Math.tan((el + 10.3 / (el + 5.11)) * RAD) / 60;
    return { az: ((az / RAD % 360) + 360) % 360, el };
  }
  const sunAt = (ms, lat, lon) => toSky(sunEcliptic(ms), ms, lat, lon);
  const moonAt = (ms, lat, lon) => toSky(moonEcliptic(ms), ms, lat, lon);

  /** Angle between two directions in the sky, in degrees. */
  function separation(a, b) {
    const v = Math.sin(a.el * RAD) * Math.sin(b.el * RAD) + Math.cos(a.el * RAD) * Math.cos(b.el * RAD) * Math.cos((a.az - b.az) * RAD);
    return Math.acos(clamp(v, -1, 1)) / RAD;
  }

  /** The plane moved ahead `sec` seconds on its present track, speed and climb. */
  function ahead(p, sec, lat, lon) {
    const ac = p.ac, kx = 60 * Math.cos(lat * RAD), run = (ac.gs || 0) / 3600 * sec;
    const x = (ac.lon - lon) * kx + run * Math.sin((ac.track || 0) * RAD);
    const y = (ac.lat - lat) * 60 + run * Math.cos((ac.track || 0) * RAD);
    const rate = (ac.geom_rate ?? ac.baro_rate ?? 0) / 60 * sec;
    return { ac: { alt_geom: typeof ac.alt_geom === "number" ? ac.alt_geom + rate : undefined },
      alt: typeof p.alt === "number" ? p.alt + rate : p.alt,
      dist: Math.hypot(x, y), brg: (Math.atan2(x, y) / RAD + 360) % 360 };
  }

  /** Will this plane pass in front of the Sun or Moon soon? Returns { body, sec, sep } for the
   *  closest pass within `within` seconds, when it comes inside `margin` degrees of the centre.
   *  Both discs are about 0.27 degrees in radius; the margin allows for position error. */
  function transitOf(p, now, lat, lon, groundFt = 0, within = 180, margin = 0.75) {
    if (typeof p.ac.gs !== "number" || typeof p.ac.track !== "number" || p.ac.gs < 60 || typeof p.alt !== "number") return null;
    const age = p.ac.seen_pos || 0;   // the reported position is already this old
    let best = null;
    for (const [body, at] of [["Sun", sunAt], ["Moon", moonAt]]) {
      const b0 = at(now, lat, lon), b1 = at(now + within * 1000, lat, lon);
      if (b0.el < 5 && b1.el < 5) continue;
      // The body barely moves in three minutes, so a straight line between the ends will do.
      const turn = ((b1.az - b0.az + 540) % 360) - 180;
      const sepAt = t => {
        const f = t / within, look = lookAngles(ahead(p, t + age, lat, lon), groundFt);
        return separation(look, { az: b0.az + turn * f, el: b0.el + (b1.el - b0.el) * f });
      };
      let t0 = 0, s0 = Infinity;
      for (let t = 0; t <= within; t++) { const s = sepAt(t); if (s < s0) { s0 = s; t0 = t; } }
      // A nearby plane covers a degree or more each second, so look between the whole seconds too.
      for (let t = Math.max(0, t0 - 1), end = t0 + 1; t <= end; t += 0.05) { const s = sepAt(t); if (s < s0) { s0 = s; t0 = t; } }
      if (s0 <= margin && (!best || s0 < best.sep)) best = { body, sec: t0, sep: s0 };
    }
    return best;
  }

  /* ---------- can I see it? ---------- */

  const COVER = { FEW: 0.85, SCT: 0.55, BKN: 0.12, OVC: 0.02, OVX: 0.02, VV: 0.02 };
  /** How likely you are to spot a plane, 0 to 100, with a short verdict and the main reason.
   *  Combines how big it looks, haze, clouds in between, height above the horizon and daylight. */
  function visibility(p, { look, metar, sunEl, spanFt }) {
    if (!look) return null;
    const miles = look.slant / 5280, factors = [];
    const add = (f, why) => factors.push([clamp(f, 0, 1), why]);
    // Apparent size in arcminutes; the eye resolves about 1, and about 6 is easy to pick out.
    const arcmin = (spanFt || 100) / look.slant * 3438;
    if (sunEl < -6) add(1.15 - miles / 25, "far away, though its lights may show");   // at night you see lights, not the shape
    else add((arcmin / 6) ** 0.7, "small at that distance");
    if (sunEl >= -6 && sunEl < 0) add(0.85, "fading light");
    // METARs stop counting at 10 miles ("10+"), when it's usually a good deal clearer than that.
    const vis = metar && metar.visib != null ? (/\+/.test(metar.visib) || +metar.visib >= 10 ? 25 : parseFloat(metar.visib)) : 25;
    if (Number.isFinite(vis)) add(1.25 - miles / Math.max(0.1, vis), "hazy at that distance");
    // Each cloud layer below the plane hides it in proportion to how much sky it covers.
    for (const c of (metar && metar.clouds) || []) {
      if (!c || !(c.cover in COVER) || !(c.base == null || c.base < look.agl)) continue;
      add(COVER[c.cover], c.cover === "FEW" || c.cover === "SCT" ? "some clouds in the way" : "above the clouds");
    }
    if (look.el < 15) add(look.el < 3 ? 0.15 : look.el < 8 ? 0.5 : 0.8, "low on the horizon");
    const score = Math.round(100 * factors.reduce((v, [f]) => v * f, 1));
    const worst = factors.reduce((a, b) => (b[0] < a[0] ? b : a));
    const verdict = score >= 70 ? "Easy to see" : score >= 40 ? "You should see it" : score >= 15 ? "Hard to see" : "Probably hidden";
    return { score, verdict, why: score >= 70 ? "" : worst[1], hasWeather: !!metar };
  }

  /* ---------- sound ---------- */

  /** Rough loudness on the ground, in dB(A), 1,000 ft from each kind of aircraft. */
  function sourceLevel(ac, f, heli) {
    const [n, kind, , length] = f || [];
    if (heli) return 80;
    if (/^(F16|F18S|F35|F15|F22|B52)$/.test(ac.t || "")) return 108;
    if (kind === "P") return 73;
    if (kind === "T") return 80;
    if (kind === "J") return n >= 4 ? 95 : length > 180 ? 92 : length > 100 ? 87 : 82;
    return 82;
  }
  /** How long a plane's sound takes to reach you, and roughly how loud it will be. */
  function soundOf(p, look, { f, heli, tempC } = {}) {
    if (!look || p.alt === "ground") return null;
    const metres = look.slant * 0.3048, speed = 331.3 * Math.sqrt(1 + (typeof tempC === "number" ? tempC : 15) / 273.15);
    let db = sourceLevel(p.ac, f, heli);
    const rate = p.ac.baro_rate ?? p.ac.geom_rate ?? 0;
    if (rate < -300) db -= 6;   // engines are throttled back on the way down
    // Sound spreads out (6 dB quieter for each doubling of distance) and the air soaks some up.
    db -= 20 * Math.log10(Math.max(200, look.slant) / 1000) + Math.max(0, look.slant - 1000) / 1000 * 0.7;
    db = Math.max(0, Math.round(db));
    const like = db >= 85 ? "very loud" : db >= 70 ? "loud, like a vacuum cleaner" : db >= 55 ? "clear, like someone talking" :
      db >= 40 ? "faint, like a quiet room" : "too quiet to hear";
    return { delay: metres / speed, db, like, audible: db >= 40 };
  }

  /* ---------- logbook, rare planes and badges ---------- */

  const DAY = 86400000;
  const newBook = now => ({ since: now, planes: 0, types: {}, airlines: {}, airports: {}, flags: {}, day: "", today: [], best: 0 });
  /** Why a type is unusual here, or null: "first" time ever, or "seldom" (none for 30 days).
   *  Quiet for the first three days and 50 planes, when every type would be a first. */
  function rarity(book, type, now) {
    if (!type || now - book.since < 3 * DAY || book.planes < 50) return null;
    const t = book.types[type];
    if (!t) return { kind: "first" };
    const days = Math.floor((now - t.last) / DAY);
    return days >= 30 ? { kind: "seldom", days } : null;
  }
  /** Note a plane in the logbook. Each plane counts once a day. Returns true if it was counted. */
  function addToBook(book, s, now) {
    const d = new Date(now), day = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    if (book.day !== day) { book.day = day; book.today = []; }
    if (!s.hex || book.today.includes(s.hex)) return false;
    book.today.push(s.hex); book.planes++;
    book.best = Math.max(book.best || 0, book.today.length);
    if (s.type) bump(book.types, s.type, now);
    if (s.airline) bump(book.airlines, s.airline, now);
    if (s.military) book.flags.military = true;
    if (s.heli && s.type) (book.flags.helis = book.flags.helis || {})[s.type] = true;
    if (d.getHours() < 4) book.flags.night = true;
    return true;
  }
  function bump(set, key, now) {
    const e = set[key] || (set[key] = { n: 0, first: now, last: now });
    e.n++; e.first = Math.min(e.first, now); e.last = Math.max(e.last, now);
  }
  /** Note both ends of a flight's route. */
  function addRouteToBook(book, leg, now) {
    for (const a of [leg.from, leg.to]) bump(book.airports, a[0], now);
    book.flags.longest = Math.max(book.flags.longest || 0, Math.round(leg.direct));
  }
  /** Every badge with your progress: { id, emoji, name, how, have, need, done }. */
  function badges(book) {
    const count = o => Object.keys(o || {}).length;
    const types = count(book.types), airlines = count(book.airlines), airports = count(book.airports);
    const seen = (...t) => (t.some(x => book.types[x]) ? 1 : 0);
    return [
      ["first", "🛫", "First catch", "Log your first plane", book.planes, 1],
      ["types10", "🔎", "Spotter", "10 aircraft types", types, 10],
      ["types25", "🔭", "Keen spotter", "25 aircraft types", types, 25],
      ["types75", "🏆", "Master spotter", "75 aircraft types", types, 75],
      ["air10", "🎫", "Frequent flyers", "10 airlines", airlines, 10],
      ["air40", "🌐", "Alliance", "40 airlines", airlines, 40],
      ["port25", "🧳", "Well travelled", "Flights to or from 25 airports", airports, 25],
      ["port100", "🗺", "World atlas", "Flights to or from 100 airports", airports, 100],
      ["long", "🌏", "Long haul", "A flight of 5,000 nm or more", book.flags.longest || 0, 5000],
      ["super", "🐘", "Superjumbo", "An Airbus A380", seen("A388"), 1],
      ["queen", "👑", "Queen of the Skies", "A Boeing 747", seen("B741", "B742", "B743", "B744", "B748", "B74S", "B74R"), 1],
      ["heli", "🚁", "Rotorhead", "5 helicopter types", count(book.flags.helis), 5],
      ["mil", "🎖", "At ease", "A military aircraft", book.flags.military ? 1 : 0, 1],
      ["night", "🦉", "Night owl", "A plane between midnight and 4 AM", book.flags.night ? 1 : 0, 1],
      ["busy", "🚦", "Rush hour", "100 planes in one day", book.best || 0, 100],
      ["k", "💯", "Thousand club", "1,000 planes in all", book.planes, 1000],
    ].map(([id, emoji, name, how, have, need]) => ({ id, emoji, name, how, have: Math.min(have, need), need, done: have >= need }));
  }

  /* ---------- quiet hours, rules, speech, export ---------- */

  const minutes = hhmm => { const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || ""); return m ? +m[1] * 60 + +m[2] : null; };
  /** True during quiet hours. A range like 22:00 to 07:00 runs past midnight. */
  function isQuiet(s, date) {
    const a = minutes(s.quietFrom), b = minutes(s.quietTo), t = date.getHours() * 60 + date.getMinutes();
    if (!s.quiet || a == null || b == null || a === b) return false;
    return a < b ? t >= a && t < b : t >= a || t < b;
  }

  const words = s => String(s || "").toUpperCase().split(/[\s,;]+/).filter(Boolean);
  /** The first custom rule a plane matches, or null. Every part of a rule that is filled in must
   *  match: types ("A388"), airlines ("UAL"), below / above (ft) and within (nm). */
  function matchRule(p, rules, isHeli) {
    if (p.alt === "ground") return null;
    const cs = parseCallsign(p.ac.flight), type = String(p.ac.t || "").toUpperCase();
    for (const r of rules || []) {
      const types = words(r.types), airlines = words(r.airlines);
      if (!types.length && !airlines.length && r.below == null && r.above == null && r.within == null && !r.kind) continue;
      if (types.length && !types.some(t => type && type.startsWith(t))) continue;
      if (airlines.length && !(cs && airlines.includes(cs.code))) continue;
      if (r.below != null && !(typeof p.alt === "number" && p.alt < r.below)) continue;
      if (r.above != null && !(typeof p.alt === "number" && p.alt > r.above)) continue;
      if (r.within != null && p.dist > r.within) continue;
      if (r.kind === "military" && !(p.ac.dbFlags & 1)) continue;
      if (r.kind === "heli" && !isHeli(p.ac)) continue;
      return r;
    }
    return null;
  }
  /** A rule in plain words: "A388 · below 3,000 ft · within 5 nm". */
  function ruleText(r) {
    const ft = n => `${(+n).toLocaleString("en-US")} ft`;
    return [r.kind === "military" && "Military", r.kind === "heli" && "Helicopters", words(r.types).join(", "), words(r.airlines).join(", "),
      r.below != null && `below ${ft(r.below)}`, r.above != null && `above ${ft(r.above)}`, r.within != null && `within ${r.within} nm`]
      .filter(Boolean).join(" · ") || "Matches nothing yet";
  }

  /** What to say aloud: "Boeing 737-800 overhead, 4,000 feet, from the west." */
  function spokenAlert(p, { typeName, airline, leg, lead } = {}) {
    const who = [airline && airline.name, typeName || (airline ? "" : "Aircraft")].filter(Boolean).join(" ");
    // Its track is where it's going, so it comes from the opposite side.
    const from = typeof p.ac.track === "number" ? `from the ${windName(p.ac.track + 180)}` : `to the ${windName(p.brg)}`;
    const alt = typeof p.alt === "number" ? `${(Math.round(p.alt / 100) * 100).toLocaleString("en-US")} feet` : "";
    return `${[`${who} ${lead || "overhead"}`, alt, from].filter(Boolean).join(", ")}.${leg ? ` ${routeWords(leg)}.` : ""}`;
  }

  /** The alert log as CSV text, newest first, with a header row. */
  function toCSV(entries) {
    // Spreadsheets run cells that start with = + - @ as formulas, and callsigns come from the
    // air, so put an apostrophe in front of those.
    const cell = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ["Time", "Alert", "Callsign", "Registration", "Type", "Altitude (ft)", "Airline", "From", "To", "Details"];
    const lines = entries.map(e => [new Date(e.t).toISOString(), e.kind || "overhead", e.cs, e.r, e.type,
      typeof e.alt === "number" ? Math.round(e.alt) : e.alt, e.airline, e.from, e.to, String(e.body || "").replace(/\n/g, " · ")].map(cell).join(","));
    return [head.join(","), ...lines].join("\r\n") + "\r\n";
  }

  /* ---------- point to find ---------- */

  /** Rotation matrix (device axes to east, north, up; row by row) from the browser's
   *  orientation angles, as defined in the W3C Device Orientation spec. */
  function matrixFromAngles(alpha, beta, gamma) {
    const [a, b, g] = [alpha * RAD, beta * RAD, gamma * RAD];
    const [ca, sa, cb, sb, cg, sg] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(g), Math.sin(g)];
    return [ca * cg - sa * sb * sg, -cb * sa, cg * sa * sb + ca * sg,
            cg * sa + ca * sb * sg, ca * cb, sa * sg - ca * cg * sb,
            -cb * sg, sb, cb * cg];
  }
  /** Which way to move the phone so its back camera points at (az, el). `turn` is the arrow's
   *  angle on screen (0 = up, clockwise), `off` how many degrees away it is. `screenAngle` is
   *  how far the display is rotated, `north` a correction to add to the compass (degrees). */
  function pointer(m, az, el, screenAngle = 0, north = 0) {
    const a = (az - north) * RAD, e = el * RAD;
    const t = [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)];
    // The matrix is a rotation, so its transpose turns world directions into device ones.
    const x = m[0] * t[0] + m[3] * t[1] + m[6] * t[2], y = m[1] * t[0] + m[4] * t[1] + m[7] * t[2];
    const z = m[2] * t[0] + m[5] * t[1] + m[8] * t[2], s = screenAngle * RAD;
    const right = x * Math.cos(s) - y * Math.sin(s), up = x * Math.sin(s) + y * Math.cos(s);
    return { off: Math.acos(clamp(-z, -1, 1)) / RAD, turn: (Math.atan2(right, up) / RAD + 360) % 360 };
  }

  return { parseCallsign, airlineOf, routeInFile, routeLeg, routeLabel, routeWords, factRows, lookAngles, lookText, windName,
    moonEcliptic, sunAt, moonAt, separation, ahead, transitOf, visibility, soundOf, newBook, rarity, addToBook, addRouteToBook, badges,
    isQuiet, matchRule, ruleText, spokenAlert, toCSV, matrixFromAngles, pointer };
})();
if (typeof module !== "undefined") module.exports = OverheadExtras;
