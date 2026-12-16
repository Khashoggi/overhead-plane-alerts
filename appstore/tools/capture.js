// Captures real Overhead UI screens with a scripted, realistic traffic scenario (LAX 24R arrivals).
// Usage: node capture.js <outdir>
const { chromium } = require("playwright");
const fs = require("fs");
const OUT = process.argv[2] || "raw";
const BASE = "http://localhost:8000/";
const FAKE = new Date("2026-12-14T09:41:00-08:00").getTime();
const PHOTO = process.env.PHOTO ? JSON.parse(process.env.PHOTO) : null;

const HOME = { lat: 33.9804, lon: -118.3080 };          // on the LAX 24R extended final, ~5 nm out
const THR = { lat: 33.9506, lon: -118.4019 };           // 24R threshold (approx.)
const COS = Math.cos(34 * Math.PI / 180);
const move = (p, brg, nm) => ({ lat: p.lat + nm * Math.cos(brg * Math.PI / 180) / 60,
                                lon: p.lon + nm * Math.sin(brg * Math.PI / 180) / (60 * COS) });
const hexFor = (s) => s;

// Each aircraft: position as a function of seconds since start.
function traffic(t) {
  const fin = (offsetSouthNm, along0, gs) => {           // on final, flying 249 deg toward the threshold
    const along = along0 - gs * t / 3600;
    const base = move(move(THR, 69, along), 159, offsetSouthNm);
    return { ...base, alt: Math.round(along * 318 + 60) };
  };
  const line = (start, trk, gs) => move(start, trk, gs * t / 3600);
  const list = [];
  let p;
  p = fin(0, 5.35, 142); list.push({ hex: "a1c3f2", flight: "UAL1528 ", r: "N27539", t: "B39M", category: "A3", alt_baro: p.alt, gs: 142, track: 249, baro_rate: -768, squawk: "4521", lat: p.lat, lon: p.lon });
  p = fin(0.8, 8.9, 158); list.push({ hex: "a5e2b7", flight: "SWA2291 ", r: "N8827Q", t: "B38M", category: "A3", alt_baro: p.alt, gs: 158, track: 249, baro_rate: -832, squawk: "2264", lat: p.lat, lon: p.lon });
  p = fin(0, 12.4, 176); list.push({ hex: "a0f1d4", flight: "AAL1180 ", r: "N418AN", t: "A321", category: "A3", alt_baro: p.alt, gs: 176, track: 249, baro_rate: -640, squawk: "3317", lat: p.lat, lon: p.lon });
  p = line(move(HOME, 330, 1.6), 82, 488); list.push({ hex: "a9b8e1", flight: "FDX1407 ", r: "N887FD", t: "B77L", category: "A5", alt_baro: 34000, gs: 488, track: 82, baro_rate: 0, squawk: "6631", lat: p.lat, lon: p.lon });
  p = line(move(HOME, 330, 3.9), 162, 92); list.push({ hex: "a81c55", flight: "N61CH   ", r: "N61CH", t: "AS50", category: "A7", alt_baro: 1100, gs: 92, track: 162, baro_rate: 0, squawk: "1200", lat: p.lat, lon: p.lon });
  p = line(move(HOME, 140, 5.8), 302, 104); list.push({ hex: "a5590c", flight: "N4426M  ", r: "N4426M", t: "C172", category: "A1", alt_baro: 3500, gs: 104, track: 302, baro_rate: 64, squawk: "1200", lat: p.lat, lon: p.lon });
  p = line(move(HOME, 305, 8.6), 52, 286); list.push({ hex: "a2d7e0", flight: "DAL1210 ", r: "N519DT", t: "A21N", category: "A3", alt_baro: 9400, gs: 286, track: 52, baro_rate: 2368, squawk: "4705", lat: p.lat, lon: p.lon });
  p = line(move(HOME, 95, 8.2), 262, 236); list.push({ hex: "ae117c", flight: "RCH485  ", r: "07-7182", t: "C17", category: "A5", alt_baro: 7000, gs: 236, track: 262, baro_rate: -512, squawk: "3346", dbFlags: 1, lat: p.lat, lon: p.lon });
  p = line(move(HOME, 205, 6.9), 249, 120); list.push({ hex: "a3f61a", flight: "N202SR  ", r: "N202SR", t: "SR22", category: "A1", alt_baro: 2400, gs: 120, track: 249, baro_rate: -300, squawk: "0423", lat: p.lat, lon: p.lon });
  return list;
}

