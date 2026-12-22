// Evaluates checks inside the running app's WebView over the DevTools protocol (Node 22 has WebSocket built in).
// Find the app's page among the WebView's debuggable targets.
const pages = await (await fetch("http://127.0.0.1:9222/json")).json();
const page = pages.find(p => p.type === "page" && p.url.includes("appassets"));
if (!page) throw new Error("app page not found: " + JSON.stringify(pages));
// Connect to that page's DevTools WebSocket.
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
// Run a JavaScript expression inside the app and resolve with its value. Each
// call gets a random id so its reply can be matched among other messages.
const evaluate = expression => new Promise(resolve => {
  const id = Math.floor(Math.random() * 1e9);
  ws.addEventListener("message", function on(e) {
    const m = JSON.parse(e.data);
    if (m.id === id) { ws.removeEventListener("message", on); resolve(m.result?.result?.value ?? m); }
  });
  ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
});
// Inside the app: check the native bridge is present, that the built-in /api/aircraft
// and /api/metar routes answer, and that native geolocation works. Returned as a
// JSON string because DevTools can only return plain values.
const checks = await evaluate(`(async () => {
  const out = { native: !!window.__ovNative, relay: window.__ovRelay, permission: Notification.permission,
                secure: window.isSecureContext, locDialogOpen: !!document.getElementById("locDialog")?.open };
  const get = async p => { const r = await fetch(p); return [r.status, await r.json()]; };
  const [as, a] = await get("/api/aircraft?lat=51.47&lon=-0.4543&r=10");
  Object.assign(out, { aircraftStatus: as, source: a.source, aircraft: (a.ac || []).length, aircraftError: a.error });
  const [ms, m] = await get("/api/metar?lat=51.47&lon=-0.4543");
  Object.assign(out, { metarStatus: ms, metars: Array.isArray(m) ? m.length : m });
  out.location = await new Promise(r => navigator.geolocation.getCurrentPosition(
    p => r([p.coords.latitude.toFixed(3), p.coords.longitude.toFixed(3)].join(",")),
    e => r("error " + e.code + " " + e.message), { enableHighAccuracy: true, timeout: 25000 }));
  // New bridge pieces and bundled data; the emulator has motion sensors, so readings should arrive.
  Object.assign(out, { speak: typeof window.__ovSpeak, share: typeof window.__ovShare, airlines: Object.keys(await (await fetch("/airlines.json")).json()).length });
  if (window.__ovMotionStart) {
    out.motion = await new Promise(r => { window.__ovMotion = (m, north) => r([m.length, north]); window.__ovMotionStart(51.47, -0.4543); setTimeout(r, 5000, "no reading"); });
    window.__ovMotionStop(); window.__ovMotion = null;
  }
  out.status = document.getElementById("status")?.textContent;
  return JSON.stringify(out);
})()`);
// "::notice" makes GitHub Actions show the results as an annotation on the run.
console.log(`::notice title=Android smoke test::${typeof checks === "string" ? checks : JSON.stringify(checks)}`);
ws.close();
// Fail the job if the native bridge is missing or either data route failed.
const r = typeof checks === "string" ? JSON.parse(checks) : {};
if (!r.native || r.aircraftStatus !== 200 || r.metarStatus !== 200 || r.speak !== "function" || r.share !== "function" || !r.airlines) process.exit(1);
