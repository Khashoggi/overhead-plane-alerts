// Run with: node --test tests/*.test.js
const test = require("node:test"), assert = require("node:assert");
const X = require("../extras.js");
const AIRPORTS = require("../route_airports.json"), AIRLINES = require("../airlines.json"), FACTS = require("../aircraft_facts.json");
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} ${a} should be within ${tol} of ${b}`);
const plane = (o = {}, ac = {}) => ({ dist: 1, brg: 270, alt: 4000, overhead: true, ...o, ac: { hex: "abc123", ...ac } });

test("callsigns are normalised like the route files", () => {
  assert.equal(X.parseCallsign("BAW0012 ").key, "BAW12");
  assert.equal(X.parseCallsign("EZY00AB").key, "EZY0AB");
  assert.equal(X.parseCallsign("N123AB"), null);
  assert.equal(X.airlineOf({ flight: "UAL1 " }, AIRLINES).name, "United Airlines");
  assert.equal(X.airlineOf({ flight: "XYZ" }, AIRLINES), null);
});

test("routes: found in the file, and dropped when the plane is nowhere near", () => {
  const csv = "Callsign,Code,Number,AirlineCode,AirportCodes\r\nUAL1,UAL,1,UAL,KSFO-WSSS\r\nUAL10,UAL,10,UAL,KLAX-KIAD\r\n";
  assert.deepEqual(X.routeInFile(csv, "UAL1"), ["KSFO", "WSSS"]);
  assert.deepEqual(X.routeInFile(csv, "UAL10"), ["KLAX", "KIAD"]);
  assert.equal(X.routeInFile(csv, "UAL2"), null);
  const leg = X.routeLeg(["KLAX", "KIAD"], AIRPORTS, 34, -118);
  assert.equal(X.routeLabel(leg), "Los Angeles (LAX) → Washington (IAD)".replace("Washington", leg.to[1]));
  assert.equal(X.routeLeg(["KLAX", "KIAD"], AIRPORTS, 51.5, -0.4), null);
  // With several legs, the one the plane is on wins.
  assert.equal(X.routeLeg(["KPSC", "KDEN", "KCHS"], AIRPORTS, 35.5, -90).from[0], "DEN");
});

test("Moon matches Meeus example 47.a (12 April 1992, 0h dynamical time)", () => {
  const m = X.moonEcliptic(Date.UTC(1992, 3, 12) - 69000);
  near(m.lon, 133.162655, 0.02); near(m.lat, -3.229126, 0.02); near(m.dist, 368409.7, 60);
});

test("Sun is where it should be", () => {
  // Equinox noon on the equator at Greenwich: nearly overhead. Solstice at the Tropic of Cancer: overhead.
  assert.ok(X.sunAt(Date.UTC(2026, 2, 20, 12, 7), 0, 0).el > 89);
  assert.ok(X.sunAt(Date.UTC(2026, 5, 21, 12, 2), 23.436, 0).el > 89.5);
  const noon = X.sunAt(Date.UTC(2026, 11, 21, 11, 58), 51.4779, 0);   // Greenwich midwinter noon: 15.1° up, due south
  near(noon.el, 15.14, 0.1); near(noon.az, 180, 0.5);
});

test("a plane aimed at the Sun is a transit, one aimed elsewhere is not", () => {
  const lat = 34, lon = -118, now = Date.UTC(2026, 5, 21, 17), sec = 60, sun = X.sunAt(now + sec * 1000, lat, lon);
  // Put a plane at 30,000 ft in line with the Sun in 60 s, then run it back along its track.
  const alt = 30000, dist = alt / Math.tan(sun.el * Math.PI / 180) / 6076.12, gs = 450, track = 40, rad = Math.PI / 180;
  const x = dist * Math.sin(sun.az * rad) - gs / 3600 * sec * Math.sin(track * rad);
  const y = dist * Math.cos(sun.az * rad) - gs / 3600 * sec * Math.cos(track * rad);
  const ac = { lat: lat + y / 60, lon: lon + x / (60 * Math.cos(lat * rad)), gs, track, alt_geom: alt };
  const hit = X.transitOf(plane({ alt }, ac), now, lat, lon);
  assert.equal(hit.body, "Sun"); near(hit.sec, sec, 1.5); assert.ok(hit.sep < 0.1, `sep ${hit.sep}`);
  assert.equal(X.transitOf(plane({ alt }, { ...ac, track: 220 }), now, lat, lon), null);
});

test("look angles and words", () => {
  const l = X.lookAngles(plane({ dist: 1, alt: 6076 }));
  near(l.el, 45, 0.1); near(l.slant, 8593, 5);
  assert.match(X.lookText(l), /^Look west, 45° up \(4.5 fists/);
  assert.equal(X.lookAngles(plane({ alt: "ground" })), null);
});

test("visibility falls with cloud, distance and haze", () => {
  const p = plane({ alt: 4000 }), look = X.lookAngles(p), base = { look, sunEl: 40, spanFt: 117 };
  const clear = X.visibility(p, { ...base, metar: { visib: "10+", clouds: [] } });
  assert.ok(clear.score >= 70); assert.equal(clear.verdict, "Easy to see");
  const cloudy = X.visibility(p, { ...base, metar: { visib: "10+", clouds: [{ cover: "OVC", base: 1500 }] } });
  assert.ok(cloudy.score < 15); assert.equal(cloudy.why, "above the clouds");
  const above = X.visibility(p, { ...base, metar: { visib: "10+", clouds: [{ cover: "OVC", base: 9000 }] } });
  assert.equal(above.score, clear.score);
  assert.ok(X.visibility(p, { ...base, metar: { visib: 1, clouds: [] } }).score < clear.score);
});

test("sound delay and loudness", () => {
  const p = plane({ dist: 0, alt: 3000 }), s = X.soundOf(p, X.lookAngles(p), { f: FACTS.B738, tempC: 15 });
  near(s.delay, 2.69, 0.05); assert.ok(s.db > 65 && s.db < 85);
  const high = plane({ dist: 2, alt: 36000 });
  assert.ok(!X.soundOf(high, X.lookAngles(high), { f: FACTS.B738 }).audible);
});

test("logbook counts each plane once a day, and rarity waits for a baseline", () => {
  const t0 = new Date(2026, 0, 1, 12).getTime(), day = 86400000, b = X.newBook(t0);
  assert.ok(X.addToBook(b, { hex: "a", type: "B738", airline: "UAL" }, t0));
  assert.ok(!X.addToBook(b, { hex: "a", type: "B738" }, t0 + 1000));
  assert.equal(X.rarity(b, "A388", t0 + day), null);
  for (let i = 0; i < 60; i++) X.addToBook(b, { hex: "h" + i, type: "A320" }, t0 + 1000);
  assert.deepEqual(X.rarity(b, "A388", t0 + 4 * day), { kind: "first" });
  assert.equal(X.rarity(b, "A320", t0 + 4 * day), null);
  assert.deepEqual(X.rarity(b, "A320", t0 + 40 * day), { kind: "seldom", days: 39 });
  assert.ok(X.badges(b).find(x => x.id === "first").done);
  assert.ok(!X.badges(b).find(x => x.id === "types10").done);
});

test("quiet hours can run past midnight", () => {
  const s = { quiet: true, quietFrom: "22:00", quietTo: "07:00" }, at = (h, m = 0) => new Date(2026, 0, 1, h, m);
  assert.ok(X.isQuiet(s, at(23))); assert.ok(X.isQuiet(s, at(6, 59)));
  assert.ok(!X.isQuiet(s, at(7))); assert.ok(!X.isQuiet(s, at(12)));
  assert.ok(!X.isQuiet({ ...s, quiet: false }, at(23)));
  assert.ok(X.isQuiet({ quiet: true, quietFrom: "13:00", quietTo: "14:00" }, at(13, 30)));
});

test("custom rules need every filled-in part to match", () => {
  const heli = ac => ac.category === "A7", low = plane({ alt: 2500, dist: 4 }, { t: "A388", flight: "UAE231" });
  assert.ok(X.matchRule(low, [{ types: "a388" }], heli));
  assert.ok(X.matchRule(low, [{ below: 3000 }], heli));
  assert.ok(!X.matchRule(low, [{ types: "A388", below: 2000 }], heli));
  assert.ok(X.matchRule(low, [{ airlines: "BAW, UAE", within: 5 }], heli));
  assert.ok(!X.matchRule(low, [{}], heli), "an empty rule matches nothing");
  assert.ok(!X.matchRule({ ...low, alt: null }, [{ below: 3000 }], heli));
});

test("spoken alert", () => {
  assert.equal(X.spokenAlert(plane({}, { track: 90 }), { typeName: "Boeing 737-800" }), "Boeing 737-800 overhead, 4,000 feet, from the west.");
});

test("CSV quotes and defuses formulas", () => {
  const csv = X.toCSV([{ t: 0, cs: "=HYPERLINK(1)", body: 'a "b", c\nd', type: "B738", alt: 4000.4 }]);
  assert.ok(csv.includes("'=HYPERLINK(1)")); assert.ok(csv.includes('"a ""b"", c · d"')); assert.ok(csv.includes(",4000,"));
});

test("pointer: straight ahead, turn right, tilt up, and rotated screens", () => {
  // Phone upright (beta 90), alpha 0: the back camera looks north at the horizon.
  const up = X.matrixFromAngles(0, 90, 0);
  near(X.pointer(up, 0, 0).off, 0, 0.01);
  let p = X.pointer(up, 90, 0); near(p.off, 90, 0.01); near(p.turn, 90, 0.01);
  p = X.pointer(up, 0, 30); near(p.off, 30, 0.01); near(p.turn % 360, 0, 0.01);
  // Alpha grows anticlockwise, so alpha 270 faces east.
  near(X.pointer(X.matrixFromAngles(270, 90, 0), 90, 0).off, 0, 0.01);
  // Flat on a table the camera looks straight down.
  near(X.pointer(X.matrixFromAngles(0, 0, 0), 0, 90).off, 180, 0.01);
  // Screen rotated 90° (device's right edge is up): something to the right on the device is now up.
  near(X.pointer(up, 90, 0, 90).turn, 0, 0.01);
  // Compass reading 10° low because of magnetic variation.
  near(X.pointer(up, 10, 0, 0, 10).off, 0, 0.01);
});