// A week of history, shaped like a real arrival corridor.
function history(now) {
  const out = [];
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const types = [["B738", 14], ["A321", 11], ["B39M", 9], ["A320", 8], ["B38M", 7], ["E75L", 6], ["A21N", 5], ["B789", 3], ["C172", 4], ["AS50", 2]];
  const cs = { B738: "SWA", A321: "AAL", B39M: "UAL", A320: "JBU", B38M: "SWA", E75L: "SKW", A21N: "DAL", B789: "UAL", C172: "N", AS50: "N" };
  const bag = types.flatMap(([t, n]) => Array(n).fill(t));
  const hourly = [0, 0, 0, 0, 0, 0, 2, 4, 6, 5, 3, 3, 4, 4, 3, 4, 5, 7, 8, 6, 4, 3, 1, 0];
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const start = day.getTime() - d * 86400000 + h * 3600000;
      for (let i = 0; i < hourly[h]; i++) {
        const t = start + rnd() * 3600000;
        if (t > now - 5 * 60000) continue;
        const ty = bag[Math.floor(rnd() * bag.length)];
        const pre = cs[ty];
        const call = pre === "N" ? `N${100 + Math.floor(rnd() * 899)}${"ABCDEFGHJK"[Math.floor(rnd() * 10)]}${"MPRSTX"[Math.floor(rnd() * 6)]}` : `${pre}${100 + Math.floor(rnd() * 2800)}`;
        const alt = ty === "AS50" ? 1100 : ty === "C172" ? 3000 : 1500 + Math.round(rnd() * 8) * 50;
        out.push({ t, title: `${call} overhead`, body: "", kind: "overhead", type: ty, cs: call, alt });
      }
    }
  }
  const mins = m => now - m * 60000;
  out.push({ t: mins(11), title: "🎖 Military: 07-7182 8.2 nm E", body: "C17 – Boeing C-17 Globemaster III · 7,000 ft ↓ · 236 kt (272 mph) · 8.2 nm away · Military", kind: "military", type: "C17" });
  out.push({ t: mins(23), title: "🚁 Helicopter: N61CH 3.9 nm NW", body: "AS50 – Eurocopter AS350 Écureuil · 1,100 ft · 92 kt (106 mph) · 3.9 nm away · Reg N61CH", kind: "heli", type: "AS50" });
  out.push({ t: mins(38), title: "N27539 overhead in ~45 s from the NE", body: "B39M – Boeing 737 MAX 9 · 2,300 ft ↓ · 150 kt (173 mph) · Passes 0.2 nm from you, now 1.9 nm NE", kind: "approach", type: "B39M" });
  return out.sort((a, b) => b.t - a.t);
}

const METAR = (now) => [{
  icaoId: "KLAX", name: "Los Angeles Intl, CA, US", lat: 33.938, lon: -118.387, obsTime: Math.floor(now / 1000) - 48 * 60,
  wdir: 250, wspd: 11, wgst: null, visib: "10+", clouds: [{ cover: "FEW", base: 2200 }, { cover: "SCT", base: 4000 }, { cover: "BKN", base: 15000 }],
  temp: 18, dewp: 11, altim: 1017, fltCat: "VFR",
  rawOb: "KLAX 141653Z 25011KT 10SM FEW022 SCT040 BKN150 18/11 A3003 RMK AO2 SLP169 T01780111",
}];

