// Composes App Store marketing screenshots: caption + device frame around the raw captures.
// Usage: node frame.js <rawdir> <outdir>
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const RAW = path.resolve(process.argv[2] || "raw");
const OUT = path.resolve(process.argv[3] || "framed");
fs.mkdirSync(OUT, { recursive: true });

const CAPTIONS = {
  radar:    ["Know what's flying over you", "Live radar of every plane within 10 nm, with an alert the moment one passes overhead"],
  list:     ["Every flight at a glance", "Callsign, aircraft type, altitude, speed and distance, closest first"],
  selected: ["Meet the plane", "Tap any aircraft for its registration, type and a photo"],
  weather:  ["Real clouds on your radar", "Cloud layers and full weather from the nearest airport's METAR"],
  log:      ["Your sky, by the numbers", "A log of every overhead pass, busiest hours and top aircraft types"],
  settings: ["Alerts tuned to your sky", "Opens straight to your location. Set the radius, altitude cap and heads-up warnings, and flag helicopters, military and emergencies"],
};
const ORDER = ["radar", "list", "selected", "weather", "log", "settings"];

// Notification shown on the hero shot: the exact text the app sends (describe() in app.js).
const NOTIF = { title: "UAL1528 overhead", body: "B39M – Boeing 737 MAX 9<br>1,495 ft ↓ · 142 kt (163 mph)<br>0.5 nm away · Reg N27539" };

const SPECS = {
  iphone69: { W: 1320, H: 2868, kind: "phone" },
  iphone63: { W: 1206, H: 2622, kind: "phone" },
  duoouter: { W: 1398, H: 2034, kind: "phone", island: false },   // iPhone Duo, outer display
  duoinner: { W: 2007, H: 2853, kind: "phone", island: false },   // iPhone Duo, inner display
  ipad13:   { W: 2064, H: 2752, kind: "tablet" },
  mac:      { W: 2880, H: 1800, kind: "mac" },
};

function html(dev, scene, img) {
  const s = SPECS[dev], [head, sub] = CAPTIONS[scene];
  const u = s.W / 1320;             // scale unit relative to the 6.9" phone
  const bg = `background:radial-gradient(120% 70% at 50% 0%, #17304a 0%, #0b1220 60%) , #0b1220;`;
  const font = `font-family:'Inter Display','Inter',system-ui,sans-serif;`;
  const notif = scene === "radar" && s.kind !== "mac";
  let device;
  if (s.kind === "phone") {
    const dw = s.W * 0.80, dh = dw * (s.H / s.W), bz = 22 * u, r = (s.island === false ? 110 : 170) * u;
    device = `<div style="position:absolute;left:${(s.W - dw) / 2 - bz}px;top:${s.H * 0.215}px;width:${dw + 2 * bz}px;height:${dh + 2 * bz}px;
        border-radius:${r + bz}px;background:#1d2230;box-shadow:0 0 0 ${4 * u}px #3a4152, 0 ${40 * u}px ${120 * u}px rgba(0,0,0,.6)">
      <div style="position:absolute;left:${bz}px;top:${bz}px;width:${dw}px;height:${dh}px;border-radius:${r}px;overflow:hidden;background:#0b1220">
        <img src="${img}" style="width:100%;display:block">
        ${s.island === false ? "" : `<div style="position:absolute;left:50%;top:${dw * 0.026}px;transform:translateX(-50%);width:${dw * 0.29}px;height:${dw * 0.085}px;border-radius:999px;background:#000"></div>`}
        ${notif ? notifHtml(dw / (s.W / 3), dw) : ""}
      </div></div>`;
  } else if (s.kind === "tablet") {
    const dw = s.W * 0.84, dh = dw * (2752 / 2064), bz = 34 * u, r = 60 * u;
    device = `<div style="position:absolute;left:${(s.W - dw) / 2 - bz}px;top:${s.H * 0.2}px;width:${dw + 2 * bz}px;height:${dh + 2 * bz}px;
        border-radius:${r + bz}px;background:#1d2230;box-shadow:0 0 0 ${4 * u}px #3a4152, 0 ${40 * u}px ${120 * u}px rgba(0,0,0,.6)">
      <div style="position:absolute;left:${bz}px;top:${bz}px;width:${dw}px;height:${dh}px;border-radius:${r}px;overflow:hidden;background:#0b1220">
        <img src="${img}" style="width:100%;display:block">
        ${notif ? notifHtml(dw / 1032 * 0.9, dw, true) : ""}
      </div></div>`;
  } else {
    const ww = s.W * 0.80, tb = 56, wh = ww * (760 / 1280) + tb;
    device = `<div style="position:absolute;left:${(s.W - ww) / 2}px;top:${s.H * 0.235}px;width:${ww}px;height:${wh}px;border-radius:22px;overflow:hidden;
        background:#0b1220;box-shadow:0 0 0 2px #3a4152, 0 40px 120px rgba(0,0,0,.6)">
      <div style="height:${tb}px;background:#151c2b;display:flex;align-items:center;gap:16px;padding-left:24px;position:relative;${font}">
        <i style="width:24px;height:24px;border-radius:50%;background:#ff5f57"></i><i style="width:24px;height:24px;border-radius:50%;background:#febc2e"></i><i style="width:24px;height:24px;border-radius:50%;background:#28c840"></i>
        <span style="position:absolute;left:0;right:0;text-align:center;color:#c9d3e3;font-size:26px;font-weight:600">Overhead</span></div>
      <img src="${img}" style="width:100%;display:block"></div>`;
  }
  const capTop = s.kind === "mac" ? 90 : s.H * 0.055;
  const hs = s.kind === "mac" ? 118 : s.kind === "tablet" ? 128 : 84 * u;
  return `<!doctype html><html><body style="margin:0;width:${s.W}px;height:${s.H}px;overflow:hidden;position:relative;${bg}${font}">
    <div style="position:absolute;left:0;right:0;top:${capTop}px;text-align:center;padding:0 ${s.W * 0.07}px;color:#fff">
      <div style="font-weight:800;font-size:${hs}px;letter-spacing:-.02em;line-height:1.05">${head}</div>
      <div style="margin-top:${hs * 0.32}px;font-weight:500;font-size:${hs * 0.42}px;line-height:1.3;color:#9fb0c8">${sub}</div>
    </div>${device}</body></html>`;
}

