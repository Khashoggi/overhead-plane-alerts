# Regenerating the App Store screenshots

The screenshots are real captures of the bundled web UI (the same files the iOS/Mac apps serve),
driven by Playwright with a scripted traffic scene: arrivals on the LAX 24R final, ~5 nm out,
at 9:41 AM. Flight data, METAR and photos are answered by `capture.js` itself, so it runs offline.

    cd <repo> && python3 -m http.server 8000 &          # serve the app
    cd appstore/tools
    TZ=America/Los_Angeles node capture.js raw           # raw screens, all devices (≈8 min)
    node frame.js raw framed                             # captions + device frames
    node promo.js framed/promo.png raw/mac-radar.png     # 1200x630 banner

Env vars: `SCENES=radar,list,selected,weather,log,settings`, `DEVICES='[...]'` (JSON),
`PHOTO='{"thumbnail_large":{"src":"..."},"link":"...","photographer":"..."}'` to show a photo
in the "selected" scene. Captions live in `frame.js` (CAPTIONS).
