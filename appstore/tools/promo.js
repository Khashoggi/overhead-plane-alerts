// Marketing banner (1200x630 social card, 2x) using the real icon and a real radar capture.
const { chromium } = require("playwright");
const path = require("path");
const OUT = process.argv[2];
const RADAR = path.resolve(process.argv[3]);
const ICON = path.resolve(__dirname, "../../apple/Resources/Assets.xcassets/AppIcon.appiconset/icon-1024.png");
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 2 });
  const fs = require('fs'); const tmp = '/tmp/promo.html'; fs.writeFileSync(tmp, `<body style="margin:0;width:1200px;height:630px;overflow:hidden;position:relative;font-family:'Inter Display','Inter',sans-serif;
      background:radial-gradient(90% 120% at 80% 50%, #17304a 0%, #0b1220 65%)">
    <div style="position:absolute;left:80px;top:150px;width:560px;color:#fff">
      <div style="display:flex;align-items:center;gap:22px"><img src="file://${ICON}" style="width:104px;height:104px;border-radius:24px;box-shadow:0 0 0 2px #22304d">
        <div style="font-size:56px;font-weight:800;letter-spacing:-.02em">Overhead</div></div>
      <div style="font-size:44px;font-weight:800;line-height:1.1;margin-top:36px;letter-spacing:-.02em">Know every plane<br>flying over you.</div>
      <div style="font-size:22px;color:#9fb0c8;margin-top:18px">Live radar and instant overhead alerts for iPhone, iPad and Mac.</div>
    </div>
    <div style="position:absolute;right:-40px;top:40px;width:560px;height:560px;border-radius:50%;overflow:hidden;box-shadow:0 30px 90px rgba(0,0,0,.6)">
      <img src="file://${RADAR}" style="position:absolute;width:1255px;left:-162px;top:-47px"></div>
  </body>`);
  await p.goto('file://' + tmp);
  await p.waitForLoadState("networkidle");
  await p.screenshot({ path: OUT });
  await b.close();
})();