// iOS-style notification banner, in CSS px of the captured screen (k = device px per screen pt).
function notifHtml(k, dw, tablet) {
  const w = tablet ? 400 * k : 410 * k, left = tablet ? dw - w - 18 * k : (dw - w) / 2;
  return `<div style="position:absolute;left:${left}px;top:${(tablet ? 40 : 62) * k}px;width:${w}px;padding:${13 * k}px ${14 * k}px;box-sizing:border-box;border-radius:${24 * k}px;
      background:rgba(48,54,68,.86);backdrop-filter:blur(20px);box-shadow:0 ${8 * k}px ${30 * k}px rgba(0,0,0,.45);display:flex;gap:${11 * k}px;align-items:flex-start;
      font-family:'Inter',system-ui;color:#fff">
    <img src="file://${path.resolve(__dirname, "../../icon-180.png")}" style="width:${38 * k}px;height:${38 * k}px;border-radius:${9 * k}px;flex:none">
    <div style="flex:1;min-width:0">
      <div style="display:flex;justify-content:space-between;font-size:${15 * k}px;font-weight:600"><span>${NOTIF.title}</span><span style="font-weight:400;color:#b8c0cc;font-size:${13 * k}px">now</span></div>
      <div style="font-size:${14.5 * k}px;line-height:1.32;margin-top:${2 * k}px">${NOTIF.body}</div>
    </div></div>`;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const dev of Object.keys(SPECS)) {
    let n = 0;
    for (const scene of ORDER) {
      const file = path.join(RAW, `${dev}-${scene}.png`);
      if (!fs.existsSync(file)) continue;
      n++;
      await page.setViewportSize({ width: SPECS[dev].W, height: SPECS[dev].H });
      const tmp = path.join(OUT, `.tmp.html`);
      fs.writeFileSync(tmp, html(dev, scene, "file://" + file));
      await page.goto("file://" + tmp);
      await page.waitForLoadState("networkidle");
      const out = path.join(OUT, `${dev}-${n}-${scene}.png`);
      await page.screenshot({ path: out });
      fs.unlinkSync(tmp);
      console.log("wrote", out);
    }
  }
  await browser.close();
})();