const STATUS_BAR = (w, dark) => `
<div id="sbar" style="position:fixed;left:0;right:0;top:0;height:${w > 900 ? 32 : 54}px;z-index:9999;display:flex;align-items:center;justify-content:space-between;
  padding:${w > 900 ? "0 22px" : "6px 34px 0 46px"};font:600 ${w > 900 ? 14 : 17}px -apple-system,'SF Pro Text','Inter',system-ui;color:#fff;background:#0b1220;pointer-events:none">
  <span>${w > 900 ? "9:41&nbsp;&nbsp;Mon Dec 14" : "9:41"}</span>
  <span style="display:flex;gap:7px;align-items:center">
    <svg width="18" height="12" viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1" fill="#fff"/><rect x="5" y="5.5" width="3" height="6.5" rx="1" fill="#fff"/><rect x="10" y="3" width="3" height="9" rx="1" fill="#fff"/><rect x="15" y="0" width="3" height="12" rx="1" fill="#fff"/></svg>
    <svg width="16" height="12" viewBox="0 0 16 12"><path d="M8 11.5l2.4-2.8a3.6 3.6 0 0 0-4.8 0z M8 2.2c2.4 0 4.6.9 6.3 2.5l1.4-1.6A11.3 11.3 0 0 0 8 0 11.3 11.3 0 0 0 .3 3.1l1.4 1.6A9.1 9.1 0 0 1 8 2.2z M8 5.6c1.5 0 2.9.6 4 1.5l1.4-1.6A8.3 8.3 0 0 0 8 3.6c-2 0-3.9.7-5.4 1.9L4 7.1c1.1-.9 2.5-1.5 4-1.5z" fill="#fff"/></svg>
    <svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.5" fill="none" stroke="#fff" opacity=".45"/><rect x="2" y="2" width="19" height="9" rx="2" fill="#fff"/><rect x="25" y="4.5" width="1.6" height="4" rx=".8" fill="#fff" opacity=".45"/></svg>
  </span></div>`;

async function main() {
  const browser = await chromium.launch();
  const devices = JSON.parse(process.env.DEVICES || "null") || [
    { name: "iphone69", w: 440, h: 956, dpr: 3, mobile: true },
    { name: "iphone63", w: 402, h: 874, dpr: 3, mobile: true },
    { name: "duoouter", w: 466, h: 678, dpr: 3, mobile: true },   // iPhone Duo outer display, 1398 x 2034
    { name: "duoinner", w: 669, h: 951, dpr: 3, mobile: true },   // iPhone Duo inner display, 2007 x 2853
    { name: "ipad13", w: 1032, h: 1376, dpr: 2, mobile: true },
    { name: "mac", w: 1280, h: 760, dpr: 2, mobile: false },
  ];
  const scenes = (process.env.SCENES || "radar,selected,weather,log,settings").split(",");
  for (const dev of devices) {
    for (const scene of scenes) {
      const ctx = await browser.newContext({
        viewport: { width: dev.w, height: dev.h }, deviceScaleFactor: dev.dpr, isMobile: dev.mobile, hasTouch: dev.mobile,
        colorScheme: "dark", locale: "en-US", timezoneId: "America/Los_Angeles",
        geolocation: { latitude: HOME.lat, longitude: HOME.lon, accuracy: 20 }, permissions: ["geolocation"],
        userAgent: dev.mobile ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" : undefined,
      });
      const T0 = Date.now();
      if ((scene === "selected" && dev.w >= 1000) || (scene === "list" && dev.name === "ipad13")) { await ctx.close(); continue; }
      const now = new Date();
      await ctx.addInitScript(({ hist, settings, seenSpecial }) => {
        window.__ovNative = true; window.__ovRelay = location.origin;
        localStorage.setItem("overhead.settings", JSON.stringify(settings));
        localStorage.setItem("overhead.history", JSON.stringify(hist));
        localStorage.setItem("overhead.workingSource", "relay");
        localStorage.setItem("overhead.seenSpecial", JSON.stringify(seenSpecial));
        // keep the live log as captured: freeze "seen" so no new duplicate entries pile in
      }, { seenSpecial: { "military:ae117c": FAKE - 11 * 60000, "heli:a81c55": FAKE - 23 * 60000, "approach:a1c3f2": FAKE - 38 * 60000 }, hist: history(FAKE), settings: {
        lat: HOME.lat, lon: HOME.lon, radiusNm: 2, maxAltFt: 20000, viewNm: 10, cooldownMin: 30,
        trails: true, trailSec: 20, approach: true, approachSec: 60, mapUnderlay: scene === "settings", weather: false,
        clouds: scene === "weather" || scene === "settings", cloudMaxFt: 8000, sweep: true, alertEmergency: true, alertMilitary: true, alertHeli: true,
        watchlist: "", source: "auto", localUrl: "", relayUrl: "", ntfy: "", autoLocate: true } });
      await ctx.route("**/*", (route) => {
        const u = new URL(route.request().url());
        if (u.host === "localhost:8000") {
          if (u.pathname === "/api/aircraft") {
            const t = (Date.now() - T0) / 1000;
            return route.fulfill({ json: { ac: traffic(t), now: Date.now() / 1000 } });
          }
          if (u.pathname === "/api/metar") return route.fulfill({ json: METAR(FAKE) });
          if (u.pathname === "/api/photo") return route.fulfill({ json: PHOTO ? { photos: [PHOTO] } : { photos: [] } });
          if (u.pathname.startsWith("/api/")) return route.fulfill({ status: 404, json: { error: "none" } });
          return route.continue();
        }
        if (u.host === "commons.wikimedia.org" && u.pathname === "/w/api.php" && u.searchParams.get("gsrsearch") === '"N27539"')
          return route.fulfill({ path: __dirname + "/photo/commons.json", contentType: "application/json" });
        if ((u.host === "thumb.wikimedia.org" || u.host === "upload.wikimedia.org") && u.pathname.includes("N27539_on_final_approach_to_Boston_Oct_2024_1"))
          return route.fulfill({ path: __dirname + "/photo/p1.jpg", contentType: "image/jpeg" });
        return route.abort();
      });
      await ctx.clock.install({ time: FAKE });
      const page = await ctx.newPage();
      page.on("pageerror", e => console.error("pageerror", e.message));
      await page.goto(BASE + "index.html");
      await page.addStyleTag({ content: `body{padding-top:${dev.name === "mac" ? 0 : dev.name === "ipad13" ? 32 : 54}px !important}` });
      if (dev.name !== "mac") await page.evaluate((h) => document.body.insertAdjacentHTML("beforeend", h), STATUS_BAR(dev.w));
      // start watching like a user would
      // the app locates you and starts watching by itself on launch; tap Start only if it didn't
      await page.waitForTimeout(1500);
      if ((await page.textContent("#startBtn")).trim() !== "Stop") await page.click("#startBtn");
      await page.waitForTimeout(22000);   // let breadcrumb trails build up
      const toTop = (sel, off) => page.evaluate(([sel, off]) => { const el = document.querySelector(sel); window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - off, behavior: "instant" }); }, [sel, off]);
      const off = dev.name === "mac" ? 12 : dev.name === "ipad13" ? 44 : 66;
      if (scene === "selected") {
        await page.evaluate(() => { const r = document.querySelector('[data-hex="a1c3f2"]'); r && r.click(); });
        await page.waitForTimeout(1500);
      }
      if (scene === "radar" || scene === "selected" || scene === "weather") await page.evaluate(() => window.scrollTo(0, 0));
      if (scene === "selected" && dev.w < 1000) await toTop("#photoPane", off);
      if (scene === "log") await page.evaluate(() => { document.getElementById("logRange").value = "week"; document.getElementById("logRange").dispatchEvent(new Event("change")); });
      if (scene === "log") await toTop("#logRange", off + 14);
      if (scene === "list") await toTop("#list", off + 40);
      if (scene === "settings") await page.evaluate(() => { const d = document.getElementById("settingsBox"); d.open = true; });
      if (scene === "settings") await toTop("#settingsBox", off + 14);
      await page.waitForTimeout(700);
      // freeze the sweep at a pleasing angle isn't possible from outside; just capture
      const file = `${OUT}/${dev.name}-${scene}.png`;
      await page.screenshot({ path: file });
      console.log("wrote", file);
      await ctx.close();
    }
  }
  await browser.close();
}
main().catch(e => { console.error(e); process.exit(1); });
